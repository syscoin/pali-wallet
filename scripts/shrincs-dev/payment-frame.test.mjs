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

// The Python SHRINCS reference and Foundry cast use the zkOS call parameters
// with v1 owner commitments. The archived zkOS envelopes used dev1 instead.
export async function testOrdinaryContractPayments(session) {
  const owners = [];
  for (let i = 0; i < 3; i++) {
    const signer = await session(Buffer.alloc(48, 0x61 + i), i !== 1);
    owners.push({ signer, publicKey: signer.publicKey, salt: Buffer.alloc(32, 0x70 + i) });
  }
  const sender = '0x' + ownerCommitment(31337n, 0n, owners[0].salt, owners[0].publicKey).slice(-40);
  const hashes = [
    '0xb568037faced0720ca3897ea6bfbd8f9b02e10a30b23060859c5b2bf309709f7',
    '0x198ec7244e897958e654a82bf8c63559f9174f5d3e3c470b340b061983233a65',
  ];
  let installed;
  for (const [i, hash] of hashes.entries()) {
    const tx = {
      ...payment,
      sender,
      nonce: BigInt(i),
      recipient: '0x1500000000000000000000000000000000000001',
      value: 0n,
      calldata: i === 0 ? '0x01' : '0x00',
      maxFee: 10n ** 15n,
      tip: 1n,
      verifyStateGas: 183600n,
      sendExecutionGas: 120000n,
    };
    const owner = owners[i];
    const signed = signOwnerPayment(tx, owner.signer, owner.salt, owners[i + 1], installed);
    assert.equal(sha256(signed.raw), hash);
    const frames = decodeRlp('0x' + signed.raw.slice(4))[3];
    const proof = getBytes(frames[0][5]).subarray(64);
    const digestWithGas = (sendExecutionGas) => signingHash({
      ...tx, authorization: frames[1][5], sendExecutionGas,
    }, sha256(owner.publicKey), proof.length);
    assert.ok(owner.signer.verifyProof(getBytes(signed.digest), proof));
    assert.equal(owner.signer.verifyProof(getBytes(digestWithGas(119999n)), proof), false);
    assert.throws(() => digestWithGas(1n << 64n), /SEND execution gas/);
    installed = signed.next;
  }
  console.log('Matched both v1 contract call vectors and verified their signed SEND limits.');
}

// The dev1 tree used a different sender and installed owner. Its roots and
// charges can be checked for continuity but cannot describe a v1 payment.
const dev1Replay = [
  { root: '0xfbda60c819a8fd65c522ac677db60658bd5ef03b25075b13d126f59ceff58aa2',
    nonce: 0, installed: null, balance: '1000000000000000000',
    next: '0x0d76c29f39aa4f77d42f92f2d0137ef81d424e947790b8031ae25687fba92355',
    after: '0xf0ef2081a23be5d4db5a06e22ae417846880ec3559eb24957f7fbf387e3a7991',
    balanceAfter: '999160254999160155', executionGas: 558225, stateGas: 281520 },
  { root: '0xf0ef2081a23be5d4db5a06e22ae417846880ec3559eb24957f7fbf387e3a7991',
    nonce: 1, installed: '0x0d76c29f39aa4f77d42f92f2d0137ef81d424e947790b8031ae25687fba92355',
    balance: '999160254999160155',
    after: '0xff6b7ad827064bae9b22cd50f340fbb8363f8c3fb6fd652a023493ee04b8a922',
    balanceAfter: '998518365998518166', executionGas: 641889, stateGas: 0 },
];

function checkArchivedReplay() {
  for (const [i, parent] of dev1Replay.entries()) {
    assert.equal(parent.nonce, i);
    assert.equal(parent.installed, dev1Replay[i - 1]?.next ?? null);
    if (i) {
      assert.equal(parent.root, dev1Replay[i - 1].after);
      assert.equal(parent.balance, dev1Replay[i - 1].balanceAfter);
    }
    const charged = BigInt(parent.executionGas + parent.stateGas) * (1n + payment.tip);
    assert.equal(BigInt(parent.balance) - charged - payment.value, BigInt(parent.balanceAfter));
  }
}

export async function testOwnerPayments(session, printFrames, metered = false) {
  if (metered) checkArchivedReplay();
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
    assert.equal(target.rotation, i);
    const expectedInstalled = i ? target.current : undefined;
    assert.equal(installed, expectedInstalled);
    const signed = sign(owner.signer, owner.salt, next, expectedInstalled);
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
