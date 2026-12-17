// Small-dataset logical recovery primitives. No scheduler, credentials or cloud writes.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {initialCloudMigration}=require('./migrate-cloud'),{scopedSql}=require('../server/platform/test-isolation');
const digest=s=>createHash('sha256').update(s).digest('hex');
function migrations(){return fs.readdirSync(path.resolve(__dirname,'../database/migrations')).filter(f=>/^\d{3}_.*\.sql$/.test(f)).sort().map(filename=>({filename,sql:fs.readFileSync(path.resolve(__dirname,'../database/migrations',filename),'utf8').replace(/\r\n/g,'\n')}));}
function tables(){return migrations().flatMap(m=>[...m.sql.matchAll(/CREATE TABLE rain_tree\.([a-z_]+)\s*\(/g)].map(x=>x[1])).concat('schema_migrations');}
function captureSql(schema='rain_tree_test'){
 if(!['rain_tree','rain_tree_test'].includes(schema))throw Error('Invalid source schema');
 const pairs=tables().map(t=>`'${t}',(SELECT COALESCE(jsonb_agg(to_jsonb(r)ORDER BY to_jsonb(r)::text),'[]')FROM(SELECT * FROM ${schema}.${t} LIMIT 10001)r)`);
 return `SELECT jsonb_build_object('kind','rain-tree-logical-v1','schema','${schema}','capturedAt',transaction_timestamp(),'catalog',(SELECT jsonb_agg(tablename ORDER BY tablename)FROM pg_catalog.pg_tables WHERE schemaname='${schema}'),'tables',jsonb_build_object(${pairs.join(',')}))AS snapshot`;
}
function validate(snapshot){
 if(!snapshot||snapshot.kind!=='rain-tree-logical-v1'||!['rain_tree','rain_tree_test'].includes(snapshot.schema)||Buffer.byteLength(JSON.stringify(snapshot))>16*1024*1024)throw Error('Unsupported or oversized logical snapshot');
 const expected=tables().sort();if(JSON.stringify([...snapshot.catalog||[]].sort())!==JSON.stringify(expected)||JSON.stringify(Object.keys(snapshot.tables||{}).sort())!==JSON.stringify(expected))throw Error('Database table set changed; refuse incomplete backup');
 for(const t of expected)if(!Array.isArray(snapshot.tables[t])||snapshot.tables[t].length>10000)throw Error('Logical backup row limit exceeded');
 const actual=snapshot.tables.schema_migrations.map(m=>({filename:m.filename,digest:m.digest})).sort((a,b)=>a.filename.localeCompare(b.filename)),wanted=migrations().map(m=>({filename:m.filename,digest:digest(m.sql)}));if(JSON.stringify(actual)!==JSON.stringify(wanted))throw Error('Migration digest mismatch');
}
function restoreSql(snapshot){
 validate(snapshot);const statements=tables().map(t=>{
 const hex=Buffer.from(JSON.stringify(snapshot.tables[t])).toString('hex'),data=`convert_from(decode('${hex}','hex'),'UTF8')::jsonb`;
 const check=`DO $rows$ BEGIN IF EXISTS(SELECT 1 FROM jsonb_array_elements(${data})r CROSS JOIN LATERAL jsonb_object_keys(r)k WHERE NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='rain_tree_test' AND table_name='${t}' AND column_name=k))THEN RAISE EXCEPTION 'unsupported backup column';END IF;END $rows$;`;
 // Bootstrap already created migration rows; check their fields just like business rows.
 if(t==='schema_migrations')return check+`UPDATE rain_tree_test.schema_migrations m SET applied_at=r.applied_at FROM jsonb_populate_recordset(NULL::rain_tree_test.schema_migrations,${data})r WHERE m.filename=r.filename AND m.digest=r.digest;`;
 return check+`INSERT INTO rain_tree_test.${t} SELECT * FROM jsonb_populate_recordset(NULL::rain_tree_test.${t},${data});`;
 });
 return 'BEGIN;'+scopedSql(initialCloudMigration(),'rain_tree_test')+';'+statements.join('\n')+'COMMIT;';
}
function objectReferences(snapshot,encryption){
 validate(snapshot);const refs=new Set(),uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
 function add(team,id,part){if(!uuid.test(team)||!uuid.test(id)||! /^(?:chunks\/\d+\/[a-f0-9]{64}|parsed\/[a-f0-9-]{36}|reports\/[a-f0-9-]{36}|prepared\/[a-f0-9-]{36})$/.test(part))throw Error('Invalid backup object reference');refs.add(`rain-tree/roster/${team}/${id}/${part}`);}
 for(const f of snapshot.tables.upload_files){for(const [index,hash]of Object.entries(f.manifest)){if(!/^\d+$/.test(index)||Number(index)>=f.chunk_count)throw Error('Invalid chunk manifest');add(f.team_id,f.id,`chunks/${index}/${hash}`);}if(f.parsed_enc){const ref=encryption.decrypt(f.parsed_enc,`upload:${f.team_id}:${f.task_id}:${f.id}:reference`);if(!uuid.test(ref))throw Error('Invalid parsed reference');add(f.team_id,f.id,`parsed/${ref}`);}}
 for(const r of snapshot.tables.dedup_reports){const ref=encryption.decrypt(r.reference_enc,`dedup:${r.team_id}:${r.id}:reference`);if(!uuid.test(ref))throw Error('Invalid report reference');add(r.team_id,r.task_id,`reports/${ref}`);}
 for(const t of snapshot.tables.upload_tasks)if(t.config_enc){const config=encryption.decrypt(t.config_enc,`upload:${t.team_id}:${t.id}:config:v1`);if(config.preparedReference){if(!uuid.test(config.preparedReference))throw Error('Invalid prepared reference');add(t.team_id,t.id,`prepared/${config.preparedReference}`);}}
 return [...refs].sort();
}
async function encryptedBackup(snapshot,encryption,readObject,key){
 const objects=new Map();let size=Buffer.byteLength(JSON.stringify(snapshot));
 for(const name of objectReferences(snapshot,encryption)){
  const bytes=await readObject(name);
  if(!Buffer.isBuffer(bytes))throw Error('Missing or invalid backup object');
  size+=bytes.length;if(size>32*1024*1024)throw Error('Logical backup size limit exceeded');
  const chunk=name.match(/\/chunks\/\d+\/([a-f0-9]{64})$/);
  // Chunk names hash the uploaded plaintext; stored bytes are encrypted envelopes.
  const parts=name.split('/');
  if(chunk){const file=snapshot.tables.upload_files.find(f=>f.team_id===parts[2]&&f.id===parts[3]),plain=encryption.decrypt(bytes.toString(),`upload:${file.team_id}:${file.task_id}:${file.id}:chunk:${parts[5]}`);if(digest(Buffer.from(plain,'base64'))!==chunk[1])throw Error('Backup chunk checksum mismatch');}
  else if(parts[4]==='parsed'){const file=snapshot.tables.upload_files.find(f=>f.team_id===parts[2]&&f.id===parts[3]);encryption.decrypt(bytes.toString(),`upload:${file.team_id}:${file.task_id}:${file.id}:parsed`);}
  else if(parts[4]==='reports'){const report=snapshot.tables.dedup_reports.find(r=>r.team_id===parts[2]&&r.task_id===parts[3]&&encryption.decrypt(r.reference_enc,`dedup:${r.team_id}:${r.id}:reference`)===parts[5]);encryption.decrypt(bytes.toString(),`dedup:${report.team_id}:${report.id}:report`);}
  else encryption.decrypt(bytes.toString(),`upload:${parts[2]}:${parts[3]}:prepared:v1`);
  objects.set(name,bytes);
 }
 return require('../server/platform/recovery-bundle').seal(Buffer.from(JSON.stringify(snapshot)),objects,key);
}
module.exports={captureSql,restoreSql,validate,objectReferences,tables,encryptedBackup};
