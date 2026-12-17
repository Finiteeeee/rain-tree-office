const test=require('node:test'),assert=require('node:assert/strict'),{tripSuggestion}=require('../miniprogram/shared/domain/trip-suggestion');
const s=(name,date,checked=true)=>({checked,suggestions:{tripName:name,departureDate:date}});
test('团期仅在所选表信息完整且一致时带入，不猜年份或吞掉冲突',()=>{
 assert.deepEqual(tripSuggestion([s(' 台北团 ','2027/1/2'),s('台北团','2027年1月2日'),s('其他团','2027-02-01',false)]),{name:'台北团',departureDate:'2027-01-02'});
 for(const list of [[],[s('台北团','0802')],[s('台北团','2027-02-30')],[s('台北团','2027-01-02'),s('高雄团','2027-01-02')],[s('台北团','2027-01-02'),s('台北团','')]])assert.equal(tripSuggestion(list),null);
});
