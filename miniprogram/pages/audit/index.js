const {getApi}=require('../../platform/api'),{validTeamId,formatTime}=require('../../platform/page-utils');
const labels={'audit:view':'查看操作日志','customer:profile':'修改客户资料','customer:addDocument':'补充客户证件','customer:primary':'更改主要证件','customer:invalidate':'作废错误证件','customer:create':'创建客户档案','customer:view':'查看完整客户资料',updateTripRoster:'修改团期名单',exportOrViewRoster:'导出或查看名单'};
labels['file:download']='下载原始名单文件';
Object.assign(labels,{'customer:merge':'合并客户档案','customer:undo':'撤销客户合并','document:read':'查看完整证件','team:create':'创建团队','member:join':'加入团队','roster:report-view':'查看查重报告','customer:roster-save':'名单客户入库','roster:dedup':'名单查重','roster:upload-start':'上传名单','roster:task-view':'查看上传任务','roster:confirm':'确认名单','roster:mapping':'调整字段映射','invite:create':'生成邀请','invite:revoke':'撤销邀请','member:role':'调整成员权限','member:remove':'移除成员','member:leave':'退出团队','creator:transfer':'转让团队创建者','trip:create':'创建团期','trip:update':'修改团期','member:label':'修改成员称呼','customer:roster-manual-save':'人工接受异常入库','customer:manual-source-reuse':'恢复已有入库记录','customer:manual-identity-link':'人工关联客户身份'});
const fields={before:'修改前',after:'修改后',name:'姓名',phone:'联系电话',gender:'性别',birthDate:'出生日期',nationalityRegion:'国籍/地区',notes:'备注',documents:'证件',number:'证件号码',typeCode:'证件类型',isPrimary:'主要证件',status:'状态',action:'操作',documentId:'证件记录',id:'记录编号',reportId:'查重报告',taskId:'上传任务',version:'版本',readCount:'读取条数',offset:'分页位置',beforeTime:'日志范围截止时间',strategy:'名单更新方式',sheetKeys:'工作表'};
function readable(value){if(Array.isArray(value))return value.map(readable);if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k==='targetId'?'操作对象':fields[k]||k,readable(v)]));return value;}
Page({
 data:{snapshotTime:null,teamId:'',events:[],nextOffset:null,busy:false,message:'',loaded:false},
 onLoad(o){if(validTeamId(o.teamId))this.setData({teamId:o.teamId});else this.setData({message:'请从团队管理进入操作日志'});},
 onShow(){if(this.data.teamId)return this.load(false);},
 onHide(){this.setData({events:[],loaded:false});},
 async load(append=false){if(this.data.busy)return;this.setData({busy:true,message:''});try{const r=await getApi(wx).audit(this.data.teamId,append?this.data.nextOffset:0,append?this.data.snapshotTime:undefined);const events=r.events.map(e=>({...e,label:labels[e.action]||'业务操作',time:formatTime(e.createdAt),expanded:false,content:JSON.stringify(readable(e.detail),null,2)}));this.setData({events:append?this.data.events.concat(events):events,nextOffset:r.nextOffset,snapshotTime:r.snapshotTime,loaded:true});}catch(e){this.setData({message:e.message||'日志暂时无法读取',events:[],loaded:false});}finally{this.setData({busy:false});}},
 refresh(){return this.load();},more(){if(this.data.nextOffset!==null)return this.load(true);},
 toggle(e){this.setData({events:this.data.events.map(v=>v.id===e.currentTarget.dataset.id?{...v,expanded:!v.expanded}:v)});}
});
