const {randomUUID,createHash}=require('node:crypto');
const {fail}=require('../platform/errors');
const {parse}=require('../roster/parse');
const {fields}=require('../roster/parser');
const {validateFiles}=require('../../miniprogram/shared/domain/upload');
const {normalizeTripName,validateTrip}=require('../../miniprogram/shared/domain/trip');
const {normalizeDocumentNumber,customerEligibility}=require('../../miniprogram/shared/domain/identity');
const {regions,documentType}=require('../roster/regions');
const {DEFAULT_ID_TYPE,validateTaiwanId,defaultDocumentType}=require('../roster/identity-rules');
const {createDedupService}=require('./dedup');
const CHUNK_BYTES=512*1024;
const hash=buffer=>createHash('sha256').update(buffer).digest('hex');
function id(v){if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v||''))fail(400,'INVALID_INPUT','任务或文件标识无效');return v;}
function createRosterService({call,audit,encryption,storage,parseFile=parse}){
  const scope=(team,task,file,part)=>`upload:${team}:${task}:${file}:${part}`;
  const key=(team,file,part)=>`rain-tree/roster/${team}/${file}/${part}`;
  function needStorage(){if(!storage)fail(503,'STORAGE_NOT_CONFIGURED','文件存储尚未配置，请稍后再上传');}
  async function snapshot(token,teamId,taskId,view=false){return call('getUpload',token,{teamId,taskId:id(taskId),...(view?audit(teamId,{targetId:taskId}):{})});}
  function fileOf(s,fileId){const f=s.files.find(f=>f.id===id(fileId));if(!f)fail(404,'UPLOAD_NOT_FOUND','任务或文件不存在');return f;}
  async function getUpload(token,teamId,taskId){
    const s=await snapshot(token,teamId,taskId,true);
    return {id:s.task.id,version:s.task.version,status:s.task.status,createdAt:s.task.created_at,tripLinks:s.tripLinks||[],
      config:s.task.config_enc?encryption.decrypt(s.task.config_enc,scope(teamId,taskId,'config','v1')):null,
      fields:fields.map(({key,label})=>({key,label})),regions,defaultType:DEFAULT_ID_TYPE,files:s.files.map(f=>({id:f.id,name:encryption.decrypt(f.name_enc,scope(teamId,taskId,f.id,'name')),size:f.size,sourceIndex:f.source_index,sourceDigest:f.source_digest,chunkCount:f.chunk_count,uploaded:Object.keys(f.manifest).map(Number),parsed:!!f.parsed_enc,
      sheets:f.summary_enc?encryption.decrypt(f.summary_enc,scope(teamId,taskId,f.id,'summary')).map(sheet=>({...sheet,defaultType:defaultDocumentType(sheet)})):[]}))};
  }
  async function readParsed(teamId,taskId,f){
    needStorage();const reference=encryption.decrypt(f.parsed_enc,scope(teamId,taskId,f.id,'reference'));
    const cipher=(await storage.get(key(teamId,f.id,`parsed/${reference}`))).toString('utf8');
    return encryption.decrypt(cipher,scope(teamId,taskId,f.id,'parsed'));
  }
  async function validateConfig(token,teamId,taskId,body,confirm){
    const s=await snapshot(token,teamId,taskId);
    if(s.task.status==='confirmed')fail(409,'UPLOAD_CONFIRMED','该任务已确认，不可覆盖原映射');
    if(!Number.isSafeInteger(body.expectedVersion)||s.task.version!==body.expectedVersion)fail(409,'VERSION_CONFLICT','任务已更新，请重新载入后继续');
    if(!Array.isArray(body.sheets)||body.sheets.length>100)fail(400,'INVALID_MAPPING','工作表设置不正确');
    const all=new Map();for(const f of s.files)if(f.summary_enc)for(const sheet of encryption.decrypt(f.summary_enc,scope(teamId,taskId,f.id,'summary')))all.set(`${f.id}:${sheet.id}`,{file:f,sheet});
    const seen=new Set();const configs=[];let count=0;const trips=[];const records=[];
    for(const item of body.sheets){
      const sheetKey=`${item.fileId}:${item.sheetId}`;const found=all.get(sheetKey);
      if(!found||seen.has(sheetKey))fail(400,'INVALID_MAPPING','工作表不存在或重复选择');seen.add(sheetKey);
      if(item.selected!==true){configs.push({fileId:item.fileId,sheetId:item.sheetId,selected:false,mapping:item.mapping||{},fixedType:String(item.fixedType||''),tripName:String(item.tripName||''),departureDate:String(item.departureDate||'')});continue;}
      const {file,sheet}=found;
      if(sheet.truncated)fail(400,'TOO_MANY_RECORDS','所选工作表超过5000条，请拆分或取消选择');
      count+=sheet.rowCount;if(count>5000)fail(400,'TOO_MANY_RECORDS','所选工作表合计超过5000条客人记录');
      const mapping={};const columns=new Set();
      for(const field of fields){const c=item.mapping?.[field.key];if(c==null||c===-1)continue;if(!Number.isInteger(c)||!sheet.headers.some(h=>h.column===c)||columns.has(c))fail(400,'INVALID_MAPPING','每个字段请选择不同的有效列');columns.add(c);mapping[field.key]=c;}
      const fixedType=String(item.fixedType||'').trim()||defaultDocumentType(sheet,mapping);
      const trip={name:String(item.tripName||'').trim(),departureDate:String(item.departureDate||'')};
      if(confirm && (mapping.documentNumber==null || (!mapping.documentType && mapping.documentType!==0 && !/^(national_id|passport|other):[A-Z]{2}$/.test(fixedType))))fail(400,'INVALID_MAPPING','请映射证件号码，并映射证件类型或填写默认类型代码');
      if(confirm && (!validateTrip(trip).ok||trip.name.length>160))fail(400,'INVALID_TRIP','请补齐每个所选工作表的团期名称及有效出发日期');
      const config={fileId:file.id,sheetId:sheet.id,selected:true,mapping,fixedType,tripName:trip.name,departureDate:trip.departureDate};configs.push(config);
      if(confirm){
        const parsed=await readParsed(teamId,taskId,file);const rows=parsed.sheets.find(x=>x.id===sheet.id).rows;
        for(const row of rows){
          const value={};let invalid=false;
          for(const field of fields){const c=mapping[field.key];const cell=c==null?null:row.cells[c];value[field.key]=cell?.value?.trim()||'';if(cell?.formula||cell?.error)invalid=true;if(field.key==='documentNumber'&&cell?.numeric)invalid=true;}
          const typeCode=documentType(value.documentType,fixedType,value.documentIssuer);
          const document={typeCode,number:normalizeDocumentNumber(value.documentNumber),status:'valid',isPrimary:true};
          const eligibility=customerEligibility({source:'excel',name:value.name,documents:[document]});
          const twCheck=typeCode===DEFAULT_ID_TYPE&&document.number?validateTaiwanId(document.number):{ok:true};
          const reason=invalid?'CELL_REVIEW_REQUIRED':! /^(national_id|passport|other):[A-Z]{2}$/.test(typeCode)?'DOCUMENT_TYPE_REVIEW':!eligibility.ok?eligibility.reason:!twCheck.ok?twCheck.reason:null;
          records.push({fileId:file.id,sheetId:sheet.id,rowNumber:row.rowNumber,profile:value,document,disposition:reason?'pending':'ready',reason});
        }
        trips.push({id:randomUUID(),fileId:file.id,sheetId:sheet.id,...trip,normalizedName:normalizeTripName(trip.name)});
      }
    }
    if(confirm && !count)fail(400,'EMPTY_SELECTION','请至少选择一张有客人记录的工作表');
    return {s,configs,count,trips,records};
  }
  return {
    ...createDedupService({call,audit,encryption,storage,readParsed,snapshot}),
    getUpload,
    async listUploads(token,teamId,offset=0){if(!Number.isSafeInteger(offset)||offset<0||offset>1000000)fail(400,'INVALID_PAGE','分页参数不正确');const r=await call('listUploads',token,{teamId,offset});return {tasks:r.tasks.slice(0,50),nextOffset:r.tasks.length>50?offset+50:null};},
    async createUpload(token,teamId,body){
      needStorage();if(!Array.isArray(body.files)||body.files.length>20)fail(400,'INVALID_FILES','一次最多选择20份文件，请分批处理');
      const valid=validateFiles(body.files);if(!valid.ok)fail(400,'INVALID_FILES',valid.errors.join('；'));
      if(!/^[A-Za-z0-9_-]{12,80}$/.test(body.creationKey||''))fail(400,'INVALID_INPUT','请重新发起上传');
      const taskId=randomUUID();const files=body.files.map((f,sourceIndex)=>{if(f.name.length>240)fail(400,'INVALID_FILES','文件名过长，请重命名后上传');if(f.digest&&!/^[a-f0-9]{40}$/i.test(f.digest))fail(400,'INVALID_FILES','文件校验信息无效，请重新选择');const fileId=randomUUID();return {id:fileId,sourceIndex,sourceDigest:f.digest?.toLowerCase()||null,size:f.size,chunkCount:Math.ceil(f.size/CHUNK_BYTES),nameEnc:encryption.encrypt(f.name,scope(teamId,taskId,fileId,'name'))};});
      const r=await call('createUploadWithSources',token,{teamId,id:taskId,creationKey:body.creationKey,files,...audit(teamId,{after:{files:body.files.map(f=>({name:f.name,size:f.size}))}})});return getUpload(token,teamId,r.id);
    },
    async uploadChunk(token,teamId,taskId,fileId,body){
      needStorage();const s=await snapshot(token,teamId,taskId),f=fileOf(s,fileId);
      if(s.task.status==='confirmed')fail(409,'UPLOAD_CONFIRMED','该任务已经确认');
      if(!Number.isInteger(body.index)||body.index<0||body.index>=f.chunk_count||typeof body.base64!=='string'||body.base64.length>700000||! /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(body.base64))fail(400,'INVALID_CHUNK','文件片段无效，请重新选择文件');
      const content=Buffer.from(body.base64,'base64'),expected=Math.min(CHUNK_BYTES,f.size-body.index*CHUNK_BYTES);
      if(content.length!==expected)fail(400,'INVALID_CHUNK','文件片段长度不符，请重新选择原文件');
      const digest=hash(content);if(f.manifest[body.index]&&f.manifest[body.index]!==digest)fail(409,'CHUNK_CONFLICT','重选文件内容与原任务不同，请新建任务');
      if(f.parsed_enc||f.manifest[body.index])return {saved:true};
      const cipher=encryption.encrypt(content.toString('base64'),scope(teamId,taskId,fileId,`chunk:${body.index}`));
      await storage.put(key(teamId,fileId,`chunks/${body.index}/${digest}`),Buffer.from(cipher));
      return call('saveUploadChunk',token,{teamId,taskId,fileId,index:body.index,digest});
    },
    async parseUpload(token,teamId,taskId,fileId){
      needStorage();const s=await snapshot(token,teamId,taskId),f=fileOf(s,fileId);if(f.parsed_enc)return getUpload(token,teamId,taskId);
      if(Object.keys(f.manifest).length!==f.chunk_count)fail(409,'UPLOAD_INCOMPLETE','文件尚未传完，请重新选择原文件继续上传');
      const chunks=[];
      for(let i=0;i<f.chunk_count;i++){const cipher=(await storage.get(key(teamId,fileId,`chunks/${i}/${f.manifest[i]}`))).toString('utf8');const chunk=Buffer.from(encryption.decrypt(cipher,scope(teamId,taskId,fileId,`chunk:${i}`)),'base64');if(hash(chunk)!==f.manifest[i])throw new Error('Stored chunk digest mismatch');chunks.push(chunk);}
      const name=encryption.decrypt(f.name_enc,scope(teamId,taskId,fileId,'name'));let parsed;const buffer=Buffer.concat(chunks);
      if(f.source_digest&&createHash('sha1').update(buffer).digest('hex')!==f.source_digest)fail(409,'CHUNK_CONFLICT','选中文件与原任务不一致，请重新选择原件');
      try{parsed=await parseFile(buffer,name);}catch(e){fail(422,e.code||'PARSE_FAILED',e.message);}
      const summary=parsed.sheets.map(({rows,...sheet})=>({...sheet,rowCount:rows.length}));const reference=randomUUID();
      await storage.put(key(teamId,fileId,`parsed/${reference}`),Buffer.from(encryption.encrypt(parsed,scope(teamId,taskId,fileId,'parsed'))));
      await call('saveUploadParse',token,{teamId,taskId,fileId,parsedEnc:encryption.encrypt(reference,scope(teamId,taskId,fileId,'reference')),summaryEnc:encryption.encrypt(summary,scope(teamId,taskId,fileId,'summary'))});
      return getUpload(token,teamId,taskId);
    },
    async saveUpload(token,teamId,taskId,body,confirm=false){
      const {s,configs,count,trips,records}=await validateConfig(token,teamId,taskId,body,confirm);
      const before=s.task.config_enc?encryption.decrypt(s.task.config_enc,scope(teamId,taskId,'config','v1')):null;
      const config={sheets:configs,recordCount:count,readyCount:records.filter(r=>r.disposition==='ready').length,pendingCount:records.filter(r=>r.disposition==='pending').length};
      if(confirm){needStorage();const reference=randomUUID();await storage.put(key(teamId,taskId,`prepared/${reference}`),Buffer.from(encryption.encrypt(records,scope(teamId,taskId,'prepared','v1'))));config.preparedReference=reference;}
      await call(confirm?'confirmUpload':'saveUploadConfig',token,{teamId,taskId,expectedVersion:body.expectedVersion,configEnc:encryption.encrypt(config,scope(teamId,taskId,'config','v1')),trips,...audit(teamId,{before,after:{sheets:configs,recordCount:count,confirmed:confirm}})});
      return getUpload(token,teamId,taskId);
    }
  };
}
module.exports={createRosterService,CHUNK_BYTES};
