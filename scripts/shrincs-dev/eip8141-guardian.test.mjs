import {
  ZeroAddress,
  ZeroHash,
  dataSlice,
  getBytes,
  toBeHex,
  zeroPadValue,
  id,
  keccak256,
} from 'ethers';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { decodeFrameTransaction, frameSigningHash } from '../../source/wallet/eip8141Frame.mjs';
import {
  prepareNativeAccountDeployment,
  confirmNativeAccountRotation,
  prepareNativeAccountAction,
} from '../../source/wallet/eip8141NativeAccount.mjs';
import { guardianProposal, recoveryProgress } from '../../source/wallet/guardianRecoveryState.mjs';
import { projectNativeFrameIntent } from '../../source/wallet/nativeFrameIntent.mjs';

import {
  pairPrivateGuardianFrameRpc,
  requirePrivateFrameCustodyClient,
} from '../../source/wallet/eip8141PrivateRpc.mjs';
import { framePaymentTerms, frameReplacementFees } from '../../source/wallet/privateFrameReplacement.mjs';
import { block, genesis, header, privateRpc } from './eip8141-rpc-fixture.mjs';

import { fixture, config, details, implementationCode, pins, proxy } from './eip8141-guardian-recovery-fixture.mjs';
import { createFixtureSigner } from './development-signer.mjs';
import { ownerCommitment } from './payment-frame.mjs';

const bytes = (n, len = 32) => '0x' + n.toString(16).padStart(2, '0').repeat(len);
const open = (n) => ({ salt: bytes(n), publicKey: bytes(n, 48) });
const hash = (key, index) => ownerCommitment(5757n, index, key.salt, key.publicKey);
const disabled = {
  recovery: ZeroAddress,
  requireSpendingKey: false,
  approvalCommitment: ZeroHash,
  approvalRotation: 0n,
  delay: 0n,
  maxSingleFee: 0n,
};
const inactive = {
  ...disabled,
  queuedHash: ZeroHash,
  readyAt: 0n,
  frozen: false,
  freezeUntil: 0n,
};
const active = {
  ...inactive,
  recovery: bytes(12, 20),
  requireSpendingKey: true,
  approvalCommitment: hash(open(4), 5n),
  approvalRotation: 5n,
  maxSingleFee: 5000000000n,
};
const limits = {
  deploy: { execution: 64000n, state: 500000n },
  verify: { execution: 65536n },
  rotate: { execution: 128000n, state: 200000n },
  send: { execution: 200000n, state: 800000n },
};
const single = { ...limits, rotate: { execution: 64000n, state: 100000n } };
const creationCode = '0x60006000f3';
const base = {
  profile: { creationCode, creationCodeHash: keccak256(creationCode) },
  userSalt: bytes(9),
  initialOwner: open(1),
  owner: open(2),
  nextOwner: open(3),
  approver: open(4),
  nextApprover: open(5),
  signatureBytes: 548,
  approvalSignatureBytes: 5777,
  action: { kind: 'execute', target: bytes(6, 20), value: 7n, data: '0x' },
  limits,
  fees: { maxFee: active.maxSingleFee, tip: 0n },
  state: {
    nonce: 3n,
    rotation: 1n,
    commitment: hash(open(2), 1n),
    deployed: true,
    tankCredit: 10000000000n,
    timestamp: 500n,
    guardian: active,
  },
};
const prepare = (changes = {}) => prepareNativeAccountAction({ ...base, ...changes }, 5757n);
const mock = (state) => ({
  approve: () => true,
  observe: () => state,
  sign: (_, size) => bytes(7, size),
  verify: () => true,
  signApproval: (_, size) => bytes(8, size),
  verifyApproval: () => true,
});
const stateWith = (guardian) => ({
  ...base.state,
  guardian: { ...active, ...guardian },
});

test('an application call cannot target the account or its installed recovery module', () => {
  const { sender } = prepare().review;
  for (const target of [sender, active.recovery]) {
    const action = { ...base.action, target, data: id('freeze(uint256)').slice(0, 10) + bytes(0) };
    const release = { action, fees: base.fees, nextOwner: open(7), limits, signatureBytes: 564 };
    assert.throws(() => prepare({ action }), /explicit policy review/);
    assert.throws(() => prepare({
      state: stateWith({ delay: 60n }), limits: single,
      action: { kind: 'queueProtected', release },
    }), /explicit policy review/);
  }
  assert.equal(prepare().review.action.target, base.action.target);
});

test('the same address supports optional policy setup at birth or later', () => {
  const action = {
    ...active,
    kind: 'setGuardianPolicy',
    approver: base.approver,
  };
  const birth = {
    ...base.state,
    guardian: inactive,
    commitment: null,
    rotation: 0n,
    nonce: 0n,
    deployed: false,
  };
  const first = prepare({
    state: birth,
    owner: base.initialOwner,
    action,
    limits: single,
  }).review;
  const later = prepare({
    state: stateWith(inactive),
    action,
    limits: single,
  }).review;
  const normal = prepare({ state: stateWith(inactive), limits: single }).review;
  assert.equal(first.gasBudgets[0].executionGas, 10100n);
  assert.equal(normal.gasBudgets[0].executionGas, 30100n);
  for (const signatureBytes of [548, 564, 580, 5777]) {
    const minimum = signatureBytes === 5777 ? 80100n : 30100n;
    const priced = (execution) => prepare({
      signatureBytes,
      state: stateWith(inactive),
      limits: { ...single, proof: { execution, state: 0n } },
    });
    assert.throws(() => priced(minimum - 1n), /Insufficient zkSYS Frame proof gas/);
    assert.equal(priced(minimum).review.gasBudgets[0].executionGas, minimum);
  }
  assert.equal(first.sender, normal.sender);
  assert.equal(later.sender, first.sender);
  assert.equal(first.intent.actions[0].operation, 'setGuardianPolicy');
  assert.equal(later.gasBudgets.length, 4);
  assert.equal(
    prepare({ action: { kind: 'setGuardianPolicy', ...disabled } }).review.intent.actions[0].authorization,
    'dual'
  );
  for (const bad of [
    { maxSingleFee: 0n },
    { approvalRotation: 6n },
    { recovery: ZeroAddress },
    { approver: base.nextOwner, approvalCommitment: hash(base.nextOwner, 5n) },
  ])
    assert.throws(() => prepare({ state: stateWith(inactive), action: { ...action, ...bad } }));
  assert.throws(() => prepare({ state: { ...base.state, guardian: undefined }, action }), /guardian state/);
  assert.throws(() => prepare({ action: { kind: 'setRecoveryModule', module: ZeroAddress } }), /protected/);
});

test('one policy snapshot supplies both approval checks and the signed method', () => {
  const nextApproval = hash(base.nextApprover, 6n);
  const policy = {
    kind: 'setGuardianPolicy', recovery: active.recovery,
    requireSpendingKey: true, approvalRotation: 6n,
    approvalCommitment: nextApproval,
    delay: 0n, maxSingleFee: active.maxSingleFee,
  };
  const normal = prepare({ action: policy }).review;
  assert.equal(normal.action.approvalCommitment, normal.nextApproval);

  let keyReads = 0;
  const changingKey = {
    ...policy,
    get approvalCommitment() {
      return ++keyReads === 1 ? nextApproval : hash(open(42), 6n);
    },
  };
  const checked = prepare({ action: changingKey }).review;
  assert.equal(keyReads, 1);
  assert.equal(checked.signingHash, normal.signingHash);
  assert.equal(checked.action.approvalCommitment, checked.nextApproval);

  let methodReads = 0;
  const changingMethod = {
    ...base.action,
    approvalCommitment: hash(open(42), 6n),
    approvalRotation: 6n,
    recovery: active.recovery,
    requireSpendingKey: true,
    delay: 0n,
    maxSingleFee: active.maxSingleFee,
  };
  Object.defineProperty(changingMethod, 'kind', {
    enumerable: true,
    get() { return ++methodReads === 1 ? 'execute' : 'setGuardianPolicy'; },
  });
  const payment = prepare({ action: changingMethod }).review;
  assert.equal(methodReads, 1);
  assert.equal(payment.action.kind, 'execute');
  assert.equal(payment.signingHash, prepare().review.signingHash);
});

test('queued release and recovery details use the same nested snapshot', () => {
  const state = stateWith({ delay: 60n });
  const release = {
    action: { ...base.action }, fees: base.fees,
    nextOwner: open(7), limits, signatureBytes: 564,
  };
  let releaseReads = 0;
  Object.defineProperty(release.action, 'kind', {
    enumerable: true,
    get() { return ++releaseReads === 1 ? 'execute' : 'setGuardianPolicy'; },
  });
  const queued = prepare({
    state, limits: single,
    action: { kind: 'queueProtected', release },
  }).review;
  assert.equal(releaseReads, 1);
  assert.equal(queued.action.release.action.kind, 'execute');

  const { state: recovering, action } = decision(true, 'owner');
  const normal = prepare({ state: recovering, action }).review;
  const details = { ...action.details };
  let detailReads = 0;
  Object.defineProperty(details, 'nextCommitment', {
    enumerable: true,
    get() { return ++detailReads === 1 ? action.details.nextCommitment : bytes(99); },
  });
  const checked = prepare({ state: recovering, action: { ...action, details } }).review;
  assert.equal(detailReads, 1);
  assert.equal(checked.signingHash, normal.signingHash);
  assert.equal(checked.action.details.nextCommitment, action.details.nextCommitment);
});

test('two real fixture signers authorize one digest and both keys rotate on app revert', async () => {
  const wasm = await WebAssembly.compile(readFileSync(new URL('./private-signer.wasm', import.meta.url)));
  const ownerSigner = await createFixtureSigner(wasm, Buffer.alloc(48, 110), true, 'zksys');
  const approverSigner = await createFixtureSigner(wasm, Buffer.alloc(48, 111), false, 'zksys');
  const owner = { ...open(2), publicKey: ownerSigner.publicKey };
  const approver = { ...open(4), publicKey: approverSigner.publicKey };
  const state = {
    ...stateWith({ approvalCommitment: hash(approver, 5n) }),
    commitment: hash(owner, 1n),
  };
  const prepared = prepare({ owner, approver, state });
  const { review } = prepared;
  const seen = [];
  const sign = (key) => (digest, size) =>
    key.signPrepared((actual) => {
      assert.equal(actual, size);
      seen.push(digest);
      return getBytes(digest);
    });
  const verify = (key) => (digest, witness) => key.verifyProof(getBytes(digest), getBytes(witness));
  const signed = await prepared.authorize({
    ...mock(state),
    sign: sign(ownerSigner),
    verify: verify(ownerSigner),
    signApproval: sign(approverSigner),
    verifyApproval: verify(approverSigner),
  });
  assert.deepEqual(seen, [signed.digest, signed.digest]);
  const tx = decodeFrameTransaction(signed.raw);
  assert.equal(frameSigningHash(tx), review.signingHash);
  assert.equal(getBytes(signed.raw).length, prepared.encodedBytes);
  assert.deepEqual(
    tx.frames.map((f) => f.mode),
    [3, 3, 1, 2, 2]
  );
  const [a, b, v, r] = tx.frames;
  assert.deepEqual([a.executionGas, b.executionGas], [10100n, 80100n]);
  assert.equal(v.flags, 3);
  assert.equal(getBytes(v.data).length, 224);
  assert.equal(dataSlice(v.data, 80, 112), review.nextOwner);
  assert.equal(dataSlice(v.data, 192), review.nextApproval);
  assert.equal(dataSlice(r.data, 0, 4), id('rotateBoth(bytes32,bytes32)').slice(0, 10));
  const project = (frames) =>
    projectNativeFrameIntent({
      transaction: { ...tx, frames },
      account: review.sender,
      profile: review,
    });
  assert.equal(project(tx.frames).actions[0].authorization, 'dual');
  assert.equal(project([b, a, ...tx.frames.slice(2)]).kind, 'unknown');
  const receipt = {
    transactionHash: signed.id,
    blockHash: bytes(10),
    status: '0x0',
  };
  const after = {
    ...state,
    blockHash: receipt.blockHash,
    nonce: 4n,
    rotation: 2n,
    commitment: review.nextOwner,
  };
  await assert.rejects(
    confirmNativeAccountRotation(review, signed, receipt, () => after),
    /approval rotation/
  );
  after.guardian = {
    ...active,
    approvalCommitment: review.nextApproval,
    approvalRotation: 6n,
  };
  assert.equal(await confirmNativeAccountRotation(review, signed, receipt, () => after), 2n);
});

test('delayed payment binds a complete second review, exact nonce and release window', async () => {
  const state = stateWith({ delay: 60n });
  const release = {
    action: base.action,
    fees: base.fees,
    nextOwner: open(7),
    limits,
    signatureBytes: 564,
  };
  const queue = { kind: 'queueProtected', release };
  const request = prepare({ state, action: queue, limits: single });
  const { review } = request;
  assert.equal(review.action.release.nonce, 4n);
  assert.equal(review.action.release.action.value, 7n);
  const signed = await request.authorize({
    ...mock(state),
    signApproval: assert.fail,
  });
  assert.equal(
    dataSlice(decodeFrameTransaction(signed.raw).frames.at(-1).data, 4),
    review.action.signingHash
  );
  const waiting = {
    ...state,
    nonce: 4n,
    rotation: 2n,
    commitment: review.nextOwner,
    guardian: {
      ...state.guardian,
      queuedHash: review.action.signingHash,
      readyAt: 560n,
    },
  };
  const args = { ...release, owner: base.nextOwner, state: waiting };
  assert.throws(() => prepare(args), /window/);
  assert.throws(() => prepare({ ...args, action: queue, nextOwner: open(8) }), /queued/);
  const queuedHash = waiting.guardian.queuedHash;
  const action = { kind: 'cancelProtected', queuedHash };
  const cancel = prepare({ ...args, action });
  assert.equal(cancel.review.action.data, '0x8066b4f7' + queuedHash.slice(2));
  const signedCancel = await cancel.authorize(mock(waiting));
  const tx = decodeFrameTransaction(signedCancel.raw);
  tx.frames.at(-1).data = '0xdab68bbf';
  assert.notEqual(frameSigningHash(tx), cancel.review.signingHash);
  assert.equal(projectNativeFrameIntent({
    transaction: tx, account: tx.sender,
    profile: { chainId: 5757n, verifier: cancel.review.verifier },
  }).kind, 'unknown');
  for (const invalid of [undefined, ZeroHash, bytes(101)])
    assert.throws(() => prepare({ ...args, action: { ...action, queuedHash: invalid } }));
  const alternate = bytes(40);
  const replacement = prepare({
    ...args,
    state: { ...waiting, guardian: { ...waiting.guardian, queuedHash: alternate } },
    action: { ...action, queuedHash: alternate },
  });
  assert.notEqual(replacement.review.signingHash, cancel.review.signingHash);
  assert.equal(cancel.review.intent.actions[0].authorization, 'dual');
  const ready = { ...waiting, timestamp: 560n };
  const expired = { ...ready, timestamp: 560n + 7n * 86400n };
  assert.throws(() => prepare({ ...args, state: ready, fees: { ...base.fees, tip: 1n } }), /window/);
  assert.throws(() => prepare({ ...args, state: expired }), /window/);
  const final = prepare({ ...args, state: ready });
  assert.equal(final.review.signingHash, review.action.signingHash);
  await assert.rejects(final.authorize({ ...mock(expired), sign: assert.fail }), /window/);
  const success = await prepare({ ...args, state: ready }).authorize(mock({ ...ready, timestamp: 561n }));
  assert.equal(success.digest, review.action.signingHash);
  assert.throws(
    () =>
      prepare({
        state,
        action: { kind: 'queueProtected', signingHash: success.digest },
      }),
    /reviewed/
  );
});

test('one surviving role may recover during a freeze with a checked proposal and bounded fee', async () => {
  const { state, action } = decision(true, 'owner');
  Object.assign(state.guardian, { frozen: true, freezeUntil: 900n });
  assert.throws(() => prepare({ state }), /frozen/);
  assert.throws(() => prepare({ state, action: { ...action, proposal: bytes(13) } }), /decision/);
  for (const fees of [
    { maxFee: 1n, tip: 1n },
    { maxFee: active.maxSingleFee + 1n, tip: 0n },
  ])
    assert.throws(() => prepare({ state, action, fees }), fees.tip ? /decision/ : /fee/);
  for (const signer of ['owner', 'approver']) {
    const approval = signer === 'approver';
    const prepared = prepare({
      state,
      action: { ...action, signer },
      limits: single,
      ...(approval
        ? { owner: undefined, nextOwner: undefined }
        : { approver: undefined, nextApprover: undefined }),
    });
    const signed = await prepared.authorize({
      ...mock(state),
      ...(approval ? { sign: assert.fail } : { signApproval: assert.fail }),
    });
    const { frames } = decodeFrameTransaction(signed.raw);
    assert.equal(frames.length, 4);
    assert.equal(prepared.review.intent.actions[0].authorization, signer);
    assert.equal(
      dataSlice(frames[2].data, 0, 4),
      id(approval ? 'rotateApproval(bytes32)' : 'rotateCommitment(bytes32)').slice(0, 10)
    );
  }
});

test('each signer gets a current state check, distinct keys and sufficient rollover budget', async () => {
  assert.throws(() => prepare({ limits: single }), /rotation gas/);
  assert.throws(() => prepare({ nextApprover: base.owner }), /fresh/);
  assert.throws(
    () =>
      prepare({
        nextApprover: { ...base.nextApprover, salt: base.nextOwner.salt },
      }),
    /fresh/
  );
  await assert.rejects(
    prepare().authorize({
      ...mock(base.state),
      sign: assert.fail,
      signApproval: undefined,
    }),
    /approval signer/
  );
  let reads = 0;
  await assert.rejects(
    prepare().authorize({
      ...mock(base.state),
      signApproval: assert.fail,
      observe: () => (++reads === 1 ? base.state : stateWith({ frozen: true, freezeUntil: 600n })),
    }),
    /state changed/
  );
  assert.equal(reads, 2);
});

const { sender } = prepareNativeAccountDeployment(pins, base.userSalt, base.initialOwner, 5757n);
const tankCode = readFileSync(new URL('./eip8141-tank-runtime.hex', import.meta.url), 'utf8').trim();

test('5757 matches the reviewed Frame bootstrap CREATE2 address', () => {
  // Keep this independent of the imported deployment pins so a profile change requires review.
  assert.equal(sender, '0x264F5d630B6815bfa30B627f7Fd5A05E790CaE6D');
});

function rpcFixture() {
  const module = fixture({ epoch: 1n, now: 500n }, { ...config, account: sender });
  const { recovery } = module.pair;
  const { state, request } = privateRpc({
    chain: '0x167d',
    marker: '0xf720218fa28ba623de48c9dcd9154cc40bbd14e2ece3b88479e0ea898b23f720',
    code: proxy,
    deployed: true,
    nonce: '0x3',
    commitment: base.state.commitment,
    rotation: 1n,
    recoveryCode: module.s.module,
    moduleState: module.s,
    getters: {
      '0x0ee9bf14': recovery,
      '0xd4e4518a': 1n,
      '0x7432a553': 0n,
      '0x306d77a9': active.approvalCommitment,
      '0x9de0c164': 5n,
      '0xcde67a71': 0n,
      '0x033be7da': active.maxSingleFee,
      '0x2ec33363': 1n,
      '0x054f7d9c': 0n,
      '0x031530c8': ZeroHash,
      '0xdb8ce8a4': 0n,
    },
  });
  const read = async (method, params) => {
    if (method === 'eth_getBlockByHash' || method === 'eth_getBlockByNumber')
      return { ...(await request(method, params)), timestamp: '0x1f4', baseFeePerGas: '0x3e8' };
    if (method === 'eth_getCode' || method === 'eth_call')
      assert.deepEqual(params.at(-1), { blockHash: block, requireCanonical: true });
    if (method === 'eth_getCode') {
      if (params[0].toLowerCase() === pins.implementation) return implementationCode;
      if (params[0] === recovery) return state.recoveryCode;
      if (params[0].toLowerCase() === pins.gasTank.address) return tankCode;
    }
    if (method === 'eth_call') {
      const { to, data } = params[0];
      if (to.toLowerCase() === pins.gasTank.address) return toBeHex(10000000000n, 32);
      if (to !== sender) {
        if (to !== recovery) return module.transport(method, [{ to: recovery, data }, params[1]]);
        if (data === '0x' + id('account()').slice(2, 10))
          return zeroPadValue(state.moduleAccount ?? sender, 32);
        return module.transport(method, params);
      }
      assert.equal(to, sender);
      if (data in state.getters) {
        const value = state.getters[data];
        if (value === null) throw Error('Unavailable getter');
        return toBeHex(value, 32);
      }
    }
    return request(method, params);
  };
  return {
    state,
    discovery: pairPrivateGuardianFrameRpc(read, pins),
    client: pairPrivateGuardianFrameRpc(read, {
      ...pins, recovery, recoveryHash: module.pair.recoveryHash,
    }),
  };
}

test('a deployed single-key account requires its full fee cap even with prepaid credit', async () => {
  const { client, state } = rpcFixture();
  for (const getter of Object.keys(state.getters)) state.getters[getter] = 0n;
  const payment = { ...base, limits: single };
  const { review } = await client.prepare(payment);
  assert.equal(review.gasBudgets[0].executionGas, 30100n);
  const fees = { maxFee: review.maxGas * 1000n - 1n, tip: 0n };
  await assert.rejects(client.prepare({ ...payment, fees }), /fee cap does not fit/);
});

test('a guardian RPC checks CREATE2, proxy, module and all policy reads at one canonical block', async () => {
  for (const bad of [
    { implementationInitHash: ZeroHash },
    { creationCodeHash: ZeroHash },
    { implementationHash: ZeroHash },
  ])
    assert.throws(() => pairPrivateGuardianFrameRpc(assert.fail, { ...pins, ...bad }), /deployment/);
  const { client, state } = rpcFixture();
  assert.throws(() => requirePrivateFrameCustodyClient(client), /private Frame profile/);
  const prepared = await client.prepare(base);
  assert.equal(prepared.review.expectedFeeAsset, 'zkSYS');
  assert.equal(prepared.review.guardian.approvalRotation, 5n);
  state.getters['0x306d77a9'] = null;
  await assert.rejects(
    prepared.authorize({ ...mock(base.state), sign: assert.fail }),
    /Unavailable getter/
  );
  state.getters['0x306d77a9'] = active.approvalCommitment;
  const { recoveryCode, getters: { '0x0ee9bf14': installed } } = state;
  state.getters['0x0ee9bf14'] = bytes(22, 20);
  await assert.rejects(client.readAccount(sender), /Unexpected recovery module/);
  state.getters['0x0ee9bf14'] = installed;
  state.recoveryCode = '0x6002';
  await assert.rejects(client.readAccount(sender), /recovery module/);
  state.recoveryCode = recoveryCode;
  state.moduleAccount = active.recovery;
  await assert.rejects(client.readAccount(sender), /recovery module/);
  state.code = '0x6000';
  await assert.rejects(client.readAccount(sender), /bytecode/);
});

test('recovery decisions verify the installed module and reread the unfrozen proposal', async () => {
  const { client, state, discovery } = rpcFixture();
  state.moduleState.ready = 500n;
  state.moduleState.current = {
    ...details, epoch: state.moduleState.epoch,
    newRotation: base.state.rotation + 2n, approvalRotation: active.approvalRotation + 2n,
  };
  const { guardian, recoveryState: current } = await client.readAccount(sender);
  assert.equal(guardian.frozen, false);
  const action = {
    kind: 'decideRecovery', approve: true, signer: 'approver', module: guardian.recovery,
    epoch: current.epoch, proposal: current.proposal, opensAt: current.readyAt, details: current.details,
  };
  const args = { ...base, action };
  await assert.rejects(discovery.prepare(args), /Unexpected recovery module/);
  const prepared = await client.prepare(args);
  state.moduleState.current = { ...current.details, salt: bytes(42) };
  await assert.rejects(
    prepared.authorize({ ...mock(base.state), signApproval: assert.fail }), /decision/
  );
  await assert.rejects(client.prepare(args), /decision/);
  state.moduleState.current = null;
  await assert.rejects(client.prepare(args), /decision/);
});

test('dual receipt requires both successor commitments and both proof statuses', async () => {
  const { client, state } = rpcFixture();
  const prepared = await client.prepare(base);
  const { review } = prepared;
  const signed = await prepared.authorize(mock(base.state));
  const ref = {
    genesis,
    id: signed.id,
    frame: {
      sender,
      nonce: '3',
      rotation: 1,
      currentOwner: review.currentOwner,
      successor: review.nextOwner,
      maxFee: String(review.maxFee),
      signingHash: review.signingHash,
      deployment: false,
    },
  };
  await assert.rejects(client.lookupSaved(ref), /guardian review/);
  state.getters['0x9de0c164'] = 6n;
  await assert.rejects(
    client.resubmitExact(ref, signed.raw, assert.fail, undefined, review),
    /state changed/
  );
  assert.equal(state.sent, undefined);
  state.getters['0x9de0c164'] = 5n;
  const receipt = {
    type: '0x6',
    from: sender,
    payer: sender,
    transactionHash: signed.id,
    blockHash: block,
    blockNumber: header.number,
    status: '0x1',
    transactionIndex: '0x0',
    frameReceipts: Array.from({ length: 5 }, () => ({ status: '0x1' })),
  };
  Object.assign(state, {
    receipt,
    accepted: signed.id,
    nonce: '0x4',
    commitment: review.nextOwner,
    rotation: 2n,
    raw: signed.raw,
    transactions: [signed.id],
  });
  await assert.rejects(prepared.lookup(signed), /approval rotation/);
  state.getters['0x306d77a9'] = review.nextApproval;
  state.getters['0x9de0c164'] = 6n;
  const result = await prepared.lookup(signed);
  assert.equal(result.guardian.approvalRotation, 6n);
  assert.equal((await client.lookupSaved(ref, review)).rotation, 2n);
  assert.equal(result.intent.status, 'success');
  receipt.frameReceipts[1].status = '0x0';
  await assert.rejects(prepared.lookup(signed), /authorization or rotation/);
});

test('dual payment replacement retains both proof budgets and cannot reprice an exact queued digest', async () => {
  const { client } = rpcFixture();
  const prepared = await client.prepare({
    ...base,
    limits: { ...limits, verify: { execution: 65536n, state: 302940n } },
  });
  const signed = await prepared.authorize(mock(base.state));
  const tx = decodeFrameTransaction(signed.raw);
  const terms = framePaymentTerms(tx, false);
  assert.equal(terms.limits.approvalProof.execution, 80100n);
  const { review } = await client.prepare({
    ...base,
    ...terms,
    fees: { maxFee: 7500000000n, tip: 10n },
    approvalSignatureBytes: 564,
  });
  assert.ok(frameReplacementFees(tx, [tx], review).minMaxFee > 0n);
  const other = { ...tx, frames: tx.frames.map((f) => (f.mode === 1 ? { ...f, data: '0x' } : f)) };
  assert.throws(() => frameReplacementFees(tx, [tx, other], review), /roles/);
  assert.throws(
    () => frameReplacementFees(tx, [tx], { ...review, approvalSignatureBytes: undefined }),
    /roles/
  );
  assert.throws(
    () => frameReplacementFees(tx, [tx], { ...review, guardian: { ...active, delay: 1n } }),
    /queued/
  );
});

test('frozen replacement needs both keys, the exact active epoch and an unexpired freeze', async () => {
  const action = {
    kind: 'replaceFrozenGuardian',
    recovery: bytes(13, 20),
    epoch: 3n,
    deadline: 501n,
  };
  const state = stateWith({
    frozen: true, delay: 60n, recoveryEpoch: 3n, freezeUntil: 501n,
  });
  const request = prepare({ state, action });
  assert.equal(request.review.intent.actions[0].authorization, 'dual');
  const signed = await request.authorize(mock(state));
  const frames = decodeFrameTransaction(signed.raw).frames;
  assert.equal(frames.length, 5);
  assert.equal(dataSlice(frames.at(-1).data, 0, 4), '0xb912f49d');
  assert.throws(() => prepare({ state: { ...state, timestamp: 501n }, action }), /frozen|freeze|replacement/i);
  for (const delta of [
    { epoch: 4n }, { deadline: 500n }, { recovery: active.recovery },
  ]) {
    assert.throws(() => prepare({ state, action: { ...action, ...delta } }));
  }
  assert.throws(() => prepare({ state, action, fees: { ...base.fees, tip: 1n } }));
  assert.throws(() => prepare({ state, action: base.action }));
  assert.throws(() => prepare({ state: stateWith({ ...state.guardian, frozen: false }), action }));
  const changed = stateWith({ ...state.guardian, recoveryEpoch: 4n });
  await assert.rejects(
    prepare({ state, action }).authorize({ ...mock(changed), sign: assert.fail }),
    /changed after review/
  );
});

function decision(approve, signer, protectedAccount = true, requireSpendingKey = true) {
  const details = {
    nextCommitment: bytes(81), newRotation: 11n, epoch: 3n, salt: bytes(83),
    nextApproval: protectedAccount ? bytes(82) : ZeroHash,
    approvalRotation: protectedAccount ? 12n : 0n,
  };
  const account = prepareNativeAccountDeployment(base.profile, base.userSalt, base.initialOwner, 5757n);
  const proposal = guardianProposal(5757n, active.recovery, account.sender, details);
  return {
    state: {
      ...stateWith({
        ...(protectedAccount ? { delay: 60n } : disabled),
        recovery: active.recovery, requireSpendingKey, recoveryEpoch: 3n,
        recoveryDelay: 60n, recoveryWindow: 200n, singleGuardian: bytes(18, 20),
      }),
      recoveryState: { epoch: 3n, proposal, readyAt: 500n, expiresAt: 700n, details },
    },
    action: {
      kind: 'decideRecovery', module: active.recovery, epoch: 3n, proposal,
      opensAt: 500n, approve, details, ...(signer && { signer }),
    },
  };
}

test('a successful decision installs the reviewed replacement or removes the guardian in one transaction', async () => {
  for (const [approve, signer, protectedAccount, role] of [
    [true, 'approver', true, 'approver'], [true, 'owner', true, 'owner'],
    [true, 'owner', false, 'owner'], [false, undefined, true, 'dual'],
    [false, undefined, false, 'owner'],
  ]) {
    const { state, action } = decision(approve, signer, protectedAccount);
    const request = prepare({ state, action });
    const { review } = request;
    const signed = await request.authorize({
      ...mock(state),
      ...(role === 'owner' && { signApproval: assert.fail }),
      ...(role === 'approver' && { sign: assert.fail }),
    });
    const tx = decodeFrameTransaction(signed.raw);
    const app = tx.frames.at(-1);
    assert.equal(tx.frames.length, role === 'dual' ? 5 : 4);
    assert.equal(app.target, tx.sender);
    assert.equal(app.value, 0n);
    assert.equal(app.data, '0xebaa94e4' +
      [zeroPadValue(action.module, 32), toBeHex(3n, 32), action.proposal,
        toBeHex(action.opensAt, 32), toBeHex(approve ? 1n : 0n, 32)].map(v => v.slice(2)).join(''));
    const project = () => projectNativeFrameIntent({ transaction: tx, account: tx.sender, profile: review });
    assert.equal(project().actions[0].authorization, role);
    assert.equal(project().actions[0].approve, approve);
    tx.tip = 1n;
    assert.equal(project().kind, 'unknown');
    tx.tip = 0n;
    if (role !== 'owner') {
      app.data = app.data.slice(0, -1) + (approve ? '0' : '1');
      assert.equal(project().kind, 'unknown');
    }

    const receipt = { transactionHash: signed.id, blockHash: bytes(10), status: '0x1' };
    const rotated = {
      ...state, blockHash: receipt.blockHash, nonce: 4n,
      rotation: role === 'approver' ? 1n : 2n, commitment: review.nextOwner,
      guardian: {
        ...review.guardian, approvalCommitment: review.nextApproval,
        approvalRotation: state.guardian.approvalRotation + (role === 'owner' ? 0n : 1n),
      },
    };
    const d = action.details;
    const after = {
      ...rotated, recoveryState: null,
      ...(approve && { rotation: d.newRotation, commitment: d.nextCommitment }),
      guardian: {
        ...rotated.guardian, recoveryEpoch: 4n,
        ...(approve && { approvalCommitment: d.nextApproval, approvalRotation: d.approvalRotation }),
        ...(!approve || !protectedAccount ? { recovery: ZeroAddress, requireSpendingKey: false } : {}),
      },
    };
    const reconcile = (state) => confirmNativeAccountRotation(review, signed, receipt, () => state);
    assert.equal(await reconcile(after), after.rotation);
    await assert.rejects(reconcile({ ...after, commitment: bytes(72) }), /owner rotation/);
    for (const wrong of [
      { recoveryEpoch: 9n }, { frozen: true }, { queuedHash: bytes(64), readyAt: 800n },
      { approvalCommitment: bytes(73) },
    ]) await assert.rejects(reconcile({ ...after, guardian: { ...after.guardian, ...wrong } }), /confirmed/);
    await assert.rejects(reconcile(rotated), /confirmed/);
    receipt.status = '0x0';
    assert.equal(await reconcile(rotated), rotated.rotation);
  }
});

test('every mode has one exclusive completion window, immediate veto and no implicit freeze', () => {
  for (const dual of [false, true]) for (const required of [false, true]) {
    const { state, action } = decision(true, 'owner', dual, required);
    const veto = decision(false, undefined, dual, required);
    for (const now of [499n, 500n, 699n, 700n]) {
      state.timestamp = now;
      const open = now >= 500n && now < 700n;
      assert.deepEqual(recoveryProgress(state), {
        approvalOpen: required && open, completionOpen: !required && open,
        retirementOpen: true, expired: now >= 700n,
      });
      if (required && open) prepare({ state, action });
      else assert.throws(() => prepare({ state, action }), /decision/);
      const review = prepare({ state, action: veto.action }).review;
      assert.equal(review.intent.actions[0].authorization, dual ? 'dual' : 'owner');
    }
  }
});

test('decisions bind proposal details at each signature and freeze-only rejection binds its deadline', async () => {
  const { state, action } = decision(true, 'owner');
  const changed = (delta) => ({ ...state, recoveryState: { ...state.recoveryState, ...delta } });
  for (const delta of [
    { module: bytes(9, 20) }, { epoch: 4n }, { proposal: bytes(9) }, { opensAt: 499n },
    { approve: 1 }, { signer: undefined }, { signer: 'both' }, { details: undefined },
    { details: { ...action.details, nextApproval: bytes(64) } },
  ]) assert.throws(() => prepare({ action: { ...action, ...delta }, state }));
  assert.throws(() => prepare({ action, state: { ...state, recoveryState: undefined } }));
  assert.throws(() => prepareNativeAccountAction({ ...base, state, action }, 31337n), /decision/);
  assert.throws(() => prepare(decision(true, 'approver', false)));
  assert.throws(() => prepare(decision(false, 'owner')));
  assert.throws(() => prepare({ state, action, fees: { ...base.fees, maxFee: base.fees.maxFee + 1n } }));
  const no = decision(false);
  assert.throws(() => prepare({ ...no, fees: { ...base.fees, tip: 1n } }));
  const request = prepare(no);
  let count = 0;
  await assert.rejects(request.authorize({
    ...mock(state),
    observe: () => ++count === 1 ? state : changed({ proposal: bytes(9) }),
    signApproval: assert.fail,
  }), /decision/);
  assert.equal(count, 2);
  await assert.rejects(prepare({ state, action }).authorize({
    ...mock({ ...state, timestamp: 700n }), sign: assert.fail,
  }), /decision/);
  const freezeOnly = changed({ proposal: ZeroHash, readyAt: 0n, expiresAt: 0n, details: null });
  freezeOnly.guardian = { ...state.guardian, frozen: true, freezeUntil: 800n };
  const reject = { ...no.action, proposal: ZeroHash, details: null, opensAt: 800n };
  assert.throws(() => prepare({ ...no, state: freezeOnly }));
  assert.throws(() => prepare({ action: { ...reject, opensAt: 801n }, state: freezeOnly }));
  assert.equal(prepare({ action: reject, state: freezeOnly }).review.intent.actions[0].authorization, 'dual');
  freezeOnly.timestamp = 800n;
  freezeOnly.guardian.frozen = false;
  assert.throws(() => prepare({ action: reject, state: freezeOnly }), /decision/);
});
