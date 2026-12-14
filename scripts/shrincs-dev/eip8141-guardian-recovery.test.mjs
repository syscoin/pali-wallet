import assert from 'node:assert/strict';
import test from 'node:test';
import { ownerCommitment } from './payment-frame.mjs';
import { ZeroHash, dataLength, dataSlice, getCreate2Address, keccak256 } from 'ethers';
import { pairGuardianRecovery } from '../../source/wallet/guardianRecovery.mjs';
import { prepareGuardianDevice } from '../../source/wallet/guardianDevice.mjs';
import { pairPrivateGuardianFrameRpc } from '../../source/wallet/eip8141PrivateRpc.mjs';
import { createGuardianQrReader, encodeGuardianQr } from '../../source/wallet/guardianQr.mjs';
import { decodeFrameTransaction } from '../../source/wallet/eip8141Frame.mjs';
import { confirmNativeAccountRotation, NATIVE_ACCOUNT_FACTORY } from '../../source/wallet/eip8141NativeAccount.mjs';
import {
  fixture,
  identity,
  user,
  contact,
  config,
  details,
  pins,
  abi,
  bytes,
  call,
  fees,
  opening,
  commit,
} from './eip8141-guardian-recovery-fixture.mjs';

test('CREATE2 deployment, reuse and enabling check the precise selected contact and runtime', async () => {
  const { s, pair, review } = fixture({ installed: false, approval: ZeroHash });
  const code = s.module;
  s.module = '0x';
  const deploy = await pair.prepare('deploy');
  assert.equal(deploy.action.target, NATIVE_ACCOUNT_FACTORY);
  assert.equal(deploy.action.value, 0n);
  assert.equal(dataSlice(deploy.action.data, 0, 32), ZeroHash);
  const creation = dataSlice(deploy.action.data, 32);
  assert.equal(getCreate2Address(NATIVE_ACCOUNT_FACTORY, ZeroHash, keccak256(creation)), pair.recovery);
  const params = abi.decode(
    ['address', 'address[]', 'uint256', 'uint48', 'uint48'],
    dataSlice(creation, dataLength(pins.recoveryInitCode))
  );
  assert.deepEqual(params.toArray(true), [config.account, [config.guardian], 1n, 60n, 3600n]);
  assert.equal((await review(deploy)).review.summary.recoveryAction, 'deploy');
  await assert.rejects(pair.prepare('enable'));
  s.moduleNonce = '0x1';
  await assert.rejects(pair.prepare('deploy'), /occupied/);
  s.module = code;
  await assert.rejects(deploy.recheck());
  await assert.rejects(pair.prepare('deploy'));
  const install = await pair.prepare('enable');
  assert.equal((await review(install)).review.summary.recovery, pair.recovery);
  s.member = false;
  await assert.rejects(install.recheck(), /configuration/);
  s.member = true;
  s.module = '0x6001';
  await assert.rejects(pair.prepare('enable'), /runtime/);
  assert.ok(!s.requests.includes('eth_sendRawTransaction'));
});

test('a counterfactual contact requires local matching birth data', async () => {
  const { pair, transport, s } = fixture({ contact: '0x' });
  await assert.rejects(pair.inspect(), /contact/);
  assert.throws(() => pairGuardianRecovery(transport, pins, { ...config, guardianBirth: user }), /birth/);
  const local = pairGuardianRecovery(transport, pins, { ...config, guardianBirth: contact });
  assert.equal((await local.inspect()).installed, true);
  s.contact = '0x60';
  await assert.rejects(local.inspect(), /contact/);
  for (const change of [{ guardian: user.address }, { window: 0n }, { delay: 1n << 48n }])
    assert.throws(() => pairGuardianRecovery(transport, pins, { ...config, ...change }), /configuration/);
  assert.throws(
    () => pairGuardianRecovery(transport, { ...pins, recoveryInitCode: '0x6000' }, config),
    /bootstrap/
  );
});

test('only paired guardian actions can be reviewed, with exact sender and replacements', async () => {
  const { s, pair, review } = fixture();
  const freeze = await pair.prepare('freeze');
  assert.equal(freeze.action.data, call('freeze()'));
  assert.equal((await review(freeze)).review.summary.sender, config.guardian);
  s.frozen = true;
  await assert.rejects(freeze.recheck());
  const vote = await pair.prepare('vote', details);
  const prepared = await review(vote);
  assert.equal(prepared.review.summary.proposal, vote.summary.proposal);
  assert.equal(prepared.review.summary.recoveryAccount, config.account);
  assert.equal(prepared.review.summary.nextApproval, details.nextApproval);
  const prepare = (plan, p) => prepareGuardianDevice(pair.client, plan, prepared.device, p);
  await assert.rejects(prepare(prepared.review.plan), /recognized transfer/);
  await assert.rejects(prepare(prepared.plan, { ...vote }), /local Guardian/);
  await assert.rejects(
    prepare({ ...prepared.plan, expectedSigningHash: undefined, action: freeze.action }, vote),
    /local review/
  );
  await assert.rejects(
    prepare(prepared.plan, await fixture().pair.prepare('vote', details)),
    /local Guardian/
  );
  s.ready = 1060n;
  await assert.rejects(vote.recheck());
  s.ready = 0n;
  s.proposal = bytes(9);
  await assert.rejects(pair.prepare('vote', details), /proposal/);
});

for (const signer of ['owner', 'approver'])
  test('frozen consent from only the surviving ' + signer + ' and time-bounded execution', async () => {
    const { pair, review, s } = fixture({ frozen: true, ready: 1060n });
    const consent = await pair.prepare('consent', details, signer);
    const accepted = await review(consent);
    assert.equal(accepted.review.summary.authorization, signer);
    assert.equal(accepted.review.summary.recoveryReadyAt, '1060');
    assert.equal(accepted.review.summary.proposal, consent.action.proposal);
    await assert.rejects(prepareGuardianDevice(pair.client, accepted.plan, accepted.device), /permission/);
    await assert.rejects(pair.prepare('execute', details), /pending/);
    s.now = 1060n;
    await assert.rejects(pair.prepare('execute', details), /pending/);
    s.consent = consent.action.proposal;
    await assert.rejects(consent.recheck());
    const execute = await pair.prepare('execute', details);
    assert.equal(execute.summary.proposal, consent.action.proposal);
    assert.equal(execute.action.target, pair.recovery);
    assert.equal((await review(execute)).review.summary.recoveryExpiresAt, '4660');
    s.now = 4660n;
    await assert.rejects(pair.prepare('execute', details), /unavailable/);
  });

test('vote rechecks the protected account epoch after review and before signing', async () => {
  const { pair, s, review } = fixture();
  const vote = await pair.prepare('vote', details);
  const { review: prepared } = await review(vote, {
    approve: () => {
      s.epoch++;
      return true;
    },
  });
  await assert.rejects(prepared.authorize(), /no longer matches/);
  assert.ok(!s.requests.includes('eth_sendRawTransaction'));
});

test('retaining a verified recovery module allows explicit dual policy edits only before a freeze', async () => {
  const { pair, s, review } = fixture();
  await assert.rejects(pair.prepare('enable'), /unavailable/);
  const policy = {
    kind: 'setGuardianPolicy',
    recovery: pair.recovery,
    requireSpendingKey: true,
    approvalCommitment: commit(opening(42)),
    approvalRotation: 0n,
    approver: opening(42),
    delay: 3600n,
    maxSingleFee: fees.maxFee,
  };
  const edit = await pair.prepare('enable', policy);
  const changed = await review(edit);
  assert.equal(changed.review.summary.authorization, 'dual');
  assert.equal(changed.review.summary.delay, '3600');
  assert.equal(changed.review.summary.recoveryDelay, '60');
  assert.equal(changed.review.summary.approvalCommitment, policy.approvalCommitment);
  const disable = await pair.prepare('enable', {
    ...policy,
    approvalCommitment: ZeroHash,
    approver: undefined,
    delay: 0n,
    maxSingleFee: 0n,
  });
  const removed = await review(disable);
  assert.equal(removed.review.summary.authorization, 'dual');
  assert.equal(removed.review.summary.protected, false);
  assert.equal(removed.review.summary.recovery, pair.recovery);
  await assert.rejects(pair.prepare('enable', { ...policy, recovery: contact.address }), /policy/);
  s.frozen = true;
  await assert.rejects(edit.recheck(), /unavailable/);
  await assert.rejects(disable.recheck(), /unavailable/);
});

test('an independent actor enrollment must match the profile, genesis and selected guardian', async () => {
  const { pair, transport } = fixture();
  const { pair: other } = fixture(
    { approval: ZeroHash },
    { ...config, account: contact.address, guardian: user.address }
  );
  assert.notEqual(other.recovery, pair.recovery);
  assert.equal((await other.inspect()).installed, true);
  const paired = pairGuardianRecovery(transport, pins, { ...config, guardianClient: other.client });
  const vote = await paired.prepare('vote', details);
  assert.equal(paired.guardianClient, other.client);
  assert.equal(vote.sender, contact.address);
  const control = fixture();
  const { plan, device } = await control.review(await control.pair.prepare('vote', details));
  const prepared = await prepareGuardianDevice(other.client, plan, device, vote);
  assert.equal(prepared.review.guardian.recovery, other.recovery);
  assert.equal(prepared.summary.recoveryModule, paired.recovery);
  await assert.rejects(prepareGuardianDevice(pair.client, plan, device, vote), /permission/);
  assert.throws(
    () => pairGuardianRecovery(transport, pins, { ...config, guardianClient: { ...pair.client } }),
    /paired/
  );
  const otherChain = pairGuardianRecovery(transport, { ...pins, expectedGenesisHash: bytes(72) }, config);
  assert.throws(
    () => pairGuardianRecovery(transport, pins, { ...config, guardianClient: otherChain.client }),
    /deployment/
  );
});

test('a consent rotation cannot make the proposed recovery keys unusable', async () => {
  const { pair, review } = fixture({ frozen: true, ready: 1060n });
  const successor = opening(2);
  const proposal = {
    ...details,
    nextCommitment: ownerCommitment(5757n, 1n, successor.salt, successor.publicKey),
  };
  const permission = await pair.prepare('consent', proposal, 'owner');
  await assert.rejects(review(permission), /consent key/);
});

test('a proposal expiring during journal persistence is never submitted', async () => {
  const { pair, s, review } = fixture({ ready: 1000n, frozen: true, requireKey: false });
  const permission = await pair.prepare('execute', details);
  const { review: prepared } = await review(permission, { sign: (_, size) => bytes(50, size) });
  const signed = await prepared.authorize();
  assert.equal(signed.raw.slice(0, 4), '0x06');
  await assert.rejects(
    prepared.broadcast(signed, async () => {
      s.now = 4600n;
    }),
    /unavailable/
  );
  assert.ok(!s.requests.includes('eth_sendRawTransaction'));
});

function frozen(overrides = {}, candidate = config) {
  const previous = fixture({}, { ...config, guardian: identity(29).address });
  const current = fixture({
    previous, frozen: true, replacementAt: 1000n, delay: 172800n, singleFee: 1n, ...overrides,
  }, candidate);
  return { ...current, previous };
}

test('seed-only owner discovers exactly one guardian from verified CREATE2 and runtime at a canonical block', async () => {
  const { s, transport, previous } = frozen();
  const client = pairPrivateGuardianFrameRpc(transport, pins);
  const read = () => client.readAccount(user.address);
  const { guardian: g } = await read();
  assert.equal(g.recovery, previous.pair.recovery);
  assert.equal(g.singleGuardian, identity(29).address);
  assert.equal(g.recoveryEpoch, 7n);
  assert.equal(g.replacementAt, 1000n);
  const restored = pairGuardianRecovery(transport, pins, {
    account: user.address, guardian: g.singleGuardian, delay: g.recoveryDelay, window: g.recoveryWindow,
  });
  assert.equal(restored.recovery, previous.pair.recovery);
  for (const value of [0n, 1n << 160n, contact.address]) {
    previous.s.sole = value;
    await assert.rejects(read(), /configuration|recovery module/);
  }
  previous.s.sole = undefined;
  previous.s.module = '0x6000';
  await assert.rejects(read(), /runtime/);
  assert.throws(() => pairPrivateGuardianFrameRpc(transport, { ...pins, chainId: 31337n }), /chain/);
  assert.ok(!s.requests.includes('eth_sendRawTransaction'));
});

test('the new guardian prepares the exact zero-value constructor independently before the deadline', async () => {
  const { pair, review, s, previous } = frozen({ now: 999n });
  const code = s.module;
  s.module = '0x';
  const deploy = await pair.prepare('deployReplacement');
  assert.equal(deploy.sender, contact.address);
  assert.equal(deploy.action.target, NATIVE_ACCOUNT_FACTORY);
  assert.equal(deploy.action.value, 0n);
  assert.equal(getCreate2Address(deploy.action.target, ZeroHash, keccak256(dataSlice(deploy.action.data, 32))), pair.recovery);
  assert.equal(deploy.summary.previousModule, previous.pair.recovery);
  assert.equal((await review(deploy)).review.summary.authorization, 'owner');
  await assert.rejects(pair.prepare('deploy'), /unavailable/);
  await assert.rejects(pair.prepare('replace'), /unavailable/);
  s.module = code;
  await assert.rejects(deploy.recheck(), /unavailable/);
  await assert.rejects(pair.prepare('replace'), /delay/);
  await assert.rejects(pair.prepare('enable'), /unavailable/);
  assert.ok(!s.requests.includes('eth_sendRawTransaction'));
});

test('frozen replacement binds both local reviews and QR grants to the exact old and new recovery policies', async () => {
  const { pair, review, s, previous, transport } = frozen();
  const permission = await pair.prepare('replace');
  const { device, plan, review: first } = await review(permission, { sign: (_, size) => bytes(55, size) });
  assert.equal(first.summary.authorization, 'dual');
  assert.equal(first.summary.previousGuardian, identity(29).address);
  assert.equal(first.summary.previousModule, previous.pair.recovery);
  assert.equal(first.summary.recoveryGuardian, contact.address);
  assert.equal(first.summary.recoveryModule, pair.recovery);
  assert.equal(first.summary.replacementAt, '1000');
  assert.equal(first.summary.requireSpendingKey, true);
  assert.equal(first.summary.delay, '172800');
  assert.equal(first.review.intent.actions[0].operation, 'replaceFrozenGuardian');
  assert.ok(first.review.maxFee > first.review.guardian.maxSingleFee);
  await assert.rejects(prepareGuardianDevice(pair.client, plan, device), /permission/);
  await assert.rejects(prepareGuardianDevice(pair.client, plan, device, { ...permission }), /permission/);
  const other = pairGuardianRecovery(transport, pins, config);
  const approver = { ...device, role: 'approver', sign: (_, size) => bytes(56, size) };
  const firstContext = { client: pair.client, device, prepared: first, current: () => true, recoveryAction: permission };
  const secondContext = {
    client: other.client, device: approver, current: () => true, recoveryAction: await other.prepare('replace'),
  };
  async function scan(kind, value) {
    const parts = await encodeGuardianQr(firstContext, kind, value);
    let result;
    const reader = createGuardianQrReader(secondContext, kind, (record) => { result = record; });
    for (const part of parts) await reader.push(part);
    return result.value;
  }
  const card = await scan('plan', first.plan);
  assert.equal(card, first.plan);
  const second = await prepareGuardianDevice(other.client, card, approver, secondContext.recoveryAction);
  secondContext.prepared = second;
  const signed = await second.authorize(await scan('grant', await first.authorize()));
  const tx = decodeFrameTransaction(signed.raw);
  assert.deepEqual(tx.frames.map(f => f.mode), [3, 3, 1, 2, 2]);
  assert.equal(tx.frames.at(-1).data, permission.action.data);
  assert.equal(tx.frames.at(-1).target, user.address.toLowerCase());
  assert.equal(tx.frames.at(-1).value, 0n);
  assert.equal(signed.digest, first.review.signingHash);
  const r = first.review;
  const saved = {
    genesis: user.genesis, id: signed.id,
    frame: { signingHash: signed.digest, sender: user.address, nonce: r.nonce, rotation: r.rotation,
      currentOwner: r.currentOwner, successor: r.nextOwner, maxFee: r.maxFee, deployment: false },
  };
  s.replacementAt--;
  await assert.rejects(pair.client.resubmitExact(saved, signed.raw, assert.fail, undefined, r), /changed/);
  s.replacementAt++;
  assert.ok(!s.requests.includes('eth_sendRawTransaction'));
  const receipt = { transactionHash: signed.id, blockHash: bytes(23), status: '0x1' };
  const after = {
    blockHash: receipt.blockHash, deployed: true, nonce: r.nonce + 1n, rotation: r.rotation + 1n,
    commitment: r.nextOwner,
    guardian: {
      ...r.guardian, recovery: pair.recovery, singleGuardian: contact.address,
      approvalCommitment: r.nextApproval, approvalRotation: r.guardian.approvalRotation + 1n,
      frozen: false, replacementAt: 0n, recoveryEpoch: 8n,
    },
  };
  const confirm = (change) => confirmNativeAccountRotation(r, signed, receipt,
    () => ({ ...after, guardian: { ...after.guardian, ...change } }));
  assert.equal(await confirm({}), after.rotation);
  for (const change of [
    { frozen: true }, { recovery: previous.pair.recovery }, { recoveryEpoch: 7n },
    { delay: 0n }, { requireSpendingKey: false }, { recoveryConsent: bytes(22) },
  ]) await assert.rejects(confirm(change), /not confirmed/);
  s.previous = null;
  s.replacementAt = 0n;
  s.frozen = false;
  s.epoch++;
  assert.equal((await pair.inspect()).installed, true);
  await assert.rejects(permission.recheck(), /unavailable/);
});

test('thaw rejects changed policy, late reorg and any nonzero tip before releasing a grant', async () => {
  for (const change of [{ window: config.window + 1n }, { delay: config.delay + 1n }]) {
    const other = frozen({}, { ...config, ...change });
    await assert.rejects(other.pair.prepare('replace'), /unavailable/);
  }
  for (const override of [{ frozen: false, replacementAt: 0n }, { replacementAt: 0n }, { previous: null }])
    await assert.rejects(frozen(override).pair.prepare('replace'), /unavailable/);
  const { s, pair, review } = frozen();
  const permission = await pair.prepare('replace');
  const { review: prepared, plan } = await review(permission, { approve: () => { s.epoch++; return true; } });
  await assert.rejects(pair.client.prepare({ ...plan, fees: { ...fees, tip: 1n } }), /replacement/);
  await assert.rejects(pair.client.prepare({ ...plan, action: { ...plan.action, deadline: 999n } }), /replacement/);
  await assert.rejects(prepared.authorize(), /replacement|changed/);
  assert.ok(!s.requests.includes('eth_sendRawTransaction'));
});

test('new guardians must be able to release a completion before expiry, even after a review', async () => {
  const { pair, s } = fixture({ installed: false, approval: ZeroHash, guardianApproval: commit(opening(14)),
    guardianDelay: config.window - 1n });
  const enable = await pair.prepare('enable');
  s.guardianDelay++;
  await assert.rejects(enable.recheck(), /spending delay/);
  await assert.rejects(pair.prepare('enable'), /spending delay/);
  s.installed = true;
  assert.equal((await pair.prepare('freeze')).sender, config.guardian);
  s.installed = false;
  s.module = '0x';
  await assert.rejects(pair.prepare('deploy'), /spending delay/);
  const next = frozen({ guardianApproval: commit(opening(14)), guardianDelay: config.window + 1n });
  await assert.rejects(next.pair.prepare('replace'), /spending delay/);
  next.s.module = '0x';
  await assert.rejects(next.pair.prepare('deployReplacement'), /spending delay/);
});
