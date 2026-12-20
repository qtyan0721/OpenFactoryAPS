// Create the tested, offline Windows payload. Never package an entire target/ directory.
import {spawnSync} from 'node:child_process';
import {mkdirSync,copyFileSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';

const windows=process.platform==='win32';
const revision=process.env.GITHUB_SHA;
assert.match(revision??'',/^[0-9a-f]{40}$/);
if(windows)assert.equal(process.arch,'x64');
const binary='schedule-core'+(windows?'.exe':'');
const dir=resolve(windows?'dist/windows':'dist/test-package');
assert(!existsSync(dir),'Use a fresh build directory.');
const files={
  [binary]:'target/release/'+binary,
  'OpenFactoryAPS.html':'dist/board.html',
  'examples/replan.json':'examples/replan.json',
  'manufacturing.md':'docs/manufacturing.md',
  'examples/tiny.json':'examples/tiny.json',
  'examples/factory.json':'examples/factory.json',
  'README.md':'docs/windows.md',
  'LICENSE':'LICENSE',
  'THIRD_PARTY_NOTICES.txt':'THIRD_PARTY_NOTICES.txt'
};
mkdirSync(resolve(dir,'examples'),{recursive:true});
for(const [out,source] of Object.entries(files))copyFileSync(source,resolve(dir,out));
for(const [name,score] of [['factory',[0,0,35,9,410]],['tiny',[0,0,30,4,125]]]){
  const result=spawnSync(resolve(dir,binary),['examples/'+name+'.json'],{cwd:dir,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).score,score);
}
const replan=spawnSync(resolve(dir,binary),['examples/replan.json'],{cwd:dir,encoding:'utf8'});
assert.equal(replan.status,0,replan.stderr);
const schedule=JSON.parse(replan.stdout).schedule;
assert.equal(schedule.find(r=>r.id==='E2').b,210);
assert.equal(schedule.find(r=>r.id==='Q2').b,280);
writeFileSync(resolve(dir,'BUILD.txt'),'OpenFactoryAPS\nhttps://github.com/qtyan0721/OpenFactoryAPS/commit/'+revision+'\n');
const sums=[...Object.keys(files),'BUILD.txt'].sort().map(name=>
  createHash('sha256').update(readFileSync(resolve(dir,name))).digest('hex')+'  '+name);
writeFileSync(resolve(dir,'SHA256SUMS.txt'),sums.join('\n')+'\n');
console.log('Validated all three bundled examples on',process.platform,process.arch);
