const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
test('环境授权凭据请求必须携带环境且拒绝返回其他环境或永久凭据',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rain-tree-credential-test-')),file=path.join(dir,'fake-cli.cjs'),previous=process.env.CLOUDBASE_CLI_PATH;
 try{process.env.CLOUDBASE_CLI_PATH=file;
 const write=(envId,isTemporary)=>fs.writeFileSync(file,`if(process.argv.slice(2).join(' ')!=='secrets get -e test-env --json')process.exit(2);console.log(JSON.stringify({data:{secretId:'synthetic',secretKey:'synthetic',token:'synthetic',envId:${JSON.stringify(envId)},isTemporary:${isTemporary}}}));`);
 const {cliCredentials}=require('../scripts/cloud-credentials');write('test-env',true);assert.equal(cliCredentials('test-env').token,'synthetic');write('another-env',true);assert.throws(()=>cliCredentials('test-env'),/不匹配/);write('test-env',false);assert.throws(()=>cliCredentials('test-env'),/临时凭据/);assert.throws(()=>cliCredentials('../invalid'),/无效/);
 }finally{if(previous===undefined)delete process.env.CLOUDBASE_CLI_PATH;else process.env.CLOUDBASE_CLI_PATH=previous;fs.unlinkSync(file);fs.rmdirSync(dir);}
});
