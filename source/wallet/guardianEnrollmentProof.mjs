import {
  ZeroAddress, ZeroHash, concat, dataLength, decodeRlp, encodeRlp, getAddress,
  getBytes, hexlify, id, isHexString, keccak256, toBeHex,
} from 'ethers';

import { ownerCommitment } from '../../scripts/shrincs-dev/payment-frame.mjs';
import { guardianCall, guardianSnapshot } from './guardianFrame.mjs';

// The approver attests only to a policy. A Frame has a different, typed preimage.
const domain = id('Pali/zkSYS/Guardian/approver-possession/v1');
const uint = n => n === 0n ? '0x' : toBeHex(n);
const number = x => x === '0x' ? 0n : BigInt(x);
const word = x => isHexString(x, 32) && x !== ZeroHash;

function invalid() {
  throw Error('Invalid Guardian enrollment proof');
}

function enrollment(identity, state, input, challenge) {
  const { chainId, genesis, initCodeHash } = identity;
  const sender = getAddress(identity.address);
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
  ]);
  const policy = { recovery, requireSpendingKey, delay, maxSingleFee, approvalRotation, approvalCommitment };
  const approver = Object.freeze({ publicKey, salt });
  const action = Object.freeze({ kind: 'setGuardianPolicy', ...policy, approver });
  const summary = Object.freeze({
    kind: 'guardianEnrollment', role: 'approver', sender, chainId, genesis, initCodeHash, nonce, ...policy,
  });
  return { bytes, action, summary };
}

export function enrollmentChallenge(identity, state, action, challenge) {
  return enrollment(identity, state, action, hexlify(challenge)).bytes;
}

export function readEnrollmentChallenge(identity, state, local, bytes) {
  // Bound the decoder by the largest possible canonical record, including its list prefix.
  if (dataLength(bytes) > 338) invalid();
  const raw = hexlify(bytes);
  const fields = decodeRlp(raw);
  if (!Array.isArray(fields) || fields.length !== 15 || fields.some(x => typeof x !== 'string')) invalid();
  const challenge = fields[6];
  const [approvalCommitment, recovery, required, delay, maxSingleFee] = fields.slice(10);
  // Rebuild every identity, counter and opening from this device before exposing a digest.
  const record = enrollment(identity, state, {
    kind: 'setGuardianPolicy', approver: local.current, approvalRotation: local.rotation,
    approvalCommitment, recovery, requireSpendingKey: required === '0x01',
    delay: number(delay), maxSingleFee: number(maxSingleFee),
  }, challenge);
  if (record.bytes !== raw) invalid();
  return Object.freeze({ digest: keccak256(raw), challenge, action: record.action, summary: record.summary });
}

export async function verifyEnrollmentProof(identity, state, action, challenge, signature, verify) {
  const sig = getBytes(signature);
  if (sig.length !== 5777 || sig[0] !== 0xff) invalid();
  const record = enrollment(identity, state, action, hexlify(challenge));
  if (await verify(keccak256(record.bytes), concat([record.action.approver.publicKey, sig])) !== true)
    invalid();
  return true;
}
