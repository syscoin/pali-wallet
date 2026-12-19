import assert from 'node:assert/strict';
import { hkdfSync, randomBytes } from 'node:crypto';

// Each invocation owns fresh process-local keys. Deterministic fixture seeds are
// handled separately because importing the same live key would reset its state.
export async function createDevelopmentSigners(module) {
  const root = randomBytes(48);
  try {
    const make = (domain) => {
      const seed = Buffer.from(hkdfSync('sha256', root, 'Pali SHRINCS dev fixture',
        'independent signer ' + domain, 48));
      return createFixtureSigner(module, seed, true, domain);
    };
    return { p2mr: await make('p2mr'), zksys: await make('zksys') };
  } finally {
    root.fill(0);
  }
}

export async function createFixtureSigner(module, seed, fresh, domain, depth = 8) {
  const { exports: core } = await WebAssembly.instantiate(module);
  const write = (value) => new Uint8Array(core.memory.buffer, core.input(), value.length).set(value);
  const domainId = { zksys: 0, p2mr: 1 }[domain];
  assert.ok(domainId === 0 || domainId === 1);
  assert.equal(seed.length, 48);
  write(seed);
  seed.fill(0);
  assert.equal(core.initialize(fresh ? 1 : 0, domainId, depth), 1);
  assert.equal(core.initialize(fresh ? 1 : 0, domainId, depth), 0);
  return {
    domain,
    forgetLeafState: () => core.forget_leaf_state(),
    publicKey: Buffer.from(new Uint8Array(core.memory.buffer, core.public_key(), 48)),
    verifyProof(digest, proof) {
      assert.equal(digest.length, 32);
      if (proof.length > 5825) return false;
      write(digest);
      new Uint8Array(core.memory.buffer, core.proof_input(), proof.length).set(proof);
      return core.verify_proof(proof.length) === 1;
    },
    sign(digest) {
      return this.signPrepared(() => digest);
    },
    discardLeaf() { assert.ok(core.reserve_signature()); },
    signPrepared(digestForLength) {
      const reservedLength = core.reserve_signature();
      assert.ok(reservedLength);
      const digest = digestForLength(reservedLength);
      assert.equal(digest.length, 32);
      write(digest);
      const length = core.sign_digest();
      assert.equal(length, reservedLength);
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
