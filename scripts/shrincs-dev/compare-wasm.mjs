// Compare reviewed and candidate WASM using only public, disposable fixtures.
// Run: node scripts/shrincs-dev/compare-wasm.mjs baseline.wasm candidate.wasm [rounds]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

const [, , baseline, candidate, rawRounds = '7'] = process.argv;
const rounds = Number(rawRounds);
if (
  !baseline ||
  !candidate ||
  !Number.isSafeInteger(rounds) ||
  rounds < 3 ||
  rounds > 100
) {
  throw Error('Expected baseline.wasm candidate.wasm [3..100 rounds]');
}
const modules = await Promise.all(
  [baseline, candidate].map(async (path) => {
    const bytes = await readFile(path);
    return {
      digest: createHash('sha256').update(bytes).digest('hex'),
      module: await WebAssembly.compile(bytes),
    };
  })
);

const hash = (label) => createHash('sha256').update(label).digest();
function timed(fn) {
  const start = performance.now();
  const result = fn();
  return [result, performance.now() - start];
}

async function exercise(module, round, domain, depth) {
  const c = (await WebAssembly.instantiate(module)).exports;
  const memory = () => new Uint8Array(c.memory.buffer);
  const seed = Buffer.concat([
    hash(`public-bench-seed-${round}`),
    hash(`public-bench-pk-${round}`).subarray(0, 16),
  ]);
  const [initialized, keygen] = timed(() => {
    memory().set(seed, c.input());
    return c.initialize(1, domain, depth);
  });
  assert.equal(initialized, 1);
  const pk = Buffer.from(memory().slice(c.public_key(), c.public_key() + 48));
  const measurements = { keygen };
  const output = [pk];
  for (const [index, size] of [548, 564, 580, 5777].entries()) {
    const digest = hash(`public-bench-digest-${round}-${domain}-${index}`);
    assert.equal(c.reserve_signature(), size);
    memory().set(digest, c.input());
    const [written, sign] = timed(() => c.sign_digest());
    assert.equal(written, size);
    const [, verify] = timed(() => assert.equal(c.verify_digest(), 1));
    const signature = Buffer.from(
      memory().slice(c.signature_bytes(), c.signature_bytes() + size)
    );
    output.push(signature);
    if (round < 0) {
      const offset = c.proof_input();
      memory().set(pk, offset);
      memory().set(signature, offset + 48);
      assert.equal(c.verify_proof(48 + size), 1);
      memory()[offset] ^= 1; // different public seed in the same WASM instance
      assert.equal(c.verify_proof(48 + size), 0);
      memory()[offset] ^= 1;
      memory()[c.input()] ^= 1;
      assert.equal(c.verify_proof(48 + size), 0);
      memory()[c.input()] ^= 1;
      assert.equal(c.verify_proof(48 + size), 1);
    }
    measurements[`sign${index}`] = sign;
    measurements[`verify${index}`] = verify;
    if (index === 0) measurements.compactAndOneKeygen = keygen + sign;
    if (index === 3) measurements.statelessAndOneKeygen = keygen + sign;
  }
  memory().fill(0);
  return { output, measurements };
}

const observations = [[], []];
// Warm up both binaries and check both application domains and both tree depths.
for (const [domain, depth] of [
  [0, 8],
  [1, 8],
  [0, 6],
  [1, 6],
]) {
  const old = await exercise(modules[0].module, -1, domain, depth);
  const next = await exercise(modules[1].module, -1, domain, depth);
  assert.deepEqual(next.output, old.output);
}
for (let round = 0; round < rounds; round++) {
  const results = [];
  for (const i of round % 2 ? [1, 0] : [0, 1]) {
    results[i] = await exercise(modules[i].module, round, 0, 8);
    observations[i].push(results[i].measurements);
  }
  assert.deepEqual(results[0].output, results[1].output);
}
function summarize(rows) {
  return Object.fromEntries(
    Object.keys(rows[0]).map((name) => {
      const values = rows.map((row) => row[name]).sort((a, b) => a - b);
      const middle = Math.floor(values.length / 2);
      const median =
        values.length % 2
          ? values[middle]
          : (values[middle - 1] + values[middle]) / 2;
      return [name, Number(median.toFixed(3))];
    })
  );
}
console.log(
  JSON.stringify(
    {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      rounds,
      scope:
        'WASM only; no wallet approval, key derivation, transport or mobile timing',
      verified:
        'Byte-identical public keys and signatures; changed digest/public seed rejected',
      baseline: {
        sha256: modules[0].digest,
        milliseconds: summarize(observations[0]),
      },
      candidate: {
        sha256: modules[1].digest,
        milliseconds: summarize(observations[1]),
      },
    },
    null,
    2
  )
);
