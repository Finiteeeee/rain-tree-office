// Calendar retention planning only. This module never deletes or moves backups.
const DAY=86400000;
const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
function calendar(value){
 const time=new Date(value);if(!Number.isFinite(time.getTime()))throw Error('Invalid backup timestamp');
 const p=Object.fromEntries(formatter.formatToParts(time).map(v=>[v.type,v.value]));
 const stamp=Date.UTC(Number(p.year),Number(p.month)-1,Number(p.day));
 return {day:stamp,week:stamp-((new Date(stamp).getUTCDay()+6)%7)*DAY,month:Number(p.year)*12+Number(p.month)-1};
}
function retentionPlan(entries,now=new Date()){
 const today=calendar(now),seen=new Set(),protectedEntries=[],valid=[];
 for(const entry of entries){
  if(seen.has(entry.id))throw Error('Duplicate backup identifier');seen.add(entry.id);
  if(entry.verified!==true||!Number.isFinite(Date.parse(entry.capturedAt))||Date.parse(entry.capturedAt)>new Date(now).getTime())protectedEntries.push({id:entry.id,reason:'unverified-or-invalid-time'});
  else valid.push(entry);
 }
 valid.sort((a,b)=>Date.parse(b.capturedAt)-Date.parse(a.capturedAt)||a.id.localeCompare(b.id));
 const buckets={daily:new Set(),weekly:new Set(),monthly:new Set()},keep=[];const expired=[];
 for(const entry of valid){
  const c=calendar(entry.capturedAt),reasons=[];
  for(const [rule,key,inRange]of [['daily',c.day,c.day>=today.day-6*DAY],['weekly',c.week,c.week>=today.week-21*DAY],['monthly',c.month,c.month>=today.month-2]]){
   if(inRange&&!buckets[rule].has(key)){buckets[rule].add(key);reasons.push(rule);}
  }
  if(entry===valid[0])reasons.push('latest');
  if(reasons.length)keep.push({id:entry.id,reasons});else expired.push(entry.id);
 }
 return {timeZone:'Asia/Shanghai',policy:{dailyDays:7,weeklyWeeks:4,monthlyMonths:3},keep,expiredCandidates:expired,protected:protectedEntries,deletionEnabled:false};
}
module.exports={retentionPlan,calendar};
