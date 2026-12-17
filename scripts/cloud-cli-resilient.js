// Runs a local official CLI copy with bounded device-poll NETWORK_ERROR retries.
// Does not alter consent, token validation, credential storage, or TLS validation.
const fs=require('node:fs'),Module=require('node:module'),path=require('node:path');
function resilientSource(source){
 const marker="catch (e) {\n                // 已是带码错误 → 原样抛出（不二次包装，避免丢失原始 code / source）";
 source=source.replace(/\r\n/g,'\n');
 if(source.split(marker).length!==2||!source.includes('const deadline = Date.now() + expires_in * 1000;'))throw Error('Unsupported CLI source; refuse patch');
 return source.replace(marker,"catch (e) {\n                if (e && e.code === 'NETWORK_ERROR' && Date.now() < deadline) { pollInterval = Math.max(pollInterval, 5); continue; }\n                // 已是带码错误 → 原样抛出（不二次包装，避免丢失原始 code / source）");
}
if(require.main===module){
 const original=process.env.CLOUDBASE_CLI_SOURCE;if(!original||!path.isAbsolute(original))throw Error('Set official CLI source path');
 const source=resilientSource(fs.readFileSync(original,'utf8'));
 process.argv[1]=original;
 const loaded=new Module(original,module);loaded.filename=original;loaded.paths=Module._nodeModulePaths(path.dirname(original));loaded._compile(source,original);
}
module.exports={resilientSource};
