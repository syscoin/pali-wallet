import { sha256 } from '@noble/hashes/sha256';
import {
  bytesToHex,
  concatBytes,
  hexToBytes,
  utf8ToBytes,
} from '@noble/hashes/utils';
import { bech32m } from 'bech32';

/** This request authenticates a site session, not a transaction or spending permission. */
export const PALI_PQ_SIGN_IN = 'pali_signInWithPQ';
export const PALI_PQ_SIGN_IN_VERSION = 'pali-pq-signin-v1';
export const PQ_SIGN_IN_MAX_AGE_SECONDS = 300;
export type PqSignInChallenge = Readonly<{
  version: typeof PALI_PQ_SIGN_IN_VERSION;
  origin: string;
  chainId: string;
  genesisHash: string;
  address: string;
  nonce: string;
  issuedAt: number;
  expiresAt: number;
}>;
export type PqSignInOpening = Readonly<
  | {
      kind: 'zksys-owner-v1';
      publicKey: string;
      salt: string;
      rotation: string;
    }
  | { kind: 'syscoin-shrincs-payment-dev'; publicKey: string }
>;
export type PqSignInProof = Readonly<{
  version: typeof PALI_PQ_SIGN_IN_VERSION;
  opening: PqSignInOpening;
  signature: string;
}>;
export type PqSignInAuthority = Readonly<
  | {
      kind: 'zksys-owner-v1';
      chainId: string;
      genesisHash: string;
      address: string;
      /** From fresh, finalized chain state for this exact account. */
      commitment: string;
      rotation: string;
    }
  | {
      kind: 'syscoin-shrincs-payment-dev';
      chainId: string;
      genesisHash: string;
      address: string;
      /** From independently pinned network configuration. */
      hrp: string;
    }
>;
type Fields = Record<string, unknown>;
const isHex = (x: unknown, bytes: number): x is string =>
  typeof x === 'string' && x.length === 2 * bytes && /^[a-f0-9]+$/.test(x);
const uint = (x: unknown, bits: number): x is string =>
  typeof x === 'string' &&
  x.length <= 78 &&
  /^(0|[1-9][0-9]*)$/.test(x) &&
  BigInt(x) < BigInt(1) << BigInt(bits);
const clock = () => Math.floor(Date.now() / 1000);
function invalid(): never {
  throw new Error('Invalid or expired Pali PQ sign-in');
}
function fields(input: unknown, keys: readonly string[]): Fields {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    return invalid();
  const object = input as Fields;
  if (
    Object.keys(object).length !== keys.length ||
    keys.some((key) => !Object.prototype.hasOwnProperty.call(object, key))
  )
    return invalid();
  return object;
}
function checkOrigin(origin: unknown): origin is string {
  if (typeof origin !== 'string' || origin.length > 255) return false;
  try {
    const url = new URL(origin);
    return url.protocol === 'https:' && url.origin === origin;
  } catch {
    return false;
  }
}
function evmChainNumber(chainId: string) {
  if (!chainId.startsWith('eip155:')) return null;
  const number = chainId.slice(7);
  return uint(number, 256) && number !== '0' ? number : null;
}
export function readPqSignInChallenge(
  input: unknown,
  origin: string,
  now = clock()
): PqSignInChallenge {
  const x = fields(input, [
    'version',
    'origin',
    'chainId',
    'genesisHash',
    'address',
    'nonce',
    'issuedAt',
    'expiresAt',
  ]);
  if (
    x.version !== PALI_PQ_SIGN_IN_VERSION ||
    !checkOrigin(x.origin) ||
    x.origin !== origin ||
    !isHex(x.genesisHash, 32) ||
    !isHex(x.nonce, 32) ||
    typeof x.chainId !== 'string' ||
    typeof x.address !== 'string' ||
    typeof x.issuedAt !== 'number' ||
    typeof x.expiresAt !== 'number' ||
    !Number.isSafeInteger(x.issuedAt) ||
    !Number.isSafeInteger(x.expiresAt) ||
    !Number.isSafeInteger(now) ||
    x.issuedAt < 0 ||
    x.issuedAt > now ||
    x.expiresAt <= now ||
    x.expiresAt - x.issuedAt > PQ_SIGN_IN_MAX_AGE_SECONDS
  )
    return invalid();
  const evm = evmChainNumber(x.chainId);
  if (
    evm
      ? !/^0x[0-9a-f]{40}$/.test(x.address)
      : x.chainId !== 'bip122:' + x.genesisHash.slice(0, 32) ||
        x.address.length > 90 ||
        !/^[a-z0-9]+$/.test(x.address)
  )
    return invalid();
  const {
    origin: site,
    chainId,
    genesisHash,
    address,
    nonce,
    issuedAt,
    expiresAt,
  } = x;
  return Object.freeze({
    version: PALI_PQ_SIGN_IN_VERSION,
    origin: site,
    chainId,
    genesisHash,
    address,
    nonce,
    issuedAt,
    expiresAt,
  });
}
function taggedHash(tag: string, ...parts: Uint8Array[]) {
  const head = sha256(utf8ToBytes(tag));
  return sha256(concatBytes(head, head, ...parts));
}
export function pqSignInDigest(challenge: PqSignInChallenge): string {
  const {
    version,
    origin,
    chainId,
    genesisHash,
    address,
    nonce,
    issuedAt,
    expiresAt,
  } = challenge;
  return bytesToHex(
    taggedHash(
      'Syscoin/Pali/PQSignIn/v1',
      utf8ToBytes(
        JSON.stringify([
          version,
          origin,
          chainId,
          genesisHash,
          address,
          nonce,
          issuedAt,
          expiresAt,
        ])
      )
    )
  );
}
function readOpening(input: unknown): PqSignInOpening {
  const kind = (input as Partial<PqSignInOpening> | null)?.kind;
  if (kind === 'zksys-owner-v1') {
    const x = fields(input, ['kind', 'publicKey', 'salt', 'rotation']);
    if (!isHex(x.publicKey, 48) || !isHex(x.salt, 32) || !uint(x.rotation, 64))
      return invalid();
    return Object.freeze({
      kind,
      publicKey: x.publicKey,
      salt: x.salt,
      rotation: x.rotation,
    });
  }
  if (kind === 'syscoin-shrincs-payment-dev') {
    const x = fields(input, ['kind', 'publicKey']);
    if (!isHex(x.publicKey, 48)) return invalid();
    return Object.freeze({ kind, publicKey: x.publicKey });
  }
  return invalid();
}
export function readPqSignInProof(input: unknown): PqSignInProof {
  const x = fields(input, ['version', 'opening', 'signature']);
  if (
    x.version !== PALI_PQ_SIGN_IN_VERSION ||
    !isHex(x.signature, 5777) ||
    !x.signature.startsWith('ff')
  )
    return invalid();
  return Object.freeze({
    version: PALI_PQ_SIGN_IN_VERSION,
    opening: readOpening(x.opening),
    signature: x.signature,
  });
}
const fixed = (decimal: string, size: number) =>
  hexToBytes(
    BigInt(decimal)
      .toString(16)
      .padStart(size * 2, '0')
  );
function matchesPqSignInAuthority(
  challenge: PqSignInChallenge,
  proof: PqSignInOpening,
  state: PqSignInAuthority
) {
  if (
    state.kind !== proof.kind ||
    state.chainId !== challenge.chainId ||
    state.genesisHash !== challenge.genesisHash ||
    state.address !== challenge.address
  )
    return false;
  const pk = hexToBytes(proof.publicKey);
  if (state.kind === 'zksys-owner-v1' && proof.kind === 'zksys-owner-v1') {
    const id = evmChainNumber(challenge.chainId);
    if (
      !id ||
      proof.rotation !== state.rotation ||
      !isHex(state.commitment, 32)
    )
      return false;
    return (
      bytesToHex(
        taggedHash(
          'zkSYS/SHRINCS/AccountKey/dev1',
          fixed(id, 32),
          fixed(proof.rotation, 8),
          hexToBytes(proof.salt),
          pk
        )
      ) === state.commitment
    );
  }
  if (
    state.kind !== 'syscoin-shrincs-payment-dev' ||
    !challenge.chainId.startsWith('bip122:')
  )
    return false;
  const genesis = hexToBytes(challenge.genesisHash).reverse();
  const commitment = taggedHash(
    'Syscoin/P2MR/SHRINCS/PaymentKey/dev',
    genesis,
    pk
  );
  const leaf = taggedHash(
    'TapLeaf',
    Uint8Array.of(0xc4, 68, 0x53, 32),
    genesis,
    Uint8Array.of(32),
    commitment,
    Uint8Array.of(0xac)
  );
  const sibling = taggedHash('TapLeaf', Uint8Array.of(0xc0, 1, 0x6a));
  const a = bytesToHex(leaf) < bytesToHex(sibling) ? leaf : sibling;
  const b = a === leaf ? sibling : leaf;
  return (
    bech32m.encode(state.hrp, [
      2,
      ...bech32m.toWords(taggedHash('TapBranch', a, b)),
    ]) === challenge.address
  );
}
export type PqSignInVerify = (
  publicKey: string,
  digest: string,
  signature: string
) => Promise<boolean>;

/** Use server-issued challenge and authoritative chain state, never copies supplied by the client. */
export async function verifyPqSignIn(
  expectedChallenge: unknown,
  proofInput: unknown,
  origin: string,
  readCurrentAuthority: (
    challenge: PqSignInChallenge
  ) => Promise<PqSignInAuthority>,
  verify: PqSignInVerify,
  now = clock
): Promise<boolean> {
  try {
    const challenge = readPqSignInChallenge(expectedChallenge, origin, now());
    const proof = readPqSignInProof(proofInput);
    const current = await readCurrentAuthority(challenge);
    if (
      !matchesPqSignInAuthority(challenge, proof.opening, current) ||
      !(await verify(
        proof.opening.publicKey,
        pqSignInDigest(challenge),
        proof.signature
      ))
    )
      return false;
    const latest = await readCurrentAuthority(challenge);
    readPqSignInChallenge(challenge, origin, now());
    return matchesPqSignInAuthority(challenge, proof.opening, latest);
  } catch {
    return false;
  }
}

/** Back this with a single atomic compare-and-delete (or unique consumed nonce),
 * scoped to the login request/session that obtained the server-stored challenge.
 * Do not issue an authenticated session unless this returns true.
 */
export async function acceptPqSignIn(
  expectedChallenge: unknown,
  proofInput: unknown,
  origin: string,
  readCurrentAuthority: (
    challenge: PqSignInChallenge
  ) => Promise<PqSignInAuthority>,
  verify: PqSignInVerify,
  consumeIssuedChallenge: (challenge: PqSignInChallenge) => Promise<boolean>,
  now = clock
): Promise<boolean> {
  try {
    const challenge = readPqSignInChallenge(expectedChallenge, origin, now());
    if (
      !(await verifyPqSignIn(
        challenge,
        proofInput,
        origin,
        readCurrentAuthority,
        verify,
        now
      ))
    )
      return false;
    readPqSignInChallenge(challenge, origin, now());
    return (await consumeIssuedChallenge(challenge)) === true;
  } catch {
    return false;
  }
}
