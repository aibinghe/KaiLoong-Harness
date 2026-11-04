import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { build } from 'esbuild'

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
if (process.platform === 'win32') throw new Error('This isolated native PTY runner requires POSIX; Windows requires its own real host evidence')
const root = await mkdtemp(join(tmpdir(), 'fluxagent-native-pty-'))
let completed = false
try {
  await mkdir(join(root, 'profile'))
  await build({ entryPoints: [join(repository, 'apps/desktop/terminal/terminalSystem.ts')], bundle: true, platform: 'node',
    format: 'cjs', outfile: join(root, 'terminal.cjs'), external: ['node-pty'], logLevel: 'silent' })
  const fixture = join(root, 'tree.cjs')
  await writeFile(fixture, `const fs=require('node:fs');const {spawn}=require('node:child_process');
const level=Number(process.argv[2]||0);const root=process.argv[3];
process.on('SIGTERM',()=>{});process.on('SIGHUP',()=>{});
fs.appendFileSync(root+'/pids',process.pid+'\\n');
if(level<2)spawn(process.execPath,[__filename,String(level+1),root],{stdio:'inherit'});
console.log('ready-'+level);fs.writeFileSync(root+'/ready-'+level,'ready');setInterval(()=>{},1000);`)
  const config = { root, fixture, node: process.execPath, pty: require.resolve('node-pty') }
  await writeFile(join(root, 'main.cjs'), `
const {app}=require('electron');const assert=require('node:assert/strict');const fs=require('node:fs');
const {join}=require('node:path');const {setTimeout:delay}=require('node:timers/promises');
const {DesktopTerminalSystem}=require('./terminal.cjs');const config=${JSON.stringify(config)};
const pty=require(config.pty);let system;let pids=[];
app.setName('FluxAgent');app.setPath('userData',join(config.root,'profile'));
app.whenReady().then(async()=>{
 app.dock?.hide();const events=[];
 system=new DesktopTerminalSystem(event=>events.push(event),{spawn:(_file,_args,options)=>pty.spawn('/bin/bash',['--noprofile','--norc'],{
 ...options,env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:config.root,TERM:'xterm-256color'},cwd:config.root})});
 const session=await system.create({cwd:config.root});fs.writeFileSync(join(config.root,'shell-pid'),String(session.pid));
 const quote=value=>"'"+value.replaceAll("'","'\\\\''")+"'";
 system.write(session.id,quote(config.node)+' '+quote(config.fixture)+' 0 '+quote(config.root)+' &\\r');
 const deadline=Date.now()+6000;
 while(!fs.existsSync(join(config.root,'ready-2'))&&Date.now()<deadline)await delay(20);
 assert.ok(fs.existsSync(join(config.root,'ready-2')),'real PTY descendants started');
 pids=fs.readFileSync(join(config.root,'pids'),'utf8').trim().split('\\n').map(Number);
 assert.equal(pids.length,3);assert.ok(system.read(session.id).chunks.length>0);
 const first=system.close(session.id),second=system.close(session.id);
 assert.equal(system.list().length,1);assert.equal(first,second);
 assert.deepEqual(await Promise.all([first,second]),[true,true]);
 for(const pid of [session.pid,...pids])assert.throws(()=>process.kill(pid,0),undefined,'owned PID '+pid+' exited');
 assert.equal(events.filter(event=>event.type==='removed').length,1);assert.equal(system.list().length,0);
 await Promise.all([system.destroy(),system.destroy()]);
 console.log(JSON.stringify({passed:true,checks:10,platform:process.platform,pids:pids.length+1,
 layer:'Real Electron and native node-pty in an isolated profile, interactive job-control tree; not an installed or signed application'}));
}).then(()=>app.quit()).catch(async error=>{console.error(error.stack);app.exit(1)});
app.on('will-quit',()=>{if(fs.existsSync(join(config.root,'pids')))pids=fs.readFileSync(join(config.root,'pids'),'utf8').trim().split('\\n').map(Number);
for(const pid of pids){try{process.kill(pid,'SIGKILL')}catch{}}});
`)
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
  const result = await promisify(execFile)(require('electron'), [join(root, 'main.cjs')], { env, timeout: 25_000, maxBuffer: 2 * 1024 * 1024 })
  process.stdout.write(result.stdout)
  completed = true
} finally {
  if (!completed) {
    for (const name of ['pids', 'shell-pid']) {
      const ids = await readFile(join(root, name), 'utf8').catch(() => '')
      for (const pid of ids.trim().split('\n').map(Number).filter(pid => pid > 1)) {
        try { process.kill(pid, 'SIGKILL') } catch {}
      }
    }
  }
  await rm(root, { recursive: true, force: true })
}
