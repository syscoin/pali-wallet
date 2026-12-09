import assert from 'node:assert/strict';
import test from 'node:test';
import { dataSlice } from 'ethers';
import { frameSigningHash } from '../../source/wallet/eip8141Frame.mjs';
import { pairPrivateFrameRpc } from '../../source/wallet/eip8141PrivateRpc.mjs';
import {
  cancelFrameAction,
  framePaymentTerms,
  frameReplacementFees,
} from '../../source/wallet/privateFrameReplacement.mjs';

const sender = '0x' + 'aa'.repeat(20);
const recipient = '0x' + 'bb'.repeat(20);
const id = '0x' + '77'.repeat(32);
const gas = 735892n;
const tx = {
  chainId: 31337n,
  sender,
  nonce: 256n,
  maxFee: 100n * gas,
  tip: 10n,
  blobVersionedHashes: [],
  frames: [
    {
      mode: 3,
      flags: 0,
      target: recipient,
      executionGas: 250100n,
      stateGas: 0n,
      value: 0n,
      data: '0x01' + '00'.repeat(63 + 48 + 548),
    },
    {
      mode: 1,
      flags: 3,
      target: null,
      executionGas: 100000n,
      stateGas: 1000n,
      value: 0n,
      data: '0x',
    },
    {
      mode: 2,
      flags: 0,
      target: null,
      executionGas: 90000n,
      stateGas: 10000n,
      value: 0n,
      data: '0xff',
    },
    {
      mode: 2,
      flags: 0,
      target: recipient,
      executionGas: 250000n,
      stateGas: 5000n,
      value: 1n,
      data: '0x0100',
    },
  ],
};
function review(
  source,
  signatureBytes,
  maxFee,
  tip,
  action = framePaymentTerms(source, false).action
) {
  const [proof, verify, rotate, send] = source.frames;
  const frames = [
    {
      ...proof,
      data: dataSlice(proof.data, 0, 64),
      proofLength: BigInt(48 + signatureBytes),
    },
    verify,
    rotate,
    { ...send, target: action.target, value: action.value, data: action.data },
  ];
  return {
    signatureBytes,
    action,
    maxFee,
    tip,
    signingHash: frameSigningHash({ ...source, frames, maxFee, tip }),
  };
}
test('frame replacement fees account for each competing unit price and the new witness length', () => {
  // Nonce fields c0 82 01 00, four frames, one external value transfer.
  // A 564-byte signature adds 16*16 intrinsic gas over 548; 5,777 adds 83,664.
  for (const [size, units] of [
    [564, 736148n],
    [5777, 819556n],
  ]) {
    const min = 110n * units;
    assert.deepEqual(
      frameReplacementFees(tx, [tx], review(tx, size, min, 11n)),
      { minMaxFee: min, minTip: 11n }
    );
    assert.throws(
      () => frameReplacementFees(tx, [tx], review(tx, size, min - 1n, 11n)),
      /total fee cap/
    );
    assert.throws(
      () => frameReplacementFees(tx, [tx], review(tx, size, min, 10n)),
      /priority fee/
    );
    const other = { ...tx, maxFee: 150n * gas, tip: 15n };
    assert.throws(
      () => frameReplacementFees(tx, [tx, other], review(tx, size, min, 17n)),
      /total fee cap/
    );
    assert.throws(
      () =>
        frameReplacementFees(
          tx,
          [tx, other],
          review(tx, size, 165n * units, 16n)
        ),
      /priority fee/
    );
  }
});

test('a larger proof can hit the calldata gas floor and the signed wire protects all unchanged frames', () => {
  const small = {
    ...tx,
    maxFee: 0n,
    tip: 0n,
    frames: tx.frames.map((f) => ({ ...f, executionGas: 0n })),
  };
  // Fixed state limits 16,000, floor 12,000 + nonce, four frame overheads,
  // value transfer overhead, and 64 gas per byte including full proof data.
  const units = 413244n;
  const floor = review(small, 5777, units, 1n);
  assert.deepEqual(frameReplacementFees(small, [small], floor), {
    minMaxFee: units,
    minTip: 1n,
  });
  assert.throws(
    () =>
      frameReplacementFees(small, [small], review(small, 5777, units - 1n, 1n)),
    /total fee cap/
  );
  const altered = {
    ...small,
    frames: small.frames.map((f, i) => (i === 2 ? { ...f, data: '0x22' } : f)),
  };
  assert.throws(
    () =>
      frameReplacementFees(small, [small], review(altered, 5777, units, 1n)),
    /protected frame field/
  );
  const cancel = review(small, 564, units, 1n, cancelFrameAction);
  assert.doesNotThrow(() => frameReplacementFees(small, [small], cancel));
  assert.equal(cancel.action.value, 0n);
});

test('a pending nonce must resolve to a reviewed, still pooled frame from this account', async () => {
  let count = '0x100',
    txById = null;
  const rpc = pairPrivateFrameRpc(async (method, params) => {
    if (method === 'eth_getTransactionCount') {
      assert.equal(params[1], 'pending');
      return count;
    }
    assert.equal(method, 'eth_getTransactionByHash');
    assert.deepEqual(params, [id]);
    return txById;
  }, '0x' + '09'.repeat(32));
  const check = () => rpc.checkReplacementPool(sender, 256n, [id]);
  await check();
  count = '0x101';
  await assert.rejects(check, /different spend/);
  const known = { blockHash: null, nonce: '0x100', from: sender, hash: id };
  for (const bad of [
    { nonce: '0x101' },
    { from: recipient },
    { blockHash: id },
    { hash: '0x' + '33'.repeat(32) },
  ]) {
    txById = { ...known, ...bad };
    await assert.rejects(check, /different spend/);
  }
  txById = known;
  await check();
});
