import {
  concat,
  dataSlice,
  decodeBase64,
  encodeBase64,
  getAddress,
  getBytes,
  hexlify,
  id,
  isHexString,
  keccak256,
} from 'ethers';
import { pairingBytes, readPairing, contactBytes, readContact } from './guardianPairing.mjs';
import { prepareGuardianDevice } from './guardianDevice.mjs';
import { enrollmentPacket } from './guardianEnrollmentProof.mjs';
import { acceptancePacket, guardianInvite } from './guardianAcceptance.mjs';
import { guardianReleaseRecord } from './guardianRequest.mjs';
import { packGuardianPlan, unpackGuardianPlan } from './guardianPlanQr.mjs';
import { decodeFrameTransaction, frameSigningHash, frameTransactionId } from './eip8141Frame.mjs';

// With the header this stays below 920 ASCII bytes. Even a 580-byte
// compact signature plus its digest fits in one code.
const width = 832;
const maxParts = 24;
const kinds = ['invite', 'accept', 'contact', 'pair', 'enroll', 'confirm', 'plan', 'request', 'grant', 'approval', 'signed'];
const invalid = () => {
  throw Error('Invalid Guardian QR transfer');
};

function session({ client, device, prepared, current, recoveryAction, enrollment }, kind, sending) {
  const { role, chainId, genesis, initCodeHash, address } = device;
  const from = kind === 'approval' || kind === 'signed' || kind === 'confirm' ? 'approver' : 'owner';
  if (!kinds.includes(kind) || client.genesis !== genesis) invalid();
  const invite = kind === 'invite' || kind === 'accept';
  if (invite) {
    if (role !== (sending === (kind === 'invite') ? 'owner' : 'guardian')) invalid();
  } else if (kind === 'contact') {
    if (role !== (sending ? 'guardian' : 'owner')) invalid();
  } else if (
    !['owner', 'approver'].includes(role) ||
    (kind !== 'pair' && sending !== (role === from) && !(kind === 'request' && !sending))
  )
    invalid();
  const check = () => {
    if (current() !== true) throw Error('Guardian QR session ended');
  };
  check();
  const cancel =
    prepared?.summary?.kind === 'cancelProtected' ? prepared.summary.queuedHash : undefined;
  const scope = id(
    JSON.stringify([
      'PG1',
      kind,
      String(chainId),
      genesis,
      ...(kind === 'pair' || kind === 'contact' ? [] : invite ? [getAddress(address)] : [getAddress(address), initCodeHash]),
      ...(cancel && ['grant', 'approval', 'signed'].includes(kind) ? [cancel] : []),
    ])
  );
  return {
    client,
    device: { ...device },
    plan: prepared?.plan,
    check,
    scope,
    kind,
    cancel,
    recoveryAction, enrollment, invite,
  };
}

async function validate(s, bytes, digest, grant) {
  const { kind, client, device } = s;
  if ((kind === 'contact' || kind === 'pair') && bytes.length > 512) invalid();
  if (kind === 'contact') return readContact(device, bytes, digest);
  if (kind === 'pair') return readPairing(device, bytes, !digest, digest);
  if (s.invite) {
    const challenge = kind === 'invite' ? bytes : s.enrollment;
    guardianInvite(challenge, s.device.genesis, s.device.address);
    if (kind === 'accept') acceptancePacket(bytes);
    const signingHash = keccak256(challenge);
    if (digest && digest !== signingHash) invalid();
    return { kind, summary: { signingHash }, value: hexlify(bytes) };
  }
  if (kind === 'enroll' || kind === 'confirm') {
    const challenge = kind === 'enroll' ? bytes : s.enrollment;
    try {
      enrollmentPacket(challenge, kind === 'confirm' ? bytes : undefined);
    } catch { invalid(); }
    const signingHash = keccak256(challenge);
    if (digest && digest !== signingHash) invalid();
    return { kind, summary: { signingHash }, value: hexlify(bytes) };
  }
  const transfer = kind === 'plan' || kind === 'request';
  const received = transfer && digest
    ? unpackGuardianPlan(bytes, digest, kind === 'request', client, s.recoveryAction)
    : undefined;
  const input = !transfer
    ? s.plan
    : received
    ? received
    : kind === 'request'
    ? JSON.parse(bytes).plan
    : bytes;
  const local = await prepareGuardianDevice(client, input, device, s.recoveryAction);
  const { review, summary, plan } = local;
  const cancel = summary.kind === 'cancelProtected';
  if (
    !['execute', 'setGuardianPolicy', 'cancelProtected', 'replaceFrozenGuardian', 'decideRecovery'].includes(summary.kind) ||
    summary.authorization !== 'dual' ||
    (digest && digest !== review.signingHash) ||
    (kind === 'plan' && !cancel && summary.kind !== 'decideRecovery' && review.guardian.readyAt) ||
    (kind === 'plan' && cancel && !digest && s.cancel !== summary.queuedHash) ||
    (!transfer && (plan !== s.plan || (cancel && s.cancel !== summary.queuedHash)))
  )
    invalid();
  s.check();
  const signingHash = review.signingHash;
  if (transfer) {
    const value = kind === 'request' ? guardianReleaseRecord(local) : plan;
    const result = { kind, summary, value };
    const signature = received?.ownerSignature ?? grant?.signature;
    if (signature !== undefined) {
      if (digest && device.role !== 'approver') invalid();
      await witness(false, signature);
      result.grant = { genesis: device.genesis, signingHash, signature };
    }
    if (digest ? packGuardianPlan(result) !== hexlify(bytes) : value !== bytes) invalid();
    return result;
  }

  async function witness(approval, signature, publicKey) {
    const keys = JSON.parse(plan);
    const key = approval ? keys.approver.publicKey : keys.owner.publicKey;
    const size = approval ? review.approvalSignatureBytes : review.signatureBytes;
    if (
      (publicKey && publicKey !== key) ||
      !isHexString(signature, size) ||
      (await device.verify(signingHash, concat([key, signature]))) !== true
    )
      invalid();
    s.check();
  }
  if (kind !== 'signed') {
    const signature = hexlify(bytes);
    await witness(kind === 'approval', signature);
    return { kind, summary, value: { genesis: device.genesis, signingHash, signature } };
  }

  // The signing hash elides witness bytes. Verify both public openings
  // and signatures against the local, independently prepared transfer.
  const raw = hexlify(bytes);
  const tx = decodeFrameTransaction(raw);
  if (frameSigningHash(tx) !== signingHash) invalid();
  for (const i of [0, 1]) {
    const { data } = tx.frames[i];
    await witness(i === 1, dataSlice(data, 112), dataSlice(data, 64, 112));
  }
  return {
    kind,
    summary: Object.freeze({ ...summary, reviewOnly: true }),
    value: { raw, id: frameTransactionId(tx), digest: signingHash },
  };
}

function matches(value, expected) {
  return value && expected && Object.keys(value).length === Object.keys(expected).length &&
    Object.keys(expected).every(key => value[key] === expected[key]);
}

export async function encodeGuardianQr(context, kind, value, grant) {
  const s = session(context, kind, true);
  const text = kind === 'plan' || kind === 'request';
  if (kind === 'contact' && value !== undefined) invalid();
  const input =
    kind === 'contact'
      ? contactBytes(s.device)
      : kind === 'pair'
      ? pairingBytes(s.device, value)
      : text || s.invite || kind === 'enroll' || kind === 'confirm'
      ? value
      : kind === 'signed'
      ? value?.raw
      : value?.signature;
  if (typeof input !== 'string' || input.length > width * maxParts * 2) invalid();
  const checked = await validate(s, text ? input : getBytes(input), undefined, grant);
  if (grant !== undefined && !matches(grant, checked.grant)) invalid();
  const bytes = text ? getBytes(packGuardianPlan(checked)) : getBytes(input);
  if (bytes.length + 32 > (width * maxParts * 3) / 4) invalid();
  s.check();
  if (
    !text && !s.invite &&
    kind !== 'pair' &&
    kind !== 'contact' && kind !== 'enroll' && kind !== 'confirm' &&
    !matches(value, checked.value)
  )
    invalid();
  const packet = concat([checked.summary.signingHash, bytes]);
  return guardianQrParts(kind, s.scope, packet);
}

export function guardianQrParts(kind, scope, packet) {
  const tag = keccak256(concat([scope, packet])).slice(2);
  const encoded = encodeBase64(packet);
  const count = Math.ceil(encoded.length / width);
  if (!count || count > maxParts) invalid();
  return Object.freeze(
    Array.from(
      { length: count },
      (_, i) => `PG1:${kind}:${tag}:${i + 1}/${count}:${encoded.slice(i * width, (i + 1) * width)}`
    )
  );
}

// One reader per open scanner. A complete scan produces review data only.
// Authorization and submission still belong to the enrolled devices.
export function createGuardianQrReader(context, kind, onReview) {
  const s = session(context, kind, false);
  return guardianPartsReader(kind, s, packet => validate(s, packet.subarray(32), dataSlice(packet, 0, 32)), onReview);
}

export function guardianPartsReader(kind, s, decode, onReview) {
  const parts = new Map();
  let tag,
    count,
    checking = false,
    closed = false;
  function close() {
    closed = true;
    parts.clear();
  }
  async function push(text) {
    if (closed || checking) return;
    s.check();
    if (typeof text !== 'string' || text.length > 920) invalid();
    const [, type, hash, index, total, part] =
      /^PG1:([a-z]+):([a-f0-9]{64}):([1-9]\d?)\/([1-9]\d?):([A-Za-z0-9+/]+={0,2})$/.exec(text) ??
      [];
    if (
      type !== kind ||
      Number(total) > maxParts ||
      Number(index) > Number(total) ||
      part.length > width ||
      part.length % 4 ||
      (index !== total && (part.length !== width || part.includes('='))) ||
      (tag && (tag !== hash || count !== Number(total))) ||
      (parts.has(index) && parts.get(index) !== part)
    )
      invalid();
    tag = hash;
    count = Number(total);
    parts.set(index, part);
    const progress = { received: parts.size, total: count };
    if (parts.size !== count) return progress;
    checking = true;
    try {
      const encoded = Array.from({ length: count }, (_, i) => parts.get(String(i + 1))).join('');
      const packet = decodeBase64(encoded);
      if (
        encodeBase64(packet) !== encoded ||
        packet.length <= 32 ||
        keccak256(concat([s.scope, packet])).slice(2) !== tag
      )
        invalid();
      const checked = await decode(packet);
      if (!closed) {
        s.check();
        close();
        onReview(checked);
      }
      return progress;
    } finally {
      close();
    }
  }
  return { push, close };
}
