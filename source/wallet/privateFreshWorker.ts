import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 as sha } from '@noble/hashes/sha256';
import { concat, getBytes, hexlify, scrypt, sha256, toUtf8Bytes } from 'ethers';

import {
  signingHash,
  ownerCommitment,
} from '../../scripts/shrincs-dev/payment-frame.mjs';

import { prepareNativeAccountAction } from './eip8141NativeAccount.mjs';
import { privateFrameAccountProfile } from './eip8141PrivateRpc.mjs';
import { generateFreshP2mrHost, type FreshP2mrChannel } from './freshP2mrHost';
import { checkedGuardianJob, unpackGuardian } from './guardianCustody.mjs';
import { guardianRolePath } from './guardianRole.mjs';
import { PRIVATE_FRAME_CHAIN_ID } from './privateFrameChain.mjs';
import {
  frameSlotSize,
  guardianPosition,
  type GuardianKey,
} from './privateFrameSlots.ts';

const profile = 'shrincs-private-v1';
const random = (count: number) => crypto.getRandomValues(new Uint8Array(count));
type Core = {
  initialize(f: number, domain: number, depth: number): number;
  input(): number;
  memory: WebAssembly.Memory;
  next_signature_length(): number;
  public_key(): number;
  reserve_signature(): number;
  sign_digest(): number;
  signature_bytes(): number;
  verify_digest(): number;
};
let modulePromise: Promise<WebAssembly.Module> | undefined,
  root: Uint8Array | undefined,
  used = 0,
  created = false,
  restored = false;
const signers = new Map<string, Core>();
let lastFrameUse: { index: number; rotation: number } | undefined;
let reservation:
  | {
      core: Core;
      digest: string;
      frame?: { index: number; rotation: number };
      length: number;
      token: string;
    }
  | undefined;
function ensure(value: unknown): asserts value {
  if (!value) throw Error('Invalid retained private signer request.');
}
async function core(n: number, portable = false, frame = false, path?: string) {
  const ownerLabel = path ?? (frame ? 'frame/owner/' : 'owner/') + n;
  let c = portable || frame ? undefined : signers.get(ownerLabel);
  if (c) return c;
  ensure(root && Number.isSafeInteger(n) && n >= 0);
  modulePromise ??= (async () => {
    const r = await fetch(
      new URL('../../scripts/shrincs-dev/private-signer.wasm', import.meta.url),
      { redirect: 'error' }
    );
    ensure(r.ok);
    const bytes = new Uint8Array(await r.arrayBuffer());
    ensure(
      sha256(bytes) ===
        '0xd36a88f85b59db09f7607192a9de6ed2c805262c835ee8421e317146cda958aa'
    );
    return WebAssembly.compile(bytes);
  })();
  const wasm = await WebAssembly.instantiate(await modulePromise);
  c = wasm.exports as unknown as Core;
  const seed = hkdf(sha, root, profile, ownerLabel, 48);
  new Uint8Array(c.memory.buffer).set(seed, c.input());
  seed.fill(0);
  ensure(c.initialize(portable ? 0 : 1, 0, 8) === 1);
  if (!portable && !frame) signers.set(ownerLabel, c);
  return c;
}
type Opening = {
  nextSignatureBytes: number;
  publicKey: string;
  salt: string;
};
// Store only the opening already returned to the wallet, never an executable
// WASM instance, signature, or slot grant. This worker unlocks one root and is
// destroyed on lock. Keep birth plus the two most recently used rotation keys.
const frameOpenings = new Map<number, Opening>();

async function opening(n: number, frame: boolean): Promise<Opening> {
  ensure(root);
  if (frame) {
    const cached = frameOpenings.get(n);
    if (cached) {
      frameOpenings.delete(n);
      frameOpenings.set(n, cached);
      return cached;
    }
  }
  const c = await core(n, frame || restored || n > 2, frame);
  try {
    const result = {
      nextSignatureBytes:
        !frame && used >= 3 ? 5777 : c.next_signature_length(),
      publicKey: hexlify(new Uint8Array(c.memory.buffer, c.public_key(), 48)),
      salt: hexlify(
        hkdf(sha, root, profile, (frame ? 'frame/salt/' : 'salt/') + n, 32)
      ),
    };
    if (frame) {
      frameOpenings.set(n, result);
      if (frameOpenings.size > 3) {
        for (const key of frameOpenings.keys()) {
          if (key === 0) continue;
          frameOpenings.delete(key);
          break;
        }
      }
    }
    return result;
  } finally {
    // Rotation openings never retain a signing key in an idle WASM instance.
    if (frame) new Uint8Array(c.memory.buffer).fill(0);
  }
}

const guardianUse = new Map<string, string>();
const guardianPath = (key: GuardianKey) =>
  guardianRolePath(BigInt(5757), key.role, key.generation, key.rotation);

async function guardianOpening(key: GuardianKey) {
  ensure(root);
  const path = guardianPath(key);
  const c = await core(0, true, true, path.key);
  try {
    return {
      publicKey: hexlify(new Uint8Array(c.memory.buffer, c.public_key(), 48)),
      salt: hexlify(hkdf(sha, root, profile, path.salt, 32)),
    };
  } finally {
    new Uint8Array(c.memory.buffer).fill(0);
  }
}

function frameAmount(input: unknown) {
  ensure(typeof input === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(input));
  return BigInt(input);
}
let payment: FreshP2mrChannel | undefined;
async function handle(m: any) {
  if (m.op === 'createP2mr') {
    ensure(!created);
    created = true;
    payment = await generateFreshP2mrHost(m.wrappingKey);
    return { publicKey: payment.publicKey, wrapped: payment.wrapped };
  }
  if (m.op === 'signP2mr') {
    ensure(payment);
    return payment.sign(m.digest);
  }

  if (m.op === 'create' || m.op === 'restore') {
    ensure(!created && typeof m.password === 'string');
    created = true;
    restored = m.op === 'restore';
    if (restored)
      ensure(typeof m.backup === 'string' && /^[0-9a-f]{216}$/.test(m.backup));
    const pass = toUtf8Bytes(m.password);
    try {
      ensure(pass.length >= 16 && pass.length <= 4096);
      const backup = restored ? getBytes('0x' + m.backup) : undefined;
      const salt = backup?.slice(0, 32) ?? random(32);
      const iv = backup?.slice(32, 44) ?? random(12);
      const derived = getBytes(await scrypt(pass, salt, 16384, 8, 1, 32));
      try {
        const cipher = gcm(derived, iv, toUtf8Bytes(profile));
        if (backup) {
          root = cipher.decrypt(backup.slice(44));
          return m.backup;
        }
        root = random(48);
        return hexlify(concat([salt, iv, cipher.encrypt(root)])).slice(2);
      } finally {
        derived.fill(0);
      }
    } finally {
      pass.fill(0);
    }
  }
  ensure(root);
  if (m.op === 'guardianOpening') return guardianOpening(unpackGuardian(m.key));
  if (m.op === 'guardianAuthorize') {
    const job = unpackGuardian(m.job);
    const { index, key } = job;
    const review = await checkedGuardianJob(job, guardianOpening);
    const c = await core(0, index === null, true, guardianPath(key).key);
    try {
      if (index !== null) {
        const position = guardianPosition(key) + index;
        ensure(position > (guardianUse.get(key.role) ?? ''));
        guardianUse.set(key.role, position);
        for (let i = 0; i < index; i++)
          ensure(c.reserve_signature() === frameSlotSize(i));
      }
      const length = c.reserve_signature();
      ensure(length === frameSlotSize(index));
      new Uint8Array(c.memory.buffer).set(
        getBytes(review.signingHash),
        c.input()
      );
      ensure(c.sign_digest() === length && c.verify_digest() === 1);
      return hexlify(
        new Uint8Array(c.memory.buffer, c.signature_bytes(), length)
      );
    } finally {
      new Uint8Array(c.memory.buffer).fill(0);
    }
  }
  if (m.op === 'owner' || m.op === 'frameOwner')
    return opening(m.rotation, m.op === 'frameOwner');
  if (m.op === 'reserveFrame') {
    reservation = undefined;
    const { review, userSalt, index } = m;
    ensure(frameAmount(review.chainId) === PRIVATE_FRAME_CHAIN_ID);
    const expectedLength = frameSlotSize(index);
    const n = Number(frameAmount(review.rotation));
    ensure(Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER);
    const owner = await opening(n, true);
    const initialOwner = n === 0 ? owner : await opening(0, true);
    const nextOwner = await opening(n + 1, true);
    ensure(owner.publicKey !== nextOwner.publicKey);
    const deployed = review.factory === null;
    const frameNames = deployed
      ? ['proof', 'verify', 'rotate', 'send']
      : ['proof', 'deploy', 'verify', 'rotate', 'send'];
    ensure(
      Array.isArray(review.gasBudgets) &&
        review.gasBudgets.length === frameNames.length
    );
    const limits = Object.fromEntries(
      frameNames.map((name, index) => [
        name,
        {
          execution: frameAmount(review.gasBudgets[index].executionGas),
          state: frameAmount(review.gasBudgets[index].stateGas),
        },
      ])
    );
    const checked = prepareNativeAccountAction({
      profile: privateFrameAccountProfile,
      userSalt,
      initialOwner,
      owner,
      nextOwner,
      state: {
        nonce: frameAmount(review.nonce),
        rotation: BigInt(n),
        deployed,
        commitment: deployed ? review.currentOwner : null,
      },
      fees: {
        maxFee: frameAmount(review.maxFee),
        tip: frameAmount(review.tip),
      },
      limits,
      signatureBytes: expectedLength,
      action: { ...review.action, value: frameAmount(review.action.value) },
    }).review;
    // The mobile bridge transports JSON. Rebuild the approved transaction from
    // locally derived owners before committing a one-use leaf to its digest.
    ensure(
      checked.signingHash === review.signingHash &&
        checked.sender === review.sender &&
        checked.currentOwner === review.currentOwner &&
        checked.nextOwner === review.nextOwner &&
        checked.signatureBytes === review.signatureBytes
    );
    // The host commits this exact index before handing out the token.
    // Skip the previous leaves inside this fresh, isolated WASM instance.
    const c = await core(n, index === null, true);
    // A cached opening is only a performance hint. Require the fresh signer
    // that will reserve the slot to bind the same key as the reviewed opening.
    ensure(
      hexlify(new Uint8Array(c.memory.buffer, c.public_key(), 48)) ===
        owner.publicKey
    );
    if (index !== null) {
      for (let i = 0; i < index; i++)
        ensure(c.reserve_signature() === frameSlotSize(i));
    }
    const length = c.reserve_signature();
    ensure(length === checked.signatureBytes);
    const token = hexlify(random(32));
    const digest = checked.signingHash.slice(2);
    reservation = {
      core: c,
      token,
      digest,
      length,
      ...(index === null ? {} : { frame: { rotation: n, index } }),
    };
    return { token, digest, length };
  }
  if (m.op === 'reserve') {
    // Discard an outstanding capability even when its replacement request fails.
    reservation = undefined;
    const n = m.rotation;
    ensure(
      Number.isSafeInteger(n) &&
        n >= 0 &&
        m.tx.chainId === PRIVATE_FRAME_CHAIN_ID &&
        m.tx.nonce === BigInt(n)
    );
    const portable = restored || n > 2 || used >= 3;
    const c = await core(n, portable);
    const pk = hexlify(new Uint8Array(c.memory.buffer, c.public_key(), 48));
    ensure(pk === m.publicKey);
    const salt = hexlify(hkdf(sha, root, profile, 'salt/' + n, 32));
    const current = ownerCommitment(m.tx.chainId, m.tx.nonce, salt, pk);
    ensure(
      m.tx.authorization.startsWith(salt) &&
        (n === 0
          ? '0x' + current.slice(-40) === m.tx.sender
          : current === m.installed)
    );
    // Another review may have moved the leaf while the node priced the call.
    ensure(
      m.expectedLength === undefined ||
        m.expectedLength === c.next_signature_length()
    );
    if (!portable) used++;
    const length = c.reserve_signature();
    ensure(portable ? length === 5777 : [548, 564, 580].includes(length));
    const digest = signingHash(m.tx, sha256(pk), 48 + length).slice(2);
    const token = hexlify(random(32));
    reservation = { core: c, token, digest, length };
    return { token, digest, length };
  }
  if (m.op === 'sign') {
    const r = reservation;
    ensure(r && m.token === r.token);
    reservation = undefined;
    ensure(m.digest === r.digest);
    if (r.frame) {
      ensure(
        !lastFrameUse ||
          r.frame.rotation > lastFrameUse.rotation ||
          (r.frame.rotation === lastFrameUse.rotation &&
            r.frame.index > lastFrameUse.index)
      );
      lastFrameUse = r.frame;
    }
    new Uint8Array(r.core.memory.buffer).set(
      getBytes('0x' + r.digest),
      r.core.input()
    );
    ensure(r.core.sign_digest() === r.length && r.core.verify_digest() === 1);
    return hexlify(
      new Uint8Array(r.core.memory.buffer, r.core.signature_bytes(), r.length)
    ).slice(2);
  }
  throw Error('Unsupported retained private signer operation.');
}
// Serialized dispatch covers overlapping asynchronous initialization and reservations.
let serial = Promise.resolve();
const nativeBridge = (globalThis as any).ReactNativeWebView;
const reply = (m: any) =>
  nativeBridge
    ? nativeBridge.postMessage(JSON.stringify(m))
    : self.postMessage(m);
function enqueue(data: any) {
  serial = serial.then(async () => {
    try {
      reply({ id: data.id, value: await handle(data) });
    } catch {
      reply({ id: data.id, error: true });
    }
  });
}
if (nativeBridge) {
  (globalThis as any).paliFreshInput = (encoded: string) => {
    const m = JSON.parse(
      new TextDecoder().decode(
        Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
      )
    );
    if (m.op === 'reserve' && m.tx)
      for (const k of [
        'chainId',
        'nonce',
        'value',
        'maxFee',
        'tip',
        'verifyStateGas',
        'sendExecutionGas',
      ])
        if (m.tx[k] !== undefined) m.tx[k] = BigInt(m.tx[k]);
    enqueue(m);
  };
  reply({ ready: true });
} else {
  self.onmessage = ({ data }) => enqueue(data);
}
