const {randomUUID}=require('node:crypto');
const {fail}=require('../platform/errors');
const {resolveFields}=require('./review-fields');
const {identityCandidates}=require('./identity-candidates');
const limits={name:100,phone:40,gender:20,birthDate:10,nationalityRegion:80,notes:2000};
const labels={name:'姓名',phone:'联系电话',gender:'性别',birthDate:'出生日期',nationalityRegion:'国籍/地区',notes:'客户备注'};
function normalizeBirthDate(input){
 const value=String(input||'').normalize('NFKC').trim();if(!value)return '';
 const match=/^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/.exec(value)||/^(\d{4})(年)(\d{1,2})月(\d{1,2})日?$/.exec(value);
 if(!match)return null;
 const date=`${match[1]}-${match[3].padStart(2,'0')}-${match[4].padStart(2,'0')}`;
 return Number.isFinite(Date.parse(date))&&new Date(date).toISOString().slice(0,10)===date?date:null;
}
function mergeProfileDetail(base,incoming){
 const merged={...base};
 for(const key of Object.keys(limits)){
  let value=String(incoming[key]||'').trim(),old=String(merged[key]||'').trim();
  if(key==='birthDate'){
   const normalized=normalizeBirthDate(value);
   if(normalized===null)return {error:`出生日期“${value.slice(0,40)}”无法确认，请核对为完整年月日（如1980.06.18）`};
   value=normalized;old=normalizeBirthDate(old)??old;
  }
  if(value.length>limits[key])return {error:`${labels[key]}超过${limits[key]}字限制（实际${value.length}字），请核对对应列`};
  if(value&&old&&old!==value)return {error:`${labels[key]}不一致：已有“${old.slice(0,40)}”，本次“${value.slice(0,40)}”`};
  merged[key]=old||value;
 }
 return {profile:merged};
}
function mergeProfile(base,incoming){
 return mergeProfileDetail(base,incoming).profile||null;
}
function createArchiveService({call,encryption,audit,loadReport,warningLabels={}}){
 async function manualSave(token,teamId,taskId,body){
  const {report,record}=await loadReport(token,teamId,taskId,{reportId:body.reportId});
  const group=report.groups.find(g=>g.id===body.groupId&&!g.nameCandidate);
  if(!group)fail(400,'INVALID_INPUT','请在这个客人对应的证件记录下点击仍然入库，同名候选不能一起合并');
  const rows=group.rowIds.map(id=>report.rows.find(r=>r.id===id)),row=rows[0];
  let usable=!!row.number&&/^(national_id|passport|other):[A-Z]{2}$/.test(row.typeCode)&&row.number.length<=128&&!/[\x00-\x1f\x7f]/.test(row.number)&&!row.warnings.includes('UNSAFE_NUMBER');
  let numberHash=usable?encryption.documentHash(teamId,row.typeCode,row.number):null;
  let identityUncertain=!usable||row.warnings.some(w=>w.startsWith('TW_ID_'));
  const originalNumberHash=numberHash;
  if(body.identityTarget){
   if(!identityUncertain||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(body.identityTarget))fail(400,'INVALID_REVIEW','只有身份待核实记录可人工关联有效客户档案');
   usable=false;numberHash=null;
  }
  const receiptHash=numberHash||encryption.documentHash(teamId,'manual-row',`${report.id}:${group.id}`);
  if(!body.reviewAction&&(record?.savedHashes||[]).includes(receiptHash))return {status:'already',identityUsable:usable,message:'这个客人已经保存过，不会重复建档'};
  const found=numberHash?await call('dedupLookup',token,{teamId,taskId,includeTaskCustomers:true,hashes:[numberHash]}):{customers:[]};
  let before=found.customers[0];if(before&&numberHash&&!body.identityTarget)identityUncertain=false;
  if(body.identityTarget&&originalNumberHash){const precise=await call('dedupLookup',token,{teamId,taskId,includeTaskCustomers:true,hashes:[originalNumberHash]});if(precise.customers.some(c=>c.customerId!==body.identityTarget))fail(409,'VERSION_CONFLICT','该证件已属于其他档案，不能仅凭姓名改关联');}
  if(body.identityTarget){const target=await call('getCustomer',token,{teamId,id:body.identityTarget,...audit(teamId,{targetId:body.identityTarget,reason:'manual-identity-review'})});before={customerId:body.identityTarget,version:target.version,profileEnc:target.profileEnc};}
  const customerId=before?.customerId||randomUUID(),original=before?encryption.decrypt(before.profileEnc,`customer:${teamId}:${customerId}`):{};

  let profile={...original};
  for(const key of Object.keys(limits)){const value=String((row.profile||{})[key]||'').trim();if(!profile[key])profile[key]=key==='birthDate'?(normalizeBirthDate(value)??value):value;}
  if(body.reviewAction!==undefined||body.decisions!==undefined){
   if(body.reviewAction!==undefined&&!['inspect','draft'].includes(body.reviewAction))fail(400,'INVALID_REVIEW','审核操作无效');
   const draft=await call('reviewDraft',token,{teamId,taskId,reportId:report.id,groupId:group.id,mode:'get'});
   const scope=`review:${teamId}:${report.id}:${group.id}`;
   if(body.reviewAction==='inspect')return {...(identityUncertain?await identityCandidates(call,encryption,token,teamId,row):{candidates:[],candidateSearchLimited:false}),identityUncertain,status:'review',groupId:group.id,name:row.name,customerVersion:before?.version||0,reviewVersion:draft.version,draft:draft.detailEnc?encryption.decrypt(draft.detailEnc,scope):null,fields:Object.keys(limits).map(key=>({key,requiresDecision:new Set(rows.map(r=>String(r.profile?.[key]||"").trim()).filter(Boolean)).size>1||rows.some(r=>{const v=String(r.profile?.[key]||"").trim();return !!v&&(!!original[key]&&String(original[key])!==v||v.length>limits[key]||key==="birthDate"&&normalizeBirthDate(v)===null);}),label:labels[key],limit:limits[key],oldValue:String(original[key]||''),sources:rows.map((r,sourceIndex)=>({sourceIndex,value:String(r.profile?.[key]||''),source:`${r.fileName} · ${r.sheetName} · 第${r.rowNumber}行`}))}))};
   if(!Number.isInteger(body.reviewVersion)||body.reviewVersion!==draft.version)fail(409,'VERSION_CONFLICT','审核草稿已更新，请重新打开');
   if(!Number.isInteger(body.customerVersion)||body.customerVersion!==(before?.version||0))fail(409,'VERSION_CONFLICT','客户资料已更新，请重新核对');
   const resolved=resolveFields(original,rows,body.decisions,limits,normalizeBirthDate);
   if(body.reviewAction==='draft'||resolved.deferred)return {...await call('reviewDraft',token,{teamId,taskId,reportId:report.id,groupId:group.id,mode:'put',expectedVersion:body.reviewVersion,detailEnc:encryption.encrypt({decisions:body.decisions,customerVersion:body.customerVersion,identityTarget:body.identityTarget||null,identityChoice:body.identityChoice||null},scope),...audit(teamId,{reportId:report.id,groupId:group.id,decisions:body.decisions,operation:'defer'})}),message:'已暂存审核决定，客户资料未修改，可稍后继续'};
   profile=resolved.profile;
  }
  const reasons=[...new Set(rows.flatMap(r=>r.warnings.map(w=>warningLabels[w]||w)))];
  for(const r of rows){const checked=mergeProfileDetail(original,r.profile||{});if(checked.error)reasons.push(checked.error);}
  profile.lastManualImport={reportId:report.id,groupId:group.id,reasons:[...new Set(reasons)].slice(0,20),decisions:body.decisions||null,original:{fileName:row.fileName,sheetName:row.sheetName,rowNumber:row.rowNumber,profile:row.profile,number:row.number,typeCode:row.typeCode},sourceCount:rows.length,identityUsable:usable};
  const documentId=randomUUID();
  const result=await call('manualArchive',token,{teamId,taskId,reportId:report.id,groupId:group.id,identityLink:!!body.identityTarget,...(!numberHash?{sourceReceipt:encryption.documentHash(teamId,'manual-source',JSON.stringify({taskId,rows:rows.map(r=>({id:r.id,type:r.typeCode,number:r.number,profile:r.profile}))}))}:{}),...(body.decisions!==undefined?{reviewVersion:body.reviewVersion}:{}),receiptHash:numberHash||encryption.documentHash(teamId,'manual-row',`${report.id}:${group.id}`),customerId,expectedCustomerId:before?.customerId||null,expectedVersion:before?.version||null,numberHash,typeCode:row.typeCode,documentId,numberEnc:usable?encryption.encrypt(row.number,`document:${teamId}:${documentId}`):null,profileEnc:encryption.encrypt(profile,`customer:${teamId}:${customerId}`),...audit(teamId,{manual:true,reportId:report.id,groupId:group.id,reasons:[...new Set(reasons)].slice(0,20),sourceCount:rows.length,before:before?original:null,after:profile})});
  return {...result,identityUsable:usable,message:result.status==='already'?'同一来源已经保存过，没有重复新建客户':body.identityTarget?'已由你确认关联已有客户；没有新增或更改证件归属':body.decisions?'已按你的选择保存，原表与审核决定已记录':usable?'已手动入库；已有客户的原资料保留，原表内容与异常原因已记录':'已手动入库；因为没有可靠证件号码，暂时不能靠证件匹配历史客户'};
 }
 async function assessReport(token,teamId,taskId,report,record={}){
  const byRow=new Map(report.rows.map(r=>[r.id,r])),candidates=[],issues=new Map();
  const hashes=new Set(record.savedHashes||[]);
  const savedGroup=group=>group.rowIds.some(id=>hashes.has(byRow.get(id).numberHash))||hashes.has(encryption.documentHash(teamId,'manual-row',report.id+':'+group.id));
  function problem(group,reason,row){
   const previous=issues.get(group.id);if(previous){if(!previous.reasons.includes(reason))previous.reasons.push(reason);return;}
   row=row||byRow.get(group.rowIds[0]);issues.set(group.id,{groupId:group.id,name:row.name,reasons:[reason],source:row.fileName+' · '+row.sheetName+' · 第'+row.rowNumber+'行',saved:savedGroup(group)});
  }
  for(const group of report.groups.filter(g=>!g.nameCandidate)){
   const rows=group.rowIds.map(id=>byRow.get(id));let profile={},blocked=false;
   for(const reason of report.reviewOriginal?.[group.id]||[])problem(group,reason);
   for(const row of rows){
    if(row.pending||!row.numberHash||!row.typeCode.startsWith('national_id:')||row.number.length>128||/[\x00-\x1f\x7f]/.test(row.number)){
     blocked=true;for(const code of row.warnings.length?row.warnings:['NAME_CANDIDATE'])problem(group,warningLabels[code]||(code==='NAME_CANDIDATE'?'名单里有同名客人，但证件不同，需要人工核实':code),row);
    }
    const merged=mergeProfileDetail(profile,row.profile||{name:row.name});
    if(merged.error){blocked=true;problem(group,merged.error,row);}else profile=merged.profile;
   }
   if(blocked||issues.has(group.id))continue;
   candidates.push({group,rows,profile,numberHash:rows[0].numberHash});
  }
  const existing=new Map();for(let i=0;i<candidates.length;i+=300){const found=await call('dedupLookup',token,{teamId,taskId,includeTaskCustomers:true,hashes:candidates.slice(i,i+300).map(c=>c.numberHash)});for(const c of found.customers)existing.set(c.numberHash,c);}
  const plans=new Map();
  for(const candidate of candidates){const before=existing.get(candidate.numberHash),customerId=before?.customerId||randomUUID();
   const key=before?customerId:candidate.numberHash;let plan=plans.get(key);
   if(!plan){const profile=before?encryption.decrypt(before.profileEnc,'customer:'+teamId+':'+customerId):{};plan={customerId,before,original:profile,profile,groups:[],hashes:[],failed:false};plans.set(key,plan);}
   const merged=mergeProfileDetail(plan.profile,candidate.profile);if(merged.error){plan.failed=true;plan.reason=merged.error;}else plan.profile=merged.profile;
   plan.groups.push(candidate);plan.hashes.push(candidate.numberHash);
  }
  for(const plan of plans.values())if(plan.failed)for(const c of plan.groups)problem(c.group,plan.reason,c.rows[0]);
  const list=[...issues.values()].map(i=>({...i,reason:i.reasons.join('；')}));
  const real=report.groups.filter(g=>!g.nameCandidate),pendingRows=list.filter(i=>!i.saved).reduce((n,i)=>n+report.groups.find(g=>g.id===i.groupId).rowIds.length,0);
  const savedRows=real.filter(savedGroup).reduce((n,g)=>n+g.rowIds.length,0);
  return {plans,list,savedGroup,pendingRows,savedRows,archivableRows:real.filter(g=>!savedGroup(g)&&!issues.has(g.id)).reduce((n,g)=>n+g.rowIds.length,0)};
 }
 async function archiveCheck(token,teamId,taskId,body){
  if(!body.reportId)fail(400,'INVALID_INPUT','请先查看查重结果');
  if(body.manual===true)return manualSave(token,teamId,taskId,body);
  const {record,report}=await loadReport(token,teamId,taskId,{reportId:body.reportId});
  const assessment=await assessReport(token,teamId,taskId,report,record),entries=[];
  for(const plan of assessment.plans.values()){
   if(plan.failed)continue;
   const first=plan.groups[0].rows[0],documentId=randomUUID();
   entries.push({customerId:plan.customerId,expectedCustomerId:plan.before?.customerId||null,expectedVersion:plan.before?.version||null,update:JSON.stringify(plan.original)!==JSON.stringify(plan.profile),hashes:plan.hashes,
    numberHash:first.numberHash,typeCode:first.typeCode,documentId,numberEnc:encryption.encrypt(first.number,'document:'+teamId+':'+documentId),profileEnc:encryption.encrypt(plan.profile,'customer:'+teamId+':'+plan.customerId),
    ...audit(teamId,{before:plan.before?plan.original:null,after:plan.profile,reportId:report.id,rowIds:plan.groups.flatMap(c=>c.group.rowIds)})});
  }
  entries.sort((a,b)=>a.customerId.localeCompare(b.customerId));const results=[];
  for(let i=0;i<entries.length;i+=75){const saved=await call('dedupArchive',token,{teamId,taskId,reportId:record.id,entries:entries.slice(i,i+75)});results.push(...saved.results);}
  const conflicts=results.filter(r=>r.status==='conflict').length;
  let finalAssessment=assessment;
  if(conflicts){const latest=await loadReport(token,teamId,taskId,{reportId:body.reportId});finalAssessment=await assessReport(token,teamId,taskId,latest.report,latest.record);}
  return {created:results.filter(r=>r.status==='created').length,matched:results.filter(r=>['matched','updated'].includes(r.status)).length,already:results.filter(r=>r.status==='already').length,conflicts,pendingRows:finalAssessment.pendingRows,issueCount:finalAssessment.list.length,issues:finalAssessment.list.slice(0,20),issuesNext:finalAssessment.list.length>20?20:null};
 }
 return {archiveCheck,assessReport};
}
module.exports={createArchiveService,mergeProfile,mergeProfileDetail,normalizeBirthDate};
