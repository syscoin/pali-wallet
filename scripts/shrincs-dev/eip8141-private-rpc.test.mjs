import { ZeroHash, getBytes, toBeHex } from 'ethers';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { UnverifiedFrameInclusion } from '../../source/wallet/frameReceiptStatus.mjs';

import {
  pairPrivateFrameRpc,
  privateFrameAccountProfile,
} from '../../source/wallet/eip8141PrivateRpc.mjs';
import {
  NATIVE_ACCOUNT_FACTORY,
  PRIVATE_SHRINCS_VERIFIER,
} from '../../source/wallet/eip8141NativeAccount.mjs';
import { decodeFrameTransaction } from '../../source/wallet/eip8141Frame.mjs';
import { projectNativeFrameIntent } from '../../source/wallet/nativeFrameIntent.mjs';
import { createFixtureSigner } from './development-signer.mjs';

import {
  privateRpc,
  recipient,
  block,
  genesis,
  header,
} from './eip8141-rpc-fixture.mjs';

test('paired private RPC binds the chain, code and ownership reads before a leaf is used', async () => {
  for (const [bad, message] of [
    [{ chain: '0x1' }, /paired private chain/],
    [{ genesis: block }, /paired private chain/],
    [{ marker: ZeroHash }, /profile is unavailable/],
    [{ impl: '0x' }, /profile is unavailable/],
    [{ factory: '0x' }, /profile is unavailable/],
    [{ code: '0x4141' }, /Unexpected native account bytecode/],
    [{ nonce: '0x1' }, /address is occupied/],
    [
      { deployed: true, rotation: 1n << 64n },
      /Malformed native account policy/,
    ],
    [{ canonical: { ...header, hash: genesis } }, /block changed/],
  ]) {
    await assert.rejects(
      privateRpc(bad).client.readAccount(recipient),
      message
    );
  }
  assert.throws(
    () => pairPrivateFrameRpc(() => assert.fail(), ZeroHash),
    /genesis hash/
  );
});

test('private RPC obtains the deployment state, signs a reviewed spend and checks its sealed rollover', async () => {
  const wasm = await WebAssembly.compile(
    readFileSync(new URL('./private-signer.wasm', import.meta.url))
  );
  const signer = await createFixtureSigner(
    wasm,
    Buffer.alloc(48, 0x91),
    true,
    'zksys'
  );
  const next = await createFixtureSigner(
    wasm,
    Buffer.alloc(48, 0x92),
    false,
    'zksys'
  );
  const initialOwner = {
    publicKey: signer.publicKey,
    salt: Buffer.alloc(32, 0x93),
  };
  const options = {
    userSalt: toBeHex(9, 32),
    initialOwner,
    owner: initialOwner,
    nextOwner: { publicKey: next.publicKey, salt: Buffer.alloc(32, 0x94) },
    limits: {
      deploy: { execution: 64000n, state: 300000n },
      proof: { execution: 250100n, state: 0n },
      verify: { execution: 65536n, state: 0n },
      rotate: { execution: 64000n, state: 100000n },
      send: { execution: 120000n, state: 250000n },
    },
    fees: { maxFee: 20n, tip: 1n },
    action: { kind: 'execute', target: recipient, value: 1n, data: '0x' },
    signatureBytes: 548,
  };
  const { client, state } = privateRpc();
  const stale = await client.prepare(options);
  await assert.rejects(
    stale.authorize({
      approve: () => {
        state.canonical = { ...header, hash: genesis };
        return true;
      },
      observe: () => assert.fail('caller cannot substitute chain state'),
      sign: () => assert.fail('reserved a leaf after a reorg'),
    }),
    /block changed/
  );
  delete state.canonical;
  const prepared = await client.prepare(options);
  const expectedAction = {
    kind: 'native-transfer',
    frameIndex: 4,
    to: recipient,
    value: '1',
    data: '0x',
    status: 'pending',
  };
  assert.deepEqual(prepared.review.intent.actions, [expectedAction]);
  assert.equal(prepared.review.intent.deploymentStatus, 'pending');
  const signed = await prepared.authorize({
    approve: (review) =>
      review.action.target === recipient && review.nonce === 0n,
    sign: (digest, n) =>
      signer.signPrepared((length) => {
        assert.equal(length, n);
        return getBytes(digest);
      }),
    verify: (digest, witness) =>
      signer.verifyProof(getBytes(digest), getBytes(witness)),
  });
  const receipt = {
    transactionHash: signed.id,
    blockHash: block,
    status: '0x0',
  };
  Object.assign(state, {
    deployed: true,
    nonce: '0x2',
    rotation: 1n,
    commitment: prepared.review.nextOwner,
  });
  Object.assign(state, { raw: signed.raw, accepted: signed.id });
  await assert.rejects(
    prepared.broadcast({ ...signed }, () => assert.fail()),
    /requires this wallet authorization/
  );
  await assert.rejects(
    prepared.broadcast(signed, () => {
      throw Error('journal unavailable');
    }),
    /journal unavailable/
  );
  assert.equal(state.sent, undefined);
  assert.equal(
    await prepared.broadcast(signed, async (record) =>
      assert.equal(record, signed)
    ),
    signed.id
  );
  assert.equal(await prepared.lookup(signed), null);
  Object.assign(state, {
    receipt: {
      ...receipt,
      type: '0x6',
      from: prepared.review.sender,
      payer: prepared.review.sender,
      blockNumber: header.number,
      gasUsed: '0x4',
      effectiveGasPrice: '0x2',
      frameFeePaid: '0x9',
      frameReceipts: [1, 1, 1, 1, 0].map((s) => ({ status: '0x' + s })),
      transactionIndex: '0x0',
    },
    transactions: [signed.id],
  });
  const result = await prepared.lookup(signed);
  assert.equal(result.rotation, 1n);
  assert.deepEqual(result.intent.actions, [
    { ...expectedAction, status: 'failed' },
  ]);
  assert.equal(result.intent.rotationStatus, 'success');
  assert.equal(result.intent.deploymentStatus, 'success');
  assert.equal(result.intent.status, 'failed');

  const transaction = decodeFrameTransaction(signed.raw);
  const projection = {
    transaction,
    account: prepared.review.sender,
    receipt: state.receipt,
    profile: {
      chainId: 31337n,
      verifier: PRIVATE_SHRINCS_VERIFIER,
      factory: NATIVE_ACCOUNT_FACTORY,
      creationCode: privateFrameAccountProfile.creationCode,
    },
  };
  assert.equal(
    projectNativeFrameIntent({ ...projection, account: recipient }).kind,
    'unknown'
  );
  const badCode = { ...projection.profile, creationCode: '0x00' };
  assert.equal(
    projectNativeFrameIntent({ ...projection, profile: badCode }).kind,
    'unknown'
  );
  const wrongReceipt = { ...state.receipt, transactionHash: genesis };
  assert.equal(
    projectNativeFrameIntent({ ...projection, receipt: wrongReceipt }).status,
    'unknown'
  );
  state.receipt.transactionHash = genesis;
  await assert.rejects(
    prepared.lookup(signed),
    /Unexpected private native transaction receipt/
  );
  state.receipt.transactionHash = signed.id;
  const saved = {
    genesis,
    id: signed.id,
    frame: {
      sender: prepared.review.sender,
      deployment: true,
      nonce: '0',
      rotation: 0,
      signingHash: signed.digest,
      successor: prepared.review.nextOwner,
      maxFee: '20',
    },
  };
  const {
    receipt: stored,
    action,
    fee,
    intent,
  } = await client.lookupSaved(JSON.parse(JSON.stringify(saved)));
  assert.equal(stored.transactionHash, signed.id);
  assert.equal(action, '0x0');
  assert.equal(fee, 9n);
  const advanced = { ...state };
  for (const [nonce, rotation] of [['0x3', 2n], ['0x3', 1n], ['0x2', 1n]]) {
    Object.assign(state, { nonce, rotation, commitment: '0x' + '35'.repeat(32) });
    await assert.rejects(client.lookupSaved(saved), (error) => {
      assert.ok(error instanceof UnverifiedFrameInclusion);
      assert.equal(error.inclusion.id, signed.id);
      assert.equal(error.inclusion.hash, stored.blockHash);
      assert.equal(error.inclusion.height, BigInt(header.number).toString());
      assert.equal(error.inclusion.action, '0x0');
      return true;
    });
  }
  state.canonical = { ...header, hash: genesis };
  await assert.rejects(client.lookupSaved(saved), (error) =>
    !(error instanceof UnverifiedFrameInclusion) && /block changed/.test(error.message));
  delete state.canonical;
  Object.assign(state, advanced);
  state.receipt.frameReceipts.at(-1).status = '0x2';
  const skipped = await prepared.lookup(signed);
  assert.equal(skipped.action, '0x2');
  assert.equal(skipped.intent.actions[0].status, 'skipped');
  state.receipt.frameReceipts.at(-1).status = '0x0';
  assert.deepEqual(intent, result.intent);
  state.raw = null;
  assert.equal((await client.lookupSaved(saved)).intent.kind, 'unknown');
  state.raw = signed.raw;
  state.receipt.frameFeePaid = '0xc';
  await assert.rejects(client.lookupSaved(saved), /gas price disagree/);
  state.receipt.frameFeePaid = '0x9';
  await assert.rejects(
    client.lookupSaved({ ...saved, genesis: block }),
    /different private frame/
  );
  await assert.rejects(
    client.lookupSaved({ ...saved, frame: { ...saved.frame, maxFee: '7' } }),
    /reviewed fee/
  );
  state.receipt.frameReceipts[3].status = '0x0';
  await assert.rejects(
    client.lookupSaved(saved),
    /rotation was not successful/
  );
  state.receipt.frameReceipts[3].status = '0x1';
  state.transactions = [];
  await assert.rejects(prepared.lookup(signed), /missing at its receipt index/);
  assert.equal(await prepared.confirm(signed, receipt), 1n);
  state.canonical = { ...header, hash: genesis };
  await assert.rejects(prepared.confirm(signed, receipt), /block changed/);
  delete state.canonical;
  state.validator = recipient;
  await assert.rejects(client.prepare(options), /installed custom validator/);
});
