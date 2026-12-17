// Explicit offline copy of encrypted test artifacts. Never copies the unlock password.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {verify}=require('./test-cloud-recovery');
const UUID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const limits={'data.enc':64*1024*1024,'keys.enc':4096,'summary.json':65536};
const sha=b=>createHash('sha256').update(b).digest('hex');
function folder(directory){const absolute=path.resolve(directory),real=fs.realpathSync(absolute),normal=s=>process.platform==='win32'?s.toLowerCase():s;if(fs.lstatSync(absolute).isSymbolicLink()||normal(real)!==normal(absolute))throw Error('Redirected backup directory refused');return absolute;}
function read(directory){return Object.fromEntries(Object.keys(limits).map(name=>{const file=path.join(directory,name),s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.size>limits[name])throw Error('Invalid backup artifact');return [name,fs.readFileSync(file)];}));}
async function copyVerifiedBackup(source,destinationRoot,password){
 source=folder(source);destinationRoot=folder(destinationRoot);const id=path.basename(source);if(!UUID.test(id))throw Error('Backup UUID required');
 const dest=path.join(destinationRoot,id),normal=p=>process.platform==='win32'?p.toLowerCase():p;
 const canonicalDest=fs.existsSync(dest)?folder(dest):path.resolve(dest);
 if(normal(canonicalDest)===normal(fs.realpathSync(source)))throw Error('Copy requires a separate destination');
 if(fs.existsSync(dest)){const a=fs.statSync(source,{bigint:true}),b=fs.statSync(dest,{bigint:true});if(a.ino!==0n&&a.dev===b.dev&&a.ino===b.ino)throw Error('Copy destination is an alias of source');}
 const files=read(source),before=await verify({data:files['data.enc'],keys:files['keys.enc']},password),summary=JSON.parse(files['summary.json']);
 if(summary.schema!==before.schema||summary.capturedAt!==before.capturedAt||!['tables','rows','objects'].every(k=>summary[k]===before[k]))throw Error('Backup summary mismatch');
 if(!fs.existsSync(dest))fs.mkdirSync(dest);folder(dest);
 for(const [name,bytes]of Object.entries(files)){
  const file=path.join(dest,name);
  if(fs.existsSync(file)){const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.size!==bytes.length||!fs.readFileSync(file).equals(bytes))throw Error('Existing destination differs; refuse overwrite');}
  else fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600});
 }
 const copied=read(dest);for(const name of Object.keys(files))if(!copied[name].equals(files[name]))throw Error('Copied artifact differs');
 const after=await verify({data:copied['data.enc'],keys:copied['keys.enc']},password);
 return {backupId:id,destination:dest,verified:true,verification:after,files:Object.entries(copied).map(([name,b])=>({name,bytes:b.length,sha256:sha(b)})),unlockPasswordCopied:false,cloudAccess:false};
}
async function main(id){
 if(!UUID.test(id||''))throw Error('Pass an existing test backup UUID');
 // F: was explicitly supplied by the user. Every new level stays below it.
 let dest=folder('F:/');for(const part of ['RainTree-Backups','test']){const child=path.join(dest,part);if(!fs.existsSync(child))fs.mkdirSync(child);dest=folder(child);}
 return copyVerifiedBackup(path.resolve(__dirname,'../work/test-backups',id),dest,process.env.RAIN_TREE_BACKUP_PASSWORD);
}
if(require.main===module)main(process.argv[2]).then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(JSON.stringify({copied:false,code:e.code||'BACKUP_COPY_FAILED'}));process.exitCode=1;});
module.exports={copyVerifiedBackup};
