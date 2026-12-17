const { getApi } = require('../../platform/api');
const { validTeamId, confirm } = require('../../platform/page-utils');
const {tripSuggestion}=require('../../shared/domain/trip-suggestion');
Page({
  selectDeliverySheets(e){if(this.data.busy)return;this.setData({deliverySheets:this.data.deliverySheets.map(s=>({...s,checked:e.detail.value.includes(s.key)}))});this.applyTripSuggestion();},
  applyTripSuggestion(){if(this.data.editingId||this.tripFormDirty)return;const suggestion=tripSuggestion(this.data.deliverySheets);this.setData({name:suggestion?.name||'',departureDate:suggestion?.departureDate||'',tripSuggestionMessage:suggestion?'已从所选表格带入团名和日期，请核对后确认；相同团期会复用。':'所选工作表信息不完整或团期不同，请选择同团工作表，或填写确认后的团期。'});},
  openExport(){if(this.data.roster)wx.navigateTo({url:'/pages/export/index?teamId='+this.data.teamId+'&tripId='+this.data.roster.trip.id});},
  openCustomer(e){const id=e.currentTarget.dataset.id;if(this.data.visibleCustomers.some(c=>c.id===id))wx.navigateTo({url:'/pages/customers/index?teamId='+this.data.teamId+'&customerId='+id});},
  viewRoster(e){const id=e.currentTarget.dataset.id;if(!this.data.trips.some(t=>t.id===id))return;return this.perform(async()=>{const roster=await getApi(wx).tripRoster(this.data.teamId,id);this.setData({roster,rosterOffset:0,visibleCustomers:roster.customers});if(wx.pageScrollTo){const show=()=>wx.pageScrollTo({selector:'#final-roster',duration:0});if(wx.nextTick)wx.nextTick(show);else show();}});},
  moreRoster(){const roster=this.data.roster;if(roster&&roster.nextOffset!==null)return this.rosterPage(roster.nextOffset);},
  previousRoster(){return this.rosterPage(Math.max(0,(this.data.rosterOffset||0)-50));},
  rosterPage(offset){const roster=this.data.roster;if(roster)return this.perform(async()=>{const next=await getApi(wx).tripRoster(this.data.teamId,roster.trip.id,offset);if(next.trip.rosterVersion!==roster.trip.rosterVersion)throw Object.assign(Error('名单已变更，请重新查看后继续'),{code:'VERSION_CONFLICT'});this.setData({roster:next,rosterOffset:offset,visibleCustomers:next.customers});});},
  linkRoster(e){const strategy=e.currentTarget.dataset.strategy;if(!this.data.roster||!this.data.taskId||!['append','replace'].includes(strategy))return;return this.perform(async()=>{
    const {teamId,taskId,reportId,roster}=this.data;
    if(!await confirm(wx,strategy==='replace'?'完整更新此团期名单':'追加已入库客户',strategy==='replace'?'仅保留所选工作表的已入库客户，其余客人标记为移除并保留历史。只有所选工作表全部处理完成才可执行。':'将所选工作表的已入库客户加入团期，待处理记录不加入，团期原有客人继续保留。同一客户只计一次。'))return;
    const value=await getApi(wx).linkTrip(teamId,roster.trip.id,{taskId,reportId,strategy,expectedVersion:roster.trip.rosterVersion,...(this.data.deliverySheets.length?{sheetKeys:this.data.deliverySheets.filter(s=>s.checked).map(s=>s.key)}:{})});
    this.setData({message:`名单已保存，本批关联 ${value.linked} 位客户。`});
    try{const latest=await getApi(wx).tripRoster(teamId,roster.trip.id);this.setData({roster:latest,rosterOffset:0,visibleCustomers:latest.customers});}catch{this.setData({message:'名单已保存，但刷新失败，请重新查看名单；不要重复完整更新。'});}
  });},
  data: { tripSuggestionMessage:'',messageError:false,deliverySheets:[],deliveryLoaded:false,taskId:'',reportId:'',roster:null,rosterOffset:0,visibleCustomers:[],teamId: '', trips: [], nextOffset: null, loaded: false, busy: false, name: '', departureDate: '', editingId: '', editingVersion: 0, message: '', formMessage: '', formError: false, hasConflict: false },
  onLoad(options) { if (validTeamId(options && options.teamId)) this.setData({ teamId: options.teamId,taskId:validTeamId(options.taskId)?options.taskId:'',reportId:validTeamId(options.reportId)?options.reportId:'',roster:null,visibleCustomers:[] }); else this.setData({ message: '请从团队入口打开团期管理' }); },
  onShow() { if (this.data.teamId) return this.perform(async()=>{await this.loadTrips();if(this.data.taskId&&!this.data.deliveryLoaded){const report=await getApi(wx).checkReport(this.data.teamId,this.data.taskId,{reportId:this.data.reportId});if(report.stale)throw Object.assign(Error('字段已调整，请返回重新查重后再交付团期'),{code:'VERSION_CONFLICT'});let fallback=[];const api=getApi(wx);if(report.settings.some(s=>s.selected&&!s.suggestions)&&typeof api.upload==='function'){const upload=await api.upload(this.data.teamId,this.data.taskId);fallback=upload.files.flatMap(f=>f.sheets.map(s=>({key:f.id+':'+s.id,suggestions:s.suggestions||{}})));}this.setData({deliverySheets:report.settings.filter(s=>s.selected).map(s=>({key:s.key,label:s.fileName+' / '+s.name,checked:true,suggestions:s.suggestions||fallback.find(f=>f.key===s.key)?.suggestions||{}})),deliveryLoaded:true});this.applyTripSuggestion();if(this.data.name&&this.data.departureDate&&wx.pageScrollTo){const show=()=>wx.pageScrollTo({selector:'#trip-form',duration:0});if(wx.nextTick)wx.nextTick(show);else show();}}}); },
  async perform(action, form = false) {
    if (this.data.busy || !this.data.teamId) return;
    this.setData({ busy: true, [form ? 'formMessage' : 'message']: '',messageError:false, formError: false });
    try { await action(); }
    catch (error) {
      const conflict = form && error.code === 'VERSION_CONFLICT' && !!this.data.editingId;
      this.setData({ [form ? 'formMessage' : 'message']: conflict ? '团期资料已更新，请先重新载入最新团期，核对后再修改。' : error.message || '操作失败，请重试',messageError:true, formError: form, ...(conflict ? { hasConflict: true } : {}) });
      if(error.code==='VERSION_CONFLICT'&&!form)this.setData({roster:null,visibleCustomers:[]});
      if (['UNAUTHORIZED', 'SESSION_EXPIRED', 'TEAM_ACCESS_DENIED'].includes(error.code)) this.setData({ loaded: false, trips: [],roster:null,visibleCustomers:[] });
    } finally { this.setData({ busy: false }); }
  },
  async loadTrips(append = false) {
    const value = await getApi(wx).trips(this.data.teamId, append ? this.data.nextOffset : 0);
    this.setData({ trips: append ? this.data.trips.concat(value.trips) : value.trips, loaded: true, nextOffset: value.nextOffset });
  },
  refresh() { return this.perform(() => this.loadTrips()); },
  more() { if (this.data.nextOffset !== null) return this.perform(() => this.loadTrips(true)); },
  changeName(event) { this.tripFormDirty=true;this.setData({ name: event.detail.value,tripSuggestionMessage:'' }); },
  changeDate(event) { this.tripFormDirty=true;this.setData({ departureDate: event.detail.value,tripSuggestionMessage:'' }); },
  edit(event) {
    if (this.data.busy) return;
    const trip = this.data.trips.find(item => item.id === event.currentTarget.dataset.id);
    if (trip) { this.setData({ tripSuggestionMessage:'',name: trip.name, departureDate: trip.departureDate, editingId: trip.id, editingVersion: trip.version, formMessage: '', hasConflict: false }); wx.pageScrollTo({ selector: '#trip-form', duration: 200 }); }
  },
  cancelEdit() { this.setData({ name: '', departureDate: '', editingId: '', editingVersion: 0, formMessage: '', hasConflict: false }); },
  reloadEditing() {
    if (!this.data.editingId) return;
    return this.perform(async () => {
      if (!await confirm(wx, '重新载入团期', '将放弃当前未保存的修改，载入服务器最新资料。请核对后再修改和保存。')) return;
      const trip = await getApi(wx).trip(this.data.teamId, this.data.editingId);
      this.setData({ name: trip.name, departureDate: trip.departureDate, editingVersion: trip.version, hasConflict: false, formError: false, formMessage: '已载入最新团期。请核对内容后再修改和保存。' });
    }, true);
  },
  save() {
    if (this.data.hasConflict) return;
    return this.perform(async () => {
      const { teamId, name, departureDate, editingId, editingVersion } = this.data;
      if (!name.trim() || !departureDate) throw new Error('请填写团期名称并选择出发日期');
      const value = editingId ? await getApi(wx).updateTrip(teamId, editingId, name, departureDate, editingVersion) : await getApi(wx).createTrip(teamId, name, departureDate);
      this.tripFormDirty=false;this.setData({ tripSuggestionMessage:'',name: '', departureDate: '', editingId: '', editingVersion: 0, hasConflict: false, formMessage: value.existing ? '该名称和日期的团期已存在，已使用原团期，不会重复创建。' : '团期资料已保存。' });
      try { await this.loadTrips();if(this.data.taskId){const roster=await getApi(wx).tripRoster(teamId,value.id);this.setData({roster,rosterOffset:0,visibleCustomers:roster.customers});if(wx.pageScrollTo)wx.pageScrollTo({selector:'#final-roster',duration:0});} } catch { this.setData({ formMessage: '团期已保存，但列表或名单刷新失败。请重新查看名单，不要重复提交。' }); }
    }, true);
  }
});
