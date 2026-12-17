const {getApi}=require('../../platform/api');
const {validTeamId}=require('../../platform/page-utils');
const profile=['name','typeCode','number','phone','gender','birthDate','nationalityRegion','notes','customerId','tripCount'];
const definitions={
 report:['查重报告',['name','typeCode','number','phone','gender','birthDate','nationalityRegion','notes','fileName','sheetName','rowNumber','duplicate','history','status','reason']],
 duplicates:['重复客户',['name','typeCode','number','phone','fileName','sheetName','rowNumber','duplicate','history','status','reason']],
 pending:['待处理记录',['name','typeCode','number','phone','fileName','sheetName','rowNumber','status','reason']],
 roster:['最终团期名单',['tripName','departureDate'].concat(profile)],customers:['历史客户资料',profile],history:['客户参团历史',['tripName','departureDate','status','joinedAt','removedAt']]
};
const labels={name:'姓名',typeCode:'证件类型',number:'证件号码',phone:'联系电话',gender:'性别',birthDate:'出生日期',nationalityRegion:'国籍/地区',notes:'备注',customerId:'客户档案编号',tripCount:'有效参团次数',fileName:'来源文件',sheetName:'工作表',rowNumber:'原表行号',duplicate:'本批重复',history:'历史记录',status:'处理状态',reason:'待处理原因',tripName:'团期名称',departureDate:'出发日期',joinedAt:'首次列入时间',removedAt:'移除时间'};
Page({
 data:{teamId:'',taskId:'',reportId:'',tripId:'',customerId:'',options:[],optionIndex:0,fields:[],busy:false,message:'',error:'',ready:false},
 onLoad(o){
  this.disposed=false;
  if(!validTeamId(o.teamId)){this.setData({error:'请从查重报告、团期或客户档案进入导出'});return;}
  const keys=o.taskId?['report','duplicates','pending']:o.tripId?['roster']:o.customerId?['history']:['customers'];
  if(['taskId','reportId','tripId','customerId'].some(k=>o[k]&&!validTeamId(o[k]))){this.setData({error:'导出对象无效，请返回重新打开'});return;}
  this.setData({teamId:o.teamId,taskId:o.taskId||'',reportId:o.reportId||'',tripId:o.tripId||'',customerId:o.customerId||'',options:keys.map(kind=>({kind,label:definitions[kind][0]})),ready:true});this.setFields(0);
 },
 setFields(index){const kind=this.data.options[index].kind;this.setData({optionIndex:index,fields:definitions[kind][1].map(key=>({key,label:labels[key],checked:true})),message:'',error:''});},
 changeKind(e){if(!this.data.busy)this.setFields(Number(e.detail.value));},
 changeFields(e){const set=e.detail.value;this.setData({fields:this.data.fields.map(f=>({...f,checked:set.includes(f.key)}))});},
 async generate(){
  if(this.disposed||this.data.busy||!this.data.ready)return;
  this.setData({busy:true,error:'',message:''});
  try{
   const {teamId,taskId,tripId,customerId,reportId,options,optionIndex}=this.data,fields=this.data.fields.filter(f=>f.checked).map(f=>f.key);
   if(!fields.length)throw Error('请至少选择一个导出字段');
   const kind=options[optionIndex].kind,api=getApi(wx),value=taskId?await api.exportCheck(teamId,taskId,{kind,reportId,fields}):await api.exportData(teamId,{kind,tripId,customerId,fields});
   if(this.disposed)return;
   const filename=wx.env.USER_DATA_PATH+'/rain-tree-export.xlsx';this.exportFile=filename;
   await new Promise((resolve,reject)=>wx.getFileSystemManager().writeFile({filePath:filename,data:value.base64,encoding:'base64',success:resolve,fail:()=>reject(Error('文件保存失败，请检查手机空间后重试'))}));
   if(this.disposed)return;
   await new Promise((resolve,reject)=>wx.openDocument({filePath:filename,fileType:'xlsx',showMenu:true,success:resolve,fail:()=>reject(Error('Excel 已生成，但微信未能打开；请重试或在真机上打开'))}));
   if(!this.disposed)this.setData({message:`已生成 ${value.rowCount} 行。可在文件右上角分享或保存。`});
  }catch(e){if(!this.disposed)this.setData({error:e.message||'导出失败，请稍后重试'});}finally{if(this.disposed)this.cleanup();else this.setData({busy:false});}
 },
 cleanup(){if(this.exportFile)wx.getFileSystemManager().unlink({filePath:this.exportFile,fail:()=>{}});},
 onUnload(){this.disposed=true;this.cleanup();}
});
