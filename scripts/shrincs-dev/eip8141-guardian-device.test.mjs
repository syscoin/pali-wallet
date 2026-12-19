import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { createRetainedPrivateSigner } from '../../source/wallet/privateFreshCapability.ts';
import { unlockPrivateProfile } from '../../source/wallet/privateZksysProfile.ts';
import { privateFrameSlots } from '../../source/wallet/privateFrameSlots.ts';
import {
  Interface,
  ZeroAddress,
  ZeroHash,
  getBytes,
  toBeHex,
  toQuantity,
} from 'ethers';

import { encodeGuardianQr, createGuardianQrReader } from '../../source/wallet/guardianQr.mjs';
import { guardianEnrollment } from '../../source/wallet/guardianEnrollment.mjs';
import { prepareGuardianDevice } from '../../source/wallet/guardianDevice.mjs';
import { decodeFrameTransaction, frameSigningHash } from '../../source/wallet/eip8141Frame.mjs';
import {
  prepareNativeAccountDeployment,
} from '../../source/wallet/eip8141NativeAccount.mjs';
import {
  pairPrivateGuardianFrameRpc,
} from '../../source/wallet/eip8141PrivateRpc.mjs';
import { privateRpc, genesis, block } from './eip8141-rpc-fixture.mjs';
import { ownerCommitment } from './payment-frame.mjs';
import {
  fixture as recoveryFixture, config, details, implementationCode, pins as deployment, proxy,
} from './eip8141-guardian-recovery-fixture.mjs';
import { createFixtureSigner } from './development-signer.mjs';

const bytes = (n, length = 32) => '0x' + n.toString(16).padStart(2, '0').repeat(length);
const opening = (n) => ({ publicKey: bytes(n, 48), salt: bytes(n) });
const chainId = 5757n;
const tankCode = readFileSync(new URL('./eip8141-tank-runtime.hex', import.meta.url), 'utf8').trim();
const limits = {
  verify: { execution: 150000n, state: 500000n },
  rotate: { execution: 128000n, state: 200000n },
  send: { execution: 200000n, state: 800000n },
};
const fees = { maxFee: 9000000000n, tip: 0n };
const pay = { kind: 'execute', target: bytes(7, 20), data: '0x', value: 1000000000000000001n };
const commit = (key, index = 0n) => ownerCommitment(chainId, index, key.salt, key.publicKey);

function fixture(owner = opening(2), approver = opening(3), initialOwner = opening(1)) {
  const plan = {
    userSalt: bytes(8),
    initialOwner,
    owner,
    approver,
    nextOwner: opening(4),
    nextApprover: opening(5),
    signatureBytes: 548,
    approvalSignatureBytes: 548,
    action: pay,
    fees,
    limits,
  };
  const { sender: address, initCodeHash } = prepareNativeAccountDeployment(
    deployment,
    plan.userSalt,
    plan.initialOwner,
    chainId
  );
  const module = recoveryFixture({ epoch: 2n }, { ...config, account: address });
  const pins = { ...deployment, recovery: module.pair.recovery, recoveryHash: module.pair.recoveryHash };
  const { state, request } = privateRpc({
    chain: '0x167d',
    marker: '0xf720218fa28ba623de48c9dcd9154cc40bbd14e2ece3b88479e0ea898b23f720',
    credit: 0n,
    deployed: true,
    nonce: '0x3',
    rotation: 1n,
    commitment: commit(owner, 1n),
    code: proxy,
    delay: 0n,
    queued: ZeroHash,
    ready: 0n,
    now: 1000n,
    approval: commit(approver),
    freezeUntil: 0n,
  });
  async function transport(method, params) {
    if (method === 'eth_getBlockByNumber')
      return {
        ...(await request(method, params)),
        timestamp: toQuantity(state.now),
        baseFeePerGas: '0x3e8',
      };
    if (method === 'eth_getCode' || method === 'eth_call')
      assert.deepEqual(params.at(-1), { blockHash: block, requireCanonical: true });
    if (method === 'eth_getCode' && params[0].toLowerCase() === pins.gasTank.address) return tankCode;
    if (method === 'eth_getCode' && params[0].toLowerCase() === pins.implementation) return implementationCode;
    if (method === 'eth_getCode' && params[0] === pins.recovery) return module.s.module;
    if (method === 'eth_call') {
      const { to, data } = params[0];
      if (to.toLowerCase() === pins.gasTank.address) return toBeHex(state.credit, 32);
      if (to === pins.recovery) return module.transport(method, params);
      const reads = {
        '0x0ee9bf14': state.freezeUntil ? pins.recovery : ZeroAddress,
        '0xd4e4518a': 2n,
        '0x7432a553': state.freezeUntil,
        '0x306d77a9': state.approval,
        '0x9de0c164': 0n,
        '0xcde67a71': state.delay,
        '0x033be7da': fees.maxFee,
        '0x031530c8': state.queued,
        '0xdb8ce8a4': state.ready,
        '0x2ec33363': 1n,
        '0x054f7d9c': state.freezeUntil > state.now ? 1n : 0n,
      };
      if (data in reads) return toBeHex(reads[data], 32);
    }
    return request(method, params);
  }
  const device = (role, overrides = {}) => ({
    role,
    address,
    chainId,
    genesis,
    initCodeHash,
    current: (scope) => scope.role === role,
    approve: () => true,
    sign: (_, size) => bytes(44, size),
    verify: () => true,
    ...overrides,
  });
  const prepare = (role, input = plan, overrides = {}) =>
    prepareGuardianDevice(pairPrivateGuardianFrameRpc(transport, pins), input, device(role, overrides));
  return { plan, state, prepare, address, device, pins, client: pairPrivateGuardianFrameRpc(transport, pins) };
}

test('two independent WASM devices review and sign the same serialized transfer, with only public fields crossing', async () => {
  const wasm = await WebAssembly.compile(readFileSync(new URL('./private-signer.wasm', import.meta.url)));
  const first = await createFixtureSigner(wasm, Buffer.alloc(48, 116), true, 'zksys');
  const second = await createFixtureSigner(wasm, Buffer.alloc(48, 117), true, 'zksys');
  const { prepare, plan } = fixture(
    { ...opening(2), publicKey: first.publicKey, seed: 'fixture-private' },
    { ...opening(3), publicKey: second.publicKey }
  );
  const calls = [];
  const callbacks = (key, role) => ({
    current: (scope) => scope.role === role && scope.key.publicKey === '0x' + key.publicKey.toString('hex'),
    approve: (summary) => {
      assert.equal(summary.amount, '1.000000000000000001');
      assert.equal(summary.recipient, pay.target);
      assert.equal(summary.maximumFee, String(fees.maxFee));
      assert.equal(summary.estimatedFeeSource, 'SYS');
      assert.ok(Object.isFrozen(summary.guardian));
      calls.push(role + ' review');
      return true;
    },
    sign: (digest, size) =>
      key.signPrepared((actual) => {
        assert.equal(size, actual);
        calls.push(role + ' sign');
        return getBytes(digest);
      }),
    verify: (digest, proof) => key.verifyProof(getBytes(digest), getBytes(proof)),
  });
  const owner = await prepare('owner', plan, callbacks(first, 'owner'));
  assert.doesNotMatch(owner.plan, /seed|fixture-private|signature":/);
  const grant = JSON.parse(JSON.stringify(await owner.authorize()));
  await assert.rejects(owner.authorize(), /already consumed/);
  const invalid = await prepare('approver', owner.plan, callbacks(second, 'approver'));
  await assert.rejects(invalid.authorize({ ...grant, signature: bytes(11, 548) }), /Invalid owner grant/);
  const companion = await prepare('approver', owner.plan, callbacks(second, 'approver'));
  const signed = await companion.authorize(grant);
  assert.equal(frameSigningHash(decodeFrameTransaction(signed.raw)), grant.signingHash);
  assert.deepEqual(calls, ['owner review', 'owner sign', 'approver review', 'approver sign']);
});

test('each device checks its independent permission, live state and the exact payment before signing', async () => {
  const { prepare, plan, state } = fixture();
  for (const bad of [
    { address: pay.target },
    { chainId: 31337n },
    { initCodeHash: bytes(30) },
    { genesis: bytes(31) },
    { role: 'unexpected' },
  ])
    await assert.rejects(prepare('owner', plan, bad), /not enrolled/);
  const ready = await prepare('owner');
  const changed = JSON.parse(ready.plan);
  changed.action.value = '2';
  await assert.rejects(prepare('approver', JSON.stringify(changed)), /no longer matches/);
  await assert.rejects(
    prepare('owner', { ...plan, action: { ...pay, data: '0xdeadbeef' } }),
    /recognized transfer/
  );
  const denied = await prepare('owner', plan, { approve: () => false, sign: assert.fail });
  await assert.rejects(denied.authorize(), /declined/);
  const prepaid = await prepare('owner', plan, {
    approve: (summary) => {
      assert.equal(summary.estimatedFeeSource, 'SYS');
      state.credit = fees.maxFee;
      return true;
    },
    sign: assert.fail,
  });
  await assert.rejects(prepaid.authorize(), /review changed/);
  assert.equal((await prepare('owner')).summary.estimatedFeeSource, 'zkSYS');
  let permitted = true;
  const revoked = await prepare('owner', plan, {
    current: () => permitted,
    approve: () => {
      permitted = false;
      return true;
    },
    sign: assert.fail,
  });
  await assert.rejects(revoked.authorize(), /permission/);
  const stale = await prepare('owner', plan, {
    approve: () => {
      state.nonce = '0x4';
      return true;
    },
    sign: assert.fail,
  });
  await assert.rejects(stale.authorize(), /review changed/);
});

test('a queued policy change is reviewed in full and released only on its original digest', async () => {
  const { prepare, plan, state } = fixture();
  state.delay = 60n;
  const action = {
    kind: 'setGuardianPolicy',
    requireSpendingKey: false,
    recovery: ZeroAddress,
    approvalCommitment: ZeroHash,
    approvalRotation: 0n,
    delay: 0n,
    maxSingleFee: 0n,
  };
  const request = {
    ...plan,
    action: {
      kind: 'queueProtected',
      release: { action, limits, fees, nextOwner: opening(6), signatureBytes: 564 },
    },
  };
  await assert.rejects(prepare('approver', request), /not enrolled/);
  const queue = await prepare('owner', request);
  assert.equal(queue.summary.release.protected, false);
  assert.equal(queue.summary.release.maximumFee, String(fees.maxFee));
  assert.equal(queue.summary.delaySeconds, '60');
  const queued = await queue.authorize();
  assert.equal(decodeFrameTransaction(queued.raw).frames.length, 4);
  Object.assign(state, {
    nonce: '0x4',
    rotation: 2n,
    commitment: queue.review.nextOwner,
    queued: queue.summary.release.signingHash,
    ready: 1060n,
  });
  await assert.rejects(prepare('owner', queue.releasePlan), /window/);
  state.now = 1060n;
  const release = await prepare('owner', queue.releasePlan);
  assert.equal(release.summary.expiresAt, String(1060 + 7 * 86400));
  const partner = await prepare('approver', release.plan);
  const signed = await partner.authorize(await release.authorize());
  assert.equal(signed.digest, state.queued);
  const edited = JSON.parse(queue.releasePlan);
  edited.fees.maxFee = '999';
  await assert.rejects(prepare('owner', JSON.stringify(edited)), /window/);
});

test('a recognized token transfer shows its asset, exact amount and recipient', async () => {
  const { prepare, plan } = fixture();
  const token = { address: pay.target, symbol: 'TOKEN', decimals: 6 };
  const data = new Interface(['function transfer(address,uint256)']).encodeFunctionData('transfer', [
    bytes(8, 20),
    1000001n,
  ]);
  const payment = await prepare('owner', { ...plan, action: { ...pay, data, value: 0n } }, { token });
  assert.equal(payment.summary.amount, '1.000001');
  assert.equal(payment.summary.recipient, bytes(8, 20));
});

test('a surviving approver needs a locally reviewed decision with the exact replacement keys', async () => {
  const { pair, review } = recoveryFixture({ ready: 1000n });
  const permission = await pair.prepare('approve', details, 'approver');
  const { plan, device, review: prepared } = await review(permission, { sign: (_, size) => bytes(44, size) });
  const prepare = (role, action) => prepareGuardianDevice(pair.client, { ...plan, action }, { ...device, role }, permission);
  await assert.rejects(prepare('approver', { ...plan.action, details: undefined }), /full replacement/);
  await assert.rejects(prepare('owner', plan.action), /not enrolled/);
  assert.equal(prepared.summary.nextCommitment, details.nextCommitment);
  assert.ok((await prepared.authorize()).raw);
  await assert.rejects(
    prepare('approver', { ...plan.action, details: { ...details, epoch: 3n } }),
    /decision|differs/
  );
});

test('an owner can queue a transfer but only two roles can deliver, and eligibility expires', async () => {
  const { prepare, plan, state } = fixture();
  state.delay = 60n;
  const release = {
    action: pay,
    fees: { maxFee: 6000000000n, tip: 12n },
    limits,
    nextOwner: opening(6),
    signatureBytes: 564,
  };
  const queued = await prepare('owner', { ...plan, action: { kind: 'queueProtected', release } });
  assert.equal(queued.summary.release.recipient, pay.target);
  assert.equal(queued.summary.release.amount, '1.000000000000000001');
  assert.equal(queued.summary.release.priorityFeePerGas, '12');
  assert.equal(queued.summary.combinedFeeCap, '15000000000');
  assert.ok((await queued.authorize()).raw);
  Object.assign(state, {
    nonce: '0x4',
    rotation: 2n,
    commitment: queued.review.nextOwner,
    queued: queued.summary.release.signingHash,
    ready: 1060n,
  });
  state.now = 1060n;
  const owner = await prepare('owner', queued.releasePlan);
  const grant = await owner.authorize();
  assert.equal(grant.raw, undefined);
  const second = await prepare('approver', owner.plan, { sign: assert.fail });
  state.now += 604800n;
  await assert.rejects(second.authorize(grant), /window/);
});

test('an approval cannot be repurposed after device permission changes during journaling', async () => {
  const { prepare, state } = fixture();
  const owner = await prepare('owner');
  const grant = await owner.authorize();
  let active = true;
  const companion = await prepare('approver', owner.plan, { current: () => active });
  const signed = await companion.authorize(grant);
  await assert.rejects(
    companion.broadcast(signed, () => {
      active = false;
    }),
    /permission/
  );
  assert.equal(state.sent, undefined);
});

// Exercise the source worker with the JSON-only mobile transport and the
// pinned WASM file. No loopback or chain requests leave this test.
test('one master keeps 5757 role slots independent across a signed round trip and restore', async (t) => {
  const wasmUrl = new URL('./private-signer.wasm', import.meta.url);
  const wasmBytes = readFileSync(wasmUrl);
  const wasm = await WebAssembly.compile(wasmBytes);
  const verifier = await createFixtureSigner(wasm, Buffer.alloc(48, 70), false, 'zksys');
  const verify = (digest, proof) => verifier.verifyProof(getBytes(digest), getBytes(proof));
  const resolve = registerHooks({
    resolve(name, context, next) {
      return next(name === './freshP2mrHost' ? name + '.ts' : name, context);
    },
  });
  const before = globalThis.self;
  t.after(() => { resolve.deregister(); globalThis.self = before; });
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url.href, wasmUrl.href);
    return new Response(wasmBytes);
  });
  let raw = null, writes = 0, session = 0;
  const slots = privateFrameSlots({
    read: async () => raw,
    write: async (value) => { raw = value; },
    lock: (task) => task(),
  });
  const host = {
    current: () => {},
    crypto,
    frameSlots: slots,
    async createFresh(password, opts) {
      const channel = {
        postMessage(data) {
          if (data.op === 'guardianAuthorize') writes++;
          self.onmessage({ data: JSON.parse(JSON.stringify(data)) });
        },
        terminate() {},
      };
      globalThis.self = { postMessage: (data) => channel.onmessage({ data }) };
      await import('../../source/wallet/privateFreshWorker.ts?guardian=' + ++session);
      return createRetainedPrivateSigner(password, channel, opts);
    },
    async run({ type, secretKey, digest }) {
      const signer = await createFixtureSigner(wasm, Buffer.from(secretKey, 'hex'), false, 'zksys');
      if (type === 'deriveRegtestShrincsPayment') return { publicKey: signer.publicKey.toString('hex') };
      assert.equal(type, 'signRegtestShrincsPayment');
      return { signature: signer.sign(Buffer.from(digest, 'hex')).toString('hex') };
    },
  };
  const password = 'synthetic isolated account only';
  const fresh = await unlockPrivateProfile(host, password, '');
  const { backup } = fresh;
  await slots.save(backup, true);
  const original = await fresh.frameOwner(0);
  const key = (name, n = 0n, generation = 0n) => fresh.guardianOpening(name, generation, n);
  const birth = await key('owner'), owner = await key('owner', 1n), approver = await key('approver');
  const member = await key('guardian'), recovered = await key('owner', 0n, 1n);
  const all = [original, birth, owner, approver, member, recovered];
  assert.equal(new Set(all.map((k) => k.publicKey)).size, all.length);
  assert.equal(new Set(all.map((k) => k.salt)).size, all.length);
  const { plan, client, device, pins } = fixture(owner, approver, birth);
  plan.nextOwner = await key('owner', 2n);
  plan.nextApprover = await key('approver', 1n);
  const options = (role) => device(role, { generation: 0n, verify });
  const prepare = (account, role, payment) =>
    prepareGuardianDevice(client, payment, account.guardianDevice(client, options(role)));
  assert.throws(() => fresh.guardianDevice({ ...client }, options('owner')), /paired/);
  await assert.rejects(fresh.guardianDevice(client, options('owner')).sign(bytes(1), 548), /approval required/);
  await assert.rejects(prepareGuardianDevice(client, plan, fresh.guardianDevice(client, {
    ...options('owner'), generation: 1n,
  })), /permission/);
  let captured;
  await prepareGuardianDevice(client, plan, {
    ...options('owner'),
    current: (scope) => { captured = scope; return true; },
  });
  const unchanged = raw;
  const clone = JSON.parse(JSON.stringify(captured, (_, x) => typeof x === 'bigint' ? String(x) : x));
  const guard = fresh.guardianDevice(client, options('owner'));
  assert.equal(await guard.current(clone), false);
  assert.equal(await guard.current(structuredClone(captured)), false);
  const otherClient = fixture(owner, approver, birth).client;
  assert.equal(await fresh.guardianDevice(otherClient, options('owner')).current(captured), false);
  assert.equal(await guard.approve(captured.summary), false);
  assert.equal(raw, unchanged);
  assert.equal(writes, 0);
  const detached = fresh.guardianDevice(client, options('owner'));
  const unconsumed = await prepareGuardianDevice(client, plan, detached);
  assert.equal(await detached.approve(unconsumed.summary), true);
  await assert.rejects(detached.sign(unconsumed.review.signingHash, 548), /approval required/);
  const from = { client, device: fresh.guardianDevice(client, options('owner')), current: () => true };
  const to = { client, device: fresh.guardianDevice(client, options('approver')), current: () => true };
  async function exchange(a, b, kind, input) {
    let value;
    const reader = createGuardianQrReader(b, kind, (review) => { value = review.value; });
    const codes = await encodeGuardianQr(a, kind, input);
    if (kind === 'pair' || kind === 'grant') assert.equal(codes.length, 1);
    for (const part of codes) await reader.push(part);
    return value;
  }
  const local = { account: fresh, generation: 0n };
  const setup = await guardianEnrollment(client, {
    ...options('owner'), owner: local, approver: local, userSalt: plan.userSalt,
  });
  const enrollment = await exchange(to, from, 'pair', await setup.card('approver'));
  assert.deepEqual(enrollment.current, approver);
  const built = await setup.prepare({ action: pay, fees, limits });
  from.prepared = await prepareGuardianDevice(client, built, from.device);
  const scanned = await exchange(from, to, 'plan', from.prepared.plan);
  to.prepared = await prepareGuardianDevice(client, scanned, to.device);
  assert.equal(raw, unchanged);
  assert.equal(writes, 0);
  const grant = await exchange(from, to, 'grant', await from.prepared.authorize());
  assert.equal((await key('owner', 1n)).nextSignatureBytes, 564);
  assert.equal((await key('approver')).nextSignatureBytes, 548);
  assert.equal(await slots.next(backup, 0), 0);
  const signed = await to.prepared.authorize(grant);
  assert.equal((await exchange(to, from, 'signed', signed)).raw, signed.raw);
  assert.equal(frameSigningHash(decodeFrameTransaction(signed.raw)), grant.signingHash);
  assert.equal((await key('approver')).nextSignatureBytes, 564);
  assert.equal(writes, 2);
  fresh.close();
  const reopened = await unlockPrivateProfile(host, password, backup);
  for (const [role, n] of [['owner', 1n], ['approver', 0n]])
    assert.equal((await reopened.guardianOpening(role, 0n, n)).nextSignatureBytes, 564);
  const companion = await unlockPrivateProfile({ ...host, frameSlots: undefined }, password, backup);
  const desktop = { client, current: () => true, device: reopened.guardianDevice(client, options('owner')) };
  const mobile = { client, current: () => true, device: companion.guardianDevice(client, options('approver')) };
  const enrollmentFor = (account, approver) =>
    guardianEnrollment(client, {
      ...options('owner'), initialOwner: birth, userSalt: plan.userSalt,
      owner: account && { account, generation: 0n }, approver,
    });
  const companionSetup = await enrollmentFor(null, { account: companion, generation: 0n });
  const codes = await encodeGuardianQr(mobile, 'pair', await companionSetup.card('approver'));
  assert.equal(codes.length, 1);
  let reviewedPair;
  const reader = createGuardianQrReader(desktop, 'pair', (value) => { reviewedPair = value; });
  await reader.push(codes[0]);
  const paired = await enrollmentFor(reopened, { reviewedPair });
  const mixed = await paired.prepare({ action: pay, fees, limits });
  assert.equal(mixed.signatureBytes, 564);
  assert.equal(mixed.approvalSignatureBytes, 5777);
  assert.equal(writes, 2);
  desktop.prepared = await prepareGuardianDevice(client, mixed, desktop.device);
  mobile.prepared = await prepareGuardianDevice(
    client, await exchange(desktop, mobile, 'plan', desktop.prepared.plan), mobile.device
  );
  const authorization = await exchange(desktop, mobile, 'grant', await desktop.prepared.authorize());
  const complete = await mobile.prepared.authorize(authorization);
  assert.equal((await exchange(mobile, desktop, 'signed', complete)).raw, complete.raw);
  assert.equal((await reopened.guardianOpening('owner', 0n, 1n)).nextSignatureBytes, 580);
  assert.equal((await reopened.guardianOpening('approver', 0n, 0n)).nextSignatureBytes, 564);
  assert.equal((await companion.guardianOpening('approver', 0n, 0n)).nextSignatureBytes, 5777);
  assert.equal(writes, 3);
  companion.close();
  reopened.close();
  await slots.save(backup, false);
  const restored = await unlockPrivateProfile(host, password, backup);
  assert.equal((await restored.frameOwner(0)).publicKey, original.publicKey);
  assert.equal((await restored.guardianOpening('owner', 0n, 0n)).publicKey, birth.publicKey);
  assert.equal((await restored.guardianOpening('approver', 0n, 0n)).nextSignatureBytes, 5777);
  assert.equal((await restored.guardianOpening('owner', 1n, 0n)).nextSignatureBytes, 5777);
  const restoredSetup = await enrollmentFor(restored, { account: restored, generation: 0n });
  const portable = await restoredSetup.prepare({ ...enroll, recovery: pins.recovery, requireSpendingKey: true });
  assert.equal(portable.signatureBytes, 5777);
  assert.equal(portable.approvalSignatureBytes, 5777);
  assert.equal(portable.action.approvalCommitment, commit(plan.nextApprover, 1n));
  const a = await prepare(restored, 'owner', portable);
  const b = await prepare(restored, 'approver', a.plan);
  const result = await b.authorize(await a.authorize());
  assert.equal(frameSigningHash(decodeFrameTransaction(result.raw)), a.review.signingHash);
  assert.equal(writes, 3);
  restored.close();
});

const enroll = {
  protected: true, requireSpendingKey: false, recovery: ZeroAddress, delay: 60n,
  maxSingleFee: fees.maxFee, fees,
  limits: { ...limits, deploy: { execution: 120000n, state: 500000n } },
};

function setupFixture() {
  const f = fixture();
  const local = (keys) => ({
    generation: 0n,
    account: {
      guardianOpening(role, generation, index) {
        assert.equal(generation, 0n);
        return { ...opening(keys[role][Number(index)]), nextSignatureBytes: 548 };
      },
    },
  });
  const options = {
    ...f.device('owner'), userSalt: f.plan.userSalt,
    owner: local({ owner: [1,2,4,6] }),
    approver: local({ approver: [3,5] }),
  };
  const enrollWith = (overrides = {}) => guardianEnrollment(f.client, { ...options, ...overrides });
  return { ...f, local, options, enrollWith };
}

test('enrollment uses the same address at birth and later, with recovery, protection or both', async () => {
  for (const deployed of [false, true]) {
    const { enrollWith, state, address, prepare, pins } = setupFixture();
    state.approval = ZeroHash;
    if (!deployed) Object.assign(state, { deployed, code: '0x', nonce: '0x0' });
    const setup = await enrollWith();
    assert.equal((await setup.card('owner')).rotation, deployed ? 1n : 0n);
    for (const [protect, recovery] of [[false,pins.recovery],[true,ZeroAddress],[true,pins.recovery]]) {
      const plan = await setup.prepare({
        ...enroll, protected: protect, recovery, requireSpendingKey: recovery !== ZeroAddress,
        delay: protect ? 60n : 0n, maxSingleFee: protect ? fees.maxFee : 0n,
      });
      assert.equal(plan.approver, undefined);
      assert.equal(plan.action.approvalCommitment, protect ? commit(opening(3)) : ZeroHash);
      const review = await prepare('owner', plan);
      assert.equal(review.summary.sender, address);
      assert.equal(review.summary.authorization, 'owner');
      assert.equal(review.summary.protected, protect);
      assert.equal(review.summary.recovery, recovery);
      assert.equal(review.review.factory !== null, !deployed);
      assert.equal(review.review.signingHash, plan.expectedSigningHash);
    }
    await assert.rejects(setup.prepare({ ...enroll, recovery: bytes(11,20) }), /recovery module/);
    await assert.rejects(setup.prepare({ ...enroll, maxSingleFee: 0n }), /guardian policy/);
    assert.equal(state.sent, undefined);
  }
});

test('a companion card binds its current opening and successor commitment to its account and installed role', async () => {
  const { client, device, enrollWith, state } = setupFixture();
  const ctx = (role) => ({ client, device: device(role), current: () => true });
  const companion = await enrollWith({ owner: undefined });
  const codes = await encodeGuardianQr(ctx('approver'), 'pair', await companion.card('approver'));
  let reviewedPair;
  await createGuardianQrReader(ctx('owner'), 'pair', (read) => { reviewedPair = read; }).push(codes[0]);
  const owner = await enrollWith({ approver: { reviewedPair } });
  await assert.rejects(owner.card('approver'), /local Pali/);
  await assert.rejects(enrollWith({ approver: { reviewedPair, generation: 0n } }), /identity/);
  await assert.rejects(enrollWith({ genesis: bytes(4) }), /deployment/);
  await assert.rejects(enrollWith({ address: bytes(4, 20) }), /birth/);
  await assert.rejects(enrollWith({ owner: undefined, userSalt: bytes(4) }), /birth/);
  await assert.rejects(enrollWith({ initCodeHash: bytes(4) }), /birth/);
  await assert.rejects(enrollWith({ chainId: 31337n }), /deployment/);
  await assert.rejects(owner.prepare({ ...enroll, action: pay }), /explicit/);
  await assert.rejects(enrollWith({ owner: { reviewedPair } }), /identity/);
  const corrupt = structuredClone(reviewedPair);
  corrupt.value.current.salt = bytes(37);
  await assert.rejects(enrollWith({ approver: { reviewedPair: corrupt } }), /pairing/);
  const changed = structuredClone(reviewedPair);
  changed.value.nextCommitment = bytes(37);
  await assert.rejects(enrollWith({ approver: { reviewedPair: changed } }), /pairing/);
  const plan = await owner.prepare(enroll);
  assert.equal(plan.nextApprover, reviewedPair.value.nextCommitment);
  assert.equal('approver' in plan.action, false);
  assert.equal(plan.action.approvalRotation, 1n);
  assert.equal(plan.action.approvalCommitment, commit(opening(5),1n));
  const first = await prepareGuardianDevice(client, plan, device('owner'));
  const second = await prepareGuardianDevice(client, first.plan, device('approver'));
  assert.equal((await second.authorize(await first.authorize())).digest, plan.expectedSigningHash);
  const noGeneration = await enrollWith({ approver: { reviewedPair: structuredClone(reviewedPair) } });
  assert.equal((await noGeneration.prepare(enroll)).expectedSigningHash, plan.expectedSigningHash);
  state.approval = commit(opening(23));
  await assert.rejects(owner.prepare(enroll), /installed role/);
  assert.equal(state.sent, undefined);
});

test('reconfiguring a delayed policy and scheduling a payment both reserve the second owner successor', async () => {
  const { enrollWith, state, local, prepare } = setupFixture();
  const setup = await enrollWith();
  const replacement = await enrollWith({ nextApprover: local({ approver:[11,12] }) });
  assert.equal((await replacement.card('nextApprover')).current.publicKey, opening(11).publicKey);
  const direct = await replacement.prepare(enroll);
  assert.equal(direct.action.approvalCommitment, commit(opening(11)));
  await assert.rejects(prepare('owner', direct), /Confirm a new approval key/);
  state.delay = 60n;
  await assert.rejects(setup.prepare(enroll), /queue terms/);
  const queue = { fees, limits };
  const payment = await setup.prepare({ action: pay, fees, limits, queue });
  assert.deepEqual(payment.action.release.nextOwner, opening(6));
  assert.equal((await prepare('owner', payment)).summary.release.recipient, pay.target);
  const disable = await setup.prepare({
    ...enroll, protected: false, maxSingleFee: 0n, delay: 0n, queue,
  });
  assert.equal(disable.action.release.action.approvalCommitment, ZeroHash);
  await assert.rejects(setup.prepare({
    ...enroll, queue: { fees: { ...fees, tip: 1n }, limits },
  }), /fee or tip policy/);
  const plan = await replacement.prepare({ ...enroll, queue });
  assert.equal(plan.action.release.action.approvalCommitment, commit(opening(11)));
  assert.deepEqual(plan.approver, opening(3));
  await assert.rejects(prepare('owner', plan), /Confirm a new approval key/);
  const request = await prepare('owner', await setup.prepare({ ...enroll, queue }));
  assert.equal(request.summary.release.approvalCommitment, commit(opening(5), 1n));
  const queued = request.summary.release.signingHash;
  Object.assign(state, {
    nonce: '0x4', rotation: 2n, commitment: request.review.nextOwner, queued, ready: 1060n,
  });
  await assert.rejects(prepare('owner', request.releasePlan), /window/);
  state.now = 1060n;
  const owner = await prepare('owner', request.releasePlan);
  const buddy = await prepare('approver', owner.plan);
  assert.equal((await buddy.authorize(await owner.authorize())).digest, queued);
  assert.equal(state.sent, undefined);
});

test('a cancellation reads the pending hash by account and requires both current keys immediately', async () => {
  const { state, prepare, enrollWith } = setupFixture();
  const setup = await enrollWith();
  const cancel = { action: { kind: 'cancelProtected' }, fees, limits };
  await assert.rejects(setup.prepare(cancel), /No active/);
  Object.assign(state, { delay: 60n, queued: bytes(34), ready: state.now + 60n });
  const ownerOnly = await enrollWith({ approver: undefined });
  await assert.rejects(ownerOnly.prepare(cancel), /Missing Guardian role/);
  await assert.rejects(setup.prepare({ ...cancel, queue: { fees, limits } }), /queue terms/);
  const plan = await setup.prepare(cancel);
  assert.equal(plan.action.queuedHash, state.queued);
  await assert.rejects(setup.prepare({
    ...cancel, action: { ...cancel.action, queuedHash: bytes(99) },
  }), /request changed/);
  const first = await prepare('owner', plan);
  assert.equal(first.summary.queuedHash, state.queued);
  assert.equal(first.summary.authorization, 'dual');
  const grant = await first.authorize();
  assert.equal(grant.raw, undefined);
  const second = await prepare('approver', first.plan);
  const signed = await second.authorize(grant);
  assert.equal(signed.digest, plan.expectedSigningHash);
  const stale = await prepare('approver', first.plan);
  state.queued = bytes(32);
  await assert.rejects(stale.authorize(grant), /changed after review/);
  const replacement = await setup.prepare(cancel);
  assert.notEqual(replacement.expectedSigningHash, grant.signingHash);
  await assert.rejects((await prepare('approver', replacement)).authorize(grant), /owner grant/);
  state.now = state.ready + 604800n;
  await assert.rejects(setup.prepare(cancel), /window/);
  assert.equal(state.sent, undefined);
});

test('a scanned action cannot stand in for local recovery permission', async () => {
  const { enrollWith, address, state } = setupFixture();
  const setup = await enrollWith();
  state.freezeUntil = state.now + 604800n;
  const action = { kind: 'decideRecovery', approve: true, signer: 'approver', proposal: bytes(12) };
  await assert.rejects(setup.prepare({ action, fees, limits }), /typed Guardian/);
  await assert.rejects(setup.prepare({ recoveryAction: { sender: address, action }, fees, limits }), /local Guardian/);
  await assert.rejects(setup.prepare({ action: pay, fees, limits }), /unavailable/);
  await assert.rejects(setup.prepare(enroll), /unavailable/);
  assert.equal(state.sent, undefined);
});
