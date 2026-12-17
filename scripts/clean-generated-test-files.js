const fs=require('node:fs'),path=require('node:path');
function normal(p){return process.platform==='win32'?p.toLowerCase():p;}
function plainTree(directory){
 const absolute=path.resolve(directory);
 if(fs.lstatSync(absolute).isSymbolicLink()||normal(fs.realpathSync(absolute))!==normal(absolute))throw Error('Redirected directory refused');
 let bytes=0,files=0;
 for(const entry of fs.readdirSync(absolute,{withFileTypes:true})){
  const child=path.join(absolute,entry.name),s=fs.lstatSync(child);
  if(s.isSymbolicLink())throw Error('Redirected entry refused');
  if(s.isDirectory()){const sub=plainTree(child);bytes+=sub.bytes;files+=sub.files;}
  else if(s.isFile()){bytes+=s.size;files++;}else throw Error('Unexpected file type');
 }
 return {bytes,files};
}
function plan(root){
 root=path.resolve(root);if(normal(fs.realpathSync(root))!==normal(root))throw Error('Redirected workspace refused');
 const work=path.join(root,'work');if(normal(fs.realpathSync(work))!==normal(work)||fs.lstatSync(work).isSymbolicLink())throw Error('Redirected work refused');
 // Missing/invalid release manifest fails closed, protecting every deployment bundle.
 const active=path.resolve(JSON.parse(fs.readFileSync(path.join(work,'test-release/bundle.json'),'utf8')).directory);
 if(normal(path.dirname(active))!==normal(work)||!/^cloud-api-[a-f0-9-]{36}$/.test(path.basename(active)))throw Error('Invalid active release directory');
 const candidates=[],skipped=[];
 for(const name of fs.readdirSync(work)){
  if(!/^(?:cloud-api-[a-f0-9-]{36}|client-unit-[A-Za-z0-9_-]+)$/.test(name))continue;
  const absolute=path.resolve(work,name);if(normal(absolute)===normal(active))continue;
  try{candidates.push({directory:absolute,...plainTree(absolute)});}catch{skipped.push({directory:absolute,reason:'redirected-or-unrecognized'});}
 }
 return {root,work,active,candidates,skipped};
}
function clean(root,apply=false){
 const result=plan(root);let bytes=0,files=0;
 if(apply)for(const item of result.candidates){
  // Resolve and re-inspect immediately before each recursive removal.
  const active=path.resolve(JSON.parse(fs.readFileSync(path.join(result.work,'test-release/bundle.json'),'utf8')).directory);
  if(normal(path.dirname(active))!==normal(result.work)||normal(active)===normal(item.directory)||normal(path.dirname(item.directory))!==normal(result.work))throw Error('Cleanup target changed');
  const current={directory:item.directory,...plainTree(item.directory)};
  if(current.bytes!==item.bytes||current.files!==item.files)throw Error('Cleanup target changed');
  fs.rmSync(current.directory,{recursive:true});bytes+=current.bytes;files+=current.files;
 }
 return {...result,applied:apply,removedBytes:bytes,removedFiles:files};
}
if(require.main===module){try{console.log(JSON.stringify(clean(path.resolve(__dirname,'..'),process.argv[2]==='--apply'),null,2));}catch(e){console.error(e.message);process.exitCode=1;}}
module.exports={plan,clean};
