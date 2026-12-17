const test=require('node:test'),assert=require('node:assert/strict');
const {retentionPlan}=require('../scripts/backup-retention');
test('上海自然日7份、周一开始4周、3个自然月按桶保留最新，重合不重复',()=>{
 const entries=[];for(let d=1;d<=25;d++)entries.push({id:'nov-'+d,capturedAt:`2026-11-${String(d).padStart(2,'0')}T12:00:00+08:00`,verified:true});
 entries.push({id:'oct',capturedAt:'2026-10-31T12:00:00+08:00',verified:true},{id:'sep',capturedAt:'2026-09-30T12:00:00+08:00',verified:true},{id:'aug',capturedAt:'2026-08-31T12:00:00+08:00',verified:true});
 const p=retentionPlan(entries,'2026-11-25T23:00:00+08:00'),ids=p.keep.map(e=>e.id);
 for(let d=19;d<=25;d++)assert.ok(ids.includes('nov-'+d));
 assert.ok(ids.includes('nov-15'));assert.ok(ids.includes('nov-8'));assert.ok(ids.includes('oct'));assert.ok(ids.includes('sep'));assert.ok(p.expiredCandidates.includes('aug'));
 assert.equal(p.keep.filter(e=>e.reasons.includes('daily')).length,7);assert.equal(p.keep.filter(e=>e.reasons.includes('weekly')).length,4);assert.equal(p.keep.filter(e=>e.reasons.includes('monthly')).length,3);assert.equal(p.deletionEnabled,false);
});
test('跨年、闰日、上海午夜边界，未来或未验证包保护，缺少新备份仍保留最近一份',()=>{
 const p=retentionPlan([{id:'utc',capturedAt:'2026-12-31T16:01:00Z',verified:true},{id:'earlier',capturedAt:'2026-12-31T15:59:00Z',verified:true},{id:'future',capturedAt:'2027-01-02T00:00:00Z',verified:true},{id:'bad',capturedAt:'invalid',verified:true},{id:'unchecked',capturedAt:'2026-12-01T00:00:00Z',verified:false}],'2027-01-01T01:00:00+08:00');
 assert.ok(p.keep.some(e=>e.id==='utc'));assert.equal(p.protected.length,3);
 assert.ok(retentionPlan([{id:'old',capturedAt:'2020-01-01T00:00:00Z',verified:true}],'2026-11-25').keep[0].reasons.includes('latest'));
 assert.ok(retentionPlan([{id:'leap',capturedAt:'2024-02-29T20:00:00+08:00',verified:true}],'2024-03-01T02:00:00+08:00').keep.length);
 assert.throws(()=>retentionPlan([{id:'same'},{id:'same'}]),/Duplicate/);
});
