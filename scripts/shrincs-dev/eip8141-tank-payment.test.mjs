import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Interface, getAddress, getBytes, keccak256, toBeHex, toQuantity } from 'ethers';

import { decodeFrameTransaction } from '../../source/wallet/eip8141Frame.mjs';
import { pairPinnedZksysFrameRpc } from '../../source/wallet/eip8141PrivateRpc.mjs';
import { implementationCode, pins, proxy } from './eip8141-guardian-recovery-fixture.mjs';
import { privateRpc, block, genesis, header } from './eip8141-rpc-fixture.mjs';
import { createFixtureSigner } from './development-signer.mjs';

const tank = getAddress('0xb49943ea232624dd4aa63e18186076c6c99a68ef');
const token = getAddress('0x6ebb170f69d886916d9ee9e585ce39e626cbc35d');
// ZkSysGasTank.sol, solc 0.8.28, IR, 200 runs, no metadata, canonical token immutable.
const runtime = readFileSync(new URL('./eip8141-tank-runtime.hex', import.meta.url), 'utf8').trim();
const marker = '0xf720218fa28ba623de48c9dcd9154cc40bbd14e2ece3b88479e0ea898b23f720';
const at = { blockHash: block, requireCanonical: true };
const tankAbi = new Interface([
  'function creditOf(address) view returns (uint256)',
  'function totalCredits() view returns (uint256)',
]);
const tokenAbi = new Interface(['function transfer(address,uint256)']);
const recipient = getAddress('0x' + '7b'.repeat(20));
const entireLiquidBalance = 77n;
const reviewedFeeCap = 8000000000n;

async function fixture(tag = 182) {
  const wasm = await WebAssembly.compile(
    readFileSync(new URL('./private-signer.wasm', import.meta.url))
  );
  const signer = await createFixtureSigner(wasm, Buffer.alloc(48, tag), true, 'zksys');
  const initial = {
    publicKey: signer.publicKey,
    salt: Buffer.alloc(32, tag),
  };
  const successor = await createFixtureSigner(wasm, Buffer.alloc(48, tag + 1), true, 'zksys');
  const mock = privateRpc({
    chain: '0x167d',
    marker,
    balance: '0x0',
    credit: reviewedFeeCap,
    total: 10000000000n,
    tankRuntime: runtime,
  });
  const review = {
    userSalt: toBeHex(2, 32),
    initialOwner: initial,
    owner: initial,
    nextOwner: { publicKey: successor.publicKey, salt: Buffer.alloc(32, tag + 1) },
    limits: {
      deploy: { execution: 64000n },
      proof: { execution: 250100n, state: 0n },
      verify: { execution: 65536n },
      rotate: { execution: 64000n, state: 100000n },
      send: { execution: 120000n, state: 250000n },
    },
    // A nonzero tip is already inside the total cap.
    fees: { maxFee: reviewedFeeCap, tip: 7n },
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
    if (method === 'eth_getBlockByNumber' || method === 'eth_getBlockByHash')
      return {
        ...(await mock.request(method, params)),
        gasLimit: mock.state.gasLimit,
        timestamp: '0x64',
        baseFeePerGas: mock.state.minedBase ?? '0x3e8',
      };
    if (method === 'eth_getCode' && params[0].toLowerCase() === pins.implementation)
      return implementationCode;
    if (method === 'eth_call' && ['0x0ee9bf14','0x306d77a9'].includes(params[0].data))
      return toBeHex(0n, 32);
    if (method === 'eth_getCode' && params[0] === tank) {
      assert.deepEqual(params[1], at);
      tankCodeReads.push(params[1]);
      if (mock.state.tankCodeUnavailable) throw Error('Historic code unavailable');
      return mock.state.tankRuntime;
    }
    if (method === 'eth_getBalance') mock.state.sender = params[0];
    if (method === 'eth_call' && params[0].to === token) {
      assert.deepEqual(params[1], at);
      assert.equal(params[0].data, '0x70a08231' + toBeHex(mock.state.sender, 32).slice(2));
      return mock.state.liquid ?? toBeHex(entireLiquidBalance, 32);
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
  return { client, review, state: mock.state, signer, successor, wasm, called, tankCodeReads };
}

test('5757 batches total native and token spends, sign once and verify partial failure', async () => {
  const { client, review, signer, state } = await fixture(212);
  const transfer = (amount) => ({
    ...review.action,
    data: tokenAbi.encodeFunctionData('transfer', [recipient, amount]),
  });
  const calls = [
    transfer(30n),
    transfer(47n),
    {
      kind: 'execute',
      target: recipient,
      data: '0x',
      value: 2n,
    },
  ];
  const input = {
    ...review,
    signatureBytes: 5777,
    action: { kind: 'batch', calls },
  };
  await assert.rejects(client.prepare(input), /block gas/);
  state.gasLimit = toQuantity(30000000n);
  await assert.rejects(client.prepare(input), /Not enough SYS/);
  state.balance = '0x2';
  await assert.rejects(
    client.prepare({ ...input, signatureBytes: 548 }),
    /stateless/
  );
  await assert.rejects(
    client.prepare({
      ...input,
      action: { kind: 'batch', calls: [transfer(31n), transfer(47n)] },
    }),
    /Not enough spendable zkSYS/
  );
  const prepared = await client.prepare(input);
  assert.equal(prepared.review.action.value, 2n);
  assert.equal(prepared.review.expectedFeeAsset, 'zkSYS');
  assert.equal(prepared.review.intent.actions.length, 3);
  assert.equal(prepared.review.action.calls[1].data, transfer(47n).data);
  calls[1] = transfer(99n);
  signer.forgetLeafState();
  const signed = await prepared.authorize({
    approve: (r) => r === prepared.review,
    sign: (digest) => signer.sign(getBytes(digest)),
    verify: (digest, witness) =>
      signer.verifyProof(getBytes(digest), getBytes(witness)),
  });
  const tx = decodeFrameTransaction(signed.raw);
  assert.deepEqual(
    tx.frames.map((f) => f.flags),
    [0, 0, 3, 0, 4, 4, 0]
  );
  assert.equal(tx.frames[5].target, null);
  assert.equal(
    tx.frames[5].data,
    new Interface([
      'function executeChecked(address,bytes)',
    ]).encodeFunctionData('executeChecked', [token, transfer(47n).data])
  );
  assert.equal(prepared.review.intent.actions[1].data, transfer(47n).data);
  assert.equal(prepared.review.intent.actions[1].to, token);
  assert.equal(prepared.review.intent.actions[1].requireTrue, true);
  Object.assign(state, {
    raw: signed.raw,
    accepted: signed.id,
    deployed: true,
    code: proxy,
    nonce: '0x2',
    rotation: 1n,
    commitment: prepared.review.nextOwner,
    transactions: [signed.id],
    receipt: {
      transactionHash: signed.id,
      blockHash: block,
      blockNumber: header.number,
      transactionIndex: '0x0',
      type: '0x6',
      from: prepared.review.sender,
      payer: prepared.review.sender,
      status: '0x0',
      frameReceipts: [1, 1, 1, 1, 1, 0, 2].map((s) => ({ status: '0x' + s })),
    },
  });
  const result = await prepared.lookup(signed);
  assert.equal(result.action, '0x0');
  assert.equal(result.rotation, 1n);
  assert.equal(result.intent.status, 'failed');
  state.receipt.frameReceipts.at(-1).status = '0x1';
  await assert.rejects(prepared.lookup(signed), /application status/);
  await assert.rejects(
    prepared.confirm(signed, state.receipt),
    /batch receipt/
  );
});

test('zero SYS plus tank credit covers a full zkSYS token Send without reducing its amount', async () => {
  const { client, review, state, signer, called } = await fixture();
  const prepared = await client.prepare(review);
  assert.equal(prepared.review.expectedFeeAsset, 'zkSYS');
  assert.equal(prepared.review.maxFee, reviewedFeeCap);
  assert.equal(prepared.review.tip, 7n);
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
  assert.equal(tx.frames[0].executionGas, 250100n);
  assert.equal(tx.frames[1].stateGas, 448290n);
  assert.equal(tx.frames[2].stateGas, 302940n);
  assert.deepEqual(tx.frames.map(({ mode, executionGas, stateGas }) =>
    ({ mode, executionGas, stateGas })), prepared.review.gasBudgets);
  // Pin the generated wallet budget. A guest replay is a separate qualification.
  assert.equal(prepared.review.maxGas, 1695729n);
  assert.equal(prepared.review.reservation, 1707599103n);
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

test('prepaid credit cannot fund a token transfer or replace an exact balance word', async () => {
  const { client, review, state } = await fixture();
  for (const liquid of ['0x', '0x4d', toBeHex(entireLiquidBalance, 33)]) {
    state.liquid = liquid;
    await assert.rejects(client.prepare(review), /zkSYS balance/);
  }
  state.liquid = toBeHex(entireLiquidBalance, 32);
  const prepared = await client.prepare(review);
  state.liquid = toBeHex(entireLiquidBalance - 1n, 32);
  await assert.rejects(prepared.authorize({ approve: () => true, sign: assert.fail }), /spendable zkSYS/);
  assert.equal(state.sent, undefined);
});

test('5757 defaults reproduce both signed payments at 1000 native per gas', async () => {
  const { client, review, state, signer, successor, wasm } = await fixture(194);
  delete review.limits.proof;
  review.fees.maxFee = 1455705n * 1000n - 1n;
  await assert.rejects(client.prepare(review), /fee cap does not fit/);
  review.fees.maxFee = reviewedFeeCap;
  const sign = async (key, maxGas, id) => {
    const prepared = await client.prepare(review);
    assert.equal(prepared.review.gasBudgets[0].executionGas, state.deployed ? 30100n : 10100n);
    assert.equal(prepared.review.maxGas, maxGas);
    assert.equal(prepared.review.reservation, 1007n * maxGas);
    const signed = await prepared.authorize({
      approve: () => true,
      sign: (digest) => key.sign(getBytes(digest)),
      verify: (digest, proof) => key.verifyProof(getBytes(digest), getBytes(proof)),
    });
    // The Guardian implementation pin fixes the CREATE2 sender for both payments.
    assert.equal(decodeFrameTransaction(signed.raw).sender, '0x9ce5eb86db90a1fc5990326d27d67514dcba270d');
    assert.equal(signed.id, id);
    return prepared.review.nextOwner;
  };
  const commitment = await sign(signer, 1455705n,
    '0x9fa98d86dd6002d9d01863d33f265c53788347bffe3bfd1d64c84d1e9352824c');
  Object.assign(state, { deployed: true, code: proxy, nonce: '0x2', rotation: 1n, commitment });
  const next = await createFixtureSigner(wasm, Buffer.alloc(48, 196), false, 'zksys');
  review.owner = review.nextOwner;
  review.nextOwner = { publicKey: next.publicKey, salt: Buffer.alloc(32, 196) };
  // A deployed transfer reserves 20,000 extra execution gas. Even a funded
  // tank must not override a wallet cap computed for the previous budget.
  review.fees.maxFee = 959624n * 1000n - 1n;
  await assert.rejects(client.prepare(review), /fee cap does not fit/);
  review.fees.maxFee = reviewedFeeCap;
  await sign(successor, 959624n,
    '0x4058a9aacf7a94d2ca1a718cbd8351372654433fcd2e7d6ec150102e943147f1');
});

test('5757 rejects explicit proof gas below the selected signature cost', async () => {
  const { client, review } = await fixture();
  for (const signatureBytes of [548, 564, 580, 5777]) {
    const minimum = signatureBytes === 5777 ? 80100n : 10100n;
    for (const execution of [0n, minimum - 1n]) {
      review.limits.proof.execution = execution;
      await assert.rejects(
        client.prepare({ ...review, signatureBytes }),
        /Insufficient zkSYS Frame proof gas/
      );
    }
    review.limits.proof.execution = minimum;
    const prepared = await client.prepare({ ...review, signatureBytes });
    assert.equal(prepared.review.gasBudgets[0].executionGas, minimum);
  }
});

test('5757 zero-tip defaults price the reserved signature separately from calldata', async () => {
  const { client, review, signer } = await fixture();
  delete review.limits.proof;
  review.fees.tip = 0n;
  for (const signatureBytes of [548, 564, 580]) {
    const compact = await client.prepare({ ...review, signatureBytes });
    assert.equal(compact.review.gasBudgets[0].executionGas, 10100n);
  }
  signer.forgetLeafState();
  const stateless = await client.prepare({ ...review, signatureBytes: 5777 });
  assert.equal(stateless.review.gasBudgets[0].executionGas, 80100n);
  const signed = await stateless.authorize({
    approve: () => true,
    sign: (digest) => signer.sign(getBytes(digest)),
    verify: (digest, proof) => signer.verifyProof(getBytes(digest), getBytes(proof)),
  });
  assert.equal(decodeFrameTransaction(signed.raw).frames[0].executionGas, 80100n);
  assert.equal(stateless.review.reservation, stateless.review.maxGas * 1000n);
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
  // At inclusion the total fee cap binds. The actual charge isn't the
  // execution price times gas used, including when the final action reverts.
  const maxGas = prepared.review.maxGas;
  const gas = maxGas - maxGas / 1000n;
  const price = reviewedFeeCap / maxGas;
  assert.ok((price + prepared.review.tip) * gas >= reviewedFeeCap);
  assert.ok(reviewedFeeCap / gas > price);
  Object.assign(state, {
    minedBase: toQuantity(price),
    raw: signed.raw,
    accepted: signed.id,
    deployed: true,
    code: proxy,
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
      gasUsed: toQuantity(gas),
      effectiveGasPrice: toQuantity(price),
      frameFeePaid: toQuantity(reviewedFeeCap),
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
  assert.equal(prepaid.fee, reviewedFeeCap);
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
    assert.equal(unverified.fee, reviewedFeeCap);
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

  state.receipt.frameFeePaid = toQuantity(reviewedFeeCap - 1n);
  await assert.rejects(prepared.lookup(signed), /gas price disagree/);
  state.receipt.frameFeePaid = toQuantity(reviewedFeeCap);
  state.receipt.effectiveGasPrice = toQuantity(reviewedFeeCap / gas);
  assert.equal((await prepared.lookup(signed)).fee, reviewedFeeCap);
  state.canonical = { ...header, hash: genesis };
  await assert.rejects(prepared.lookup(signed), /block changed/);
});

test('tank affordability never spends native value or silently replaces the reviewed funding source', async () => {
  const { client, review, state } = await fixture();
  await assert.rejects(
    client.prepare({ ...review, action: { ...review.action, value: 1n } }),
    /Not enough SYS for this amount/
  );
  state.credit = reviewedFeeCap - 1n;
  await assert.rejects(client.prepare(review), /Neither/);
  state.balance = '0x' + reviewedFeeCap.toString(16);
  state.credit = 1n;
  const native = await client.prepare(review);
  assert.equal(native.review.expectedFeeAsset, 'SYS');
  state.credit = native.review.reservation;
  const tankPaid = await client.prepare(review);
  assert.equal(tankPaid.review.expectedFeeAsset, 'zkSYS');
  await assert.rejects(tankPaid.authorize({
    approve: () => {
      state.credit = 1n;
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

test('5757 budgets keep higher limits and distinguish a zero tip from a capped tip', async () => {
  const { client, review } = await fixture();
  review.fees.tip = 0n;
  const zero = await client.prepare(review);
  assert.equal(zero.review.gasBudgets[2].stateGas, 201960n);
  assert.equal(zero.review.reservation, zero.review.maxGas * 1000n);
  review.fees.tip = 7n;
  const tipped = await client.prepare(review);
  assert.equal(tipped.review.maxGas - zero.review.maxGas, 100980n);
  const minimum = tipped.review.maxGas * 1000n;
  review.fees.maxFee = minimum - 1n;
  await assert.rejects(client.prepare(review), /fee cap does not fit/);
  review.fees.maxFee = minimum + 1n;
  const capped = await client.prepare(review);
  assert.equal(capped.review.reservation, minimum + 1n);
  assert.equal(capped.review.maxFee, minimum + 1n);
  review.fees.maxFee = reviewedFeeCap;
  review.limits.verify.state = 302939n;
  await assert.rejects(client.prepare(review), /Insufficient zkSYS Frame state gas/);
  review.limits.verify.state = 400000n;
  review.limits.deploy.state = 448289n;
  await assert.rejects(client.prepare(review), /Insufficient zkSYS Frame state gas/);
  review.limits.proof.execution = 1200000n;
  review.limits.deploy.state = 500000n;
  const custom = await client.prepare(review);
  assert.equal(custom.review.gasBudgets[0].executionGas, 1200000n);
  assert.equal(custom.review.gasBudgets[1].stateGas, 500000n);
  assert.equal(custom.review.gasBudgets[2].stateGas, 400000n);
});
