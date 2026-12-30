import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AbiCoder, ZeroHash, id, toQuantity,
} from 'ethers';

import {
  NATIVE_ACCOUNT_FACTORY, prepareNativeAccountAction, prepareNativeAccountDeployment,
} from '../../source/wallet/eip8141NativeAccount.mjs';
import { decodeFrameTransaction } from '../../source/wallet/eip8141Frame.mjs';
import { guardianDeployment } from '../../source/wallet/guardianDeployment.mjs';
import { guardianProposal, readRecoveryState } from '../../source/wallet/guardianRecoveryState.mjs';
import { projectNativeFrameIntent } from '../../source/wallet/nativeFrameIntent.mjs';
import {
  nevmGuardianDeployment, NEVM_GUARDIAN_PROFILE, NEVM_GUARDIAN_TIP,
} from '../../source/wallet/nevmGuardianDeployment.mjs';
import {
  isNevmGuardianProfile, loadNevmProfile,
} from '../../source/wallet/nevmFrameProfile.mjs';
import { ownerCommitment } from './payment-frame.mjs';

const genesis = new Map([
  [57, '0x2112327cad6deec6ada8bd7e5d33d263b57742a8495f3b641faa326b55b1c666'],
  [5700, '0x5fb22cd4425cea75d2ddaf5fbafb247bb682f407575c599d954b811214c3617c'],
]);
const blockHash = '0x' + '42'.repeat(32);
const bytes = (n, length = 32) => '0x' + n.toString(16).padStart(2, '0').repeat(length);
const opening = (n) => ({ publicKey: bytes(n, 48), salt: bytes(n) });
const commitment = (chainId, n, rotation) =>
  ownerCommitment(BigInt(chainId), rotation, opening(n).salt, opening(n).publicKey);
const limits = {
  proof: { execution: 10100n, state: 0n },
  approvalProof: { execution: 10100n, state: 0n },
  verify: { execution: 65536n, state: 300000n },
  rotate: { execution: 128000n, state: 200000n },
  send: { execution: 200000n, state: 800000n },
};
const abi = AbiCoder.defaultAbiCoder();

async function profileFor(chainId, accountProfile = NEVM_GUARDIAN_PROFILE) {
  const pins = { enabled: true, chainId, genesisHash: genesis.get(chainId), accountProfile };
  const request = async (method, params) => {
    if (method === 'eth_chainId') return toQuantity(chainId);
    if (method === 'eth_getFrameStatus') return {
      chainId: toQuantity(chainId), genesisHash: pins.genesisHash, active: true,
      blockHash, blockNumber: '0x1', type: '0x6', frameProfile: 'eip8141',
      frameFeeAsset: { kind: 'nativeSys' },
    };
    assert.equal(method, 'eth_getBlockByNumber');
    return params[0] === '0x0'
      ? { number: '0x0', hash: pins.genesisHash }
      : { number: '0x1', hash: blockHash, baseFeePerGas: toQuantity(1000n) };
  };
  return { pins, request, profile: await loadNevmProfile(request, pins) };
}

function accountOptions(profile) {
  const chainId = profile.chainId;
  const guardian = {
    recovery: bytes(12, 20), requireSpendingKey: true,
    approvalCommitment: commitment(chainId, 4, 5n), approvalRotation: 5n,
    delay: 60n, maxSingleFee: 10n ** 16n,
    queuedHash: ZeroHash, readyAt: 0n, frozen: false, freezeUntil: 0n,
    recoveryEpoch: 3n, recoveryDelay: 60n, recoveryWindow: 200n,
    singleGuardian: bytes(13, 20),
  };
  return {
    profile, userSalt: bytes(9), initialOwner: opening(1),
    owner: opening(2), nextOwner: opening(3),
    approver: opening(4), nextApprover: opening(5),
    signatureBytes: 548, approvalSignatureBytes: 548,
    limits, fees: { maxFee: 10n ** 15n, tip: NEVM_GUARDIAN_TIP },
    action: { kind: 'execute', target: bytes(6, 20), value: 7n, data: '0x' },
    state: {
      deployed: true, nonce: 3n, rotation: 1n,
      commitment: commitment(chainId, 2, 1n),
      timestamp: 500n, baseFee: 1000n, guardian,
    },
  };
}

for (const chainId of genesis.keys()) {
  test(`NEVM ${chainId} Guardian opt-in is chain-bound and cannot be selected by default`, async () => {
    const { pins, request, profile } = await profileFor(chainId);
    const ordinary = await loadNevmProfile(request, { ...pins, accountProfile: undefined });
    assert.equal(isNevmGuardianProfile(profile, BigInt(chainId)), true);
    assert.equal(isNevmGuardianProfile(profile, chainId === 57 ? 5700n : 57n), false);
    assert.equal(isNevmGuardianProfile(ordinary, BigInt(chainId)), false);
    assert.equal(profile.creationCode, nevmGuardianDeployment.creationCode);
    assert.equal(profile.creationCodeHash, nevmGuardianDeployment.creationCodeHash);
    const opts = accountOptions(profile);
    const selected = prepareNativeAccountDeployment(profile, opts.userSalt, opts.initialOwner, profile.chainId);
    const standard = prepareNativeAccountDeployment(ordinary, opts.userSalt, opts.initialOwner, profile.chainId);
    // Both profiles must match the reviewed CREATE2 vectors, even if their addresses remain distinct.
    assert.deepEqual([standard.sender, selected.sender], chainId === 57
      ? ['0xbBB485228790309291f166927E6b958DbEE9aE2a', '0xD730EE04CEEA77C1765115E5612f22a633009165']
      : ['0x7117a925b91F5395B5f5fEC1428941AfF09d4Ce9', '0xDd9b7188C2E1DEE84313DBb2A35309F7be6518c5']);
    assert.throws(() => prepareNativeAccountAction({
      ...opts, profile: { ...profile },
    }, profile.chainId), /Unsupported native account chain/);
    await assert.rejects(loadNevmProfile(request, { ...pins, enabled: false }), /disabled/);
    await assert.rejects(loadNevmProfile(request, { ...pins, accountProfile: 'unreviewed' }), /Unknown NEVM account profile/);
  });

  test(`NEVM ${chainId} Guardian fee cap covers the initial and fresh base fee without repricing`, async () => {
    const { profile } = await profileFor(chainId);
    const opts = accountOptions(profile);
    const queue = {
      kind: 'queueProtected',
      release: {
        action: opts.action, fees: { maxFee: 10n ** 15n, tip: 100000n },
        nextOwner: opening(7), limits, signatureBytes: 548,
      },
    };
    const input = { ...opts, action: queue, limits: {
      ...limits, rotate: { execution: 64000n, state: 100000n },
    } };
    const baseline = prepareNativeAccountAction(input, profile.chainId);
    const gas = baseline.review.maxGas;
    const cap = (profile.baseFee + NEVM_GUARDIAN_TIP) * gas;
    assert.equal(baseline.review.tip, NEVM_GUARDIAN_TIP);
    assert.equal(baseline.review.accountProfile, NEVM_GUARDIAN_PROFILE);
    assert.equal(baseline.review.intent.actions[0].operation, 'queueProtected');
    assert.throws(() => prepareNativeAccountAction({
      ...input, fees: { maxFee: cap - 1n, tip: NEVM_GUARDIAN_TIP },
    }, profile.chainId), /fee cap cannot pay/);
    assert.throws(() => prepareNativeAccountAction({
      ...input, state: { ...input.state, baseFee: profile.baseFee + 1n },
      fees: { maxFee: cap, tip: NEVM_GUARDIAN_TIP },
    }, profile.chainId), /fee cap cannot pay/);
    for (const tip of [0n, NEVM_GUARDIAN_TIP + 1n])
      assert.throws(() => prepareNativeAccountAction({
        ...input, fees: { maxFee: 10n ** 15n, tip },
      }, profile.chainId), /fee or tip policy/);

    const fees = { maxFee: cap, tip: NEVM_GUARDIAN_TIP };
    const prepared = prepareNativeAccountAction({ ...input, fees }, profile.chainId);
    fees.maxFee = 10n ** 15n;
    fees.tip = 0n;
    let signatures = 0;
    await assert.rejects(prepared.authorize({
      approve: () => true,
      observe: () => ({ ...input.state, baseFee: profile.baseFee + 1n }),
      sign: () => { signatures++; return bytes(90, 548); },
      verify: () => true,
    }), /fee cap cannot pay/);
    assert.equal(signatures, 0);

    const withoutPrice = { ...input.state };
    delete withoutPrice.baseFee;
    for (const baseFee of [undefined, null, '0x3e8', -1n, 1n << 256n]) {
      assert.throws(() => prepareNativeAccountAction({
        ...input, state: { ...input.state, baseFee },
      }, profile.chainId), /current NEVM base fee/);
    }
    const stale = prepareNativeAccountAction(input, profile.chainId);
    await assert.rejects(stale.authorize({
      approve: () => true,
      observe: () => withoutPrice,
      sign: () => { signatures++; return bytes(90, 548); },
      verify: () => true,
    }), /current NEVM base fee/);
    assert.equal(signatures, 0);

    const valid = prepareNativeAccountAction({ ...input, fees: { maxFee: cap, tip: NEVM_GUARDIAN_TIP } }, profile.chainId);
    const signed = await valid.authorize({
      approve: () => true, observe: () => input.state,
      sign: () => bytes(90, 548), verify: () => true,
    });
    const tx = decodeFrameTransaction(signed.raw);
    assert.equal(tx.maxFee, cap);
    assert.equal(tx.tip, NEVM_GUARDIAN_TIP);
    assert.equal(valid.review.action.release.maxFee, 10n ** 15n);
    assert.equal(valid.review.action.release.tip, 100000n);
    const intentProfile = {
      chainId: profile.chainId, verifier: valid.review.verifier,
      factory: NATIVE_ACCOUNT_FACTORY, creationCode: profile.creationCode,
      accountProfile: NEVM_GUARDIAN_PROFILE,
    };
    assert.equal(projectNativeFrameIntent({
      transaction: tx, account: valid.review.sender, profile: intentProfile,
    }).actions[0].operation, 'queueProtected');
    assert.equal(projectNativeFrameIntent({
      transaction: tx, account: valid.review.sender,
      profile: { ...intentProfile, creationCode: guardianDeployment.creationCode },
    }).kind, 'unknown');
  });

  test(`NEVM ${chainId} recovery proposal and decision use their own domain`, async () => {
    const { profile } = await profileFor(chainId);
    const opts = accountOptions(profile);
    const { sender } = prepareNativeAccountDeployment(profile, opts.userSalt, opts.initialOwner, profile.chainId);
    const details = {
      nextCommitment: bytes(31), newRotation: 11n,
      nextApproval: bytes(32), approvalRotation: 12n,
      epoch: 3n, salt: bytes(33),
    };
    const proposal = guardianProposal(profile.chainId, opts.state.guardian.recovery, sender, details);
    assert.notEqual(proposal, guardianProposal(5757n, opts.state.guardian.recovery, sender, details));
    const state = { ...opts.state, recoveryState: {
      epoch: 3n, proposal, readyAt: 500n, expiresAt: 700n, details,
    } };
    const action = {
      kind: 'decideRecovery', module: opts.state.guardian.recovery,
      epoch: 3n, proposal, opensAt: 500n, approve: true, signer: 'owner', details,
    };
    const prepared = prepareNativeAccountAction({ ...opts, state, action }, profile.chainId);
    assert.equal(prepared.review.action.details.salt, details.salt);
    assert.equal(prepared.review.intent.actions[0].operation, 'decideRecovery');
    assert.throws(() => prepareNativeAccountAction({
      ...opts, state, action,
      fees: { maxFee: (profile.baseFee + NEVM_GUARDIAN_TIP) * prepared.review.maxGas - 1n,
        tip: NEVM_GUARDIAN_TIP },
    }, profile.chainId), /fee cap cannot pay/);
    assert.throws(() => prepareNativeAccountAction({
      ...opts, state: { ...state, recoveryState: {
        ...state.recoveryState,
        proposal: guardianProposal(5757n, opts.state.guardian.recovery, sender, details),
      } },
      action: { ...action, proposal: guardianProposal(5757n, opts.state.guardian.recovery, sender, details) },
    }, profile.chainId), /differs from the reviewed replacement keys/);

    const observed = await readRecoveryState(async (method, params) => {
      assert.equal(method, 'eth_call');
      assert.equal(params[0].to, opts.state.guardian.recovery);
      if (params[0].data === id('recoveryState()').slice(0, 10))
        return abi.encode(['uint256', 'bytes32', 'uint96', 'uint96'], [3n, proposal, 500n, 700n]);
      assert.equal(params[0].data, id('currentRequest()').slice(0, 10));
      return abi.encode(['bytes32', 'uint64', 'bytes32', 'uint64', 'bytes32'],
        [details.nextCommitment, details.newRotation, details.nextApproval, details.approvalRotation, details.salt]);
    }, { blockHash, requireCanonical: true }, sender, opts.state.guardian, 500n, profile.chainId);
    assert.equal(observed.proposal, proposal);
  });

  test(`NEVM ${chainId} frozen replacement keeps the reviewed epoch and required tip`, async () => {
    const { profile } = await profileFor(chainId);
    const opts = accountOptions(profile);
    const state = { ...opts.state, guardian: {
      ...opts.state.guardian, frozen: true, freezeUntil: 501n,
    } };
    const action = {
      kind: 'replaceFrozenGuardian', recovery: bytes(14, 20),
      epoch: 3n, deadline: 501n,
    };
    const input = { ...opts, state, action };
    const prepared = prepareNativeAccountAction(input, profile.chainId);
    assert.equal(prepared.review.intent.actions[0].operation, action.kind);
    assert.equal(prepared.review.tip, NEVM_GUARDIAN_TIP);
    // The first signer's quote cannot stand in for the second signer's read.
    let reads = 0;
    const signed = [];
    await assert.rejects(prepared.authorize({
      approve: () => true,
      observe: () => ++reads === 1 ? state : { ...state, baseFee: null },
      sign: () => { signed.push('owner'); return bytes(90, 548); },
      signApproval: () => { signed.push('approver'); return bytes(91, 548); },
      verify: () => true,
      verifyApproval: () => true,
    }), /current NEVM base fee/);
    assert.deepEqual(signed, ['owner']);
    for (const changed of [
      { action: { ...action, epoch: 4n } },
      { action: { ...action, deadline: 502n } },
      { fees: { ...opts.fees, tip: 0n } },
    ]) assert.throws(() => prepareNativeAccountAction({ ...input, ...changed }, profile.chainId),
      /Invalid frozen Guardian replacement/);
    assert.throws(() => prepareNativeAccountAction({
      ...input, state: { ...state, timestamp: 501n },
    }, profile.chainId), /freeze is no longer active/);
  });
}

test('a changed caller pin cannot relabel the reviewed NEVM account during RPC reads', async () => {
  const chainId = 57;
  const { pins, request } = await profileFor(chainId);
  const pending = loadNevmProfile(async (method, params) => {
    pins.accountProfile = undefined;
    return request(method, params);
  }, pins);
  const profile = await pending;
  assert.equal(profile.accountProfile, NEVM_GUARDIAN_PROFILE);
  assert.equal(profile.creationCode, nevmGuardianDeployment.creationCode);
});

test('NEVM Guardian remains absent from wallet and dapp UI registration', async () => {
  const { hasNevmFrameNetwork, nevmFrameNetwork, nevmWalletNetwork } =
    await import('../../source/shared/nevmFrameNetwork.ts');
  assert.equal(hasNevmFrameNetwork, false);
  for (const chainId of genesis.keys()) {
    const network = { kind: 'syscoin', chainId, slip44: 60 };
    assert.equal(nevmWalletNetwork(network), undefined);
    assert.equal(nevmFrameNetwork(network, 'https://example.test'), undefined);
  }
});
