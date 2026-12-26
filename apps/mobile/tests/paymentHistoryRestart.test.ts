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
  async function run(phase: 'first' | 'restart' | 'issue' | 'spend' | 'speed-up' | 'cancel', ...parents: string[]) {
    const child = fork(new URL('./fixtures/paymentHistoryProcess.ts', import.meta.url),[directory,phase,...parents],{execArgv:['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON','--import','./scripts/register-shared-test-dependencies.mjs']});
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
  assert.equal(result.feeUnits,'3095');
  assert.equal(result.recipientUnits,'201905');
  assert.equal(BigInt(result.recipientUnits)+BigInt(result.feeUnits),205000n);

  // Exercise the same public transaction handoffs as a cold mobile process.
  const issued = await run('issue');
  assert.deepEqual(issued.signatureBytes,[5777]);
  const spent = await run('spend',issued.publicParentHex);
  assert.deepEqual(spent.signatureBytes,[548]);
  const bumped = await run('speed-up',issued.publicParentHex,spent.publicParentHex);
  assert.deepEqual(bumped.signatureBytes,[5777]);
  assert.equal(bumped.previousTxid,spent.txid);
  assert.equal(bumped.changeVout,1);
  const cancelled = await run('cancel',issued.publicParentHex,bumped.publicParentHex);
  assert.deepEqual(cancelled.signatureBytes,[5777]);
  assert.equal(cancelled.previousTxid,bumped.txid);
  assert.equal(cancelled.changeVout,0);
  assert.ok(BigInt(cancelled.feeUnits)>BigInt(bumped.feeUnits));
});
