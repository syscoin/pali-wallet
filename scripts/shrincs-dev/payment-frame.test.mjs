import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { decodeRlp, getBytes, hexlify, sha256 } from 'ethers';
import { encodeSignedPayment, signPayment, signOwnerPayment, ownerCommitment, signingHash } from './payment-frame.mjs';

const expected = JSON.parse(readFileSync(new URL('./payment-vectors.json', import.meta.url)));
const payment = {
  chainId: 31337n, nonce: 7n, sender: '0x' + '11'.repeat(20),
  recipient: '0x' + '22'.repeat(20), value: 100n, calldata: '0x',
  maxFee: 10n ** 18n, tip: 10n ** 9n,
};

export async function testFramePayments(session, printFrames) {
  // Separate public fixture key from digest-only KATs. A fixed leaf always signs the same digest.
  const seed = Buffer.from(Array.from({ length: 48 }, (_, i) => i + 48));
  const signer = await session(seed, true);
  const publicKey = expected.publicKey;
  const key = sha256(publicKey);
  assert.equal(hexlify(signer.publicKey), publicKey);

  for (const [i, vector] of expected.vectors.entries()) {
    if (i === 1) signer.forgetLeafState();
    const signed = signPayment(payment, signer);
    assert.equal(signed.raw.slice(0, 4), '0x06');
    assert.equal(signed.digest, vector.digest);
    assert.equal(signed.id, vector.id);
    assert.equal(sha256(signed.raw), vector.rawSha256);
    const fields = decodeRlp('0x' + signed.raw.slice(4));
    const proofData = getBytes(fields[3][0][5]);
    assert.equal(hexlify(proofData.subarray(0, 32)), key);
    assert.ok(proofData.subarray(32, 64).every((b) => b === 0));
    const proof = proofData.subarray(64);
    assert.equal(hexlify(proof.subarray(0, 48)), publicKey);
    assert.equal(proof.length, 48 + (i === 0 ? 548 : 5777));
    assert.ok(signer.verifyProof(getBytes(signed.digest), proof));
    if (printFrames) console.log(JSON.stringify({ ...signed, key, proof: hexlify(proof) }));

    if (i === 0) {
      const changedKey = getBytes(key);
      changedKey[0] ^= 1;
      const mutations = {
        fee: signingHash({ ...payment, maxFee: payment.maxFee + 1n }, key, proof.length),
        sender: signingHash({ ...payment, sender: '0x' + '33'.repeat(20) }, key, proof.length),
        call: signingHash({ ...payment, calldata: '0xab' }, key, proof.length),
        key: signingHash(payment, changedKey, proof.length),
        length: signingHash(payment, key, proof.length + 1),
      };
      assert.deepEqual(mutations, expected.mutations);
      for (const changed of Object.values(mutations)) {
        assert.notEqual(changed, signed.digest);
        assert.equal(signer.verifyProof(getBytes(changed), proof), false);
      }
    }

    proof[proof.length - 1] ^= 1;
    const altered = encodeSignedPayment(payment, publicKey, proof.subarray(48));
    assert.equal(altered.digest, signed.digest);
    assert.equal(altered.id, vector.alteredId);
    assert.notEqual(altered.id, signed.id);
    assert.equal(signer.verifyProof(getBytes(altered.digest), proof), false);
  }
  console.log('Matched two EIP-8141 payment wire vectors and five changed signing digests.');
}

export async function testOwnerPayments(session, printFrames, metered = false) {
  const label = metered ? 'metered owner' : 'owner';
  const owners = [];
  for (let i = 0; i < 3; i++) {
    const secret = createHash('sha384').update(`pali ${label} fixture ${i}`).digest();
    const signer = await session(secret, i !== 1);
    const salt = createHash('sha256').update(`pali ${label} salt ${i}`).digest();
    owners.push({ signer, salt, publicKey: signer.publicKey });
  }
  let installed;
  for (const [i, target] of (metered ? expected.meteredOwnerVectors : expected.ownerVectors).entries()) {
    const owner = owners[i];
    const next = owners[i + 1];
    const tx = { ...payment, sender: target.sender, nonce: BigInt(i), verifyStateGas: metered ? 183600n : 0n };
    const sign = (account, salt, successor, current) => signOwnerPayment(tx, account, salt, successor, current);
    assert.throws(() => sign(owner.signer, next.salt, next, installed), /opening/);
    assert.throws(() => sign(owner.signer, owner.salt, owner, installed), /new owner/);
    const signed = sign(owner.signer, owner.salt, next, installed);
    assert.equal(signed.current, target.current);
    assert.equal(signed.next, target.next);
    assert.equal(signed.digest, target.digest);
    assert.equal(signed.id, target.id);
    assert.equal(sha256(signed.raw), target.rawSha256);
    const fields = decodeRlp('0x' + signed.raw.slice(4));
    const authorization = fields[3][1][5];
    assert.equal(authorization, target.salt + target.next.slice(2));
    const proof = getBytes(fields[3][0][5]).subarray(64);
    assert.ok(owner.signer.verifyProof(getBytes(signed.digest), proof));
    const changed = getBytes(authorization);
    changed[63] ^= 1;
    const key = sha256(owner.publicKey);
    const changedDigest = signingHash({ ...tx, authorization: changed }, key, proof.length);
    assert.notEqual(changedDigest, signed.digest);
    assert.equal(owner.signer.verifyProof(getBytes(changedDigest), proof), false);
    assert.equal(ownerCommitment(tx.chainId, tx.nonce, owner.salt, owner.publicKey), signed.current);
    if (printFrames) console.log(JSON.stringify({
      ...target, raw: signed.raw, key, proof: hexlify(proof),
    }));
    installed = signed.next;
  }
  console.log('Matched signed owner birth and successor spend to independent frame vectors.');
}
