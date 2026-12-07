const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function verify() {
  const artifact = path.join(
    __dirname,
    '../source/assets/slh-dsa/slhdsa-shake-128-24'
  );
  const fixture = readFileSync(
    path.join(
      __dirname,
      '../apps/mobile/modules/pali-wallet-crypto/tests/fixtures/slh_dsa_shake_128_24_m0.bin'
    )
  );
  const factory = vm.runInNewContext(
    readFileSync(artifact + '.js', 'utf8') + '\nSlhDsaModule',
    {
      URL,
      console,
      TextDecoder,
      TextEncoder,
      setTimeout,
      clearTimeout,
      self: { location: { href: 'https://localhost/signer.js' } },
    }
  );
  const mod = await factory({ wasmBinary: readFileSync(artifact + '.wasm') });
  const alloc = mod._malloc;
  const tree = alloc(134217712),
    key = alloc(64),
    message = alloc(34),
    prelude = alloc(46);
  const context = alloc(32),
    shard = alloc(416),
    fors = alloc(2400),
    roots = alloc(96),
    sig = alloc(3856);
  const heap = mod.HEAPU8;
  const publicTestSeeds = Buffer.from(
    'e6758c25442e5f8129b421fe743b14496037af2d750370949aa934dbcaed7add',
    'hex'
  );
  heap.set(publicTestSeeds, key);
  heap.set(fixture.subarray(32, 64), key + 32);
  heap.set(publicTestSeeds.subarray(0, 16), context);
  heap.set(fixture.subarray(32, 48), context + 16);
  heap.set([0, 0, ...fixture.subarray(0, 32)], message);
  assert.equal(
    mod._slh_dsa_sign_prelude(key, message, 34, key + 32, prelude),
    46
  );
  const leaf = Buffer.from(
    heap.subarray(prelude + 42, prelude + 46)
  ).readUInt32BE();
  const sibling = mod._malloc(16);
  assert.equal(
    mod._slh_dsa_build_xmss_leaf_chunk(key, sibling, leaf ^ 1, 1),
    1
  );
  assert.deepEqual(
    Buffer.from(mod.HEAPU8.slice(sibling, sibling + 16)),
    fixture.subarray(fixture.length - 352, fixture.length - 336)
  );
  // The fixture contains the authentication siblings needed for this leaf.
  // Place them at their full-tree offsets, avoiding full XMSS provisioning.
  let offset = 0;
  for (let level = 0; level < 22; level++) {
    const start = fixture.length - (22 - level) * 16;
    heap.set(
      fixture.subarray(start, start + 16),
      tree + offset + ((leaf >>> level) ^ 1) * 16
    );
    offset += (1 << (22 - level)) * 16;
  }
  heap.set(fixture.subarray(48, 64), tree + offset);
  for (let index = 0; index < 6; index++) {
    assert.equal(
      mod._slh_dsa_sign_fors_tree(context, prelude, index, shard),
      416
    );
    heap.copyWithin(fors + 400 * index, shard, shard + 400);
    heap.copyWithin(roots + 16 * index, shard + 400, shard + 416);
  }
  assert.equal(
    mod._slh_dsa_finish_signature_with_fors_and_xmss_tree(
      key,
      prelude,
      fors,
      roots,
      tree,
      sig
    ),
    3856
  );
  assert.deepEqual(
    Buffer.from(heap.slice(sig, sig + 3856)),
    fixture.subarray(64)
  );
  console.log('Packaged SHAKE signer matches all 3,856 fixture bytes.');
}
verify().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
