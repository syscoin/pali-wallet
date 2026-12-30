import {
  Interface,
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
  decodeFrameTransaction,
  encodeFrameTransaction,
  frameSigningHash,
  frameSigningPreimage,
  frameTransactionId,
  maxFrameGas,
} from '../../source/wallet/eip8141Frame.mjs';
import {
  MAX_FRAME_BATCH_DATA_BYTES,
  decodeBatchCalls,
  encodeBatchCall,
  normalizeNativeFrameCall,
  reviewNativeFrameBatch,
} from '../../source/wallet/nativeFrameCallRequest.mjs';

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
  test('Frame batch links are signed on ' + chainId, () => {
    for (const flags of [[0], [4, 0], [4, 4, 0]]) {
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
        if (frame.flags !== 4) continue;
        frame.flags ^= 4;
        assert.notEqual(frameSigningHash(tx), digest);
        assert.notEqual(frameTransactionId(tx), id);
        assert.equal(maxFrameGas(tx), originalGas);
        frame.flags ^= 4;
      }
    }
  });
}

test('reserved flag bits are rejected for all targets and frame modes', () => {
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
    reject(3, { 1: flags }); // external token call
    reject(3, { 1: flags, 2: '0x' }); // implicit self, including rotation
    reject(3, { 1: flags, 2: sender }); // explicit self
  }
  for (const flags of [9, 10, 11, 13, 14, 15, 16, 255, 2 ** 32 + 8])
    reject(3, { 1: toBeHex(flags) });
  reject(4, { 1: '0x04' }, /following non-VERIFY/);
  const tx = fromVector(mixed.rawTransaction);
  tx.sender = sender;
  for (const target of [getBytes(sender), '0x' + 'AB'.repeat(20)]) {
    Object.assign(tx.frames[3], { flags: 8, target });
    assert.throws(() => frameSigningHash(tx), /Invalid frame flags/);
  }
});

test('canonical integer and atomic group checks', () => {
  const fields = decodeRlp(dataSlice(mixed.rawTransaction, 1));
  fields[4][3][1] = '0x00';
  assert.throws(() => decodeFrameTransaction(typed(fields)), /Noncanonical/);
  const tx = fromVector(withSenderFrames(mixed.rawTransaction, 57n, [4, 0]));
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

test('only the wallet introduces executeChecked for selected token calls', () => {
  const sender = '0x' + '11'.repeat(20);
  const token = '0x' + '22'.repeat(20);
  const receiver = '0x' + '33'.repeat(20);
  const abi = new Interface([
    'function executeChecked(address,bytes)',
    'function transfer(address,uint256)',
    'function approve(address,uint256)',
  ]);
  const transfer = abi.encodeFunctionData('transfer', [receiver, 10]);
  const approval = abi.encodeFunctionData('approve', [receiver, 10]);
  const wrap = (target, data) => concat(['0x4e9b1d08', target, data]);
  const checked = wrap(token, transfer);
  assert.equal(getBytes(checked).length, 4 + 20 + 68);
  const request = { from: sender, to: token, data: transfer };
  const call = normalizeNativeFrameCall(request, sender);
  assert.equal(call.data, transfer);
  assert.throws(() =>
    normalizeNativeFrameCall({ ...request, to: sender, data: checked }, sender)
  );
  assert.throws(() =>
    reviewNativeFrameBatch([{ ...call, target: sender, data: checked }], sender)
  );
  assert.throws(() =>
    reviewNativeFrameBatch([{ ...call, requireTrue: false }], sender)
  );

  const { calls } = reviewNativeFrameBatch([call], sender);
  const encoded = encodeBatchCall(calls, 0);
  assert.deepEqual(encoded, { target: null, value: 0n, data: checked });
  const frame = { ...encoded, flags: 0, mode: 2 };
  assert.deepEqual(decodeBatchCalls([frame], sender), calls);
  const direct = { ...frame, data: transfer, target: token };
  assert.throws(() => decodeBatchCalls([direct], sender));
  for (const data of [
    wrap(sender, transfer),
    wrap(token, approval),
    wrap(token, '0x12345678' + transfer.slice(10)),
    wrap(token, checked),
    abi.encodeFunctionData('executeChecked', [token, transfer]),
    checked.slice(0, -2),
    checked + '00',
    wrap(token, '0x' + '00'.repeat(MAX_FRAME_BATCH_DATA_BYTES + 1)),
  ])
    assert.throws(() => decodeBatchCalls([{ ...frame, data }], sender));

  for (const unchecked of [
    { ...call, data: approval },
    { ...call, value: 1n },
    { ...call, data: '0xa9059cbb' },
    { ...call, data: '0xdeadbeef' },
  ]) {
    const batch = reviewNativeFrameBatch([unchecked], sender);
    assert.deepEqual(encodeBatchCall(batch.calls, 0), unchecked);
    assert.deepEqual(
      decodeBatchCalls([{ ...frame, ...unchecked }], sender),
      batch.calls
    );
  }
});
