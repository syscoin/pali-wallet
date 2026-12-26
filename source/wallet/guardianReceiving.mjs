import { gcm } from '@noble/ciphers/aes.js';
import { ml_kem768 as kem } from '@noble/post-quantum/ml-kem.js';
import {
  concat, decodeRlp, encodeRlp, getBytes, hexlify, id, isHexString, keccak256, randomBytes, toUtf8Bytes, toUtf8String,
} from 'ethers';
import { ownerCommitment } from '../../scripts/shrincs-dev/payment-frame.mjs';
import { checkedGuardianJob } from './guardianCustody.mjs';
import { pairingBytes, readPairing } from './guardianPairing.mjs';
import { guardianQrParts, guardianPartsReader } from './guardianQr.mjs';
import { guardianProposal, guardianRecoveryDetails } from './guardianRecoveryState.mjs';
import { encodeGuardianRescue, readRescueCard, replacementState } from './guardianRescue.mjs';
import { frameSlotSize } from './privateFrameSlots.ts';

const chainId = 5757n;
const commitment = ({ salt, publicKey }, rotation) => ownerCommitment(chainId, rotation, salt, publicKey);
const same = (a, b) => a.publicKey === b.publicKey || a.salt === b.salt;
const challenge = (salt, card) => keccak256(concat([salt, keccak256(card)]));
function mismatch() {
  throw Error('Recovery changed. Request a new code.');
}

function replacement({ state, owner, salt }, approval) {
  return guardianRecoveryDetails({
    nextCommitment: owner, nextApproval: approval, epoch: state.guardian.recoveryEpoch, salt,
    newRotation: state.rotation + 2n, approvalRotation: state.guardian.approvalRotation + 2n,
  });
}

export function installedReplacement(details, state) {
  return !!details && state.deployed && state.rotation === details.newRotation &&
    state.commitment === details.nextCommitment &&
    state.guardian.recoveryEpoch === details.epoch + 1n &&
    state.guardian.approvalRotation === details.approvalRotation &&
    state.guardian.approvalCommitment === details.nextApproval;
}

// Only the two receiving wallets exchange an opening. Both the encrypted reply
// and the stateless proof of control must refer to this invitation and pairing.
export function guardianReceiving({ base, accounts, role, check, verify, prove }) {
  const scope = keccak256(concat([id('Pali/zkSYS/Guardian/receive/v1'), base.genesis]));
  const confirmed = new WeakMap();
  let secret;
  function close() {
    secret?.fill(0);
    secret = undefined;
  }
  async function recheck({ card, stamp }) {
    const current = await base.readAccount(card.info.address);
    check();
    if (stamp !== replacementState(card.summary, current)) mismatch();
  }
  async function invite(card, state) {
    close();
    const stamp = replacementState(card.summary, state);
    const opening = await accounts.get('primary').guardianOpening('owner', 0n, state.rotation + 2n);
    const owner = commitment(opening, state.rotation + 2n);
    check();
    const { publicKey, secretKey } = kem.keygen();
    secret = secretKey;
    const birth = encodeGuardianRescue(base, card.info, card.config)[0];
    const raw = encodeRlp([toUtf8Bytes(birth), stamp, owner, publicKey]);
    const salt = keccak256(concat([scope, raw]));
    const context = { card, stamp, state, owner, salt };
    async function decode(packet) {
      if (secret !== secretKey) mismatch();
      const size = kem.lengths.cipherText;
      const key = kem.decapsulate(packet.subarray(0, size), secretKey);
      let plain;
      try {
        plain = gcm(key, packet.subarray(size, size + 12), getBytes(salt)).decrypt(packet.subarray(size + 12));
        const [bytes, signature, ...extra] = decodeRlp(plain);
        if (extra.length || !isHexString(signature, frameSlotSize(null)) || !signature.startsWith('0xff')) mismatch();
        const pair = readPairing(role(card.info, 'owner'), bytes, false);
        const { current, rotation, commitment } = pair.value;
        if (rotation !== state.guardian.approvalRotation + 2n || same(opening, current)) mismatch();
        const details = replacement(context, commitment);
        const { signingHash } = await checkedGuardianJob({
          replacement: details, guardian: state.guardian, address: card.info.address, genesis: base.genesis,
          challenge: challenge(salt, bytes), key: { role: 'approver', generation: 0n, rotation }, index: null,
        }, async () => current);
        if (await verify(signingHash, concat([current.publicKey, signature])) !== true) mismatch();
        await recheck(context);
        if (secret !== secretKey) mismatch();
        const selection = Object.freeze({ id: 'paired', details, pair, stamp });
        confirmed.set(selection, guardianProposal(chainId, state.guardian.recovery, card.info.address, details));
        return selection;
      } finally {
        key.fill(0);
        plain?.fill(0);
      }
    }
    return {
      salt, frames: guardianQrParts('receive', scope, raw),
      reader: done => guardianPartsReader('received', { scope: salt, check }, decode, done),
    };
  }
  async function review(packet) {
    const [birth, stamp, owner, pk, ...rest] = decodeRlp(packet);
    if (rest.length || !isHexString(owner, 32) || !isHexString(pk, kem.lengths.publicKey) ||
        encodeRlp([birth, stamp, owner, pk]) !== hexlify(packet)) mismatch();
    const card = readRescueCard(base, toUtf8String(birth));
    const { address } = card.info;
    const state = await base.readAccount(address);
    check();
    if (card.details || stamp !== replacementState(card.summary, state)) mismatch();
    const salt = keccak256(concat([scope, packet]));
    const context = { card, stamp, state, owner, salt };
    const rotation = state.guardian.approvalRotation + 2n;
    const primary = accounts.get('primary');
    const current = await primary.guardianOpening('approver', 0n, rotation);
    const details = replacement(context, commitment(current, rotation));
    const proposal = guardianProposal(chainId, state.guardian.recovery, address, details);
    return {
      card, details, proposal, salt,
      async confirm() {
        await recheck(context);
        const next = await primary.guardianOpening('approver', 0n, rotation + 1n);
        const bytes = pairingBytes(role(card.info, 'approver'), { rotation, current, next });
        const signature = await prove('primary', card.info, 'approver', details, state, challenge(salt, bytes));
        await recheck(context);
        const { cipherText, sharedSecret } = kem.encapsulate(getBytes(pk));
        const iv = randomBytes(12);
        const plain = getBytes(encodeRlp([bytes, signature]));
        try {
          const sealed = gcm(sharedSecret, iv, getBytes(salt)).encrypt(plain);
          return guardianQrParts('received', salt, concat([cipherText, iv, sealed]));
        } finally {
          sharedSecret.fill(0);
          plain.fill(0);
        }
      },
    };
  }
  return { invite, close, matches: (selection, proposal) => !!proposal && confirmed.get(selection) === proposal,
    reader: done => guardianPartsReader('receive', { scope, check }, review, done) };
}
