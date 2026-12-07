import { dataSlice, decodeRlp } from 'ethers';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  encodeFrameTransaction,
  frameSigningHash,
  frameSigningPreimage,
  frameTransactionId,
} from '../../source/wallet/eip8141Frame.mjs';

// ethereum/EIPs d44d2fd4d748a6b5620529e377349d865e9fc7f0,
// assets/eip-8141/transaction-hash-vectors.json
const vectors = JSON.parse(
  readFileSync(
    new URL('./eip8141-transaction-hash-vectors.json', import.meta.url)
  )
);

const uint = (bytes) => (bytes === '0x' ? 0n : BigInt(bytes));

function fromVector(raw) {
  const [
    chainId,
    nonceKeys,
    nonce,
    sender,
    frames,
    [maxFee, tip],
    blobVersionedHashes,
  ] = decodeRlp(dataSlice(raw, 1));
  return {
    chainId: uint(chainId),
    nonceKeys,
    nonce: uint(nonce),
    sender,
    frames: frames.map(
      ([mode, flags, target, [executionGas, stateGas], value, data]) => ({
        mode: Number(uint(mode)),
        flags: Number(uint(flags)),
        target: target === '0x' ? null : target,
        executionGas: uint(executionGas),
        stateGas: uint(stateGas),
        value: uint(value),
        data,
      })
    ),
    maxFee: uint(maxFee),
    tip: uint(tip),
    blobVersionedHashes,
  };
}

for (const vector of vectors) {
  test(vector.name, () => {
    const tx = fromVector(vector.rawTransaction);
    assert.equal(encodeFrameTransaction(tx), vector.rawTransaction);
    assert.equal(frameSigningHash(tx), vector.sigHash);
    assert.equal(frameTransactionId(tx), vector.txHash);
    if (vector.partial) {
      assert.equal(frameSigningPreimage(tx), vector.partial.signingPreimage);
    }
  });
}

test('reserve each witness length before signing', () => {
  const vector = vectors.find(({ name }) => name === 'mixed');
  const signed = fromVector(vector.rawTransaction);
  const tx = {
    ...signed,
    frames: signed.frames.map((frame) =>
      frame.mode === 3
        ? {
            ...frame,
            data: dataSlice(frame.data, 0, 64),
            proofLength: BigInt((frame.data.length - 2) / 2 - 64),
          }
        : frame
    ),
  };
  assert.equal(frameSigningHash(tx), vector.sigHash);
  assert.throws(() => encodeFrameTransaction(tx), /Reserved proof length/);
  assert.throws(() => frameTransactionId(tx), /Reserved proof length/);
  tx.frames[0].proofLength += 1n;
  assert.notEqual(frameSigningHash(tx), vector.sigHash);
});

test('reject invalid wire fields before hashing', () => {
  const tx = fromVector(
    vectors.find(({ name }) => name === 'mixed').rawTransaction
  );
  assert.throws(
    () => frameSigningHash({ ...tx, nonceKeys: ['0x01'] }),
    /reserved/
  );
  const proof = tx.frames[0];
  assert.throws(
    () => frameSigningHash({ ...tx, frames: [tx.frames[2], proof] }),
    /Invalid proof frame/
  );
  assert.throws(
    () => frameSigningHash({ ...tx, frames: [{ ...proof, data: '0x01' }] }),
    /Invalid proof frame/
  );
  assert.throws(
    () =>
      frameSigningHash({
        ...tx,
        frames: [
          proof,
          { ...tx.frames[2], flags: 2, target: tx.frames[3].target },
        ],
      }),
    /Execution approval target/
  );
});
