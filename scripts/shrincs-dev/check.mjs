import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const module = await WebAssembly.compile(readFileSync(process.argv[2]));
const sha256 = (value) => createHash('sha256').update(value).digest();

async function session(seed) {
  const { exports: core } = await WebAssembly.instantiate(module);
  const write = (value) => new Uint8Array(core.memory.buffer, core.input(), value.length).set(value);
  write(seed);
  seed.fill(0);
  assert.equal(core.initialize(), 1);
  assert.equal(core.initialize(), 0);
  return {
    sign(digest) {
      assert.equal(digest.length, 32);
      write(digest);
      const length = core.sign_digest();
      if (!length) throw new Error('Development stateful signing budget exhausted');
      assert.equal(core.verify_digest(), 1);
      const signature = Buffer.from(new Uint8Array(core.memory.buffer, core.signature_bytes(), length));
      const changed = Buffer.from(digest);
      changed[0] ^= 1;
      write(changed);
      assert.equal(core.verify_digest(), 0);
      return signature;
    },
  };
}

// SHA-256 fingerprints of the pinned Python reference signatures, using its
// unbalanced depth-8 tree, empty context and the 48-byte seed 00..2f.
const fingerprints = [
  '80cd7617968ec18608b722d5a95f0831a9922d53bc7c1564d48fc54e0d5babf0',
  'c1cf8eae847c55d6748ebf5a815139ca4d988d46f46683895937dc9557262735',
  '22aa138a8b768db72c25f2298697603c0aee8777c1579a42b66e1642ed89a5b4',
];
const reference = await session(Buffer.from(Array.from({ length: 48 }, (_, i) => i)));
for (const [i, fingerprint] of fingerprints.entries()) {
  const signature = reference.sign(sha256(`Pali SHRINCS dev ${i}`));
  assert.equal(signature.length, 548 + 16 * i);
  assert.equal(sha256(signature).toString('hex'), fingerprint);
}
assert.throws(() => reference.sign(Buffer.alloc(32)), /budget exhausted/);
console.log('Matched three SHA-256 SHRINCS reference signatures (548, 564, 580 bytes).');

const digests = process.argv.slice(3);
if (digests.length > 3 || digests.some((digest) => !/^[0-9a-f]{64}$/i.test(digest))) {
  throw new Error('Expected up to three 32-byte hexadecimal digests');
}
if (digests.length) {
  const disposable = await session(randomBytes(48));
  for (const [i, digest] of digests.entries()) {
    const signature = disposable.sign(Buffer.from(digest, 'hex'));
    console.log(`Verified digest ${i + 1} with a ${signature.length}-byte signature.`);
  }
}
