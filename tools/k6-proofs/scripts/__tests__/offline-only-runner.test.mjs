import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { buildHarnessCheckout } from './helpers/harness-checkout.mjs';
import { consumeRunReadiness } from '../run-readiness-consumer.mjs';
import { candidateEnvelopeMatchesSiblings } from '../candidate-run-result-contract.mjs';

const repo = path.resolve(import.meta.dirname, '../../../..');
const artifactRoot = process.env.OFFLINE_TEST_ARTIFACTS;
const row = 'R-REGRESSION-TRAP-TESTS';
test('token-free offline execution and fail-closed admission', async (t) => {
  const root = await mkdtemp(path.join(artifactRoot || '/tmp', 'offline-contract-'));
  if (!artifactRoot) t.after(() => rm(root,{recursive:true,force:true}));
  const bin = path.join(root, 'bin'); await mkdir(bin);
  const calls = path.join(root, 'calls');
  await writeFile(path.join(bin, 'k6'), `#!/usr/bin/env node
const fs = require('fs'), vm = require('vm');
fs.appendFileSync('${calls}', 'k6\\n');
const code = fs.readFileSync(process.argv[3], 'utf8').replace('export default function', 'function scenario');
vm.runInNewContext(code + '\\nscenario();', {console, __ENV:process.env, open:p=>fs.readFileSync(p,'utf8')});
`, {mode:0o755});
  for (const name of ['journalctl', 'openclaw', 'curl']) await writeFile(path.join(bin, name), `#!/bin/sh\necho ${name} >> '${calls}'\nexit 99\n`, {mode:0o755});
  const harness = await buildHarnessCheckout(repo, path.join(root, 'harness'), {beforeCommit:async ({proofsDir}) => {
    if (process.env.OFFLINE_BASELINE) await writeFile(path.join(proofsDir,'scripts/run-proofs.sh'), execFileSync('git',['show','13ec7ca29f5208a828ded5a597fe6511097c1fed:tools/k6-proofs/scripts/run-proofs.sh'],{cwd:repo}));
    await writeFile(path.join(proofsDir, 'scenarios/r-regression-trap-tests.js'), `export default function () {
      if (__ENV.OPENCLAW_GATEWAY_TOKEN || __ENV.OPENCLAW_SESSION_KEY) throw new Error('live environment');
      console.log('VERDICT: PASS-candidate');
      console.log('FIXTURE_EVIDENCE ' + JSON.stringify({row:'${row}',fixture:true}));
    }\n`);
  }});
  let seq = 0;
  function invoke(args = [], env = {}, rows = row, mode = '--offline-only') {
    const out = path.join(root, `out-${seq++}`);
    const result = spawnSync('bash', ['scripts/run-proofs.sh',mode,'--docs-ref',harness.docsRef,'--out-dir',out,...args,rows,'a'.repeat(40)], {
      cwd:harness.proofsDir, encoding:'utf8', timeout:60000,
      env:{PATH:`${bin}:${process.env.PATH}`,HOME:root,LANG:'C',OPENCLAW_SEAT_NAME:'fixture',...env},
    });
    execFileSync('mkdir',['-p',out]);
    execFileSync('sh',['-c','cat > "$1"', 'sh',path.join(out,'invocation.log')],{input:JSON.stringify({args,rows,mode,status:result.status})+'\n'+result.stdout+result.stderr});
    return {out,...result};
  }
  await t.test('positive executes the deterministic scenario through real runner', async () => {
    const r = invoke([],{},row,process.env.OFFLINE_BASELINE ? '--live' : '--offline-only'); assert.equal(r.status,0,r.stdout+r.stderr);
    assert.equal(await readFile(calls,'utf8'),'k6\n');
    const base = path.join(r.out,'a'.repeat(40),row,'fixture');
    const dir = path.join(base,(await readdir(base))[0]);
    const meta = JSON.parse(await readFile(path.join(dir,'runner-metadata.json')));
    assert.equal(meta.executionMode,'offline-only'); assert.equal(meta.runtimeBuildSha,null);
    assert.equal(meta.sessionConfigured,false); assert.equal(meta.readiness,null);
    const envelope = JSON.parse(await readFile(path.join(dir,'candidate-run-result.json')));
    assert.equal(envelope.result.behaviorProof,false);
    const manifestRaw=await readFile(path.join(dir,'row-manifest.json'));
    const manifest=JSON.parse(manifestRaw);
    const runResult=JSON.parse(await readFile(path.join(dir,'run-result.json')));
    const packet={envelope,manifest,metadata:meta,runResult,runDir:dir,signingKey:undefined};
    assert.equal(candidateEnvelopeMatchesSiblings(packet),true);
    assert.equal(candidateEnvelopeMatchesSiblings({...packet,envelope:{...envelope,run:{...envelope.run,executionMode:'live'}}}),false);
    assert.equal(candidateEnvelopeMatchesSiblings({...packet,runResult:{...runResult,observability:{...runResult.observability,traceId:'a'.repeat(32)}}}),false);
    await assert.rejects(readFile(path.join(dir,'seat-readiness.json')),/ENOENT/);
    for (const field of [{runtimeBuildSha:'a'.repeat(40)},{sessionConfigured:true},{readiness:{}},{row:'R-CD-2'}]) {
      await assert.rejects(consumeRunReadiness(dir,{...meta,...field}));
    }
    await writeFile(path.join(dir,'seat-readiness.json'),'{}');
    await assert.rejects(consumeRunReadiness(dir,meta),/signed readiness artifact/);
    const manifestPath=path.join(dir,'row-manifest.json');
    await writeFile(manifestPath,'{}');
    await assert.rejects(consumeRunReadiness(dir,meta),/digest mismatch/);
    await writeFile(manifestPath,manifestRaw);
    await rm(path.join(dir,'seat-readiness.json'));
  });
  for (const [name,args,env,rows] of [
    ['mixed',[],{},`${row},R-CD-2`],['live',[],{},'R-CD-2'],['unknown',[],{},'R-NOT-REAL'],
    ['empty-member',[],{},`${row},`],['duplicate',[],{},`${row},${row}`],
    ['token',[],{OPENCLAW_GATEWAY_TOKEN:'forbidden'}],['target',[],{OPENCLAW_SESSION_KEY:'main'}],
    ['runtime',[],{OPENCLAW_RUNTIME_BUILD_SHA:'a'.repeat(40)}],['session',['--session','main'],{}],
    ['provider',[],{ANTHROPIC_API_KEY:'forbidden'}],['endpoint',[],{OPENCLAW_GATEWAY_WS:'ws://invalid'}],
    ['metrics',[],{OPENCLAW_PROOFS_K6_OTLP_ENDPOINT:'https://invalid'}],['unknown-control',[],{OPENCLAW_NEW_TARGET:'invalid'}],
    ['budget',['--token-budget','1'],{}],['conflict',['--live'],{}],
    ['malformed-budget',['--token-budget','invalid'],{}],['dry-conflict',['--dry-run'],{}],
  ]) await t.test(name, async () => {
    const before = await readFile(calls,'utf8').catch(()=> '');
    const r=invoke(args,env,rows); assert.equal(r.status,78,r.stdout+r.stderr);
    assert.equal(await readFile(calls,'utf8').catch(()=> ''),before);
    const receipt=JSON.parse(await readFile(path.join(r.out,'harness-control-receipt.json')));
    assert.equal(receipt.rowsExecuted,0);
  });
  await t.test('default live route still requires token',async()=>{
    const r=invoke([],{},row,'--live'); assert.equal(r.status,78);
    assert.match(r.stderr,/OPENCLAW_GATEWAY_TOKEN/);
  });
  await t.test('tampered immutable corpus refuses dispatch',async()=>{
    await writeFile(path.join(harness.checkout,'PROOFS/INDEX.json'),'{}');
    const r=invoke(); assert.equal(r.status,78); assert.match(r.stderr,/harness/i);
    execFileSync('git',['restore','PROOFS/INDEX.json'],{cwd:harness.checkout});
  });
  function commitFixture() {
    execFileSync('git',['add','--all'],{cwd:harness.checkout});
    execFileSync('git',['commit','-qm','offline fixture variant'],{cwd:harness.checkout});
    harness.docsRef=execFileSync('git',['rev-parse','HEAD'],{cwd:harness.checkout,encoding:'utf8'}).trim();
  }
  await t.test('static trace debt remains pending without collector operations',async()=>{
    await writeFile(path.join(harness.proofsDir,'scenarios/static-corpus-row-validator.js'),`export default function () {
      console.log('VERDICT: PASS-candidate');
      console.log('FIXTURE_EVIDENCE '+JSON.stringify({row:'R-CD-COLLECTION-ON-COLLAPSE',fixture:true}));
    }`);
    commitFixture();
    const before=await readFile(calls,'utf8');
    const r=invoke([],{},'R-CD-COLLECTION-ON-COLLAPSE'); assert.equal(r.status,0,r.stdout+r.stderr);
    assert.equal(await readFile(calls,'utf8'),before+'k6\n');
    const base=path.join(r.out,'a'.repeat(40),'R-CD-COLLECTION-ON-COLLAPSE','fixture');
    const dir=path.join(base,(await readdir(base))[0]);
    const result=JSON.parse(await readFile(path.join(dir,'run-result.json')));
    assert.equal(result.observability.traceStatus,'not-applicable');
    assert.ok(result.review.pendingReceipts.includes('tempo-trace-json'));
    await assert.rejects(readFile(path.join(dir,'candidate-run-result.json')),/ENOENT/);
  });
  await t.test('source contract uses exact candidate URL and executes small deterministic source scenario',async()=>{
    await writeFile(path.join(bin,'curl'),`#!/bin/sh\nprintf '%s\\n' "$*" >> '${calls}'\necho 'fixture-source-at-exact-sha'\n`,{mode:0o755});
    await writeFile(path.join(harness.proofsDir,'scenarios/r-obs-status.js'),`export default function () {
      if(open(__ENV.OPENCLAW_STATUS_SOURCE_PATH).trim() !== 'fixture-source-at-exact-sha') throw new Error('source mismatch');
      console.log('VERDICT: PASS-candidate');
      console.log('FIXTURE_EVIDENCE '+JSON.stringify({row:'R-OBS-STATUS',fixture:true,sourceChecked:true}));
    }`);
    commitFixture();
    const r=invoke([],{},'R-OBS-STATUS'); assert.equal(r.status,0,r.stdout+r.stderr);
    assert.match(await readFile(calls,'utf8'),new RegExp(`https://raw.githubusercontent.com/karmaterminal/openclaw/${'a'.repeat(40)}/src/status/status-session-lines.ts`));
  });
  await t.test('malformed source declaration refuses before fetch or dispatch',async()=>{
    const file=path.join(harness.proofsDir,'manifests/r-obs-status.json');
    const original=await readFile(file,'utf8');
    const m=JSON.parse(original); m.sourceContract.path='../invalid';
    await writeFile(file,JSON.stringify(m)); commitFixture();
    const before=await readFile(calls,'utf8');
    const r=invoke([],{},'R-OBS-STATUS'); assert.equal(r.status,78,r.stdout+r.stderr);
    assert.equal(await readFile(calls,'utf8'),before);
    await writeFile(file,original); commitFixture();
  });
  const manifestFile=path.join(harness.proofsDir,'manifests/r-regression-trap-tests.json');
  const original=JSON.parse(await readFile(manifestFile));
  for (const [name, mutate] of [
    ['missing safety',m=>delete m.liveRunSafety.requiresLiveGatewayToken],
    ['string false',m=>m.liveRunSafety.requiresTargetSessionKey='false'],
    ['external invocation',m=>m.liveRunSafety.requiresExternalAgentOrToolInvocation=true],
    ['unknown transport',m=>m.transport='unknown'],
    ['malformed JSON',()=>null],
  ]) await t.test(name,async()=>{
    const m=structuredClone(original); mutate(m);
    await writeFile(manifestFile,name==='malformed JSON' ? '{' : JSON.stringify(m)); commitFixture();
    const before=await readFile(calls,'utf8');
    const r=invoke(); assert.equal(r.status,78,r.stdout+r.stderr);
    assert.equal(await readFile(calls,'utf8'),before);
  });
  console.log(`Fixture artifacts retained: ${root}`);
});
