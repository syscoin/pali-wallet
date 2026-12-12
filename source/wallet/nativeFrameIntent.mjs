import {
  ZeroHash,
  dataSlice,
  getAddress,
  getCreate2Address,
  id,
  keccak256,
  sha256,
} from 'ethers';

import { frameTransactionId } from './eip8141Frame.mjs';

const rotationSelector = id('rotateCommitment(bytes32)').slice(0, 10);
const recoverySelector = id('setRecoveryModule(address)').slice(0, 10);
const validatorSelector = id('setValidator(address,bytes32)').slice(0, 10);
const knownWitnessBytes = [596, 612, 628, 5825];
const word = /^0x[0-9a-f]{64}$/i;
const bytes = /^0x(?:[0-9a-f]{2})*$/i;
const outcome = (s) =>
  s === '0x1' ? 'success' : s === '0x0' || s === '0x2' ? 'failed' : 'unknown';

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
 *   chainId: bigint, verifier: string, factory: string, creationCode: string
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
    if (!Array.isArray(frames) || (frames.length !== 4 && frames.length !== 5))
      return unknown;

    const [proof] = frames;
    const verifyIndex = frames.length - 3;
    const [verify, rotation, app] = frames.slice(verifyIndex);
    if (
      !isFrame(proof, 3, 0, getAddress(profile.verifier)) ||
      !isFrame(verify, 1, 3, null) ||
      verify.data.length !== 226 ||
      !isFrame(rotation, 2, 0, null) ||
      rotation.value !== 0n ||
      !isFrame(app, 2, 0) ||
      app.target === null
    )
      return unknown;
    const successor = dataSlice(verify.data, 80).toLowerCase();
    const ownerKey = dataSlice(verify.data, 32, 80).toLowerCase();
    const proposed = proof.proofLength !== undefined;
    if (
      proposed
        ? receipt != null ||
          proof.data.length !== 130 ||
          !knownWitnessBytes.some((size) => proof.proofLength === BigInt(size))
        : !knownWitnessBytes.includes((proof.data.length - 130) / 2) ||
          dataSlice(proof.data, 64, 112).toLowerCase() !== ownerKey
    )
      return unknown;
    if (
      successor === ZeroHash ||
      rotation.data.toLowerCase() !== rotationSelector + successor.slice(2) ||
      dataSlice(proof.data, 0, 32).toLowerCase() !== sha256(ownerKey) ||
      dataSlice(proof.data, 32, 64).toLowerCase() !== ZeroHash
    )
      return unknown;

    const deployment = verifyIndex === 2;
    if (deployment && !isDeployment(frames[1], sender, profile)) return unknown;

    const to = getAddress(app.target);
    const data = app.data.toLowerCase();
    const recovery =
      data.length === 74 && data.startsWith(recoverySelector + '0'.repeat(24));
    const validator =
      data.length === 138 &&
      data.startsWith(validatorSelector + '0'.repeat(24)) &&
      data.endsWith('0'.repeat(64));
    if (to === sender && (app.value !== 0n || !(recovery || validator)))
      return unknown;

    let status = receipt == null ? 'pending' : 'unknown';
    let rotationStatus = status;
    let deploymentStatus = deployment ? status : 'not-needed';
    const frameIndex = frames.length - 1;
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
      const appStatus = outcome(receipt.frameReceipts[frameIndex]?.status);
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
      actions: [
        {
          kind:
            to === sender
              ? 'account-action'
              : data === '0x' && app.value > 0n
              ? 'native-transfer'
              : 'contract-call',
          frameIndex,
          to,
          value: app.value.toString(),
          data,
          status,
        },
      ],
      status,
      rotationStatus,
      deploymentStatus,
    };
  } catch {
    return unknown;
  }
}
