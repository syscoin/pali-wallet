import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('native Send MAX resumes transaction 33 after SIGKILL and signs the restored funds statelessly', {timeout:180000}, async t => {
  const directory = await mkdtemp(join(tmpdir(),'pali-payment-history-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  async function run(phase: 'first' | 'restart') {
    const child = fork(new URL('./fixtures/paymentHistoryProcess.ts', import.meta.url),[directory,phase],{execArgv:['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON','--import','./scripts/register-shared-test-dependencies.mjs']});
    const exit = once(child,'exit');
    try {
      const report = await Promise.race([once(child,'message').then(([value]) => value),exit.then(([code,signal])=>{throw Error('Fixture exited '+code+' '+signal);})]);
      assert(!report.error,report.stack ?? report.error);
      return report.result;
    } finally { child.kill('SIGKILL'); assert.deepEqual(await exit,[null,'SIGKILL']); }
  }
  assert.deepEqual(await run('first'),{phase:'first',earlier:32,last:0,pending:true});
  const result = await run('restart');
  assert.equal(result.phase,'restart');
  assert.equal(result.earlier,1);
  assert.deepEqual(result.signatureBytes,[5777,5777]);
  assert.equal(BigInt(result.recipientUnits)+BigInt(result.feeUnits),205000n);
});
