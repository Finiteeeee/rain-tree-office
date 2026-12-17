const test=require('node:test'),assert=require('node:assert/strict');
const {validateTaiwanId,defaultDocumentType}=require('../server/roster/identity-rules');
const {documentType}=require('../server/roster/regions');
const {randomBytes,randomUUID}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
const {initialCloudMigration}=require('../scripts/migrate-cloud');
const {dispatchSql}=require('../server/platform/cloud-sql');
const {createCloudFoundation}=require('../server/services/cloud-foundation');
const {createEncryption}=require('../server/platform/encryption');

test('台湾身份证：规范化后检查1字母及9数字、性别位1/2和检查码，包含特殊字母编码',()=>{
 // A123456789 is the public government example, not a customer's identifier.
 for(const value of ['A123456789','A223456781','a1 234-56789','I100000003','O100000004','W100000001','Z100000002'])assert.deepEqual(validateTaiwanId(value),{ok:true});
 for(const value of ['','1234567890','A12345678','AA12345678','A823456789','A923456789','110101199001010010'])assert.equal(validateTaiwanId(value).reason,'TW_ID_FORMAT_REVIEW');
 assert.equal(validateTaiwanId('A123456788').reason,'TW_ID_CHECKSUM_REVIEW');
 const sheet=label=>({mapping:{documentNumber:0},headers:[{column:0,label}]});
 assert.equal(defaultDocumentType(sheet('身份證字號')),'national_id:TW');
 assert.equal(defaultDocumentType(sheet('证件号码')),'national_id:TW');
 assert.equal(defaultDocumentType(sheet('護照')),'passport:TW');
 assert.equal(defaultDocumentType(sheet('中国居民身份证号码')),'national_id:CN');
 assert.equal(documentType('身分證','national_id:TW','臺灣'),'national_id:TW');
 assert.equal(documentType('身份证','national_id:TW','GB'),'national_id:GB');
 assert.equal(documentType('national_id:CN','national_id:TW',''),'national_id:CN');
});

test('真实导入服务默认台湾身份证；格式与检查码异常隔离，显式地区和护照不覆盖',async t=>{
 const db=new PGlite();t.after(()=>db.close());await db.exec(initialCloudMigration());
 const encryption=createEncryption(randomBytes(32).toString('hex'),randomBytes(32).toString('hex')),objects=new Map();
 const api=createCloudFoundation({sql:{call:async(op,p)=>(await db.query(dispatchSql(op,{requestId:randomUUID(),...p}))).rows[0].result},encryption,
  storage:{put:async(k,v)=>objects.set(k,Buffer.from(v)),get:async k=>objects.get(k)},exchangeWechat:async()=>({appId:'wx0000000000000000',openid:'tw-test'})});
 const login=await api.login('synthetic');const team=await api.createTeam(login.token,{name:'台湾规则测试',creationKey:'taiwan-test-team-01'});
 const bytes=Buffer.from('姓名,身份證字號,证件类型,签发国家/地区\n合成甲,a1234-56789,,\n合成乙,A123456788,,\n合成丙,110101199001010010,,\n合成丁,PTEST,護照,台灣\n合成戊,A223456781,身分證,TW\n合成己,OTHER-ID,身份证,GB\n合成庚,OTHER-CN,national_id:CN,\n');
 let task=await api.createUpload(login.token,team.id,{creationKey:'taiwan-test-upload-01',files:[{name:'synthetic.csv',size:bytes.length}]});const fileId=task.files[0].id;
 await api.uploadChunk(login.token,team.id,task.id,fileId,{index:0,base64:bytes.toString('base64')});task=await api.parseUpload(login.token,team.id,task.id,fileId);
 assert.equal(task.defaultType,'national_id:TW');assert.equal(task.files[0].sheets[0].defaultType,'national_id:TW');
 task=await api.saveUpload(login.token,team.id,task.id,{expectedVersion:task.version,sheets:[{fileId,sheetId:'0',selected:true,mapping:task.files[0].sheets[0].mapping,fixedType:'',tripName:'合成团期',departureDate:'2027-01-01'}]},true);
 assert.equal(task.config.sheets[0].fixedType,'national_id:TW');assert.equal(task.config.readyCount,4);assert.equal(task.config.pendingCount,3);
 const cipher=objects.get(`rain-tree/roster/${team.id}/${task.id}/prepared/${task.config.preparedReference}`).toString();
 const rows=encryption.decrypt(cipher,`upload:${team.id}:${task.id}:prepared:v1`);
 assert.equal(rows[0].document.number,'A123456789');assert.equal(rows[0].document.typeCode,'national_id:TW');
 assert.equal(rows[1].reason,'TW_ID_CHECKSUM_REVIEW');assert.equal(rows[2].reason,'TW_ID_FORMAT_REVIEW');assert.equal(rows[3].document.typeCode,'passport:TW');assert.equal(rows[3].reason,'NATIONAL_ID_REQUIRED');
 assert.equal(rows[5].document.typeCode,'national_id:GB');assert.equal(rows[6].document.typeCode,'national_id:CN');
 assert.equal((await db.query('SELECT count(*) FROM rain_tree.customers')).rows[0].count,0);
});
