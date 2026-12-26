import {
  ZeroAddress, ZeroHash, concat, dataLength, dataSlice, decodeRlp, encodeRlp, getAddress,
  getBytes, hexlify, id, isHexString, keccak256, toBeHex,
} from 'ethers';

import { ownerCommitment } from '../../scripts/shrincs-dev/payment-frame.mjs';
import { prepareNativeAccountDeployment } from './eip8141NativeAccount.mjs';
import { guardianDeployment } from './guardianDeployment.mjs';
import { guardianCall, guardianSnapshot } from './guardianFrame.mjs';

// The approver attests only to a policy. A Frame has a different, typed preimage.
const domain = id('Pali/zkSYS/Guardian/approver-possession/v1');
const addressDomain = id('Pali/zkSYS/Guardian/approver-address/v1');
const statelessBytes = 5777;
const ownerSignatureOffset = statelessBytes + 48 + 32;
const uint = n => n === 0n ? '0x' : toBeHex(n);
const number = x => x === '0x' ? 0n : BigInt(x);
const word = x => isHexString(x, 32) && x !== ZeroHash;

function invalid() {
  throw Error('Invalid Guardian enrollment proof');
}

function mismatch() {
  throw Error('The approval account address or owner key changed. Pair it again.');
}

function enrollment(identity, state, input, challenge) {
  const { chainId, genesis, initCodeHash } = identity;
  const sender = getAddress(identity.address);
  const approverAddress = identity.approverAddress === undefined ? undefined : getAddress(identity.approverAddress);
  if (approverAddress === sender || approverAddress === ZeroAddress) mismatch();
  const { nonce } = state;
  const current = guardianSnapshot(state.guardian);
  if (
    chainId !== 5757n || !word(genesis) || !word(initCodeHash) || sender === ZeroAddress ||
    typeof nonce !== 'bigint' || nonce < 0n || nonce >= (1n << 64n) - 1n ||
    !word(challenge) || state.validator !== ZeroAddress || current?.frozen !== false ||
    current.approvalCommitment !== ZeroHash || input.kind !== 'setGuardianPolicy'
  ) invalid();

  const { recovery, requireSpendingKey, delay, maxSingleFee, approvalRotation, approvalCommitment } =
    guardianCall(input, sender);
  const { publicKey, salt } = input.approver;
  if (
    !isHexString(publicKey, 48) || BigInt(publicKey) === 0n || !isHexString(salt, 32) ||
    // Initial setup may install the locally verified recovery module in the same Frame.
    (recovery !== current.recovery && (current.recovery !== ZeroAddress || recovery !== identity.pinnedRecovery)) ||
    approvalCommitment === state.commitment ||
    approvalCommitment !== ownerCommitment(chainId, approvalRotation, salt, publicKey)
  ) invalid();

  const bytes = encodeRlp([
    domain, uint(chainId), genesis, sender, initCodeHash, uint(nonce), challenge,
    publicKey, salt, uint(approvalRotation), approvalCommitment,
    recovery, requireSpendingKey ? '0x01' : '0x', uint(delay), uint(maxSingleFee),
    ...(approverAddress ? [approverAddress] : []),
  ]);
  const policy = { recovery, requireSpendingKey, delay, maxSingleFee, approvalRotation, approvalCommitment };
  const approver = Object.freeze({ publicKey, salt });
  const action = Object.freeze({ kind: 'setGuardianPolicy', ...policy, approver });
  const summary = Object.freeze({
    kind: 'guardianEnrollment', role: 'approver', sender, chainId, genesis, initCodeHash, nonce, ...policy,
    ...(approverAddress && { approverAddress }),
  });
  return { bytes, action, summary };
}

export function enrollmentChallenge(identity, state, action, challenge) {
  return enrollment(identity, state, action, hexlify(challenge)).bytes;
}

// The optional 20-byte address adds exactly 21 RLP bytes. The request dictates
// the response shape, so an account-bound enrollment cannot be downgraded.
export function enrollmentPacket(bytes, signature) {
  if (dataLength(bytes) > 359) invalid();
  const fields = decodeRlp(bytes);
  if (!Array.isArray(fields) || fields.some(x => typeof x !== 'string') ||
      !(fields.length === 15 && dataLength(bytes) <= 338 ||
        fields.length === 16 && isHexString(fields[15], 20))) invalid();
  if (signature !== undefined) {
    const sig = getBytes(signature);
    if (sig[0] !== 0xff || (fields[15]
      ? sig.length !== ownerSignatureOffset + statelessBytes || sig[ownerSignatureOffset] !== 0xff
      : sig.length !== statelessBytes)) invalid();
  }
  return fields;
}

export function readEnrollmentChallenge(identity, state, local, bytes) {
  const fields = enrollmentPacket(bytes);
  if (identity.approverAddress !== undefined &&
      (!fields[15] || getAddress(fields[15]) !== getAddress(identity.approverAddress))) mismatch();
  const raw = hexlify(bytes);
  const challenge = fields[6];
  const [approvalCommitment, recovery, required, delay, maxSingleFee] = fields.slice(10);
  // Rebuild every identity, counter and opening from this device before exposing a digest.
  const record = enrollment({ ...identity, approverAddress: fields[15] }, state, {
    kind: 'setGuardianPolicy', approver: local.current, approvalRotation: local.rotation,
    approvalCommitment, recovery, requireSpendingKey: required === '0x01',
    delay: number(delay), maxSingleFee: number(maxSingleFee),
  }, challenge);
  if (record.bytes !== raw) invalid();
  return Object.freeze({ digest: keccak256(raw), challenge, action: record.action, summary: record.summary });
}

// Prove only the current owner of the named account. A never-deployed HD
// account has no commitment to query, so reconstruct its exact CREATE2 birth.
export function enrollmentOwnerDigest(bytes, external, { publicKey, salt }) {
  const fields = enrollmentPacket(bytes);
  if (!fields[15] || external?.validator !== ZeroAddress ||
      !isHexString(publicKey, 48) || BigInt(publicKey) === 0n || !isHexString(salt, 32) ||
      fields[7] === hexlify(publicKey) || fields[8] === hexlify(salt)) mismatch();
  const { deployed, nonce, rotation, commitment } = external;
  if (![nonce, rotation].every(n => typeof n === 'bigint' && n >= 0n && n < 1n << 64n)) mismatch();
  const expected = ownerCommitment(5757n, rotation, salt, publicKey);
  if (deployed === false) {
    if (nonce !== 0n || rotation !== 0n || commitment !== null ||
        prepareNativeAccountDeployment(guardianDeployment, ZeroHash, { publicKey, salt }, 5757n).sender !==
          getAddress(fields[15])) mismatch();
  } else if (deployed !== true || commitment !== expected) mismatch();
  return keccak256(encodeRlp([
    addressDomain, keccak256(bytes), uint(nonce), uint(rotation), expected, deployed ? '0x01' : '0x',
  ]));
}

export async function verifyEnrollmentProof(identity, state, action, challenge, signature, verify, external) {
  const sig = getBytes(signature);
  const record = enrollment(identity, state, action, hexlify(challenge));
  enrollmentPacket(record.bytes, sig);
  if (await verify(keccak256(record.bytes), concat([record.action.approver.publicKey, sig.subarray(0, statelessBytes)])) !== true)
    invalid();
  if (record.summary.approverAddress) {
    const publicKey = dataSlice(sig, statelessBytes, statelessBytes + 48);
    const salt = dataSlice(sig, statelessBytes + 48, ownerSignatureOffset);
    const digest = enrollmentOwnerDigest(record.bytes, external, { publicKey, salt });
    if (await verify(digest, concat([publicKey, sig.subarray(ownerSignatureOffset)])) !== true) mismatch();
  }
  return true;
}
