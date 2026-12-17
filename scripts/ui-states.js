// Isolated layout fixtures, visibly marked by preview.document. Never loaded by the product.
const members = [
  { userId: 'test-creator', label: '合成测试创建者', roleLabel: '创建者', role: 'creator', isSelf: true, canAppoint: false, canTransfer: false, canRemove: false },
  { userId: 'test-member', label: '合成测试成员', roleLabel: '普通成员', role: 'member', isSelf: false, canAppoint: true, canTransfer: true, canRemove: true }
];

module.exports = [
  { name: 'team-creator', route: 'pages/team/index', data: { teamName: '合成测试团队', loaded: true, isAdmin: true, isCreator: true, role: 'creator', roleLabel: '创建者', members, currentInvite: { expiresLabel: '2027-01-01 12:00', maxUses: 2 }, inviteMessage: '邀请已生成，可分享给微信好友。', invitations: [{ id: 'test-invite', expiresLabel: '2027-01-01 12:00', state: '可使用', usedCount: 0, maxUses: 2, canRevoke: true }] } },
  { name: 'team-member', route: 'pages/team/index', data: { teamName: '合成测试团队', loaded: true, isAdmin: false, isCreator: false, role: 'member', roleLabel: '普通成员', members: members.map(member => ({ ...member, isSelf: member.role === 'member', canAppoint: false, canTransfer: false, canRemove: false })) } },
  { name: 'join-ready', route: 'pages/join/index', data: { signedIn: true, inviteToken: 'a'.repeat(32), info: { teamName: '合成测试团队' } } },
  { name: 'join-expired', route: 'pages/join/index', data: { signedIn: true, inviteToken: 'a'.repeat(32), message: '邀请已过期、被撤销或使用次数已满，请索取新邀请。' } },
  { name: 'trip-edit', route: 'pages/trips/index', data: { loaded: true, trips: [{ id: 'test-trip', name: '合成测试团期', departureDate: '2027-02-01' }], editingId: 'test-trip', name: '合成测试团期', departureDate: '2027-02-01', editingVersion: 1 } },
  { name: 'trip-error', route: 'pages/trips/index', data: { loaded: true, editingId: 'test-trip', hasConflict: true, name: '未保存的合成修改', departureDate: '2027-02-02', formError: true, formMessage: '团期资料已更新，请先重新载入最新团期，核对后再修改。' } }
];
// Synthetic core workflow states, using both real presentation adapters.
{
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');const {pageReport}=require('../server/services/dedup');
 const filename=path.resolve(__dirname,'../miniprogram/tools/roster/pages/upload/index.js');let page;
 vm.runInNewContext(fs.readFileSync(filename,'utf8'),{Page:p=>{page=p;},require:require('node:module').createRequire(filename)});page.data=structuredClone(page.data);page.setData=v=>Object.assign(page.data,v);
 const sheet={id:'0',name:'合成客人名单',recognized:true,rowCount:2,headers:[{column:0,label:'姓名'},{column:1,label:'身份證字號'}],mapping:{name:0,documentNumber:1},suggestions:{}};
 const task={id:'synthetic-task',status:'draft',version:2,regions:[{code:'TW',label:'台湾'},{code:'CN',label:'中国'}],fields:require('../server/roster/parser').fields,files:[
  {id:'synthetic-file-a',name:'合成名单-非常长的名单文件名称用于验证手机换行.xlsx',size:10000,parsed:true,uploaded:[0],chunkCount:1,sheets:[sheet]},
  {id:'synthetic-file-b',name:'第二份合成名单.xlsx',size:10000,parsed:true,uploaded:[0],chunkCount:1,sheets:[{...sheet,rowCount:1}]}
 ]};
 page.data.teams=[{id:'synthetic-team',name:'合成测试团队'}];page.data.teamNames=['合成测试团队'];page.data.teamId='synthetic-team';page.data.signedIn=true;
 const add=name=>module.exports.push({name,route:'tools/roster/pages/upload/index',data:structuredClone(page.data)});
 add('check-ready');page.setData({files:task.files.map((f,i)=>({...f,path:'synthetic-'+i,sizeLabel:'10 KB'}))});add('check-selected');page.setData({files:[]});page.showTask(task);
 const row=(id,file,name,number,line)=>({id,fileId:file.id,sheetId:'0',rowNumber:line,fileName:file.name,sheetName:sheet.name,name,number,typeCode:'national_id:TW',typeLabel:'身份证 · 台湾',warnings:[],pending:false,numberHash:'test-private-hash',profile:{name}});
 const rows=[row('r1',task.files[0],'合成张三','A123456789',8),row('r2',task.files[1],'合成张三','A123456789',13),row('r3',task.files[0],'合成历史客人','A223456781',9)];
 const raw={id:'synthetic-report',createdAt:'2026-11-19T00:00:00Z',rows,groups:[{id:'g0',rowIds:['r1','r2'],historical:[]},{id:'g1',rowIds:['r3'],historical:[{kind:'customer',name:'合成历史客人',customerId:'synthetic-customer',label:'团队客户档案'},{kind:'upload',name:'合成历史客人',taskId:'synthetic-old-task',fileName:'以前保存的合成名单.xlsx',sheetName:'合成历史名单',rowNumber:6}],historicalCount:1}],settings:page.data.sheets,mappingIssues:[],summary:{totalRows:3,archivableRows:3,checkedRows:3,duplicateGroups:1,duplicateRows:2,historicalGroups:1,historicalCustomerGroups:1,historicalRows:1,pendingRows:0,nameCandidates:0,ignoredRows:0,ignoredSheets:0}};
 page.applyReport(pageReport(raw));add('check-duplicates');page.setData({detailGroup:pageReport(raw,{groupId:'g0'}).group});add('check-detail');page.applyReport(pageReport(raw,{kind:'history'}));add('check-history');
 const clear={...raw,id:'synthetic-clear',rows:[rows[0]],groups:[{id:'g0',rowIds:['r1'],historical:[]}],summary:{...raw.summary,totalRows:1,checkedRows:1,duplicateGroups:0,duplicateRows:0,historicalGroups:0,historicalCustomerGroups:0,historicalRows:0}};
 page.applyReport(pageReport(clear));add('check-clear');
 const missing={...raw,id:'synthetic-missing',rows:[{...rows[0],number:'',numberHash:null,warnings:['MISSING_NUMBER'],pending:true}],groups:[{id:'g0',rowIds:['r1'],historical:[]}],settings:raw.settings.map((s,i)=>i?{...s,selected:false}:{...s,mapping:{name:0}}),mappingIssues:[{key:raw.settings[0].key,fileName:task.files[0].name,sheetName:sheet.name,message:'未找到证件列'}],summary:{...clear.summary,checkedRows:0,archivableRows:0,pendingRows:1}};
 page.applyReport(pageReport(missing));add('check-mapping');
 const manual={...missing,id:'synthetic-manual',rows:[{...rows[0],number:'123456789',warnings:['TW_ID_FORMAT_REVIEW'],pending:true}],settings:raw.settings,mappingIssues:[]};page.applyReport(pageReport(manual));add('check-manual');page.setData({message:'已手动入库，原表和异常原因已记录',resultGroups:page.data.resultGroups.map(g=>({...g,saved:true}))});add('check-manual-saved');page.setData({message:''});page.applyReport(pageReport(missing));
 page.setData({settingsDirty:true,showSettings:true});add('check-adjusted');page.setData({settingsDirty:false});
 page.applyReport({...pageReport(raw),saveState:{customers:2,created:1,matched:1}});page.setData({message:'已新增1位客户，匹配已有1位客户。重复人员只保存一份档案。'});add('check-saved');
 page.setData({archiveResult:{issueCount:2,issues:[{groupId:'g0',name:'合成日期待核对',reason:'出生日期“1980.02.30”无法确认，请核对为完整年月日（如1980.06.18）',source:'合成名单.xlsx · 客人名单 · 第8行'},{groupId:'g1',name:'合成资料冲突',reason:'联系电话不一致：已有“123”，本次“456”',source:'第二份合成名单.xlsx · 客人名单 · 第13行'}]}});add('check-save-issues');
 page.setData({report:null,resultGroups:[],archiveResult:null,showSettings:false,message:'',error:'网络中断，已保存片段保留，请重新选择原文件继续。'});page.showTask({...task,files:[{...task.files[0],parsed:false,size:700000,chunkCount:2,uploaded:[0],sheets:[]}]});add('check-interrupted');
}
