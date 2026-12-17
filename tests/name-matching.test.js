const test=require('node:test'),assert=require('node:assert/strict');const {tokens,similarity,nameSearch}=require('../server/services/name-matching');
test('简繁、拼音、首字母及相似姓名只给出候选，保留不同人的边界',()=>{
 assert.match(similarity(tokens('張偉'),tokens('张伟')).reason,/简繁/);assert.match(similarity(tokens('ZHANG WEI'),tokens('张伟')).reason,/拼音/);assert.match(similarity(tokens('ZW'),tokens('张伟')).reason,/首字母/);
 assert.ok(similarity(tokens('张小明'),tokens('张晓明')));assert.equal(similarity(tokens('李明'),tokens('王明')),null);assert.equal(similarity(tokens(''),tokens('')),null);
 assert.ok(nameSearch('zhangwei','張偉'));assert.ok(nameSearch('ZW','张伟'));assert.ok(nameSearch('张','張偉'));assert.equal(nameSearch('Z','张伟'),false);
});

test('候选检索跨页选取最多20人，解释线索且不会写入或按姓名合并',async()=>{
 const {identityCandidates}=require('../server/services/identity-candidates');let calls=0;
 const rows=Array.from({length:55},(_,i)=>({id:String(i).padStart(3,'0'),profile_enc:{name:i===54?'張偉':'张伟',phone:'',birthDate:''}}));
 const call=async(op,token,p)=>{assert.equal(op,'listCustomers');assert.equal(p.teamId,'test-team');calls++;return {records:rows.slice(p.offset,p.offset+51)};};
 const r=await identityCandidates(call,{decrypt:value=>value},'token','test-team',{name:'張偉',profile:{}});
 assert.equal(calls,2);assert.equal(r.candidates.length,20);assert.equal(r.candidateSearchLimited,true);assert.equal(r.candidates[0].id,'054');assert.match(r.candidates[0].reason,/姓名相同/);assert.ok(r.candidates.every(c=>c.reason&&c.score));
});
