import {
  ZeroAddress, ZeroHash, concat, dataLength, dataSlice, decodeRlp, encodeRlp, getAddress,
  hexlify, id, isHexString, keccak256, randomBytes, toBeHex,
} from 'ethers';

import { ownerCommitment } from '../../scripts/shrincs-dev/payment-frame.mjs';
import { prepareNativeAccountDeployment } from './eip8141NativeAccount.mjs';
import { guardianDeployment } from './guardianDeployment.mjs';
import { guardianRecoveryProfile } from './guardianModule.mjs';

const domain = id('Pali/zkSYS/5757/Guardian/recovery-contact/v1');
const uint = n => toBeHex(BigInt(n));
const word = v => isHexString(v, 32) && v !== ZeroHash;
const invalid = () => { throw Error('Check the guardian invitation and account again.'); };

// This message cannot be used as a payment, rotation, or approval-key enrollment.
// The transaction digest binds the exact Frame. The guardian separately reviews
// the account, module and recovery powers without needing the sender's openings.
export function inviteGuardian(s, nonce = randomBytes(32)) {
  return encodeRlp([
    domain, s.genesis, s.sender, s.recoveryGuardian, s.recoveryModule,
    uint(s.recoveryDelay), uint(s.recoveryWindow), uint(s.delay), uint(s.maxSingleFee),
    uint(+s.requireSpendingKey), uint(s.nonce), s.guardian.recovery, uint(s.guardian.recoveryEpoch),
    uint(s.recoveryAction === 'replace' ? s.freezeUntil : 0), s.signingHash, nonce,
  ]);
}

export function guardianInvite(bytes, genesis, address) {
  if (dataLength(bytes) > 512) invalid();
  const fields = decodeRlp(bytes);
  if (!Array.isArray(fields) || fields.length !== 16 || fields.some(v => typeof v !== 'string')) invalid();
  const [tag, network, who, contact, module, d, w, delay, cap, required, n, prior, epoch, until, signingHash, nonce] = fields;
  const guardian = getAddress(contact), sender = getAddress(who);
  const config = guardianRecoveryProfile({ account: sender, guardian, delay: BigInt(d), window: BigInt(w) });
  const s = {
    genesis, sender, signingHash, recoveryGuardian: guardian, recoveryModule: config.recovery,
    recoveryDelay: config.delay, recoveryWindow: config.window, delay: BigInt(delay), maxSingleFee: BigInt(cap),
    requireSpendingKey: required === '0x01', protected: BigInt(cap) !== 0n, nonce: BigInt(n),
    guardian: Object.freeze({ recovery: getAddress(prior), recoveryEpoch: BigInt(epoch) }),
    freezeUntil: BigInt(until), replacement: BigInt(until) !== 0n,
  };
  if (tag !== domain || !word(genesis) || network !== genesis || guardian !== getAddress(address) ||
      !word(signingHash) || !word(nonce) || getAddress(module) === getAddress(prior) ||
      s.delay >= 1n << 48n || s.maxSingleFee >= 1n << 128n || s.nonce >= 1n << 64n ||
      s.freezeUntil >= 1n << 96n || (!s.protected && (s.delay || s.replacement)) ||
      inviteGuardian({ ...s, recoveryAction: s.replacement ? 'replace' : 'enable' }, nonce) !== hexlify(bytes))
    invalid();
  return Object.freeze(s);
}

export async function contactState(client, s) {
  const action = { kind: s.replacement ? 'replaceFrozenGuardian' : 'setGuardianPolicy', recovery: s.recoveryModule };
  const state = await client.readAccount(s.sender, undefined, false, undefined, action, true);
  const g = state.guardian;
  if (state.validator !== ZeroAddress || state.nonce !== s.nonce || g.recovery !== s.guardian.recovery ||
      (g.recovery !== ZeroAddress && g.recoveryEpoch !== s.guardian.recoveryEpoch) ||
      s.replacement !== g.frozen || (s.replacement && (g.freezeUntil !== s.freezeUntil ||
        g.requireSpendingKey !== s.requireSpendingKey || g.delay !== s.delay || g.maxSingleFee !== s.maxSingleFee)) ||
      (g.delay && !s.replacement && (g.queuedHash !== s.signingHash || state.timestamp < g.readyAt ||
        state.timestamp >= g.readyAt + 604800n))) invalid();
  const contact = await client.readAccount(s.recoveryGuardian, state.blockHash);
  if (contact.validator !== ZeroAddress || contact.guardian.frozen) invalid();
  return contact;
}

export function contactKey(state, role) {
  if (role !== 'owner' && (role !== 'approver' || state.guardian.approvalCommitment === ZeroHash)) invalid();
  return { role, generation: 0n, rotation: role === 'owner' ? state.rotation : state.guardian.approvalRotation };
}

export function acceptanceDigest(job, { publicKey, salt }) {
  const { key, state, invite, address, genesis } = job;
  const s = guardianInvite(invite, genesis, address);
  const { role, rotation } = contactKey(state, key.role);
  if (job.index !== null || key.generation !== 0n || key.rotation !== rotation ||
      state.validator !== ZeroAddress || state.guardian.frozen ||
      !isHexString(publicKey, 48) || !BigInt(publicKey) || !isHexString(salt, 32)) invalid();
  const commitment = ownerCommitment(5757n, rotation, salt, publicKey);
  if (state.deployed === false) {
    if (state.nonce !== 0n || rotation !== 0n || role !== 'owner' || state.commitment !== null ||
        prepareNativeAccountDeployment(guardianDeployment, ZeroHash, { publicKey, salt }, 5757n).sender !== s.recoveryGuardian)
      invalid();
  } else if (state.deployed !== true ||
    commitment !== (role === 'owner' ? state.commitment : state.guardian.approvalCommitment)) invalid();
  return keccak256(encodeRlp([domain, keccak256(invite), uint(state.nonce),
    role === 'owner' ? '0x01' : '0x02', uint(rotation), commitment]));
}

export function acceptancePacket(bytes) {
  if (dataLength(bytes) !== 48 + 32 + 5777 || dataSlice(bytes, 80, 81) !== '0xff') invalid();
  return { publicKey: dataSlice(bytes, 0, 48), salt: dataSlice(bytes, 48, 80), signature: dataSlice(bytes, 80) };
}

export async function verifyAcceptance(job, bytes, verify) {
  const proof = acceptancePacket(bytes);
  const digest = acceptanceDigest(job, proof);
  if (await verify(digest, concat([proof.publicKey, proof.signature])) !== true) invalid();
  return digest;
}
