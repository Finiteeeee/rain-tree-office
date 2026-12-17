const {randomUUID}=require('node:crypto');
const {fail}=require('../platform/errors');
const {fields}=require('../roster/parser');
const {documentType,regions}=require('../roster/regions');
const {defaultDocumentType,validateTaiwanId}=require('../roster/identity-rules');
const {normalizeDocumentNumber}=require('../../miniprogram/shared/domain/identity');
const {createArchiveService}=require('./dedup-archive');
const warningLabels={MISSING_NUMBER:'这个客人没有填写证件号码，无法按证件判断是不是同一个人',UNKNOWN_TYPE:'这份表没有说明证件种类或签发地区，系统无法确定是哪种证件',UNSAFE_NUMBER:'证件号码这一格是数字、公式或错误值，原号码可能已丢位，请对照原表',TW_ID_FORMAT_REVIEW:'这个客人身份证格式不是台湾地区的',TW_ID_CHECKSUM_REVIEW:'这个客人身份证外观像台湾地区的，但检查码对不上，可能有号码填错',NATIONAL_ID_REQUIRED:'这个客人只有护照或其他证件，没有身份证',FIELD_REVIEW:'这个客人的资料里有公式或错误值，需要对照原表看看',NAME_CONFLICT:'同一个证件号码写了不同姓名，系统不知道该用哪个名字'};
const sid=(file,sheet)=>`${file}:${sheet}`;
const reportScope=(team,report,part)=>`dedup:${team}:${report}:${part}`;
function pageReport(report,{kind='auto',offset=0,groupId}={}){
 if(kind==='auto')kind=report.summary.duplicateGroups?'duplicates':report.summary.historicalGroups?'history':report.summary.pendingRows?'pending':'duplicates';
 if(!['duplicates','history','pending','new'].includes(kind)||!Number.isSafeInteger(offset)||offset<0||offset>10000)fail(400,'INVALID_PAGE','结果筛选或分页无效');
 const rowMap=new Map(report.rows.map(r=>[r.id,r]));
 function groupView(group,detail=false){
  const selected=group.rowIds.map(id=>rowMap.get(id));const row=selected[0];const codes=[...new Set(selected.flatMap(r=>r.warnings))];
  return {id:group.id,name:group.name||row?.name||'未填写姓名',number:group.nameCandidate?'':row?.number||'',typeLabel:group.nameCandidate?'同名，证件不同或缺失':row?.typeLabel||'',
   label:group.saved?'已入库':group.nameCandidate?'待人工核实':group.rowIds.length>1?'本次名单号码重复':group.historical?.some(h=>h.kind==='customer')?'历史客户':group.historical?.length?'历史名单出现':'未重复',verified:!group.reviewReasons?.length&&!group.nameCandidate&&selected.every(r=>!r.warnings.some(w=>['UNSAFE_NUMBER','UNKNOWN_TYPE','MISSING_NUMBER'].includes(w))&&!r.warnings.some(w=>w.startsWith('TW_ID_'))),
   sourceCount:selected.length,sources:(detail?selected.slice(offset,offset+25):selected.slice(0,3)).map(({numberHash,profile,...r})=>r),moreSources:detail?(offset+25<selected.length?offset+25:null):selected.length>3,
   historical:(group.historical||[]).map((h,i)=>({...h,key:String(i)})),historicalCount:group.historicalCount||0,warnings:[...new Set([...(codes.length?codes.map(c=>warningLabels[c]||c):selected.some(r=>r.pending)?['名单里还有同名客人，但证件号码不同，不能仅凭名字合成一个人']:[]),...(group.reviewReasons||[])])],identityUncertain:codes.some(w=>['MISSING_NUMBER','UNSAFE_NUMBER','UNKNOWN_TYPE'].includes(w)||w.startsWith('TW_ID_')),manualAllowed:!group.nameCandidate,nameCandidate:!!group.nameCandidate};
 }
 if(groupId){const group=report.groups.find(g=>g.id===groupId);if(!group)fail(404,'REPORT_NOT_FOUND','该结果不存在，请刷新');return {reportId:report.id,group:groupView(group,true)};}
 const list=report.groups.filter(g=>kind==='duplicates'?!g.nameCandidate&&g.rowIds.length>1:kind==='history'?!g.nameCandidate&&g.historical?.length:kind==='pending'?g.nameCandidate||g.reviewReasons?.length||g.rowIds.some(id=>rowMap.get(id).pending):!g.nameCandidate&&g.rowIds.length===1&&!g.historical?.length&&!g.reviewReasons?.length&&!rowMap.get(g.rowIds[0]).pending);
 return {reportId:report.id,createdAt:report.createdAt,summary:report.summary,kind,groups:list.slice(offset,offset+20).map(g=>groupView(g)),nextOffset:offset+20<list.length?offset+20:null,mappingIssues:report.mappingIssues,settings:report.settings};
}
function createDedupService({call,audit,encryption,storage,readParsed,snapshot}){
 async function loadReport(token,teamId,taskId,options={}){
  if(!storage)fail(503,'STORAGE_NOT_CONFIGURED','文件存储尚未就绪');
  if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(taskId||''))fail(404,'UPLOAD_NOT_FOUND','上传任务不存在');
  const result=await call('dedupGet',token,{teamId,taskId,...audit(teamId,{taskId,filter:options.kind||'duplicates',groupId:options.groupId||null})});
  if(options.reportId&&options.reportId!==result.id)fail(409,'VERSION_CONFLICT','查重结果已更新，请刷新后再查看');
  const reference=encryption.decrypt(result.reference_enc,reportScope(teamId,result.id,'reference'));
  const data=await storage.get(`rain-tree/roster/${teamId}/${taskId}/reports/${reference}`);
  const report=encryption.decrypt(data.toString(),reportScope(teamId,result.id,'report'));
  return {record:result,report};
 }
 function applyAssessment(report,assessment){
  const issues=new Map(assessment.list.map(i=>[i.groupId,i]));
  for(const group of report.groups){group.reviewReasons=issues.get(group.id)?.reasons||[];group.saved=assessment.savedGroup(group);}
  const originalRows=assessment.list.reduce((n,i)=>n+report.groups.find(g=>g.id===i.groupId).rowIds.length,0);
  report.summary={...report.summary,pendingRows:assessment.pendingRows,savedRows:assessment.savedRows,archivableRows:assessment.archivableRows,originalReviewRows:originalRows,pendingGroups:assessment.list.filter(i=>!i.saved).length};
 }
 async function getCheckReport(token,teamId,taskId,options={}){
  const {record,report}=await loadReport(token,teamId,taskId,options);
  const assessment=await archive.assessReport(token,teamId,taskId,report,record);applyAssessment(report,assessment);
  const result=pageReport(report,options),savedGroupIds=report.groups.filter(g=>g.saved&&!g.nameCandidate).map(g=>g.id);
  const rowMap=new Map(report.rows.map(r=>[r.id,r]));
  function customerId(group){const raw=report.groups.find(g=>g.id===group.id);if(!raw||raw.nameCandidate)return null;return raw.rowIds.map(id=>record.savedCustomers?.[rowMap.get(id)?.numberHash]).find(Boolean)||record.savedCustomers?.[encryption.documentHash(teamId,'manual-row',`${report.id}:${group.id}`)]||null;}
  if(result.groups)result.groups=result.groups.map(g=>({...g,savedCustomerId:customerId(g)}));
  if(result.group)result.group.savedCustomerId=customerId(result.group);
  if(result.groups)result.groups=result.groups.map(g=>({...g,saved:savedGroupIds.includes(g.id)}));
  if(result.group)result.group.saved=savedGroupIds.includes(result.group.id);
  return {...result,savedGroupIds,stale:record.stale,saveState:record.saveState};
 }
 async function analyzeUpload(token,teamId,taskId,body={}){
  if(!storage)fail(503,'STORAGE_NOT_CONFIGURED','文件存储尚未就绪');
  const source=await snapshot(token,teamId,taskId);
  if(source.files.some(f=>!f.parsed_enc))fail(409,'UPLOAD_INCOMPLETE','请先完成文件上传，已传好的片段会保留');
  if(body.sheets!==undefined&&(!Array.isArray(body.sheets)||body.sheets.length>100))fail(400,'INVALID_MAPPING','工作表设置无效');
  const saved=source.task.config_enc?encryption.decrypt(source.task.config_enc,`upload:${teamId}:${taskId}:config:v1`).sheets||[]:[];
  const overrides=body.sheets||saved;const overrideMap=new Map(overrides.map(s=>[sid(s.fileId,s.sheetId),s]));
  if(overrideMap.size!==overrides.length)fail(400,'INVALID_MAPPING','工作表重复设置，请刷新');
  const fileNames=new Map(source.files.map(f=>[f.id,encryption.decrypt(f.name_enc,`upload:${teamId}:${taskId}:${f.id}:name`)]));
  const allKeys=new Set();const settings=[],mappingIssues=[],rows=[],labels={};let ignoredRows=0,ignoredSheets=0;
  for(const file of source.files){
   const rawName=fileNames.get(file.id);const name=[...fileNames.values()].filter(n=>n===rawName).length>1?rawName+'（第'+(file.source_index+1)+'份）':rawName;
   const parsed=await readParsed(teamId,taskId,file);
   for(const sheet of parsed.sheets){
    const key=sid(file.id,sheet.id);allKeys.add(key);const old=overrideMap.get(key);const selected=old?old.selected===true:sheet.recognized;
    const rawMapping=old?.mapping||sheet.mapping,mapping={},columns=new Set();
    for(const field of fields){const column=rawMapping[field.key];if(column==null||column===-1)continue;if(!Number.isInteger(column)||!sheet.headers.some(h=>h.column===column)||columns.has(column))fail(400,'INVALID_MAPPING','姓名、证件等字段请选择不同的有效列');columns.add(column);mapping[field.key]=column;}
    const fixedType=old?.fixedType||defaultDocumentType(sheet,mapping);
    const setting={key,fileId:file.id,sheetId:sheet.id,fileName:name,name:sheet.name,selected,mapping,fixedType,headers:sheet.headers,rowCount:sheet.rows.length,suggestions:sheet.suggestions||{}};settings.push(setting);labels[key]={fileName:name,sheetName:sheet.name};
    if(!selected){ignoredSheets++;continue;}
    if(sheet.truncated)fail(400,'TOO_MANY_RECORDS','所选工作表超过5000条，请拆分或取消选择该表');
    if(mapping.documentNumber==null)mappingIssues.push({key,fileName:name,sheetName:sheet.name,message:'没有识别到证件号码列，请补选对应列'});
    for(const row of sheet.rows){
     const values={},warnings=[];let unsafe=false;
     for(const field of fields){const cell=row.cells[mapping[field.key]];values[field.key]=cell?.value?.trim()||'';if(cell?.formula||cell?.error){if(field.key==='documentNumber')unsafe=true;else warnings.push('FIELD_REVIEW');}if(field.key==='documentNumber'&&cell?.numeric)unsafe=true;}
     if(!values.name&&!values.documentNumber&&!values.phone&&!values.birthDate&&!values.gender){ignoredRows++;continue;}
     if(!values.documentNumber&&/^(?:合[计計]|总[计計]|小[计計]|备[注註]|備註|说明|說明|共\s*\d+\s*[人位])/.test(values.name)){ignoredRows++;continue;}
     const number=normalizeDocumentNumber(values.documentNumber),typeCode=documentType(values.documentType,fixedType,values.documentIssuer);
     if(!number)warnings.push('MISSING_NUMBER');if(!/^(national_id|passport|other):[A-Z]{2}$/.test(typeCode))warnings.push('UNKNOWN_TYPE');if(unsafe)warnings.push('UNSAFE_NUMBER');
     if(typeCode==='national_id:TW'&&number){const check=validateTaiwanId(number);if(!check.ok)warnings.push(check.reason);}
     if(typeCode.startsWith('passport:')||typeCode.startsWith('other:'))warnings.push('NATIONAL_ID_REQUIRED');
     const region=regions.find(r=>r.code===typeCode.split(':')[1])?.label||'';const kind={national_id:'身份证',passport:'护照',other:'其他证件'}[typeCode.split(':')[0]]||'未确认类型';
     rows.push({id:`${file.id}:${sheet.id}:${row.rowNumber}`,fileId:file.id,sheetId:sheet.id,rowNumber:row.rowNumber,fileName:name,sheetName:sheet.name,name:values.name.slice(0,120),profile:{name:values.name,phone:values.phone,gender:values.gender,birthDate:values.birthDate,nationalityRegion:values.nationality,notes:values.notes},number,typeCode,typeLabel:[kind,region].filter(Boolean).join(' · '),warnings:[...new Set(warnings)],numberHash:number&&!warnings.includes('UNKNOWN_TYPE')&&!unsafe?encryption.documentHash(teamId,typeCode,number):null});
     if(rows.length>5000)fail(400,'TOO_MANY_RECORDS','本批所选名单合计超过5000条，请分批查重');
    }
   }
  }
  if(settings.length>100)fail(400,'WORKBOOK_COMPLEX','工作表过多，请分批处理');
  for(const key of overrideMap.keys())if(!allKeys.has(key))fail(400,'INVALID_MAPPING','所选工作表不存在，请刷新');
  const groupMap=new Map(),names=new Map();
  for(const row of rows){const key=row.number?JSON.stringify([row.typeCode,row.number]):`missing:${row.id}`;if(!groupMap.has(key))groupMap.set(key,{id:`g${groupMap.size}`,rowIds:[],historical:[]});groupMap.get(key).rowIds.push(row.id);if(row.name){const n=row.name.normalize('NFKC').replace(/\s/g,'').toUpperCase();if(!names.has(n))names.set(n,[]);names.get(n).push(row);}}
  const groups=[...groupMap.values()],rowMap=new Map(rows.map(r=>[r.id,r])),hashGroups=new Map();
  for(const group of groups){const entries=group.rowIds.map(id=>rowMap.get(id));if(new Set(entries.map(r=>r.name).filter(Boolean)).size>1)for(const r of entries)r.warnings.push('NAME_CONFLICT');const row=entries.find(r=>r.numberHash);if(row)hashGroups.set(row.numberHash,group);}
  const hashes=[...hashGroups.keys()];
  for(let i=0;i<hashes.length;i+=300){
   const found=await call('dedupLookup',token,{teamId,taskId,hashes:hashes.slice(i,i+300)});const reportLabels=new Map(found.reports.map(r=>[r.id,{...r,labels:encryption.decrypt(r.labelsEnc,reportScope(teamId,r.id,'labels'))}]));
   for(const customer of found.customers){const group=hashGroups.get(customer.numberHash);if(!group)continue;const profile=encryption.decrypt(customer.profileEnc,`customer:${teamId}:${customer.customerId}`);group.historical.push({kind:'customer',name:profile.name||'未填写姓名',customerId:customer.customerId,label:'团队客户档案'});}
   for(const entry of found.history){const group=hashGroups.get(entry.number_hash),prior=reportLabels.get(entry.report_id);if(!group||!prior)continue;const identity=encryption.decrypt(entry.name_enc,reportScope(teamId,entry.report_id,entry.row_key));const label=prior.labels[sid(entry.file_id,entry.sheet_id)];group.historical.push({kind:'upload',name:identity.name,taskId:entry.task_id,fileName:label?.fileName||'历史文件',sheetName:label?.sheetName||'历史工作表',rowNumber:entry.row_number,createdAt:prior.createdAt,warnings:identity.warnings.map(w=>warningLabels[w]||w)});group.historicalCount=Number(entry.total);}
  }
  for(const entries of names.values()){if(entries.length<2||new Set(entries.map(r=>r.number?JSON.stringify([r.typeCode,r.number]):r.id)).size<2)continue;groups.push({id:`n${groups.length}`,name:entries[0].name,nameCandidate:true,rowIds:entries.map(r=>r.id),historical:[]});}
  const pending=new Set(rows.filter(r=>r.warnings.length).map(r=>r.id));for(const g of groups.filter(g=>g.nameCandidate))for(const id of g.rowIds)pending.add(id);
  for(const row of rows){row.pending=pending.has(row.id);row.warnings=[...new Set(row.warnings)];}
  const duplicate=groups.filter(g=>!g.nameCandidate&&g.rowIds.length>1),historical=groups.filter(g=>g.historical.length);
  const report={id:randomUUID(),createdAt:new Date().toISOString(),rows,groups,settings,mappingIssues,summary:{totalRows:rows.length,archivableRows:rows.filter(r=>!r.pending&&r.typeCode.startsWith('national_id:')).length,checkedRows:rows.filter(r=>r.numberHash).length,duplicateGroups:duplicate.length,duplicateRows:duplicate.reduce((n,g)=>n+g.rowIds.length,0),historicalGroups:historical.length,historicalCustomerGroups:historical.filter(g=>g.historical.some(h=>h.kind==='customer')).length,historicalRows:historical.reduce((n,g)=>n+g.rowIds.length,0),pendingRows:pending.size,nameCandidates:groups.filter(g=>g.nameCandidate).length,ignoredRows,ignoredSheets}};
  const assessment=await archive.assessReport(token,teamId,taskId,report);
  report.reviewOriginal=Object.fromEntries(assessment.list.map(i=>[i.groupId,i.reasons]));
  applyAssessment(report,assessment);
  report.summary.historicalDocumentGroups=report.summary.historicalCustomerGroups;
  report.summary.historicalCustomerGroups=new Set(groups.flatMap(g=>g.historical.filter(h=>h.kind==='customer').map(h=>h.customerId))).size;
  const reference=randomUUID(),scope=reportScope(teamId,report.id,'report');
  await storage.put(`rain-tree/roster/${teamId}/${taskId}/reports/${reference}`,Buffer.from(encryption.encrypt(report,scope)));
  const indexed=rows.filter(r=>r.numberHash),context={teamId,taskId,reportId:report.id,expectedVersion:source.task.version};
  await call('dedupBegin',token,{...context,referenceEnc:encryption.encrypt(reference,reportScope(teamId,report.id,'reference')),labelsEnc:encryption.encrypt(labels,reportScope(teamId,report.id,'labels')),configEnc:encryption.encrypt(settings,reportScope(teamId,report.id,'config')),summary:report.summary,indexExpected:indexed.length});
  for(let i=0;i<indexed.length;i+=150)await call('dedupStage',token,{...context,rows:indexed.slice(i,i+150).map(r=>({rowKey:r.id,numberHash:r.numberHash,fileId:r.fileId,sheetId:r.sheetId,rowNumber:r.rowNumber,nameEnc:encryption.encrypt({name:r.name,warnings:r.warnings},reportScope(teamId,report.id,r.id))}))});
  await call('dedupFinish',token,{...context,...audit(teamId,{taskId,summary:report.summary})});
  return getCheckReport(token,teamId,taskId);
 }
 const archive=createArchiveService({call,encryption,audit,loadReport,warningLabels});
 async function exportCheck(token,teamId,taskId,body={}){
  if(!['report','duplicates','pending'].includes(body.kind))fail(400,'INVALID_EXPORT_KIND','请选择查重报告、重复客户或待处理记录');
  const {record,report}=await loadReport(token,teamId,taskId,{reportId:body.reportId});
  if(record.stale)fail(409,'VERSION_CONFLICT','字段已调整，请重新查重后导出');
  const assessment=await archive.assessReport(token,teamId,taskId,report,record);applyAssessment(report,assessment);
  const groups=new Map();for(const g of report.groups.filter(g=>!g.nameCandidate))for(const id of g.rowIds)groups.set(id,g);
  const rows=report.rows.filter(r=>{const g=groups.get(r.id);return body.kind==='report'||body.kind==='duplicates'&&(g.rowIds.length>1||g.historical.length>0)||body.kind==='pending'&&!g.saved&&g.reviewReasons.length>0;}).map(r=>{
   const g=groups.get(r.id);return {...r.profile,...r,duplicate:g.rowIds.length>1?'是':'否',history:g.historical.map(h=>h.kind==='customer'?'已在客户库':`${h.fileName} / ${h.sheetName} / 第${h.rowNumber}行`).join('；'),status:g.saved?'已入库':g.reviewReasons.length?'待人工处理':'可自动入库',reason:g.reviewReasons.map(v=>typeof v==='string'?v:v.message||JSON.stringify(v)).join('；')};
  });
  const value=require('./xlsx-export').workbook(body.kind,rows.map(r=>({...r,typeCode:require('./document-type-label').documentTypeLabel(r.typeCode)})),['name','typeCode','number','phone','gender','birthDate','nationalityRegion','notes','fileName','sheetName','rowNumber','duplicate','history','status','reason'],body.fields);
  await call('delivery',token,{teamId,mode:'audit',targetId:taskId,...audit(teamId,{action:'export',kind:body.kind,reportId:report.id,rowCount:rows.length,fields:value.fields})});
  return value;
 }
 async function prepareTrip(token,teamId,taskId,body){
  const {record,report}=await loadReport(token,teamId,taskId,{reportId:body.reportId});
  if(record.stale)fail(409,'VERSION_CONFLICT','字段已调整，请重新查重后再关联团期');
  const keys=body.sheetKeys===undefined?report.settings.filter(s=>s.selected).map(s=>s.key):body.sheetKeys;
  const available=new Set(report.settings.filter(s=>s.selected).map(s=>s.key));
  if(!Array.isArray(keys)||!keys.length||keys.length>100||new Set(keys).size!==keys.length||keys.some(k=>!available.has(k)))fail(400,'INVALID_MAPPING','请选择这批名单中有效的工作表');
  const selected=new Set(keys),assessment=await archive.assessReport(token,teamId,taskId,report,record),rowMap=new Map(report.rows.map(r=>[r.id,r]));
  const customerIds=new Set();let total=0,saved=0;
  for(const group of report.groups.filter(g=>!g.nameCandidate)){
   const rows=group.rowIds.map(id=>rowMap.get(id)),matches=rows.filter(r=>selected.has(`${r.fileId}:${r.sheetId}`));total+=matches.length;
   if(!matches.length||!assessment.savedGroup(group))continue;
   const customerId=rows.map(r=>record.savedCustomers?.[r.numberHash]).find(Boolean)||record.savedCustomers?.[encryption.documentHash(teamId,'manual-row',`${report.id}:${group.id}`)];
   if(customerId){customerIds.add(customerId);saved+=matches.length;}
  }
  return {customerIds:[...customerIds],total,saved,sheetKeys:keys,mappingIssues:report.mappingIssues.some(s=>selected.has(s.key))};
 }
 async function checkIdentitySuggestions(token,teamId,taskId,{reportId,groupId,offset=0}={}){
  if(!Number.isInteger(offset)||offset<0||offset>=5000||offset%250!==0)fail(400,'INVALID_PAGE','候选分页无效，请重新打开来源明细');
  const {record,report}=await loadReport(token,teamId,taskId,{reportId});
  if(record.stale)fail(409,'VERSION_CONFLICT','字段已调整，请重新查重后查看候选');
  const group=report.groups.find(g=>g.id===groupId&&!g.nameCandidate);if(!group)fail(404,'REPORT_NOT_FOUND','请选择客人对应的证件记录');
  const rows=group.rowIds.map(id=>report.rows.find(r=>r.id===id)),row=rows[0],hashes=[...new Set(rows.map(r=>r.numberHash).filter(Boolean))];
  const exact=hashes.length?await call('dedupLookup',token,{teamId,taskId,includeTaskCustomers:true,hashes}):{customers:[]};
  const savedCustomerId=rows.map(r=>record.savedCustomers?.[r.numberHash]).find(Boolean)||record.savedCustomers?.[encryption.documentHash(teamId,'manual-row',`${report.id}:${group.id}`)]||null;
  const result=await require('./identity-candidates').identityCandidates(call,encryption,token,teamId,row,{offset,pages:5,excludeIds:exact.customers.map(c=>c.customerId).concat(savedCustomerId?[savedCustomerId]:[])});
  return {...result,reportId:report.id,groupId:group.id,savedCustomerId,readOnly:true};
 }
 return {analyzeUpload,getCheckReport,exportCheck,prepareTrip,checkIdentitySuggestions,archiveCheck:archive.archiveCheck};
}
module.exports={createDedupService,pageReport};
