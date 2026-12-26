import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createDevelopmentSigners, createFixtureSigner } from './development-signer.mjs';
import { testP2mrPayments } from './p2mr-payment.test.mjs';
import { readFileSync } from 'node:fs';
import { testFramePayments, testOrdinaryContractPayments, testOwnerPayments } from './payment-frame.test.mjs';

const args = process.argv.slice(3);
if (args[0] === '--private-block-vectors') {
  throw new Error('Archived dev1 replay roots do not apply to v1 payments. Use --frame-vectors for signed v1 payments without state roots.');
}
const module = await WebAssembly.compile(readFileSync(process.argv[2]));
const sha256 = (value) => createHash('sha256').update(value).digest();

const session = (seed, fresh) => createFixtureSigner(module, seed, fresh, 'zksys');

// SHA-256 fingerprints of the pinned Python reference signatures, using its
// unbalanced depth-8 tree, empty context and the 48-byte seed 00..2f.
const fingerprints = [
  '80cd7617968ec18608b722d5a95f0831a9922d53bc7c1564d48fc54e0d5babf0',
  'c1cf8eae847c55d6748ebf5a815139ca4d988d46f46683895937dc9557262735',
  '22aa138a8b768db72c25f2298697603c0aee8777c1579a42b66e1642ed89a5b4',
];
const vectorSeed = () => Buffer.from(Array.from({ length: 48 }, (_, i) => i));
const reference = await session(vectorSeed(), true);
for (const [i, fingerprint] of fingerprints.entries()) {
  const signature = reference.sign(sha256(`Pali SHRINCS dev ${i}`));
  assert.equal(signature.length, 548 + 16 * i);
  assert.equal(sha256(signature).toString('hex'), fingerprint);
}
function checkFallback(signer, label, fingerprint) {
  const signature = signer.sign(sha256(label));
  assert.equal(signature.length, 5777);
  assert.equal(sha256(signature).toString('hex'), fingerprint);
}

const afterBudget = '1d6733b784f625239b6677a2778eece3d3513f4b217763bf6450f4ccdb4618e7';
const afterRecovery = 'c267d414cc87df2c79d77e02285b7fbdc30cbdb475d71bfb8e1037c094302c0f';
checkFallback(reference, 'Pali SHRINCS dev 3', afterBudget);
checkFallback(reference, 'Pali SHRINCS recovered', afterRecovery);
const recovered = await session(vectorSeed(), false);
checkFallback(recovered, 'Pali SHRINCS recovered', afterRecovery);
const interrupted = await session(vectorSeed(), true);
assert.equal(sha256(interrupted.sign(sha256('Pali SHRINCS dev 0'))).toString('hex'), fingerprints[0]);
interrupted.forgetLeafState();
checkFallback(interrupted, 'Pali SHRINCS dev 3', afterBudget);
checkFallback(interrupted, 'Pali SHRINCS recovered', afterRecovery);
console.log('Matched stateful and stateless reference signatures across exhaustion and recovery.');

const printFrames = args[0] === '--frame-vectors';
await testFramePayments(session, printFrames);
await testOrdinaryContractPayments(session);
await testOwnerPayments(session, printFrames);
await testOwnerPayments(session, printFrames, true);
await testP2mrPayments(module, await createDevelopmentSigners(module));
const digests = printFrames ? args.slice(1) : args;
if (digests.some((digest) => !/^[0-9a-f]{64}$/i.test(digest))) {
  throw new Error('Expected 32-byte hexadecimal digests');
}
if (digests.length) {
  const disposable = await createDevelopmentSigners(module);

  for (const [i, digest] of digests.entries()) {
    const signature = disposable.zksys.sign(Buffer.from(digest, 'hex'));
    console.log(`Verified digest ${i + 1} with a ${signature.length}-byte signature.`);
  }
}
