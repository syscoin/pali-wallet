import { gcm } from '@noble/ciphers/aes.js';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

type Core = {
  initialize(fresh: number, domain: number, depth: number): number;
  input(): number;
  memory: WebAssembly.Memory;
  public_key(): number;
  reserve_signature(): number;
  sign_digest(): number;
  signature_bytes(): number;
  verify_digest(): number;
};
export type FreshP2mrChannel = {
  available(): boolean;
  close(): void;
  publicKey: string;
  sign(digest: string): Promise<string | undefined>;
  wrapped: string;
};

export async function generateFreshP2mrHost(
  wrappingKey: string,
  signal?: AbortSignal
): Promise<FreshP2mrChannel> {
  if (!/^[0-9a-f]{64}$/.test(wrappingKey))
    throw Error('Invalid private enrollment.');
  const response = await fetch(
    new URL('../../scripts/shrincs-dev/private-signer.wasm', import.meta.url),
    { redirect: 'error', signal }
  );
  if (!response.ok) throw Error('Missing private signer.');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (
    bytesToHex(sha256(bytes)) !==
    'f43ff7c67fcf558d3b09726f4aac5e994969fff9dba82b1a47668cfc69e7a068'
  )
    throw Error('Unexpected private signer.');
  let c: Core | undefined = (await WebAssembly.instantiate(bytes)).instance
    .exports as unknown as Core;
  if (signal?.aborted) throw Error('Fresh payment enrollment ended.');
  const seed = crypto.getRandomValues(new Uint8Array(48)),
    iv = crypto.getRandomValues(new Uint8Array(12)),
    key = hexToBytes(wrappingKey);
  let wrapped: string;
  try {
    wrapped = bytesToHex(iv) + bytesToHex(gcm(key, iv).encrypt(seed));
    new Uint8Array(c.memory.buffer).set(seed, c.input());
    if (c.initialize(1, 1, 8) !== 1)
      throw Error('Private payment enrollment failed.');
  } finally {
    seed.fill(0);
    key.fill(0);
  }
  const publicKey = bytesToHex(
    new Uint8Array(c.memory.buffer, c.public_key(), 48)
  );
  let remaining = 3;
  function close() {
    if (c) new Uint8Array(c.memory.buffer).fill(0);
    c = undefined;
    remaining = 0;
  }
  return {
    publicKey,
    wrapped,
    available: () => !!c,
    close,
    async sign(digest) {
      if (!c || remaining === 0) return undefined;
      if (!/^[0-9a-f]{64}$/.test(digest))
        throw Error('Invalid private payment digest.');
      remaining--;
      const n = c.reserve_signature();
      if (![548, 564, 580].includes(n))
        throw Error('Invalid private payment reservation.');
      new Uint8Array(c.memory.buffer).set(hexToBytes(digest), c.input());
      if (c.sign_digest() !== n || c.verify_digest() !== 1)
        throw Error('Private payment signing failed.');
      const signature = bytesToHex(
        new Uint8Array(c.memory.buffer, c.signature_bytes(), n)
      );
      if (remaining === 0) close();
      return signature;
    },
  };
}
