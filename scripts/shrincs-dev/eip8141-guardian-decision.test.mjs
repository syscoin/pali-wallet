import assert from 'node:assert/strict';
import test from 'node:test';
import { ZeroHash } from 'ethers';
import { pairPrivateGuardianFrameRpc } from '../../source/wallet/eip8141PrivateRpc.mjs';
import { abi, bytes, call, details, fixture, pins, user } from './eip8141-guardian-recovery-fixture.mjs';

const frozen = (opts) => fixture({
  requireKey: false, frozen: true, delay: 60n, current: details,
  retireAt: 990n, ready: 1060n, ...opts,
});

test('a vote after a freeze has its own notice and cannot extend retirement', async () => {
  const { pair, s } = frozen({ now: 989n, ready: 0n, current: null });
  await assert.rejects(pair.prepare('retire'), /decision/);
  s.now++;
  const idle = await pair.prepare('retire');
  assert.equal(idle.action.proposal, ZeroHash);
  s.ready = 1060n;
  s.current = details;
  await assert.rejects(idle.recheck(), /decision/);
  const retire = await pair.prepare('retire', details);
  assert.equal(retire.action.opensAt, 990n);
  assert.notEqual(retire.action.proposal, ZeroHash);
  s.now = 999n;
  await assert.rejects(pair.prepare('approve', details, 'owner'), /decision/);
  s.now++;
  const yes = await pair.prepare('approve', details, 'approver');
  assert.equal(yes.action.data,
    call('decideRecovery(address,uint256,bytes32,uint96,bool)') +
      abi.encode(['address', 'uint256', 'bytes32', 'uint96', 'bool'],
        [pair.recovery, details.epoch, retire.action.proposal, 1000n, true]).slice(2));
  await assert.rejects(pair.prepare('execute', details), /pending/);
  s.consent = yes.action.proposal;
  await assert.rejects(yes.recheck(), /decision/);
  await pair.prepare('execute', details);
  s.consent = ZeroHash;
  s.now = 1060n;
  await assert.rejects(yes.recheck(), /decision/);
  await pair.prepare('execute', details);
  s.now = 4660n;
  await assert.rejects(pair.prepare('execute', details), /unavailable/);
  await retire.recheck();
});

test('a decision is local to the installed module and distinct from mandatory consent', async () => {
  const { pair, s, transport } = frozen();
  const yes = await pair.prepare('approve', details, 'owner');
  const unpaired = pairPrivateGuardianFrameRpc(transport, pins);
  await assert.rejects(unpaired.readAccount(user.address, undefined, false, undefined, yes.action), /module/);
  await assert.rejects(pair.prepare('consent', details, 'owner'), /consent/);
  await assert.rejects(pair.prepare('approve', details, 'guardian'), /decision/);
  await assert.rejects(pair.prepare('retire', details, 'owner'), /decision/);
  await assert.rejects(pair.prepare('retire', { ...details, salt: bytes(45) }), /decision/);
  s.requireKey = true;
  await assert.rejects(yes.recheck(), /decision/);
  await assert.rejects(pair.prepare('retire', details), /decision/);
  assert.equal((await pair.prepare('consent', details, 'owner')).action.kind, 'approveRecovery');
});

test('exact retry checks the signed proof role and refreshes the clock after journal persistence', async () => {
  const { s, pair, review } = frozen();
  const permission = await pair.prepare('approve', details, 'owner');
  const { review: prepared } = await review(permission, { sign: (_, n) => bytes(55, n) });
  const signed = await prepared.authorize();
  const r = prepared.review;
  const ref = {
    genesis: user.genesis, id: signed.id, sealed: true,
    frame: { signingHash: signed.digest, sender: user.address, nonce: r.nonce, rotation: r.rotation,
      currentOwner: r.currentOwner, successor: r.nextOwner, maxFee: r.maxFee, deployment: false },
  };
  const retry = (review, persist) => pair.client.resubmitExact(ref, signed.raw, () => {}, persist, review);
  await assert.rejects(retry({ ...r, action: { ...r.action, signer: 'approver' } }), /signed transaction/);
  await assert.rejects(retry(r, () => { s.now = s.ready; }), /decision/);
  assert.ok(!s.requests.includes('eth_sendRawTransaction'));
});
