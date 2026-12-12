import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Interface, getAddress, getBytes, keccak256, toBeHex } from 'ethers';

import { decodeFrameTransaction } from '../../source/wallet/eip8141Frame.mjs';
import { pairPinnedZksysFrameRpc } from '../../source/wallet/eip8141PrivateRpc.mjs';
import { privateRpc, block, genesis, header, recipient } from './eip8141-rpc-fixture.mjs';
import { createFixtureSigner } from './development-signer.mjs';

const tank = getAddress('0x' + '6a'.repeat(20));
const token = getAddress('0x' + '6b'.repeat(20));
const runtime = '0x60006000fd'; // synthetic immutable tank code identity
const marker = '0x' + '71'.repeat(32);
const at = { blockHash: block, requireCanonical: true };
const tankAbi = new Interface([
  'function creditOf(address) view returns (uint256)',
  'function totalCredits() view returns (uint256)',
]);
const tokenAbi = new Interface(['function transfer(address,uint256)']);
const entireLiquidBalance = 1234567890000000000000n;
const reviewedFeeCap = 20n;

async function fixture() {
  const wasm = await WebAssembly.compile(
    readFileSync(new URL('./private-signer.wasm', import.meta.url))
  );
  const signer = await createFixtureSigner(wasm, Buffer.alloc(48, 91), true, 'zksys');
  const initial = {
    publicKey: signer.publicKey,
    salt: Buffer.alloc(32, 92),
  };
  const successor = await createFixtureSigner(wasm, Buffer.alloc(48, 93), false, 'zksys');
  const mock = privateRpc({
    chain: '0x167d',
    marker,
    balance: '0x0',
    credit: reviewedFeeCap,
    total: 1000n,
    tankRuntime: runtime,
  });
  const review = {
    userSalt: toBeHex(2, 32),
    initialOwner: initial,
    owner: initial,
    nextOwner: { publicKey: successor.publicKey, salt: Buffer.alloc(32, 94) },
    limits: {
      deploy: { execution: 64000n, state: 300000n },
      proof: { execution: 250100n, state: 0n },
      verify: { execution: 65536n, state: 0n },
      rotate: { execution: 64000n, state: 100000n },
      send: { execution: 120000n, state: 250000n },
    },
    // A nonzero tip is already inside the total cap.
    fees: { maxFee: reviewedFeeCap, tip: 1n },
    action: {
      kind: 'execute',
      target: token,
      value: 0n,
      data: tokenAbi.encodeFunctionData('transfer', [recipient, entireLiquidBalance]),
    },
    signatureBytes: 548,
  };
  const called = [];
  const tankCodeReads = [];
  const client = pairPinnedZksysFrameRpc(async (method, params) => {
    if (method === 'eth_getCode' && params[0] === tank) {
      assert.deepEqual(params[1], at);
      tankCodeReads.push(params[1]);
      if (mock.state.tankCodeUnavailable) throw Error('Historic code unavailable');
      return mock.state.tankRuntime;
    }
    if (method === 'eth_call' && params[0].to === tank) {
      assert.deepEqual(params[1], at);
      const request = tankAbi.parseTransaction(params[0]);
      if (request.name === 'creditOf') {
        called.push(request.args[0]);
        return toBeHex(mock.state.credit, 32);
      }
      assert.equal(request.name, 'totalCredits');
      return toBeHex(mock.state.total, 32);
    }
    return mock.request(method, params);
  }, {
    expectedGenesisHash: genesis,
    profileMarker: marker,
    gasTank: { address: tank, runtimeHash: keccak256(runtime) },
  });
  return { client, review, state: mock.state, signer, called, tankCodeReads };
}

test('zero SYS plus tank credit covers a full zkSYS token Send without reducing its amount', async () => {
  const { client, review, state, signer, called } = await fixture();
  const prepared = await client.prepare(review);
  assert.equal(prepared.review.expectedFeeAsset, 'zkSYS');
  assert.equal(prepared.review.maxFee, reviewedFeeCap);
  assert.equal(prepared.review.tip, 1n);
  assert.equal(prepared.review.action.value, 0n);
  const signed = await prepared.authorize({
    approve: (actual) => {
      assert.equal(actual, prepared.review);
      return true;
    },
    sign: (digest, size) => signer.signPrepared((length) => {
      assert.equal(length, size);
      return getBytes(digest);
    }),
    verify: (digest, witness) => signer.verifyProof(getBytes(digest), getBytes(witness)),
  });
  assert.deepEqual(called, [prepared.review.sender, prepared.review.sender]);
  const tx = decodeFrameTransaction(signed.raw);
  assert.equal(tx.chainId, 5757n);
  assert.equal(tx.maxFee, reviewedFeeCap);
  const send = tx.frames.at(-1);
  assert.equal(send.value, 0n);
  assert.equal(getAddress(send.target), token);
  const [to, amount] = tokenAbi.decodeFunctionData('transfer', send.data);
  assert.equal(to, recipient);
  assert.equal(amount, entireLiquidBalance);
  Object.assign(state, { raw: signed.raw, accepted: signed.id });
  assert.equal(await prepared.broadcast(signed, async (record) => {
    assert.equal(record, signed);
    assert.equal(state.sent, undefined);
  }), signed.id);
  assert.equal(state.sent, 1);
  // Submission is mocked. This proves wallet review/signing preserves the
  // transfer and allows the funded tank; it is not a node settlement test.
});

test('confirmed Frames report the exact paid asset, not their quote, even on app revert', async () => {
  const { client, review, state, signer, called, tankCodeReads } =
    await fixture();
  const prepared = await client.prepare(review);
  assert.equal(prepared.review.expectedFeeAsset, 'zkSYS');
  const signed = await prepared.authorize({
    approve: () => true,
    sign: (digest) => signer.signPrepared(() => getBytes(digest)),
    verify: (digest, witness) =>
      signer.verifyProof(getBytes(digest), getBytes(witness)),
  });
  Object.assign(state, {
    raw: signed.raw,
    accepted: signed.id,
    deployed: true,
    nonce: '0x2',
    rotation: 1n,
    commitment: prepared.review.nextOwner,
    credit: 0n, // Post-state credit need not cover the already-paid fee.
    transactions: [signed.id],
    receipt: {
      transactionHash: signed.id,
      blockHash: block,
      blockNumber: header.number,
      transactionIndex: '0x0',
      type: '0x6',
      from: prepared.review.sender,
      payer: prepared.review.sender,
      gasUsed: '0x4',
      effectiveGasPrice: '0x2',
      frameFeePaid: '0x9',
      frameFeeAsset: { kind: 'prepaidZkSys', tank },
      status: '0x0',
      frameReceipts: [1, 1, 1, 1, 0].map((status) => ({
        status: '0x' + status,
      })),
    },
  });
  const count = called.length;
  const reads = tankCodeReads.length;
  const prepaid = await prepared.lookup(signed);
  assert.equal(prepaid.action, '0x0');
  assert.equal(prepaid.rotation, 1n);
  assert.equal(prepaid.fee, 9n); // Not gasUsed * effectiveGasPrice (8).
  assert.equal(prepaid.paidAsset, 'zkSYS');
  assert.equal(called.length, count);
  assert.equal(tankCodeReads.length, reads + 1);

  state.receipt.frameFeeAsset = { kind: 'nativeSys' };
  const native = await prepared.lookup(signed);
  assert.equal(native.paidAsset, 'SYS');
  assert.equal(tankCodeReads.length, reads + 1);

  for (const asset of [
    undefined,
    null,
    { kind: 'other' },
    { kind: 'nativeSys', tank },
    { kind: 'prepaidZkSys', tank: token },
    { kind: 'prepaidZkSys', tank: 'wrong' },
  ]) {
    state.receipt.frameFeeAsset = asset;
    const unverified = await prepared.lookup(signed);
    assert.equal(unverified.rotation, 1n);
    assert.equal(unverified.fee, 9n);
    assert.equal(unverified.paidAsset, null);
  }
  assert.equal(tankCodeReads.length, reads + 1);

  state.receipt.frameFeeAsset = { kind: 'prepaidZkSys', tank };
  state.tankRuntime = '0x6001';
  assert.equal((await prepared.lookup(signed)).paidAsset, null);
  state.tankRuntime = runtime;
  state.tankCodeUnavailable = true;
  assert.equal((await prepared.lookup(signed)).paidAsset, null);
  state.tankCodeUnavailable = false;

  const beforeHistorical = tankCodeReads.length;
  delete state.receipt.frameFeePaid;
  const historical = await prepared.lookup(signed);
  assert.equal(historical.rotation, 1n);
  assert.equal(historical.fee, null);
  assert.equal(historical.paidAsset, null);
  assert.equal(tankCodeReads.length, beforeHistorical);

  state.receipt.frameFeePaid = '0x9';
  state.canonical = { ...header, hash: genesis };
  await assert.rejects(prepared.lookup(signed), /block changed/);
});

test('tank affordability never spends native value or silently replaces the reviewed funding source', async () => {
  const { client, review, state } = await fixture();
  await assert.rejects(
    client.prepare({ ...review, action: { ...review.action, value: 1n } }),
    /does not cover the call value/
  );
  state.credit = reviewedFeeCap - 1n;
  await assert.rejects(client.prepare(review), /Neither/);
  state.balance = '0x14';
  const native = await client.prepare(review);
  assert.equal(native.review.expectedFeeAsset, 'SYS');
  state.credit = reviewedFeeCap;
  const tankPaid = await client.prepare(review);
  assert.equal(tankPaid.review.expectedFeeAsset, 'zkSYS');
  await assert.rejects(tankPaid.authorize({
    approve: () => {
      state.credit -= 1n;
      return true;
    },
    sign: () => assert.fail('the funding source changed before signing'),
  }), /fee source changed/);
  state.tankRuntime = '0x';
  await assert.rejects(client.prepare(review), /gas tank is unavailable/);
  state.tankRuntime = runtime;
  state.total = 0n;
  await assert.rejects(client.prepare(review), /Invalid Frame gas tank credit/);
});
