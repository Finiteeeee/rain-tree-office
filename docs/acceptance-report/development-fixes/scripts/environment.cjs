// Adapted from frozen handoff; only temporary PGlite + in-memory objects, explicit remediation version.
// Isolated acceptance harness. Never imported by the production entry point.
const {randomBytes,randomUUID}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
const {initialCloudMigration}=require('../../../../scripts/migrate-cloud');
const {dispatchSql}=require('../../../../server/platform/cloud-sql');
const {createCloudFoundation}=require('../../../../server/services/cloud-foundation');
const {createEncryption}=require('../../../../server/platform/encryption');
const data=require('../../../acceptance-handoff/test-data.json');
async function createRemediationEnvironment(version,keys){
 if(!/^remediation-stage-\d+$/.test(version||''))throw new Error('Explicit remediation version required');
 const db=new PGlite();const objects=new Map();
 try{
  await db.exec(initialCloudMigration());
  const encryption=createEncryption(keys?.dataEncryptionKey||randomBytes(32).toString('hex'),keys?.documentIndexKey||randomBytes(32).toString('hex'));
  const actors=new Set(data.actors.map(a=>a.code));
  const api=createCloudFoundation({sql:{call:async(op,p)=>(await db.query(dispatchSql(op,{requestId:randomUUID(),...p}))).rows[0].result},encryption,
   storage:{put:async(k,v)=>objects.set(k,Buffer.from(v)),get:async k=>{if(!objects.has(k))throw new Error('Acceptance object missing');return objects.get(k);}},
   exchangeWechat:async code=>{if(!actors.has(code))throw Object.assign(new Error('Only explicit acceptance actors allowed'),{code:'ACCEPTANCE_ACTOR_REQUIRED'});return {appId:'acceptance-local-only',openid:code};}});
  const sessions={};for(const actor of data.actors)sessions[actor.actor]=await api.login(actor.code);
  const team=await api.createTeam(sessions.creator.token,{name:'验收共享团队（虚构）',creationKey:'acceptance-team-shared-v1'});
  const invitation=await api.createInvite(sessions.creator.token,team.id,{hours:24,maxUses:2});
  for(const actor of ['admin','member'])await api.joinTeam(sessions[actor].token,{inviteToken:invitation.inviteToken,displayName:data.actors.find(a=>a.actor===actor).name});
  const state=await api.getTeam(sessions.creator.token,team.id);await api.changeRole(sessions.creator.token,team.id,{userId:sessions.admin.userId,role:'admin',expectedVersion:state.version});
  const external=await api.createTeam(sessions.outsider.token,{name:'验收外部团队（虚构）',creationKey:'acceptance-team-external-v1'});
  for(const customer of data.seedCustomers)await api.createCustomer(sessions.creator.token,team.id,customer);
  for(const trip of data.trips)await api.createTrip(sessions.creator.token,team.id,trip);
  return {version,db,api,objects,encryption,sessions,teamId:team.id,externalTeamId:external.id,close:async()=>{objects.clear();await db.close();}};
 }catch(e){await db.close();throw e;}
}
module.exports={createRemediationEnvironment};
