const { validateFiles, formatSize } = require('../../../../shared/domain/upload');
const {getApi}=require('../../../../platform/api');
const {confirm,formatTime,validTeamId}=require('../../../../platform/page-utils');
Page({
  exportReport(){if(!this.data.busy&&this.data.report&&!this.data.settingsDirty)wx.navigateTo({url:'/pages/export/index?teamId='+this.data.teamId+'&taskId='+this.data.task.id+'&reportId='+this.data.report.reportId});},
  deliverTrip(){if(!this.data.busy&&this.data.report&&!this.data.settingsDirty)wx.navigateTo({url:'/pages/trips/index?teamId='+this.data.teamId+'&taskId='+this.data.task.id+'&reportId='+this.data.report.reportId});},
  data: { review:null,reviewModes:['保留旧值','采用新值','手动输入','暂不确定'],files: [], selecting: false, error: '', totalSize: '',busy:false,teams:[],teamNames:[],teamId:'',teamIndex:0,task:null,sheets:[],activeSheet:null,activeIndex:0,history:[],nextOffset:null,progress:'',message:'',signedIn:false,kindNames:['请选择默认类型','身份证','护照','其他证件'],regionNames:[],report:null,resultGroups:[],resultKind:'duplicates',resultsNext:null,detailGroup:null,showSettings:false,showTypes:false,showHistory:false,settingsDirty:false,archiveResult:null },
  onLoad(options){this.disposed=false;if(validTeamId(options?.teamId))this.setData({teamId:options.teamId});},
  onUnload(){this.disposed=true;},
  onPageScroll(event){this.reviewScroll=event.scrollTop;},
  openCustomer(event){const id=event.currentTarget.dataset.id;if(!validTeamId(id)||!this.data.resultGroups.some(g=>g.savedCustomerId===id||(g.historical||[]).some(h=>h.kind==='customer'&&h.customerId===id)))return;this.customerReturn={count:this.data.resultGroups.length,reportId:this.data.report.reportId,scroll:this.reviewScroll||0};wx.navigateTo({url:'/pages/customers/index?teamId='+encodeURIComponent(this.data.teamId)+'&customerId='+encodeURIComponent(id)});},
  async onShow(){if(this.data.busy||this.data.selecting)return;await this.run(async()=>{const api=getApi(wx);if(!api.hasSession())await api.login();let r;try{r=await api.teams();}catch(e){if(!['SESSION_EXPIRED','UNAUTHORIZED'].includes(e.code))throw e;await api.login();r=await api.teams();}if(this.disposed)return;if(this.data.task&&!r.teams.some(t=>t.id===this.data.teamId))throw Object.assign(new Error('团队访问权限已失效'),{code:'TEAM_ACCESS_DENIED'});let remembered=this.data.teamId;try{remembered=remembered||wx.getStorageSync('rain-tree-active-team-v1');}catch{}const index=Math.max(0,r.teams.findIndex(t=>t.id===remembered));this.setData({signedIn:true,teams:r.teams,teamNames:r.teams.map(t=>t.name),teamIndex:index,teamId:r.teams[index]?.id||''});if(this.data.task&&this.data.report){const back=this.customerReturn;this.customerReturn=null;let result=await api.checkReport(this.data.teamId,this.data.task.id,{kind:this.data.resultKind});this.applyReport(result);if(back&&back.reportId===result.reportId){while(this.data.resultGroups.length<back.count&&this.data.resultsNext!==null){result=await api.checkReport(this.data.teamId,this.data.task.id,{kind:this.data.resultKind,offset:this.data.resultsNext,reportId:result.reportId});this.applyReport(result,true);}if(wx.pageScrollTo){const restore=()=>wx.pageScrollTo({scrollTop:back.scroll,duration:0});if(wx.nextTick)wx.nextTick(restore);else restore();}}}});const back=this.candidateReturn;this.candidateReturn=null;if(back&&this.data.task&&this.data.report&&back.reportId===this.data.report.reportId)await this.run(async()=>{const r=await getApi(wx).checkReport(this.data.teamId,this.data.task.id,{groupId:back.id,reportId:this.data.report.reportId});this.setData({detailGroup:r.group});if(wx.pageScrollTo){const restore=()=>wx.pageScrollTo({scrollTop:back.scroll,duration:0});if(wx.nextTick)wx.nextTick(restore);else restore();}});},
  chooseAndCheck(){if(this.data.busy||this.data.selecting)return;this.selectFiles();},
  async newCheck(){if(this.data.busy)return;if(this.data.settingsDirty){this.setData({busy:true});const yes=await confirm(wx,'开始新查重','当前未应用的字段调整会丢弃，已保存的查重记录仍会保留。');this.setData({busy:false});if(!yes)return;}this.creationKey=null;this.setData({review:null,task:null,report:null,resultGroups:[],detailGroup:null,files:[],sheets:[],activeSheet:null,error:'',message:'',progress:'',showSettings:false,settingsDirty:false,archiveResult:null});this.chooseAndCheck();},
  applyReport(result,append=false){
    if(this.disposed)return;
    const old=this.data.report;const settings=result.settings.map(s=>({...s,key:s.key||`${s.fileId}:${s.sheetId}`}));
    const same=old?.reportId===result.reportId;if(!same)this.setData({review:null});
    if(this.data.settingsDirty){this.setData({report:result,resultGroups:append&&same?this.data.resultGroups.concat(result.groups):result.groups,resultKind:result.kind,resultsNext:result.nextOffset,detailGroup:null,progress:'',archiveResult:same?this.data.archiveResult:null});return;}
    this.setData({report:result,resultGroups:append&&same?this.data.resultGroups.concat(result.groups):result.groups,resultKind:result.kind,resultsNext:result.nextOffset,sheets:settings,detailGroup:null,settingsDirty:false,progress:'',showSettings:result.mappingIssues.length>0,archiveResult:same?this.data.archiveResult:null});
    const issue=result.mappingIssues[0];this.activateSheet(issue?Math.max(0,settings.findIndex(s=>s.key===issue.key)):0);
  },
  async analyzeCurrent(useSettings=false){this.setData({progress:'正在查找本批重复，并核对团队历史记录…'});const result=await getApi(wx).analyzeUpload(this.data.teamId,this.data.task.id,useSettings?this.data.sheets.map(({fileId,sheetId,selected,mapping,fixedType})=>({fileId,sheetId,selected,mapping,fixedType})):undefined);this.setData({settingsDirty:false});this.applyReport(result);},
  rerunCheck(){return this.run(()=>this.analyzeCurrent(true));},
  saveCustomers(){return this.run(async()=>{if(this.data.settingsDirty){this.setData({message:'字段或工作表已调整，请先按调整重新查重，再保存客户。',showSettings:true});return;}const api=getApi(wx);const outcome=await api.archiveCheck(this.data.teamId,this.data.task.id,this.data.report.reportId);this.applyReport(await api.checkReport(this.data.teamId,this.data.task.id,{kind:outcome.pendingRows?'pending':this.data.resultKind}));this.setData({archiveResult:outcome,message:`已新增 ${outcome.created} 位客户，匹配已有 ${outcome.matched} 位，已保存过 ${outcome.already} 位。${outcome.pendingRows} 条待核实记录继续保留${outcome.conflicts?'；并发资料变化，请刷新后重试':''}。`});});},
  refreshResults(){return this.run(async()=>{this.applyReport(await getApi(wx).checkReport(this.data.teamId,this.data.task.id,{kind:this.data.resultKind}));});},
  manualSave(event){if(this.data.resultGroups.find(g=>g.id===event.currentTarget.dataset.id)?.identityUncertain)return this.openReview(event);return this.run(async()=>{if(this.data.settingsDirty){this.setData({message:'你调整过字段，请先重新查重，再手动入库。'});return;}const id=event.currentTarget.dataset.id;const outcome=await getApi(wx).archiveCheck(this.data.teamId,this.data.task.id,this.data.report.reportId,{manual:true,groupId:id});if(!['saved','already'].includes(outcome.status))throw new Error('未确认保存成功，请刷新后核对');this.setData({resultGroups:this.data.resultGroups.map(g=>g.id===id?{...g,saved:true,savedCustomerId:outcome.customerId}:g),archiveResult:this.data.archiveResult?{...this.data.archiveResult,issues:this.data.archiveResult.issues.map(g=>g.groupId===id?{...g,saved:true}:g)}:null,message:outcome.status==='already'?'这个客人已经保存过，不会重复建档':outcome.message});try{const fresh=await getApi(wx).checkReport(this.data.teamId,this.data.task.id,{kind:this.data.resultKind,reportId:this.data.report.reportId});this.setData({report:{...this.data.report,summary:fresh.summary,saveState:fresh.saveState}});}catch(e){this.setData({message:'客户已保存，统计刷新失败，请刷新结果核对。'});if(['UNAUTHORIZED','SESSION_EXPIRED','TEAM_ACCESS_DENIED'].includes(e.code))throw e;}},{preserveScroll:true});},
  openReview(event){return this.run(async()=>{
    if(this.data.settingsDirty)throw new Error('字段已调整，请先重新查重');
    const id=event.currentTarget.dataset.id;let identityTarget=event.currentTarget.dataset.identityTarget||'',identityChoice=event.currentTarget.dataset.identityChoice||'pending';let context=await getApi(wx).archiveCheck(this.data.teamId,this.data.task.id,this.data.report.reportId,{manual:true,groupId:id,reviewAction:'inspect',...(identityTarget?{identityTarget}:{})});if(!event.currentTarget.dataset.identityChoice&&context.draft?.identityTarget){identityTarget=context.draft.identityTarget;identityChoice='existing';context=await getApi(wx).archiveCheck(this.data.teamId,this.data.task.id,this.data.report.reportId,{manual:true,groupId:id,reviewAction:'inspect',identityTarget});}else if(!event.currentTarget.dataset.identityChoice&&context.draft?.identityChoice)identityChoice=context.draft.identityChoice;
    const fields=context.fields.filter(f=>f.requiresDecision).map(f=>{const choice=context.draft?.decisions?.[f.key]||{mode:f.oldValue?'old':'new',sourceIndex:0};return {...f,choice,modeIndex:['old','new','input','defer'].indexOf(choice.mode),input:choice.value||'',sourceIndex:choice.sourceIndex||0,sourceLabels:f.sources.map(v=>v.source+'：'+(v.value||'空白'))};});
    this.setData({review:{...context,fields,identityTarget,identityChoice,identityIndex:identityTarget?context.candidates.findIndex(c=>c.id===identityTarget)+2:identityChoice==='new'?1:0,identityOptions:['请确认身份处理','独立新建档案（可能重复）',...(context.candidates||[]).map(c=>c.name+' · '+(c.phone||'无电话')+' · '+(c.birthDate||'无生日')+' · '+c.id.slice(0,8))]}});if(wx.pageScrollTo)wx.pageScrollTo({selector:'#review-panel',duration:200});
  });},
  changeIdentity(event){if(this.data.busy||!this.data.review)return;const review=this.data.review,index=Number(event.detail.value),target=index>=2?review.candidates[index-2]?.id:'';if(index>=2&&!target)return;return this.openReview({currentTarget:{dataset:{id:review.groupId,identityChoice:index===0?'pending':index===1?'new':'existing',identityTarget:target||''}}});},
  changeReview(event){if(this.data.busy||!this.data.review)return;const key=event.currentTarget.dataset.key,part=event.currentTarget.dataset.part;
    this.setData({review:{...this.data.review,fields:this.data.review.fields.map(f=>{if(f.key!==key)return f;const choice={...f.choice};if(part==='mode')choice.mode=['old','new','input','defer'][Number(event.detail.value)];if(part==='source')choice.sourceIndex=Number(event.detail.value);if(part==='input')choice.value=event.detail.value;return {...f,choice,modeIndex:['old','new','input','defer'].indexOf(choice.mode),sourceIndex:choice.sourceIndex||0,input:choice.value||''};})}});
  },
  closeReview(){if(!this.data.busy)this.setData({review:null});},
  saveReview(event){return this.run(async()=>{
    if(this.data.settingsDirty)throw new Error('字段已调整，请先重新查重');
    const review=this.data.review;if(!review)return;
    const draft=event.currentTarget.dataset.draft===true||event.currentTarget.dataset.draft==='true';if(review.identityUncertain&&!draft&&review.identityChoice==='pending')throw new Error('没有可靠证件，可能重复建档。请明确选择关联已有客户或独立新建，也可以暂存。');
    const outcome=await getApi(wx).archiveCheck(this.data.teamId,this.data.task.id,this.data.report.reportId,{manual:true,groupId:review.groupId,identityChoice:review.identityChoice,...(review.identityTarget?{identityTarget:review.identityTarget}:{}),customerVersion:review.customerVersion,reviewVersion:review.reviewVersion,decisions:Object.fromEntries(review.fields.map(f=>[f.key,f.choice])),...(draft?{reviewAction:'draft'}:{})});
    if(outcome.status==='deferred'){this.setData({review:{...review,reviewVersion:outcome.version},message:outcome.message});return;}
    if(!['saved','already'].includes(outcome.status))throw new Error('未确认保存成功，请刷新核对');
    this.setData({review:null,resultGroups:this.data.resultGroups.map(g=>g.id===review.groupId?{...g,saved:true,savedCustomerId:outcome.customerId}:g),message:outcome.message||'客户已保存'});
    try{const fresh=await getApi(wx).checkReport(this.data.teamId,this.data.task.id,{kind:this.data.resultKind,reportId:this.data.report.reportId});this.setData({report:{...this.data.report,summary:fresh.summary,saveState:fresh.saveState}});}catch(e){if(['UNAUTHORIZED','SESSION_EXPIRED','TEAM_ACCESS_DENIED'].includes(e.code))throw e;this.setData({message:'客户已保存，统计刷新失败，请刷新结果核对。'});}
  },{preserveScroll:true});},
  filterResults(event){const kind=event.currentTarget.dataset.kind;if(this.data.busy||kind===this.data.resultKind)return;return this.run(async()=>this.applyReport(await getApi(wx).checkReport(this.data.teamId,this.data.task.id,{kind})));},
  moreResults(){return this.run(async()=>{if(this.data.resultsNext===null)return;this.applyReport(await getApi(wx).checkReport(this.data.teamId,this.data.task.id,{kind:this.data.resultKind,offset:this.data.resultsNext,reportId:this.data.report.reportId}),true);});},
  openGroup(event){return this.run(async()=>{const r=await getApi(wx).checkReport(this.data.teamId,this.data.task.id,{groupId:event.currentTarget.dataset.id,reportId:this.data.report.reportId});this.setData({detailGroup:r.group});if(wx.pageScrollTo)wx.pageScrollTo({selector:'#source-detail',duration:200});});},
  closeGroup(){this.setData({detailGroup:null});},
  identityHints(event){return this.run(async()=>{const group=this.data.detailGroup;if(!group||group.nameCandidate||this.data.settingsDirty)return;const append=event?.currentTarget?.dataset?.more===true||event?.currentTarget?.dataset?.more==='true';const previous=append?group.suggestions:null;if(append&&previous?.nextOffset==null)return;const r=await getApi(wx).identitySuggestions(this.data.teamId,this.data.task.id,this.data.report.reportId,group.id,previous?.nextOffset||0);if(this.disposed||this.data.detailGroup?.id!==group.id)return;const candidates=[...new Map([...(previous?.candidates||[]),...r.candidates].map(c=>[c.id,c])).values()].sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));this.setData({detailGroup:{...group,savedCustomerId:r.savedCustomerId,suggestions:{...r,candidates:candidates.slice(0,20),candidateSearchLimited:r.candidateSearchLimited||candidates.length>20,nextOffset:r.nextOffset??null}}});},{preserveScroll:true});},
  viewSuggested(event){const id=event.currentTarget.dataset.id;if(this.data.busy||!this.data.detailGroup?.suggestions?.candidates.some(c=>c.id===id))return;this.candidateReturn={reportId:this.data.report.reportId,id:this.data.detailGroup.id,scroll:this.reviewScroll||0};wx.navigateTo({url:'/pages/customers/index?teamId='+this.data.teamId+'&customerId='+id});},
  mergeSuggested(event){const group=this.data.detailGroup,id=event.currentTarget.dataset.id;if(this.data.busy||this.data.settingsDirty||!group?.savedCustomerId||group.savedCustomerId===id||!group.suggestions?.candidates.some(c=>c.id===id))return;this.candidateReturn={reportId:this.data.report.reportId,id:group.id,scroll:this.reviewScroll||0};wx.navigateTo({url:'/pages/merge/index?teamId='+this.data.teamId+'&masterId='+id+'&sourceId='+group.savedCustomerId});},
  moreGroupSources(){return this.run(async()=>{const detail=this.data.detailGroup;if(!detail||detail.moreSources===null)return;const r=await getApi(wx).checkReport(this.data.teamId,this.data.task.id,{groupId:detail.id,offset:detail.moreSources,reportId:this.data.report.reportId});this.setData({detailGroup:{...r.group,sources:detail.sources.concat(r.group.sources)}});});},
  toggleSettings(){this.setData({showSettings:!this.data.showSettings});},
  toggleTypes(){this.setData({showTypes:!this.data.showTypes});},
  toggleHistory(){return this.run(async()=>{this.setData({showHistory:!this.data.showHistory});if(this.data.showHistory)await this.loadHistory();});},
  async run(action,{preserveScroll=false}={}){if(this.data.busy)return;this.setData({busy:true,error:'',message:''});try{await action();}catch(e){if(!this.disposed){this.setData({error:e.message||'操作失败，请重试'});if(['UNAUTHORIZED','SESSION_EXPIRED','TEAM_ACCESS_DENIED'].includes(e.code))this.setData({review:null,task:null,sheets:[],activeSheet:null,history:[],teams:[],teamNames:[],teamId:'',signedIn:false,report:null,resultGroups:[],detailGroup:null,archiveResult:null,showSettings:false,settingsDirty:false});}}finally{if(!this.disposed){this.setData({busy:false});if(this.data.error||(!preserveScroll&&this.data.message)){if(wx.pageScrollTo)wx.pageScrollTo({scrollTop:0,duration:200});}else if(preserveScroll&&this.data.message&&wx.showToast)wx.showToast({title:this.data.settingsDirty?'请先重新查重':this.data.message.includes('暂存')?'审核已暂存':this.data.message.includes('统计刷新失败')?'已保存，统计待刷新':'已保存，可继续审核',icon:'none'});}}},
  async loadHistory(offset=0){const r=await getApi(wx).uploads(this.data.teamId,offset);if(!this.disposed)this.setData({history:(offset?this.data.history:[]).concat(r.tasks.map(t=>({...t,label:formatTime(t.created_at),statusLabel:t.statusLabel||(t.status==='confirmed'?'已确认，待查重':'待继续处理'),fileLabel:(t.files||[]).join('、'),tripLabel:(t.trips||[]).map(tr=>tr.name+' '+tr.date).join('、')}))),nextOffset:r.nextOffset});},
  moreHistory(){return this.run(()=>this.loadHistory(this.data.nextOffset));},
  changeTeam(event){if(this.data.busy||this.data.task)return;const index=Number(event.detail.value);const team=this.data.teams[index];if(team){this.creationKey=null;this.setData({review:null,teamIndex:index,teamId:team.id,history:[]});try{wx.setStorageSync('rain-tree-active-team-v1',team.id);}catch{}}},
  showTask(task){
    if(this.disposed)return;
    const sheets=[];
    for(const file of task.files)for(const sheet of file.sheets){const old=task.config?.sheets.find(c=>c.fileId===file.id&&c.sheetId===sheet.id);sheets.push({key:file.id+":"+sheet.id,fileId:file.id,sheetId:sheet.id,fileName:file.name,name:sheet.name,rowCount:sheet.rowCount,truncated:sheet.truncated,selected:old?old.selected:sheet.recognized,mapping:old?.mapping||sheet.mapping,fixedType:old?.fixedType||(task.status==='confirmed'?'':sheet.defaultType||task.defaultType||'national_id:TW'),tripName:old?.tripName||sheet.suggestions?.tripName||'',departureDate:old?.departureDate||sheet.suggestions?.departureDate||'',headers:sheet.headers});}
    this.setData({task,sheets,activeIndex:0,progress:'',regionNames:['请选择签发国家/地区',...(task.regions||[]).map(r=>r.label)]});this.activateSheet(0);
  },
  activateSheet(index){const sheet=this.data.sheets[index];if(!sheet){this.setData({activeSheet:null});return;}const options=['不导入此字段',...sheet.headers.map(h=>`${h.column+1} · ${h.label}`)];const mappingFields=this.data.task.fields.map(f=>({...f,options,value:sheet.mapping[f.key]==null?0:sheet.headers.findIndex(h=>h.column===sheet.mapping[f.key])+1,selection:sheet.mapping[f.key]==null?'不导入此字段':options[sheet.headers.findIndex(h=>h.column===sheet.mapping[f.key])+1]}));const parts=sheet.fixedType.split(':');const kindIndex=['','national_id','passport','other'].indexOf(parts[0]);const regionIndex=(this.data.task.regions||[]).findIndex(r=>r.code===parts[1])+1;this.setData({activeIndex:index,activeSheet:{...sheet,mappingFields,kindIndex:Math.max(0,kindIndex),regionIndex}});},
  defaultTypeChange(event){if(this.data.busy)return;const active=this.data.activeSheet;if(!active)return;const field=event.currentTarget.dataset.field;const kindIndex=field==='kind'?Number(event.detail.value):active.kindIndex;const regionIndex=field==='region'?Number(event.detail.value):active.regionIndex;const type=['','national_id','passport','other'][kindIndex];const region=this.data.task.regions?.[regionIndex-1]?.code;const sheets=this.data.sheets.slice();sheets[this.data.activeIndex]={...sheets[this.data.activeIndex],fixedType:`${type||''}:${region||''}`};this.setData({sheets,settingsDirty:true});this.activateSheet(this.data.activeIndex);},
  selectSheet(event){this.activateSheet(Number(event.currentTarget.dataset.index));},
  toggleSheet(event){if(this.data.busy)return;const index=Number(event.currentTarget.dataset.index),sheets=this.data.sheets.slice();if(!sheets[index])return;sheets[index]={...sheets[index],selected:!sheets[index].selected};this.setData({sheets,settingsDirty:true});this.activateSheet(index);},
  mappingChange(event){if(this.data.busy)return;const index=this.data.activeIndex,sheets=this.data.sheets.slice(),sheet=sheets[index];if(!sheet)return;const column=Number(event.detail.value)-1;sheets[index]={...sheet,mapping:{...sheet.mapping,[event.currentTarget.dataset.field]:column<0?-1:sheet.headers[column].column}};this.setData({sheets,settingsDirty:true});this.activateSheet(index);},
  sheetField(event){if(this.data.busy)return;const field=event.currentTarget.dataset.field;if(!['fixedType','tripName','departureDate'].includes(field))return;const sheets=this.data.sheets.slice();sheets[this.data.activeIndex]={...sheets[this.data.activeIndex],[field]:event.detail.value};this.setData({sheets,settingsDirty:true});this.activateSheet(this.data.activeIndex);},
  openTask(event){return this.run(async()=>{if(this.data.settingsDirty&&!await confirm(wx,'打开历史任务','当前未应用的字段调整会丢弃，是否继续？'))return;const api=getApi(wx),task=await api.upload(this.data.teamId,event.currentTarget.dataset.id);this.setData({review:null,files:[],totalSize:'',report:null,resultGroups:[],showSettings:false,settingsDirty:false});this.showTask(task);try{const saved=await api.checkReport(this.data.teamId,task.id,{kind:event.currentTarget.dataset.kind||'auto'});if(saved.stale){await this.analyzeCurrent(true);}else this.applyReport(saved);}catch(e){if(e.code!=='REPORT_NOT_FOUND')throw e;if(task.files.every(f=>f.parsed))await this.analyzeCurrent();else this.setData({message:'原文件尚未传完，请重新选择同一原文件继续查重。'});}});},
  refreshTask(){return this.run(async()=>{if(!await confirm(wx,'重新载入任务','未保存的字段和团期调整将被丢弃，是否载入服务器最新任务？'))return;this.showTask(await getApi(wx).upload(this.data.teamId,this.data.task.id));});},
  newTask(){return this.run(async()=>{if(this.data.task&&!await confirm(wx,'新建上传任务','当前已保存进度仍在历史任务中，未保存的调整会丢弃。是否继续？'))return;this.creationKey=null;this.setData({review:null,task:null,sheets:[],activeSheet:null,files:[],totalSize:'',progress:''});await this.loadHistory();});},
  startUpload(){return this.run(async()=>{
    if(!this.data.teamId)throw new Error('请先登录并选择团队');
    const api=getApi(wx);let task=this.data.task;
    const manager=wx.getFileSystemManager();
    if(manager.getFileInfo){const files=[];for(const f of this.data.files){const info=await new Promise((resolve,reject)=>manager.getFileInfo({filePath:f.path,digestAlgorithm:'sha1',success:resolve,fail:()=>reject(new Error('无法读取原文件，请重新选择'))}));files.push({...f,digest:info.digest?.toLowerCase()});}if(this.disposed)return;this.setData({files});}
    if(!task){const valid=validateFiles(this.data.files);if(!valid.ok)throw new Error(valid.errors.join('；'));this.creationKey=this.creationKey||`upload-${Date.now()}-${Math.random().toString(36).slice(2)}`;task=await api.createUpload(this.data.teamId,this.data.files.map(({name,size,digest})=>({name,size,digest})),this.creationKey);this.showTask(task);}
    for(const file of task.files){
      if(this.disposed)return;if(file.parsed)continue;
      const local=file.sourceDigest?this.data.files.find(f=>f.digest===file.sourceDigest&&f.size===file.size):this.data.files.find((f,i)=>f.name===file.name&&f.size===file.size&&(file.sourceIndex==null||i===file.sourceIndex));
      if(!local && file.uploaded.length<file.chunkCount)throw new Error(`请重新选择原文件“${file.name}”以继续上传，已保存片段会核对，不会重复保存。`);
      for(let index=0;index<file.chunkCount;index++){
        if(this.disposed)return;if(!local&&file.uploaded.includes(index))continue;
        this.setData({progress:`正在上传 ${file.name} · ${index+1}/${file.chunkCount} 段`});
        const base64=await new Promise((resolve,reject)=>wx.getFileSystemManager().readFile({filePath:local.path,position:index*524288,length:Math.min(524288,file.size-index*524288),encoding:'base64',success:r=>resolve(r.data),fail:()=>reject(new Error('原文件已失效，请重新选择同一文件后继续'))}));
        if(this.disposed)return;await api.uploadChunk(this.data.teamId,task.id,file.id,index,base64);
      }
      if(this.disposed)return;this.setData({progress:`正在解析 ${file.name}`});task=await api.parseUpload(this.data.teamId,task.id,file.id);this.showTask(task);
    }
    if(!this.disposed)await this.analyzeCurrent();
  });},
  saveDraft(){return this.save(false);},confirmMapping(){return this.save(true);},
  save(confirmed){return this.run(async()=>{
    if(!this.data.task)return;
    if(confirmed&&!await confirm(wx,'确认字段与团期','确认后保存所选工作表的待查重记录，不会创建客户。任务映射将锁定，请先核对证件类型与团期。'))return;
    const task=await getApi(wx).saveUpload(this.data.teamId,this.data.task.id,this.data.task.version,this.data.sheets.map(({fileId,sheetId,selected,mapping,fixedType,tripName,departureDate})=>({fileId,sheetId,selected,mapping,fixedType,tripName,departureDate})),confirmed);
    this.showTask(task);this.setData({message:confirmed?'工作表、字段和团期已确认，等待查重。客户库尚未变动。':'草稿已保存，下次可从历史任务继续。'});await this.loadHistory();
  });},
  selectFiles() {
    if (this.data.selecting||this.data.busy) return;
    this.setData({ selecting: true, error: '' });
    wx.chooseMessageFile({
      count: 20,
      type: 'file',
      extension: ['xlsx', 'xls', 'csv'],
      success: result => {
        const files = [...this.data.files];
        for (const file of result.tempFiles) {
          if (!files.some(existing => existing.path === file.path)) files.push({ name: file.name, size: file.size, path: file.path, sizeLabel: formatSize(file.size) });
        }
        const validation = validateFiles(files);
        if(files.length>20){this.setData({error:'单批最多20份文件，请分批处理。'});return;}
        // Invalid batches leave the existing selection intact; never silently drop rows/files.
        if (!validation.ok) this.setData({ error: validation.errors.join('；') });
        else {this.setData({ files, totalSize: formatSize(files.reduce((total, file) => total + file.size, 0)), error: '' });}
      },
      fail: error => {
        if (!/cancel/i.test(error.errMsg || '')) this.setData({ error: '未能选择文件，请从微信聊天中重新选择。' });
      },
      complete: () => {if(!this.disposed)this.setData({ selecting: false });}
    });
  },
  removeFile(event) {
    if(this.data.busy)return;
    const index = Number(event.currentTarget.dataset.index);
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.data.files.length) return;
    const files = this.data.files.filter((_, i) => i !== index);
    this.setData({ files, totalSize: formatSize(files.reduce((total, file) => total + file.size, 0)), error: '' });
  },
  openConnection() { wx.navigateTo({ url: '/pages/connection/index' }); }
});
