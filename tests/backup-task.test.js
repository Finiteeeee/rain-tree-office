const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{execFileSync}=require('node:child_process'),{XMLParser}=require('fast-xml-parser');
const root=path.resolve(__dirname,'..'),shell=path.join(process.env.SystemRoot||'C:/Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
test('Windows原生任务定义往返解析通过，默认禁用、当前用户低权限、无注册或密钥参数', {skip:process.platform!=='win32'},t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rain-tree-task-')),cli=path.join(dir,'synthetic-cli.js');fs.writeFileSync(cli,'// synthetic CLI, never executed');
 t.after(()=>{for(const file of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,file));fs.rmdirSync(dir);});
 const script=path.join(root,'scripts/prepare-test-backup-task.ps1');
 const result=JSON.parse(execFileSync(shell,['-NoProfile','-NonInteractive','-File',script,'-NodePath',process.execPath,'-CliPath',cli,'-OutputDirectory',dir],{encoding:'utf8',windowsHide:true,timeout:20000}));
 const xml=fs.readFileSync(result.xml).toString('utf16le').replace(/^\uFEFF/,''),task=new XMLParser({ignoreAttributes:false}).parse(xml).Task;
 assert.equal(result.registered,false);assert.equal(result.enabled,false);assert.equal(result.windowsDefinitionRoundTrip,true);
 assert.equal(task.Settings.Enabled,false);assert.equal(task.Settings.MultipleInstancesPolicy,'IgnoreNew');assert.equal(task.Settings.StartWhenAvailable,true);assert.equal(task.Settings.WakeToRun,false);
 assert.equal(task.Principals.Principal.LogonType,'InteractiveToken');assert.equal(task.Principals.Principal.RunLevel,'LeastPrivilege');assert.equal(task.Triggers.CalendarTrigger.ScheduleByDay.DaysInterval,1);assert.match(task.Triggers.CalendarTrigger.StartBoundary,/T03:00:00\+08:00$/);
 assert.match(task.Actions.Exec.Arguments,/-WindowStyle Hidden/);assert.ok(task.Actions.Exec.Arguments.includes('run-test-backup.ps1'));assert.ok(!/DATA_ENCRYPTION_KEY|WX_APP_SECRET|BACKUP_PASSWORD/.test(xml));
 const source=fs.readFileSync(script,'utf8');assert.ok(!/RegisterTask|Register-ScheduledTask|Enable-ScheduledTask/.test(source));
 const manager=path.join(root,'scripts/manage-test-backup-task.ps1'),validate=()=>execFileSync(shell,['-NoProfile','-NonInteractive','-File',manager,'-Mode','InstallDisabled','-NodePath',process.execPath,'-CliPath',cli,'-XmlFile',result.xml,'-ValidateOnly'],{encoding:'utf8',windowsHide:true,timeout:10000,stdio:['ignore','pipe','pipe']});
 assert.equal(JSON.parse(validate()).changed,false);
 for(const [from,to,reason]of [['<Enabled>false</Enabled>','<Enabled>true</Enabled>',/disabled definition/],['<RunLevel>LeastPrivilege</RunLevel>','<RunLevel>HighestAvailable</RunLevel>',/Unexpected task privileges/],['run-test-backup.ps1','unexpected-command.ps1',/Task action does not match/]]){
  assert.ok(xml.includes(from));fs.writeFileSync(result.xml,'\uFEFF'+xml.replace(from,to),'utf16le');assert.throws(validate,reason);
 }
 fs.writeFileSync(result.xml,'\uFEFF'+xml,'utf16le');assert.equal(JSON.parse(validate()).validated,true);
 for(const extra of ['<Repetition><Interval>PT1M</Interval><Duration>P1D</Duration><StopAtDurationEnd>false</StopAtDurationEnd></Repetition>','<Repetition><Interval>PT1M</Interval><Duration>P1D</Duration><StopAtDurationEnd>true</StopAtDurationEnd></Repetition>']){
  fs.writeFileSync(result.xml,'\uFEFF'+xml.replace(/<CalendarTrigger([^>]*)>/,'$&'+extra),'utf16le');assert.throws(validate,/Unexpected repeated task trigger/);
 }
 fs.writeFileSync(result.xml,'\uFEFF'+xml.replace(/(<StartBoundary>[^<]+<\/StartBoundary>)/,'$1<EndBoundary>2028-01-01T03:00:00+08:00</EndBoundary>'),'utf16le');assert.throws(validate,/Unexpected optional trigger settings/);
 fs.writeFileSync(result.xml,'\uFEFF'+xml,'utf16le');assert.equal(JSON.parse(validate()).validated,true);
 const dry=JSON.parse(execFileSync(shell,['-NoProfile','-NonInteractive','-File',path.join(root,'scripts/run-test-backup.ps1'),'-NodePath',process.execPath,'-CliPath',cli,'-ValidateOnly'],{encoding:'utf8',windowsHide:true,timeout:10000}));assert.equal(dry.executed,false);assert.equal(dry.cloudAccess,false);
});
test('Windows隐藏运行包装保留失败退出码并写日志，不把原生stderr当成功', {skip:process.platform!=='win32'},t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rain-tree-wrapper-')),scripts=path.join(dir,'scripts'),work=path.join(dir,'work');fs.mkdirSync(scripts);
 const wrapper=path.join(scripts,'run-test-backup.ps1'),job=path.join(scripts,'test-backup-job.js'),cli=path.join(dir,'fake-cli.js'),log=path.join(work,'last-test-backup-task.log');
 fs.copyFileSync(path.join(root,'scripts/run-test-backup.ps1'),wrapper);fs.writeFileSync(cli,'// never executed');fs.writeFileSync(job,"process.stderr.write('{\"status\":\"failed\",\"code\":\"SYNTHETIC_FAILURE\"}');process.exit(7);");
 t.after(()=>{for(const file of [wrapper,job,cli,log])if(fs.existsSync(file))fs.unlinkSync(file);if(fs.existsSync(work))fs.rmdirSync(work);fs.rmdirSync(scripts);fs.rmdirSync(dir);});
 const result=require('node:child_process').spawnSync(shell,['-NoProfile','-NonInteractive','-File',wrapper,'-NodePath',process.execPath,'-CliPath',cli],{encoding:'utf8',windowsHide:true,timeout:15000});assert.equal(result.status,7,result.stderr);assert.ok(fs.readFileSync(log,'utf8').includes('SYNTHETIC_FAILURE'));
});
