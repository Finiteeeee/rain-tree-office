const { getApi } = require('../../platform/api');
const regions = require('../../shared/domain/regions');
const {confirm}=require('../../platform/page-utils');
const editFields=[{key:'name',label:'姓名',limit:100},{key:'phone',label:'联系电话',limit:40},{key:'gender',label:'性别',limit:20},{key:'birthDate',label:'出生日期（YYYY-MM-DD）',limit:10},{key:'nationalityRegion',label:'国籍/地区',limit:80},{key:'notes',label:'客户备注',limit:2000,multiline:true}];
const documentTypes = [{ code: 'national_id', name: '身份证' }, { code: 'passport', name: '护照' }, { code: 'travel_permit', name: '通行证' }, { code: 'residence_permit', name: '居留证' }, { code: 'driving_licence', name: '驾驶证' }];
Page({
  openMerge(){if(this.data.detail&&!this.data.busy)wx.navigateTo({url:'/pages/merge/index?teamId='+this.data.teamId+'&masterId='+this.data.detail.id});},
  openMergedMaster(){if(this.data.detail?.mergedInto)return this.openDetail(this.data.detail.mergedInto);},
  toggleDocumentManagement(){if(!this.data.busy)this.setData({managingDocuments:!this.data.managingDocuments,showNewDocument:false,newDocNumber:''});},
  toggleNewDocument(){if(!this.data.busy)this.setData({showNewDocument:!this.data.showNewDocument,newDocNumber:''});},
  startEdit(){if(this.data.detail&&!this.data.busy)this.setData({editingProfile:true,profileDraftVersion:this.data.detail.version,profileDraft:Object.fromEntries(editFields.map(f=>[f.key,this.data.detail[f.key]||'']))});},
  cancelProfile(){this.setData({editingProfile:false,profileDraft:{}});},
  editField(e){const key=e.currentTarget.dataset.key;if(editFields.some(f=>f.key===key))this.setData({profileDraft:{...this.data.profileDraft,[key]:e.detail.value}});},
  async reloadDetail(){const detail=await getApi(wx).customer(this.data.teamId,this.data.detail.id);this.decorateDetail(detail);this.setData({detail});},
  saveProfile(){return this.perform(async()=>{await getApi(wx).updateCustomer(this.data.teamId,this.data.detail.id,{...this.data.profileDraft,expectedVersion:this.data.profileDraftVersion});this.setData({editingProfile:false,profileDraft:{},savedMessage:'客户资料已保存'});try{await this.reloadDetail();}catch{this.setData({detail:null,message:'资料已保存，请重新打开客户查看最新内容，不要重复提交。'});}});},
  changeNewDocument(e){const key=e.currentTarget.dataset.key;if(['newDocNumber','newDocType','newDocRegion'].includes(key))this.setData({[key]:key==='newDocNumber'?e.detail.value:Number(e.detail.value)});},
  addDocument(){return this.perform(async()=>{const {detail,teamId,newDocNumber,newDocType,newDocRegion}=this.data;if(!newDocNumber.trim())throw Error('请填写新证件号码');await getApi(wx).manageDocument(teamId,detail.id,{action:'add',typeCode:documentTypes[newDocType].code+':'+regions[newDocRegion].code,number:newDocNumber,isPrimary:true,expectedVersion:detail.version});this.setData({showNewDocument:false,newDocNumber:'',savedMessage:'新证件已保存为该类型主要证件，旧证件继续保留参与查重'});try{await this.reloadDetail();}catch{this.setData({detail:null,message:'证件已保存，请重新打开资料确认。'});}});},
  documentAction(e){const {id,action}=e.currentTarget.dataset;if(!this.data.detail?.documents.some(d=>d.id===id&&d.status==='valid'))return;return this.perform(async()=>{if(!await confirm(wx,action==='invalidate'?'作废此证件':'设为主要证件',action==='invalidate'?'作废后此证件不再参与查重，原证件记录和客户历史继续保留。':'其他有效旧证件继续保留并参与查重。'))return;await getApi(wx).manageDocument(this.data.teamId,this.data.detail.id,{action,documentId:id,expectedVersion:this.data.detail.version});try{await this.reloadDetail();}catch{this.setData({detail:null,message:'操作已保存，请重新打开客户查看最新资料。'});}});},
  decorateDetail(detail){detail.documents=detail.documents.map(d=>{const [type,region]=d.typeCode.split(':');return {...d,typeLabel:(documentTypes.find(t=>t.code===type)||{name:'其他证件'}).name,regionLabel:(regions.find(r=>r.code===region)||{name:region}).name};});},
  exportCustomers(){if(!this.data.busy)wx.navigateTo({url:'/pages/export/index?teamId='+this.data.teamId});},
  exportHistory(){if(!this.data.busy&&this.data.detail)wx.navigateTo({url:'/pages/export/index?teamId='+this.data.teamId+'&customerId='+this.data.detail.id});},
  loadHistory(){if(this.data.detail)return this.perform(async()=>{const history=await getApi(wx).customerHistory(this.data.teamId,this.data.detail.id);this.setData({participation:history,historyOffset:0,historyVisible:history.history});});},
  moreHistory(){const p=this.data.participation;if(p&&p.nextOffset!==null)return this.historyPage(p.nextOffset);},
  previousHistory(){return this.historyPage(Math.max(0,this.data.historyOffset-50));},
  historyPage(offset){if(this.data.detail)return this.perform(async()=>{const next=await getApi(wx).customerHistory(this.data.teamId,this.data.detail.id,offset);this.setData({participation:next,historyOffset:offset,historyVisible:next.history});});},
  data: { managingDocuments:false,showNewDocument:false,editingProfile:false,profileDraft:{},profileDraftVersion:0,editFields,newDocNumber:'',newDocType:0,newDocRegion:0,participation:null,historyVisible:[],historyOffset:0,query:'',searchKind:0,searchKinds:['按姓名','按证件号码'],searchActive:false,directId:'',teamId: '', busy: false, loaded: false, customers: [], nextOffset: null, message: '', formMessage: '', savedMessage: '', name: '', number: '', phone: '', notes: '', detail: null, regions, documentTypes, regionIndex: 0, documentTypeIndex: 0 },
  changeRegion(event) { const index = Number(event.detail.value); if (regions[index]) this.setData({ regionIndex: index }); },
  changeDocumentType(event) { const index = Number(event.detail.value); if (documentTypes[index]) this.setData({ documentTypeIndex: index }); },
  onLoad(options) {
    const teamId = options && options.teamId;
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(teamId || '')) { this.setData({ message: '请从团队入口打开客户资料' }); return; }
    this.setData({ teamId,directId:/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(options.customerId||'')?options.customerId:'' });
  },
  onShow() { if (this.data.teamId) return this.data.directId ? this.openDetail(this.data.directId) : this.refresh(); },
  onHide() { this.setData({ detail: null,managingDocuments:false,showNewDocument:false,editingProfile:false,profileDraft:{},newDocNumber:'',participation:null,historyVisible:[] }); },
  onUnload() { this.activeQuery='';this.setData({ query: '',directId:'',detail: null, number: '', phone: '', notes: '' }); },
  async perform(action, form = false) {
    if (this.data.busy || !this.data.teamId) return;
    this.setData({ busy: true, message: '', formMessage: '', savedMessage: '' });
    try { await action(); }
    catch (error) {
      const clear = ['UNAUTHORIZED', 'SESSION_EXPIRED', 'TEAM_ACCESS_DENIED'].includes(error.code);
      this.setData({ [form ? 'formMessage' : 'message']: error.message || '操作失败，请重试', ...(clear ? { detail: null, customers: [], loaded: false,query: '',searchActive:false,directId:'' } : {}) });
    } finally { this.setData({ busy: false }); }
  },
  async loadCustomers(append = false) {
    const result = this.data.searchActive ? await getApi(wx).searchCustomers(this.data.teamId,this.activeKind===0?'name':'document',this.activeQuery,append?this.data.nextOffset:null) : await getApi(wx).customers(this.data.teamId, append ? this.data.nextOffset : 0);
    this.setData({ customers: append ? this.data.customers.concat(result.customers) : result.customers, nextOffset: result.nextOffset, loaded: true });
  },
  refresh() { return this.perform(async () => { this.setData({ detail: null }); await this.loadCustomers(); }); },
  more() { if (this.data.nextOffset !== null) return this.perform(() => this.loadCustomers(true)); },
  searchInput(event){this.setData({query:event.detail.value});},
  searchType(event){this.setData({searchKind:Number(event.detail.value)});},
  search(){return this.perform(async()=>{this.activeQuery=this.data.query.trim();this.activeKind=this.data.searchKind;this.setData({customers:[],nextOffset:null,loaded:false,searchActive:!!this.activeQuery,detail:null,directId:''});await this.loadCustomers();});},
  clearSearch(){this.activeQuery='';this.setData({query:'',searchActive:false,directId:''});return this.refresh();},
  changeField(event) {
    const field = event.currentTarget.dataset.field;
    if (['name', 'number', 'phone', 'notes'].includes(field)) this.setData({ [field]: event.detail.value });
  },
  save() {
    return this.perform(async () => {
      const { name, number, phone, notes, teamId, documentTypeIndex, regionIndex } = this.data;
      const typeCode = `${documentTypes[documentTypeIndex].code}:${regions[regionIndex].code}`;
      if (!name.trim() || !number.trim()) throw new Error('请填写姓名及主要证件号码');
      const value = await getApi(wx).createCustomer(teamId, { name, phone, notes, documents: [{ typeCode, number, isPrimary: true }] });
      // Clear sensitive input immediately after the durable write, even if list refresh fails.
      this.setData({ name: '', number: '', phone: '', notes: '', detail: null, savedMessage: `已保存客户：${value.name}` });
      try { await this.loadCustomers(); }
      catch { this.setData({ formMessage: '客户已保存，但列表刷新失败。请刷新列表，不要重复提交。' }); }
    }, true);
  },
  viewCustomer(event) {const id=event.currentTarget.dataset.id;if(!this.data.customers.some(c=>c.id===id))return;return this.openDetail(id);},
  openDetail(id) {
    return this.perform(async () => {
      this.setData({ detail: null,managingDocuments:false,showNewDocument:false,editingProfile:false,profileDraft:{},newDocNumber:'',participation:null,historyVisible:[] }); const detail = await getApi(wx).customer(this.data.teamId, id);
      detail.documents = detail.documents.map(document => {
        const [type, region] = document.typeCode.split(':');
        return { ...document, typeLabel: (documentTypes.find(item => item.code === type) || { name: '其他证件' }).name, regionLabel: (regions.find(item => item.code === region) || { name: region }).name };
      });
      this.setData({ detail });if(wx.pageScrollTo){const show=()=>wx.pageScrollTo({selector:'#customer-detail',duration:0});if(wx.nextTick)wx.nextTick(show);else show();}
    });
  },
  hideDetail() { this.setData({ detail: null,managingDocuments:false,showNewDocument:false,editingProfile:false,profileDraft:{},newDocNumber:'',participation:null,historyVisible:[] }); }
});
