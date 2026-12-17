const {validateTrip}=require('./trip');
function tripSuggestion(sheets){
 const chosen=sheets.filter(s=>s.checked);if(!chosen.length)return null;
 const trips=chosen.map(s=>{const v=s.suggestions||{},name=String(v.tripName||'').trim(),raw=String(v.departureDate||'').normalize('NFKC').trim();const m=/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(raw);const departureDate=m?`${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`:'';return {name,departureDate};});
 const valid=trips.map(validateTrip);if(valid.some(v=>!v.ok)||trips.some(t=>t.name.length>160)||new Set(valid.map(v=>v.key)).size!==1)return null;
 return trips[0];
}
module.exports={tripSuggestion};
