import {
  concat,
  dataSlice,
  decodeRlp,
  encodeRlp,
  getBytes,
  keccak256,
  toBeHex,
} from 'ethers';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  FRAME_REQUIRE_TRUE,
  decodeFrameTransaction,
  encodeFrameTransaction,
  frameSigningHash,
  frameSigningPreimage,
  frameTransactionId,
  maxFrameGas,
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
    assert.deepEqual(decodeFrameTransaction(vector.rawTransaction), tx);
    assert.equal(encodeFrameTransaction(tx), vector.rawTransaction);
    assert.equal(frameSigningHash(tx), vector.sigHash);
    assert.equal(frameTransactionId(tx), vector.txHash);
    if (vector.partial) {
      assert.equal(frameSigningPreimage(tx), vector.partial.signingPreimage);
    }
  });
}

function reserveWitnesses(signed) {
  return {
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
}

test('reserve each witness length before signing', () => {
  const vector = vectors.find(({ name }) => name === 'mixed');
  const tx = reserveWitnesses(fromVector(vector.rawTransaction));
  assert.equal(frameSigningHash(tx), vector.sigHash);
  assert.throws(() => encodeFrameTransaction(tx), /Reserved proof length/);
  assert.throws(() => frameTransactionId(tx), /Reserved proof length/);
  tx.frames[0].proofLength += 1n;
  assert.notEqual(frameSigningHash(tx), vector.sigHash);
});

const mixed = vectors.find(({ name }) => name === 'mixed');
const typed = (fields) => concat(['0x06', encodeRlp(fields)]);
// Apply the same edits to the independent upstream wire and signing vectors.
// The application data has no token selector, and the call transfers value.
function withSenderFrames(source, chainId, flags) {
  const fields = decodeRlp(dataSlice(source, 1));
  fields[0] = toBeHex(chainId);
  const frames = fields[4];
  const [mode, , target, gas, , data] = frames.pop();
  for (const flag of flags)
    frames.push([mode, flag ? toBeHex(flag) : '0x', target, gas, '0x2a', data]);
  return typed(fields);
}

for (const chainId of [57n, 5700n, 5757n]) {
  test(
    'RequireTrue is signed for standalone and atomic calls on ' + chainId,
    () => {
      assert.equal(FRAME_REQUIRE_TRUE, 8);
      for (const flags of [[8], [12, 0], [4, 8], [12, 12, 8]]) {
        const raw = withSenderFrames(mixed.rawTransaction, chainId, flags);
        const preimage = withSenderFrames(
          mixed.partial.signingPreimage,
          chainId,
          flags
        );
        const digest = keccak256(preimage);
        const id = keccak256(typed([digest, mixed.witnessHash]));
        const tx = fromVector(raw);
        assert.deepEqual(decodeFrameTransaction(raw), tx);
        assert.equal(encodeFrameTransaction(tx), raw);
        assert.equal(frameSigningPreimage(tx), preimage);
        assert.equal(frameSigningPreimage(reserveWitnesses(tx)), preimage);
        assert.equal(frameSigningHash(tx), digest);
        assert.equal(frameTransactionId(tx), id);
        const originalGas = maxFrameGas(tx);
        for (const frame of tx.frames) {
          if (!(frame.flags & FRAME_REQUIRE_TRUE)) continue;
          frame.flags ^= FRAME_REQUIRE_TRUE;
          assert.notEqual(frameSigningHash(tx), digest);
          assert.notEqual(frameTransactionId(tx), id);
          assert.equal(maxFrameGas(tx), originalGas);
          frame.flags ^= FRAME_REQUIRE_TRUE;
        }
      }
    }
  );
}

test('RequireTrue requires an explicit external SENDER and forbids approval bits', () => {
  const sender = '0x' + 'ab'.repeat(20);
  const reject = (index, patch, expected = /Invalid frame flags/) => {
    const fields = decodeRlp(dataSlice(mixed.rawTransaction, 1));
    fields[3] = sender;
    const frames = fields[4];
    frames.push([...frames[3]]);
    Object.assign(frames[index], patch);
    const raw = typed(fields);
    const tx = fromVector(raw);
    assert.throws(() => decodeFrameTransaction(raw), expected);
    for (const check of [
      encodeFrameTransaction,
      frameSigningPreimage,
      frameTransactionId,
    ])
      assert.throws(() => check(tx), expected);
  };
  for (const flags of ['0x08', '0x0c']) {
    reject(0, { 1: flags }); // PROOF
    reject(2, { 1: flags, 2: '0x' + 'cd'.repeat(20) }); // VERIFY
    reject(3, { 0: '0x', 1: flags }); // DEFAULT
    reject(3, { 1: flags, 2: '0x' }); // implicit self, including rotation
    reject(3, { 1: flags, 2: sender }); // explicit self
  }
  for (const flags of [9, 10, 11, 13, 14, 15, 16, 255, 2 ** 32 + 8])
    reject(3, { 1: toBeHex(flags) });
  reject(4, { 1: '0x0c' }, /following non-VERIFY/);
  const tx = fromVector(mixed.rawTransaction);
  tx.sender = sender;
  for (const target of [getBytes(sender), '0x' + 'AB'.repeat(20)]) {
    Object.assign(tx.frames[3], { flags: 8, target });
    assert.throws(() => frameSigningHash(tx), /Invalid frame flags/);
  }
});

test('RequireTrue preserves canonical integer and atomic group checks', () => {
  const fields = decodeRlp(dataSlice(mixed.rawTransaction, 1));
  fields[4][3][1] = '0x0008';
  assert.throws(() => decodeFrameTransaction(typed(fields)), /Noncanonical/);
  const tx = fromVector(withSenderFrames(mixed.rawTransaction, 57n, [12, 0]));
  tx.frames[4].mode = 1;
  tx.frames[4].value = 0n;
  assert.throws(() => frameSigningHash(tx), /following non-VERIFY/);
  tx.frames[4].mode = 2;
  tx.frames[4].flags = 1;
  assert.throws(() => frameSigningHash(tx), /cannot approve/);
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
