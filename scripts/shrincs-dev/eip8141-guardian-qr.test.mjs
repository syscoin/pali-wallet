import { prepareGuardianDevice } from '../../source/wallet/guardianDevice.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Interface, ZeroAddress, ZeroHash, decodeRlp, getBytes } from 'ethers';
import {
  prepareGuardianRequest,
  matchGuardianRequest,
} from '../../source/wallet/guardianRequest.mjs';
import { ownerCommitment } from './payment-frame.mjs';
import { bytes, fixture, input, pay, storage } from './eip8141-guardian-payment-fixture.mjs';
import { pair } from './eip8141-guardian-qr-fixture.mjs';
import { encodeGuardianQr, createGuardianQrReader } from '../../source/wallet/guardianQr.mjs';

function assertSharedPlan(frames, source, received, rotation) {
  const request = received.kind === 'request' ? JSON.parse(source) : undefined;
  const plan = JSON.parse(request?.plan ?? source);
  const packet = Buffer.from(frames.map(frame => frame.split(':').at(-1)).join(''), 'base64');
  const fields = decodeRlp(packet.subarray(32));
  if (plan.action.approver) {
    assert.deepEqual(plan.action.approver, plan.nextApprover);
    assert.equal(fields[12].length, 6);
    delete plan.action.approver;
  }
  for (const [key, index] of [['nextOwner', rotation + 1n], ['nextApprover', 1n]]) {
    const { publicKey, salt } = plan[key];
    assert.equal(packet.includes(getBytes(publicKey)), false);
    assert.equal(packet.includes(getBytes(salt)), false);
    plan[key] = ownerCommitment(5757n, index, salt, publicKey);
  }
  assert.deepEqual(fields.slice(5, 7), [plan.nextOwner, plan.nextApprover]);
  const encoded = JSON.stringify(plan);
  assert.equal(received.value, request ? JSON.stringify({ ...request, plan: encoded }) : encoded);
}

async function roundtrip(from, to, kind, value, grant) {
  const frames = await encodeGuardianQr(from, kind, value, grant);
  assert.ok(frames.every((frame) => frame.length <= 920));
  const seen = [];
  const reader = createGuardianQrReader(to, kind, (review) => seen.push(review));
  for (const part of frames.slice(1).reverse()) {
    await reader.push(part);
    await reader.push(part);
  }
  assert.equal(seen.length, 0);
  await Promise.all([reader.push(frames[0]), reader.push(frames[0])]);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].summary.recipient, pay.target);
  assert.equal(seen[0].summary.role, to.device.role);
  if (kind === 'plan' || kind === 'request')
    assertSharedPlan(frames, value, seen[0], kind === 'request' ? 2n : 1n);
  else assert.deepEqual(seen[0].value, value);
  assert.deepEqual(seen[0].grant, grant);
  assert.equal(seen[0].authorize, undefined);
  if (kind === 'signed') assert.equal(seen[0].summary.reviewOnly, true);
  return frames;
}

for (const compact of [true, false]) {
  test(`${
    compact ? 'compact' : 'stateless'
  } owner, companion and dual return use the exact reviewed payment`, async (t) => {
    const { first, second, grant, approval, signed } = await pair(compact);
    const plan = await roundtrip(first, second, 'plan', first.prepared.plan);
    const owner = await roundtrip(first, second, 'grant', grant);
    const combined = await roundtrip(first, second, 'plan', first.prepared.plan, grant);
    assert.ok(combined.length <= plan.length + owner.length);
    const companion = await roundtrip(second, first, 'approval', approval);
    const envelope = await roundtrip(second, first, 'signed', signed);
    assert.equal(plan.length, 1);
    assert.equal(owner.length, compact ? 1 : 10);
    assert.equal(owner.length, companion.length);
    t.diagnostic(
      JSON.stringify({
        parts: {
          plan: plan.length,
          owner: owner.length,
          combined: combined.length,
          companion: companion.length,
          envelope: envelope.length,
        },
      })
    );
  });
}

test('request re-import requires full matching details, not a digest or unscoped public plan', async () => {
  const { client, device, state, queue } = fixture();
  const request = await queue();
  const sender = { client, device, current: () => true };
  const receiver = { ...sender, device: { ...device, role: 'approver', sign: assert.fail } };
  assert.equal((await roundtrip(sender, receiver, 'request', request)).length, 1);
  await roundtrip(sender, sender, 'request', request);
  await assert.rejects(encodeGuardianQr(sender, 'request', state.guardian.queuedHash));
  await assert.rejects(encodeGuardianQr(sender, 'plan', JSON.parse(request).plan));
  state.timestamp += 604800n;
  await assert.rejects(encodeGuardianQr(sender, 'request', request));
});

test('mixed sessions, conflicting duplicates, malformed fragments, stale approvals and closed readers never complete', async () => {
  const { first, second, grant, signed, state } = await pair(true);
  const a = await encodeGuardianQr(second, 'signed', signed);
  const other = await pair(true);
  const b = await encodeGuardianQr(other.second, 'signed', other.signed);
  const seen = [];
  const r = createGuardianQrReader(first, 'signed', (v) => seen.push(v));
  assert.deepEqual(await r.push(a[0]), { received: 1, total: a.length });
  const corrupt = (s) => s.slice(0, -1) + (s.endsWith('A') ? 'B' : 'A');
  for (const part of [
    b[1],
    corrupt(a[0]),
    a[0].replace('PG1', 'PG2'),
    a[0].replace('1/', '0/'),
    a[0].replace('1/', '99/'),
    'x'.repeat(921),
    'bad',
  ])
    await assert.rejects(r.push(part), /Invalid/);
  r.close();
  for (const part of a) await r.push(part);
  const pending = createGuardianQrReader(second, 'grant', (v) => seen.push(v));
  const [code] = await encodeGuardianQr(first, 'grant', grant);
  const completed = pending.push(code);
  pending.close();
  await completed;
  assert.equal(seen.length, 0);
  await assert.rejects(encodeGuardianQr(first, 'grant', { ...grant, signature: bytes(4, 548) }));
  await assert.rejects(encodeGuardianQr(second, 'signed', { ...signed, raw: '0x1234' }));
  state.nonce++;
  await assert.rejects(createGuardianQrReader(second, 'grant', assert.fail).push(code));
});

test('wrong roles, genesis, local plans and private fields cannot be sent or accepted', async () => {
  const { first, second, grant, signed } = await pair(true);
  await assert.rejects(encodeGuardianQr(second, 'grant', grant));
  await assert.rejects(encodeGuardianQr(first, 'signed', signed));
  await assert.rejects(encodeGuardianQr(first, 'grant', { ...grant, seed: bytes(4) }));
  for (const change of [{ seed: bytes(4) }, { signature: bytes(4, 548) }, { signingHash: bytes(4) }, { genesis: bytes(4) }])
    await assert.rejects(encodeGuardianQr(first, 'plan', first.prepared.plan, { ...grant, ...change }));
  await assert.rejects(
    encodeGuardianQr(
      first,
      'plan',
      JSON.stringify({ ...JSON.parse(first.prepared.plan), privateKey: bytes(1) })
    )
  );
  assert.throws(() => createGuardianQrReader(first, 'grant', assert.fail));
  const [code] = await encodeGuardianQr(first, 'grant', grant);
  for (const change of [
    { address: pay.target },
    { chainId: 31337n },
    { initCodeHash: bytes(12) },
  ]) {
    const context = { ...second, device: { ...second.device, ...change } };
    await assert.rejects(createGuardianQrReader(context, 'grant', assert.fail).push(code));
  }
  assert.throws(() =>
    createGuardianQrReader(
      { ...second, device: { ...second.device, genesis: bytes(9) } },
      'grant',
      assert.fail
    )
  );
  await assert.rejects(
    createGuardianQrReader((await pair(true)).second, 'grant', assert.fail).push(code)
  );
});

test('single QR pairing is reciprocal, bound to trusted scope and returns public commitments only', async () => {
  const { device, client } = fixture();
  const owner = { device, client, current: () => true };
  const partner = { ...owner, device: { ...device, role: 'approver' } };
  const pairing = {
    rotation: 1n,
    current: { publicKey: bytes(21, 48), salt: bytes(20), nextSignatureBytes: 5777 },
    next: { publicKey: bytes(23, 48), salt: bytes(22), nextSignatureBytes: 548 },
  };
  for (const [from, to] of [
    [owner, partner],
    [partner, owner],
  ]) {
    const parts = await encodeGuardianQr(from, 'pair', pairing);
    assert.equal(parts.length, 1);
    const [code] = parts;
    const seen = [];
    await createGuardianQrReader(to, 'pair', (v) => seen.push(v)).push(code);
    assert.equal(seen[0].summary.sender, device.address);
    assert.equal(seen[0].summary.invitation, false);
    assert.equal(seen[0].summary.role, from.device.role);
    assert.deepEqual(seen[0].value.current, pairing.current);
    assert.equal(
      seen[0].value.commitment,
      ownerCommitment(device.chainId, 1n, bytes(20), bytes(21, 48))
    );
    assert.equal(
      seen[0].value.nextCommitment,
      ownerCommitment(device.chainId, 2n, bytes(22), bytes(23, 48))
    );
    await assert.rejects(createGuardianQrReader(from, 'pair', assert.fail).push(code));
    await assert.rejects(
      createGuardianQrReader(
        { ...to, device: { ...to.device, address: pay.target } },
        'pair',
        assert.fail
      ).push(code)
    );
  }
  const [invite] = await encodeGuardianQr(owner, 'pair', pairing);
  let introduction;
  await createGuardianQrReader(
    { ...partner, device: { ...partner.device, address: undefined, initCodeHash: undefined } },
    'pair',
    (v) => (introduction = v)
  ).push(invite);
  assert.equal(introduction.summary.invitation, true);
  assert.equal(introduction.summary.sender, device.address);
  for (const change of [
    { seed: bytes(22) },
    { current: { ...pairing.current, secret: bytes(9) } },
    { rotation: (1n << 64n) - 1n },
    { next: pairing.current },
    { next: ZeroHash },
    { next: bytes(23, 48) },
    { next: ownerCommitment(device.chainId, 1n, bytes(20), bytes(21, 48)) },
  ])
    await assert.rejects(encodeGuardianQr(owner, 'pair', { ...pairing, ...change }));
});

test('a recovery contact shares a distinct account card, without approval keys or permissions', async () => {
  const { device, client } = fixture();
  const owner = { client, device, current: () => true };
  const contact = {
    ...owner,
    device: { ...device, address: pay.target, initCodeHash: bytes(32), role: 'guardian' },
  };
  const codes = await encodeGuardianQr(contact, 'contact');
  assert.equal(codes.length, 1);
  let received;
  await createGuardianQrReader(owner, 'contact', (result) => (received = result)).push(codes[0]);
  assert.deepEqual(received.value, {
    chainId: device.chainId,
    genesis: device.genesis,
    address: pay.target,
    initCodeHash: bytes(32),
  });
  await assert.rejects(encodeGuardianQr(contact, 'contact', { opening: bytes(9) }));
  await assert.rejects(createGuardianQrReader(owner, 'pair', assert.fail).push(codes[0]));
  const [self] = await encodeGuardianQr(
    { ...owner, device: { ...device, role: 'guardian' } },
    'contact'
  );
  await assert.rejects(createGuardianQrReader(owner, 'contact', assert.fail).push(self));
  assert.throws(() => createGuardianQrReader(contact, 'contact', assert.fail));
  await assert.rejects(encodeGuardianQr(contact, 'grant', {}));
});

test('a delayed policy change presents its new terms and requires the exact reviewed record', async () => {
  const { client, device, vault, state } = fixture();
  const action = {
    kind: 'setGuardianPolicy',
    recovery: ZeroAddress,
    requireSpendingKey: false,
    approvalCommitment: ZeroHash,
    approvalRotation: 0n,
    delay: 0n,
    maxSingleFee: 0n,
  };
  const owner = { client, device, current: () => true };
  const partner = { ...owner, device: { ...device, role: 'approver' } };
  const q = await prepareGuardianRequest(
    client,
    { ...input, action: { kind: 'queueProtected', release: { ...input.action.release, action } } },
    device,
    vault
  );
  await q.authorize();
  const record = [...vault.records.values()][0];
  const saved = JSON.parse(record);
  assert.equal(saved.kind, 'setGuardianPolicy');
  assert.equal(saved.protected, false);
  assert.equal(saved.maxSingleFee, '0');
  assert.ok(!('recipient' in saved));
  Object.assign(state, {
    nonce: 4n,
    rotation: 2n,
    commitment: q.review.nextOwner,
    timestamp: 560n,
  });
  Object.assign(state.guardian, { queuedHash: q.summary.release.signingHash, readyAt: 560n });
  const received = [];
  const reader = createGuardianQrReader(partner, 'request', (value) => received.push(value));
  const parts = await encodeGuardianQr(owner, 'request', record);
  for (const code of parts) await reader.push(code);
  assertSharedPlan(parts, record, received[0], state.rotation);
  const { summary, value } = received[0];
  assert.equal(summary.kind, 'setGuardianPolicy');
  assert.equal(summary.approvalCommitment, ZeroHash);
  assert.equal(summary.guardian.delay, '60');
  assert.equal(summary.delay, '0');
  assert.equal(summary.requireSpendingKey, false);
  assert.equal(summary.authorization, 'dual');
  await assert.rejects(
    encodeGuardianQr(owner, 'request', JSON.stringify({ ...saved, delay: '3600' }))
  );
  await assert.rejects(encodeGuardianQr(owner, 'plan', saved.plan));
  owner.prepared = await matchGuardianRequest(client, device, vault);
  partner.prepared = await matchGuardianRequest(client, partner.device, storage(), {
    importRequest: value,
  });
  const grant = await owner.prepared.authorize();
  const accepted = [];
  const grants = createGuardianQrReader(partner, 'grant', (item) => accepted.push(item));
  for (const code of await encodeGuardianQr(owner, 'grant', grant)) await grants.push(code);
  assert.equal(accepted[0].summary.kind, 'setGuardianPolicy');
  const signed = await partner.prepared.authorize(accepted[0].value);
  const ret = createGuardianQrReader(owner, 'signed', (item) => accepted.push(item));
  for (const code of await encodeGuardianQr(partner, 'signed', signed)) await ret.push(code);
  assert.equal(accepted[1].value.raw, signed.raw);
  assert.equal(accepted[1].summary.kind, 'setGuardianPolicy');
});

test('a cancellation remains tied to the exact pending request, including a same-nonce replacement', async () => {
  const { client, device, state, queue } = fixture();
  const record = JSON.parse(await queue());
  state.timestamp--;
  const cancel = {
    ...JSON.parse(record.plan),
    action: { kind: 'cancelProtected', queuedHash: state.guardian.queuedHash },
    queued: false,
    expectedSigningHash: undefined,
  };
  const first = { client, device, current: () => true };
  const second = { ...first, device: { ...device, role: 'approver' } };
  first.prepared = await prepareGuardianDevice(client, cancel, device);
  const codes = await encodeGuardianQr(first, 'plan', first.prepared.plan);
  const scans = [];
  const read = createGuardianQrReader(second, 'plan', (result) => scans.push(result));
  for (const code of codes) await read.push(code);
  assert.equal(scans[0].summary.kind, 'cancelProtected');
  assert.equal(scans[0].summary.queuedHash, state.guardian.queuedHash);
  second.prepared = await prepareGuardianDevice(client, scans[0].value, second.device);
  const grant = await first.prepared.authorize();
  const parts = await encodeGuardianQr(first, 'grant', grant);
  const approve = createGuardianQrReader(second, 'grant', (result) => scans.push(result));
  for (const part of parts) await approve.push(part);
  const signed = await second.prepared.authorize(scans[1].value);
  const returned = createGuardianQrReader(first, 'signed', (result) => scans.push(result));
  for (const part of await encodeGuardianQr(second, 'signed', signed)) await returned.push(part);
  assert.equal(scans[2].summary.reviewOnly, true);
  assert.equal(scans[2].value.id, signed.id);
  state.guardian.queuedHash = bytes(15);
  await assert.rejects(encodeGuardianQr(first, 'plan', first.prepared.plan));
  const replay = async (kind, frames) => {
    const reader = createGuardianQrReader(second, kind, assert.fail);
    for (const frame of frames) await reader.push(frame);
  };
  await assert.rejects(replay('plan', codes));
  await assert.rejects(replay('grant', parts));
});

test('typed token requests round trip full terms and reject changed display units', async () => {
  const { client, device, state, vault } = fixture();
  const token = { address: pay.target, decimals: 6, symbol: 'TOKEN' };
  const transfer = new Interface(['function transfer(address,uint256)']);
  const action = {
    ...pay,
    value: 0n,
    data: transfer.encodeFunctionData('transfer', [bytes(9, 20), 1000001n]),
  };
  const first = { client, device: { ...device, token }, current: () => true };
  const second = { ...first, device: { ...first.device, role: 'approver' } };
  const q = await prepareGuardianRequest(
    client,
    { ...input, action: { kind: 'queueProtected', release: { ...input.action.release, action } } },
    first.device,
    vault
  );
  await q.authorize();
  Object.assign(state, {
    nonce: 4n,
    rotation: 2n,
    commitment: q.review.nextOwner,
    timestamp: 560n,
  });
  Object.assign(state.guardian, { queuedHash: q.summary.release.signingHash, readyAt: 560n });
  const record = [...vault.records.values()][0];
  const parts = await encodeGuardianQr(first, 'request', record);
  const read = async (device) => {
    const found = [];
    const scanner = createGuardianQrReader({ ...second, device }, 'request', (v) => found.push(v));
    for (const part of parts) await scanner.push(part);
    return found[0];
  };
  const reviewed = await read(second.device);
  assertSharedPlan(parts, record, reviewed, 2n);
  assert.equal(reviewed.summary.amount, '1.000001');
  assert.equal(reviewed.summary.recipient, bytes(9, 20));
  await assert.rejects(read({ ...second.device, token: { ...token, decimals: 18 } }));
});

test('paired recovery operations require independent local permissions and matching clocks', async () => {
  const { fixture, opening, commit, details, fees } = await import(
    './eip8141-guardian-recovery-fixture.mjs'
  );
  const approver = opening(5);
  for (const [kind, state, request] of [
    ['deploy', { installed: false, module: '0x' }],
    ['vote', { guardianApproval: commit(opening(14)) }, details],
    ['freeze', { guardianApproval: commit(opening(14)), delay: 60n, queuedHash: bytes(75), readyAt: 1050n }],
    ['enable', { freezeUntil: 999n }, {
      requireSpendingKey: true, delay: 0n, maxSingleFee: fees.maxFee, approver,
      approvalCommitment: ownerCommitment(5757n, 1n, approver.salt, approver.publicKey),
      approvalRotation: 1n,
    }],
    ['retire', { delay: 60n, ready: 1060n, queuedHash: bytes(75), readyAt: 1050n }, details],
    ['retire', { delay: 60n, freezeUntil: 605800n }],
  ]) {
    const left = fixture(state),
      right = fixture(state);
    const permission = await left.pair.prepare(kind, request);
    const { device, review } = await left.review(permission);
    const local = await right.pair.prepare(kind, request);
    const from = {
      client: left.pair.client,
      device,
      current: () => true,
      recoveryAction: permission,
    };
    const to = {
      client: right.pair.client,
      device: { ...device, role: 'approver' },
      current: () => true,
    };
    const parts = await encodeGuardianQr(from, 'plan', review.plan);
    async function scan(recoveryAction) {
      let result;
      const reader = createGuardianQrReader({ ...to, recoveryAction }, 'plan', (v) => {
        result = v;
      });
      for (const frame of parts) await reader.push(frame);
      return result;
    }
    await assert.rejects(scan(undefined));
    await assert.rejects(scan(permission));
    await assert.rejects(scan({ ...local }));
    const imported = await scan(local);
    assert.equal(imported.summary.recoveryAction, kind);
    assertSharedPlan(parts, review.plan, imported, review.review.rotation);
    assert.equal(imported.authorize, undefined);
    if (state.queuedHash) {
      assert.equal(imported.summary.cancelledQueuedHash, state.queuedHash);
      right.s.queuedHash = bytes(76);
      await assert.rejects(scan(await right.pair.prepare(kind, request)));
    }
    if (kind === 'enable') {
      assert.equal(imported.summary.freezeUntil, '999');
      right.s.freezeUntil = 0n;
      await assert.rejects(scan(await right.pair.prepare(kind, request)));
    }
    if (kind === 'retire') {
      assert.equal(imported.summary.approve, false);
      assert.equal(imported.summary.opensAt, String(state.ready ?? state.freezeUntil));
      assert.equal(imported.summary.proposal, permission.action.proposal);
      // A freeze can start independently while a proposal is still pending.
      Object.assign(right.s, { freezeUntil: 605799n, queuedHash: ZeroHash, readyAt: 0n });
      await assert.rejects(scan(await right.pair.prepare(kind, request)));
    }
  }
});

test('a surviving key approves the exact replacement locally, never by a paired plan', async () => {
  const { fixture, details } = await import('./eip8141-guardian-recovery-fixture.mjs');
  const { pair, review } = fixture({ ready: 1000n, delay: 60n });
  const recoveryAction = await pair.prepare('approve', details, 'owner');
  const { device, review: prepared } = await review(recoveryAction);
  assert.deepEqual(prepared.review.action.details, details);
  const context = { client: pair.client, current: () => true, device, recoveryAction };
  await assert.rejects(encodeGuardianQr(context, 'plan', prepared.plan));
});
