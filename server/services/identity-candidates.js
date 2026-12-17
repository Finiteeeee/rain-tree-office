const normalized=value=>String(value||'').normalize('NFKC').replace(/[\s-]/g,'').toUpperCase();
const {tokens,similarity}=require('./name-matching');
async function identityCandidates(call,encryption,token,teamId,row,{offset=0,pages=100,excludeIds=[]}={}){
 if(!normalized(row.name)&&!normalized(row.profile?.phone))return {candidates:[],candidateSearchLimited:false};
 const candidates=[],query=tokens(row.name),exclude=new Set(excludeIds),end=Math.min(5000,offset+pages*50);let limited=false,hasMore=false,nextOffset=null;
 for(;offset<end;offset+=50){
  const {records}=await call('listCustomers',token,{teamId,offset});
  for(const record of records.slice(0,50)){
   if(exclude.has(record.id))continue;
   const profile=encryption.decrypt(record.profile_enc,`customer:${teamId}:${record.id}`);
   const nameMatch=similarity(query,tokens(profile.name));
   const samePhone=normalized(row.profile?.phone)&&normalized(row.profile.phone)===normalized(profile.phone);
   if(nameMatch||samePhone){candidates.push({id:record.id,name:profile.name||'未填写姓名',phone:profile.phone||'',birthDate:profile.birthDate||'',createdAt:record.created_at,score:samePhone?110:nameMatch.score,reason:samePhone?'联系电话相同，仍需核实身份':nameMatch.reason});candidates.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));if(candidates.length>20){candidates.pop();limited=true;}}
  }
  hasMore=records.length>50;if(!hasMore)break;
  if(offset+50>=end&&offset+50<5000)nextOffset=offset+50;
 }
 return {candidates,candidateSearchLimited:limited||hasMore,nextOffset,searchLimitReached:hasMore&&offset+50>=5000};
}
module.exports={identityCandidates};
