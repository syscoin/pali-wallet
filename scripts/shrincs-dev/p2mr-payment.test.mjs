import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Transaction } from 'bitcoinjs-lib';
import { createFixtureSigner } from './development-signer.mjs';
import { paymentOpening, signP2mrPayment } from './p2mr-payment.mjs';

const core = JSON.parse(readFileSync(new URL('./p2mr-vectors.json', import.meta.url)));
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const genesis = Buffer.from('01' + '00'.repeat(31), 'hex');
const digestHex = 'a0897581a56cee419315f4431e2d94777c3921f9f0c3be90fe436b66e71b9912';

export async function testP2mrPayments(module, disposable) {
  // Published depth-six UXMSS test seed from the pinned draft's gen_test_vectors.py.
  const seed = Buffer.from('9808b8a20a3985fe718939c9346d8965d46620508f040f53774de8070795a061759a6b5e090187b5ec68cd47e03b7339', 'hex');
  const signer = await createFixtureSigner(module, seed, true, 'p2mr', 6);
  assert.equal(signer.publicKey.toString('hex'), core.key);
  const opening = paymentOpening(genesis, signer.publicKey);
  assert.equal(opening.script.toString('hex'), core.leaf);
  assert.equal(opening.control.toString('hex'), core.control);
  assert.equal(opening.scriptPubKey.toString('hex'), core.spk);
  const tx = new Transaction();
  tx.version = 2;
  tx.addInput(Buffer.from('2a' + '00'.repeat(31), 'hex'), 0);
  tx.addOutput(Buffer.from([0x51]), 98000n);
  const spent = [{ script: opening.scriptPubKey, value: 100000n }];
  signer.discardLeaf(); // Core's positive stateful vector uses counter one.
  for (const mode of ['stateful', 'stateless']) {
    if (mode === 'stateless') signer.forgetLeafState();
    const { transaction, digest } = signP2mrPayment(tx, 0, spent, genesis, signer);
    const [signature, pk, script, control] = transaction.ins[0].witness;
    const proof = Buffer.concat([pk, signature]);
    assert.equal(digest.toString('hex'), digestHex);
    assert.equal(sha256(signature), core[mode].signatureSha256);
    assert.equal(sha256(transaction.toBuffer()), core[mode].rawSha256);
    assert.equal(Buffer.from(script).toString('hex'), core.leaf);
    assert.equal(Buffer.from(control).toString('hex'), core.control);
    assert.ok(signer.verifyProof(digest, proof));
    assert.equal(disposable.zksys.verifyProof(digest, proof), false);
  }
  assert.notDeepEqual(disposable.p2mr.publicKey, disposable.zksys.publicKey);
  const digest = Buffer.from(digestHex, 'hex');
  const frameSignature = disposable.zksys.sign(digest);
  const frameProof = Buffer.concat([disposable.zksys.publicKey, frameSignature]);
  assert.ok(disposable.zksys.verifyProof(digest, frameProof));
  assert.equal(disposable.p2mr.verifyProof(digest, frameProof), false);
  assert.throws(() => signP2mrPayment(tx, 0, spent, genesis, disposable.zksys), /Expected P2MR/);
  assert.throws(() => signP2mrPayment(tx, 0, spent, genesis, disposable.p2mr), /does not commit/);
  console.log('Matched Core P2MR stateful and stateless transaction witnesses and checked both signing contexts.');
}
