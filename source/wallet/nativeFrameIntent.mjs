import {
  ZeroHash,
  dataSlice,
  getAddress,
  getCreate2Address,
  id,
  keccak256,
  sha256,
} from 'ethers';

import { FRAME_REQUIRE_TRUE, frameTransactionId } from './eip8141Frame.mjs';
import {
  MAX_FRAME_BATCH_CALLS,
  reviewNativeFrameBatch,
} from './nativeFrameCallRequest.mjs';
import { guardianAccount, guardianCall } from './guardianFrame.mjs';
import { nevmGuardianDeployment, NEVM_GUARDIAN_PROFILE, NEVM_GUARDIAN_TIP } from './nevmGuardianDeployment.mjs';

const rotationSelector = id('rotateCommitment(bytes32)').slice(0, 10);
const recoverySelector = id('setRecoveryModule(address)').slice(0, 10);
const validatorSelector = id('setValidator(address,bytes32)').slice(0, 10);
const knownWitnessBytes = [596, 612, 628, 5825];
const word = /^0x[0-9a-f]{64}$/i;
const bytes = /^0x(?:[0-9a-f]{2})*$/i;
const outcome = (s) =>
  s === '0x1' ? 'success' : s === '0x0' ? 'failed' : s === '0x2' ? 'skipped' : 'unknown';

// An atomic group can fail once. The runtime skips all subsequent calls
// and rolls back earlier ones even though their own receipts say success.
export function batchFrameStatus(statuses) {
  if (!Array.isArray(statuses) || !statuses.length || statuses.length > MAX_FRAME_BATCH_CALLS)
    return undefined;
  let failed = false;
  for (const status of statuses) {
    if (failed) {
      if (status !== '0x2') return undefined;
    } else if (status === '0x0') failed = true;
    else if (status !== '0x1') return undefined;
  }
  return failed ? '0x0' : '0x1';
}

function isFrame(f, mode, flags, target) {
  if (!f || typeof f.data !== 'string' || !bytes.test(f.data)) return false;
  const address = f.target === null ? null : getAddress(f.target);
  return (
    f.mode === mode &&
    f.flags === flags &&
    (target === undefined || address === target) &&
    typeof f.value === 'bigint' &&
    f.value >= 0n &&
    (mode === 2 || f.value === 0n)
  );
}

function isDeployment(f, sender, profile) {
  if (!isFrame(f, 0, 0, getAddress(profile.factory))) return false;
  if (!profile.creationCode || !bytes.test(profile.creationCode)) return false;
  const d = f.data.toLowerCase();
  const code = profile.creationCode.toLowerCase();
  return (
    d.length === 128 + code.length &&
    d.slice(66, 64 + code.length) === code.slice(2) &&
    word.test('0x' + d.slice(-64)) &&
    getCreate2Address(
      profile.factory,
      dataSlice(d, 0, 32),
      keccak256(dataSlice(d, 32))
    ) === sender
  );
}

/**
 * Project only the wallet's registered native profile. Profile pins and the raw
 * transaction must come from the wallet builder or a chain-bound source, never
 * a dapp's display metadata. An arbitrary valid EIP-8141 envelope can have very
 * different semantics; show it as unknown, including unsupported custom code.
 *
 * @param {{transaction: any, account: string, receipt?: any, profile: {
 *   chainId: bigint, verifier: string, factory: string, creationCode: string,
 *   accountProfile?: string
 * }}} input
 */
export function projectNativeFrameIntent({
  transaction,
  account,
  receipt,
  profile,
}) {
  const unknown = {
    kind: /** @type {const} */ ('unknown'),
    sender: null,
    actions: [],
    status: /** @type {const} */ ('unknown'),
    rotationStatus: /** @type {const} */ ('unknown'),
    deploymentStatus: /** @type {const} */ ('unknown'),
  };
  try {
    const sender = getAddress(transaction.sender);
    if (
      sender !== getAddress(account) ||
      transaction.chainId !== profile.chainId ||
      transaction.blobVersionedHashes?.length
    )
      return unknown;

    const frames = transaction.frames;
    if (
      !Array.isArray(frames) ||
      frames.length < 4 ||
      frames.length > 4 + MAX_FRAME_BATCH_CALLS
    )
      return unknown;

    const count = frames[1]?.mode === 3 ? 2 : 1;
    const dual = count === 2;
    const deployment = !dual && frames[1]?.mode === 0;
    const verifyIndex = deployment ? 2 : count;
    const [verify, rotation, ...apps] = frames.slice(verifyIndex);
    const app = apps[0];
    const batch = apps.length > 1 || !!(app?.flags & FRAME_REQUIRE_TRUE);
    if (
      (deployment && !isDeployment(frames[1], sender, profile)) ||
      !isFrame(verify, 1, 3, null) ||
      verify.data.length !== 2 + 224 * count ||
      !isFrame(rotation, 2, 0, null) ||
      rotation.value !== 0n ||
      !apps.length ||
      apps.some(
        (call, i) =>
          !isFrame(
            call,
            2,
            (i === apps.length - 1 ? 0 : 4) | (call?.flags & FRAME_REQUIRE_TRUE)
          ) || call.target === null
      )
    )
      return unknown;

    const successors = [];
    const proposed = frames[0].proofLength !== undefined;
    if (batch) {
      if (
        dual ||
        profile.accountProfile === NEVM_GUARDIAN_PROFILE ||
        ![57n, 5700n, 5757n].includes(profile.chainId) ||
        (proposed
          ? frames[0].proofLength !== 5825n
          : frames[0].data.length !== 2 + 2 * (64 + 5825))
      )
        return unknown;
      reviewNativeFrameBatch(
        apps.map(({ target, value, data }) => ({
          kind: 'execute',
          target,
          value,
          data,
        })),
        sender
      );
    }
    const keys = new Set(),
      salts = new Set();
    for (let i = 0; i < count; i++) {
      const proof = frames[i];
      const offset = 112 * i;
      const key = dataSlice(verify.data, offset + 32, offset + 80);
      const successor = dataSlice(verify.data, offset + 80, offset + 112);
      if (
        !isFrame(proof, 3, 0, getAddress(profile.verifier)) ||
        proposed !== (proof.proofLength !== undefined) ||
        (proposed
          ? receipt != null ||
            proof.data.length !== 130 ||
            !knownWitnessBytes.some(
              (size) => proof.proofLength === BigInt(size)
            )
          : !knownWitnessBytes.includes((proof.data.length - 130) / 2) ||
            dataSlice(proof.data, 64, 112) !== key) ||
        successor === ZeroHash ||
        dataSlice(proof.data, 0, 32) !== sha256(key) ||
        dataSlice(proof.data, 32, 64) !== ZeroHash
      )
        return unknown;
      keys.add(key);
      salts.add(dataSlice(verify.data, offset, offset + 32));
      successors.push(successor);
    }
    if (
      keys.size !== count ||
      salts.size !== count ||
      new Set(successors).size !== count
    )
      return unknown;

    const to = getAddress(app.target);
    const data = app.data.toLowerCase();
    const nevmGuardian = profile.accountProfile === NEVM_GUARDIAN_PROFILE &&
      (profile.chainId === 57n || profile.chainId === 5700n) &&
      profile.creationCode === nevmGuardianDeployment.creationCode;
    const restrictedTip = nevmGuardian ? NEVM_GUARDIAN_TIP : 0n;
    let operation;
    let approve;
    if (to === sender) {
      if (app.value !== 0n) return unknown;
      const recovery =
        data.length === 74 &&
        data.startsWith(recoverySelector + '0'.repeat(24));
      const validator =
        data.length === 138 &&
        data.startsWith(validatorSelector + '0'.repeat(24)) &&
        data.endsWith('0'.repeat(64));
      if (recovery || validator) {
        if (dual) return unknown;
      } else {
        const call = guardianAccount.parseTransaction({ data });
        if (!call) return unknown;
        const reviewed = guardianCall(
          { kind: call.name, ...call.args.toObject() },
          sender
        );
        operation = reviewed.kind;
        if (operation === 'decideRecovery') approve = reviewed.approve;
        if (
          reviewed.data !== data ||
          (deployment && operation !== 'setGuardianPolicy') ||
          (operation === 'cancelProtected' && !dual) ||
          (operation === 'replaceFrozenGuardian' &&
            (!dual || (transaction.chainId !== 5757n && !nevmGuardian) ||
              transaction.tip !== restrictedTip)) ||
          (operation === 'queueProtected' &&
            (dual || transaction.tip !== restrictedTip)) ||
          (operation === 'decideRecovery' &&
            ((transaction.chainId !== 5757n && !nevmGuardian) ||
              transaction.tip !== restrictedTip)) ||
          (approve && dual)
        )
          return unknown;
      }
    }
    const rotate = rotation.data.toLowerCase();
    const approvalOnly =
      approve &&
      rotate ===
        guardianAccount.encodeFunctionData('rotateApproval', successors);
    const expected = dual
      ? guardianAccount.encodeFunctionData('rotateBoth', successors)
      : rotationSelector + successors[0].slice(2);
    if (!approvalOnly && rotate !== expected) return unknown;

    let status = receipt == null ? 'pending' : 'unknown';
    let rotationStatus = status;
    let deploymentStatus = deployment ? status : 'not-needed';
    const frameIndex = verifyIndex + 2;
    if (
      receipt != null &&
      receipt.type === '0x6' &&
      typeof receipt.from === 'string' &&
      receipt.from.toLowerCase() === sender.toLowerCase() &&
      typeof receipt.transactionHash === 'string' &&
      word.test(receipt.transactionHash) &&
      receipt.transactionHash.toLowerCase() ===
        frameTransactionId(transaction) &&
      typeof receipt.blockHash === 'string' &&
      word.test(receipt.blockHash) &&
      Array.isArray(receipt.frameReceipts) &&
      receipt.frameReceipts.length === frames.length &&
      receipt.frameReceipts
        .slice(0, frameIndex)
        .every((f) => f?.status === '0x1')
    ) {
      const appStatus = outcome(
        batch
          ? batchFrameStatus(
              receipt.frameReceipts.slice(frameIndex).map((f) => f?.status)
            )
          : receipt.frameReceipts[frameIndex]?.status
      );
      if (
        appStatus !== 'unknown' &&
        receipt.status === (appStatus === 'success' ? '0x1' : '0x0')
      ) {
        status = appStatus;
        rotationStatus = 'success';
        if (deployment) deploymentStatus = 'success';
      }
    }

    return {
      kind: /** @type {const} */ ('native-frame'),
      sender,
      actions: apps.map((call, i) => ({
        kind:
          to === sender
            ? 'account-action'
            : call.data === '0x' && call.value > 0n
            ? 'native-transfer'
            : 'contract-call',
        ...(call.flags & FRAME_REQUIRE_TRUE ? { requireTrue: true } : {}),
        ...(operation && { operation }),
        ...(dual && { authorization: 'dual' }),
        ...(operation === 'decideRecovery' && { approve }),
        ...(!dual &&
          operation === 'decideRecovery' && {
            authorization: approvalOnly ? 'approver' : 'owner',
          }),
        frameIndex: frameIndex + i,
        to: getAddress(call.target),
        value: call.value.toString(),
        data: call.data.toLowerCase(),
        status:
          batch &&
          status === 'failed' &&
          receipt.frameReceipts[frameIndex + i].status === '0x2'
            ? 'skipped'
            : status,
      })),
      status,
      rotationStatus,
      deploymentStatus,
    };
  } catch {
    return unknown;
  }
}
