import assert from 'node:assert/strict';
import test from 'node:test';
import { ZeroHash } from 'ethers';
import { pairPrivateGuardianFrameRpc } from '../../source/wallet/eip8141PrivateRpc.mjs';
import { block, header } from './eip8141-rpc-fixture.mjs';
import { abi, bytes, call, details, fixture, pins, user } from './eip8141-guardian-recovery-fixture.mjs';

const pending = (opts) => fixture({
  requireKey: true, delay: 60n, current: details, ready: 1120n, ...opts,
});
const device = { sign: (_, n) => bytes(55, n) };

test('decline is immediate, names the exact request, and skips the spending queue', async () => {
  const { pair, s, review } = pending({ queuedHash: bytes(42), readyAt: 1040n });
  const reject = await pair.prepare('retire', details);
  assert.equal(reject.action.opensAt, s.ready);
  const r = (await review(reject)).review.review;
  assert.equal(r.intent.actions[0].authorization, 'dual');
  assert.deepEqual(r.action.details, details);
  await assert.rejects(pair.prepare('retire'), /decision/);
  await assert.rejects(pair.prepare('approve', details, 'owner'), /decision/);
  s.now = 4720n;
  await reject.recheck();
  s.ready++;
  await assert.rejects(reject.recheck(), /changed/);
});

test('only a live freeze can be declined without a proposal', async () => {
  const { pair, s, review } = pending({ freezeUntil: 1200n, current: null, ready: 0n });
  const idle = await pair.prepare('retire');
  assert.equal(idle.action.proposal, ZeroHash);
  assert.equal(idle.action.opensAt, s.freezeUntil);
  assert.equal((await review(idle)).review.review.action.details, null);
  s.now = s.freezeUntil;
  await assert.rejects(idle.recheck(), /decision/);
  s.now--;
  s.ready = 1250n;
  s.current = details;
  await assert.rejects(idle.recheck(), /decision/);
  assert.equal((await pair.prepare('retire', details)).action.opensAt, s.ready);
});

test('the required decision binds one signer and the installed module at the exact opening', async () => {
  const { pair, s, transport } = pending({ now: 1119n });
  await assert.rejects(pair.prepare('approve', details, 'owner'), /decision/);
  s.now++;
  const yes = await pair.prepare('approve', details, 'approver');
  assert.equal(yes.action.data,
    call('decideRecovery(address,uint256,bytes32,uint96,bool)') +
      abi.encode(['address', 'uint256', 'bytes32', 'uint96', 'bool'],
        [pair.recovery, details.epoch, yes.action.proposal, s.ready, true]).slice(2));
  const unpaired = pairPrivateGuardianFrameRpc(transport, pins);
  await assert.rejects(unpaired.readAccount(user.address, undefined, false, undefined, yes.action), /module/);
  await assert.rejects(pair.prepare('approve', details, 'guardian'), /decision/);
  await assert.rejects(pair.prepare('retire', details, 'owner'), /decision/);
  await assert.rejects(pair.prepare('retire', { ...details, salt: bytes(45) }), /decision/);
  await assert.rejects(pair.prepare('execute', details), /unavailable/);
  s.requireKey = false;
  await assert.rejects(yes.recheck(), /decision/);
  await pair.prepare('execute', details);
  await pair.prepare('retire', details);
  s.now = 4720n;
  await assert.rejects(pair.prepare('execute', details), /unavailable/);
});

async function signedYes(signer, opts) {
  const { s, pair, review } = pending({ now: 1120n, ...opts });
  const permission = await pair.prepare('approve', s.current, signer);
  const { review: prepared } = await review(permission, device);
  const signed = await prepared.authorize();
  const r = prepared.review;
  const ref = {
    genesis: user.genesis, id: signed.id, sealed: true,
    frame: { signingHash: signed.digest, sender: user.address, nonce: r.nonce, rotation: r.rotation,
      currentOwner: r.currentOwner, successor: r.nextOwner, maxFee: r.maxFee, deployment: false },
  };
  return { s, pair, r, ref, signed };
}

test('exact retry checks role, replacement terms and expiry after journal persistence', async () => {
  const { s, pair, r, ref, signed } = await signedYes('owner');
  const retry = (review, persist) => pair.client.resubmitExact(ref, signed.raw, () => {}, persist, review);
  await assert.rejects(retry({ ...r, action: { ...r.action, signer: 'approver' } }), /signed transaction/);
  const altered = { ...details, nextCommitment: bytes(90) };
  await assert.rejects(retry({ ...r, action: { ...r.action, details: altered } }), /decision/);
  await assert.rejects(retry(r, () => { s.now = s.ready + 3600n; }), /decision/);
  assert.ok(!s.requests.includes('eth_sendRawTransaction'));
});

test('saved atomic approval confirms the replacements and a revert confirms only the signer rollover', async () => {
  for (const [signer, single, freezeUntil] of [
    ['owner', true, 0n], ['owner', false, 0n], ['approver', false, 1200n], ['owner', false, 1100n],
  ]) {
    const d = { ...details, newRotation: 31n, approvalRotation: single ? 0n : 21n,
      ...(single && { nextApproval: ZeroHash }) };
    const { s, pair, r, ref, signed } = await signedYes(signer, {
      current: d, freezeUntil, ...(single && { approval: ZeroHash, delay: 0n }),
    });
    assert.deepEqual(r.action.details, d);
    assert.equal(r.intent.actions[0].authorization, signer);
    const lookup = (review = r) => pair.client.lookupSaved(ref, review);
    const receipt = {
      type: '0x6', transactionHash: signed.id, from: user.address, payer: user.address,
      transactionIndex: '0x0', blockHash: block, blockNumber: header.number, status: '0x0',
      frameReceipts: r.gasBudgets.map(() => ({ status: '0x1' })),
    };
    receipt.frameReceipts.at(-1).status = '0x0';
    Object.assign(s, { transactions: [signed.id], accepted: signed.id, raw: signed.raw, receipt, nonce: '0x2',
      ownerCommitment: r.nextOwner, rotation: signer === 'owner' ? 1n : 0n,
      approval: r.nextApproval, approvalRotation: signer === 'approver' ? 1n : 0n });
    assert.equal((await lookup()).rotation, s.rotation);
    receipt.status = receipt.frameReceipts.at(-1).status = '0x1';
    await assert.rejects(lookup(), /owner rotation/);
    Object.assign(s, { ownerCommitment: d.nextCommitment, rotation: d.newRotation,
      current: null, ready: 0n, epoch: d.epoch + 1n, installed: !single, requireKey: !single,
      freezeUntil: freezeUntil > s.now ? s.now : freezeUntil,
      approval: d.nextApproval, approvalRotation: d.approvalRotation });
    assert.equal((await lookup()).rotation, d.newRotation);
    s.raw = null;
    s.requests.length = 0;
    const restored = await pair.client.lookupSaved(ref, r, signed.raw);
    assert.equal(restored.intent.actions[0].authorization, signer);
    assert.equal(restored.intent.actions[0].data, r.action.data);
    assert.equal(restored.rotation, d.newRotation);
    assert.ok(!s.requests.includes('eth_getRawTransactionByHash'));
    s.receipt.transactionIndex = '0x1';
    await assert.rejects(pair.client.lookupSaved(ref, r, signed.raw), /receipt index/);
    s.receipt.transactionIndex = '0x0';
    await assert.rejects(lookup({ ...r, action: { ...r.action, details: { ...d, salt: bytes(89) } } }), /decision/);
    if (!single) {
      s.approvalRotation++;
      await assert.rejects(lookup(), /approval rotation/);
      s.approvalRotation--;
      if (freezeUntil) {
        s.freezeUntil = 0n;
        await assert.rejects(lookup(), /decision/);
      }
    }
  }
});

test('a cached decision must match both its journal ID and review before receipt lookup', async () => {
  const { s, pair, r, ref, signed } = await signedYes('owner');
  const other = await signedYes('approver');
  const lookup = (raw, review = r) => pair.client.lookupSaved(ref, review, raw);
  await assert.rejects(lookup(other.signed.raw), /Recovered envelope/);
  await assert.rejects(lookup(signed.raw, { ...r, signingHash: bytes(21) }), /matching guardian review/);
  assert.ok(!s.requests.includes('eth_getTransactionReceipt'));
  s.accepted = signed.id;
  assert.equal(await lookup(signed.raw), null);
  assert.ok(!s.requests.includes('eth_getRawTransactionByHash'));
});
