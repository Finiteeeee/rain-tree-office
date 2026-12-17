// Offline recovery artifact. No production credentials, scheduler or cloud operations.
const {randomBytes,createCipheriv,createDecipheriv,createHash}=require('node:crypto');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function seal(database,objects,key){
 if(!Buffer.isBuffer(key)||key.length!==32)throw Error('Recovery key must be 32 bytes');
 const entries=[...objects].sort(([a],[b])=>a.localeCompare(b)).map(([name,bytes])=>({name,bytes:Buffer.from(bytes).toString('base64'),sha256:sha(bytes)}));
 const payload=Buffer.from(JSON.stringify({version:1,database:Buffer.from(database).toString('base64'),databaseSha256:sha(database),objects:entries}));
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(Buffer.from('rain-tree-offline-recovery-v1'));
 const encrypted=Buffer.concat([cipher.update(payload),cipher.final()]);
 return Buffer.from(JSON.stringify({version:1,iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),data:encrypted.toString('base64')}));
}
function open(bytes,key){
 const envelope=JSON.parse(Buffer.from(bytes).toString());if(envelope.version!==1)throw Error('Unsupported recovery version');
 const cipher=createDecipheriv('aes-256-gcm',key,Buffer.from(envelope.iv,'base64'));cipher.setAAD(Buffer.from('rain-tree-offline-recovery-v1'));cipher.setAuthTag(Buffer.from(envelope.tag,'base64'));
 const value=JSON.parse(Buffer.concat([cipher.update(Buffer.from(envelope.data,'base64')),cipher.final()]).toString());
 if(value.version!==1||!Array.isArray(value.objects))throw Error('Invalid recovery manifest');
 const database=Buffer.from(value.database,'base64'),objects=new Map();if(sha(database)!==value.databaseSha256)throw Error('Database checksum mismatch');
 for(const entry of value.objects){if(typeof entry.name!=='string'||!entry.name.startsWith('rain-tree/roster/')||objects.has(entry.name))throw Error('Invalid or duplicate object key');const content=Buffer.from(entry.bytes,'base64');if(sha(content)!==entry.sha256)throw Error('Object checksum mismatch');objects.set(entry.name,content);}
 return {database,objects};
}
module.exports={seal,open};
