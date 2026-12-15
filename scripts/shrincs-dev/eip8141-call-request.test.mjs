import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  reviewPrivateFrameCall,
  reviewPrivateFramePayment,
} from '../../source/wallet/privateNativeFrameProfile.ts';
import {
  lookupPrivateWalletFrame,
  preparePrivateFrameReplacement,
  preparePrivateWalletFrame,
  privateWalletFrameAddress,
  retryPrivateWalletFrame,
} from '../../source/wallet/privateFrameSigning.ts';
import {
  pairPinnedZksysFrameRpc,
  pairPrivateFrameRpc,
} from '../../source/wallet/eip8141PrivateRpc.mjs';
import {
  localPaymentLock,
  privateReceiptJournal,
} from '../../source/wallet/privateReceiptJournal.ts';
import { normalizeNativeFrameCall } from '../../source/wallet/nativeFrameCallRequest.mjs';
import { GuardianFundingShortfall } from '../../source/wallet/nativeFrameFunding.mjs';

import {
  decodeFrameTransaction,
  frameTransactionId,
} from '../../source/wallet/eip8141Frame.mjs';
import { createFixtureSigner } from './development-signer.mjs';
import {
  genesis,
  header,
  privateRpc,
  recipient,
} from './eip8141-rpc-fixture.mjs';

const manifest = JSON.stringify({
  schema: 'private-native-frame-v1',
  genesisBlockHash: genesis,
  chainId: '0x7a69',
});

function fixture(changes = {}) {
  const { state, request } = privateRpc(changes);
  const calls = [];
  const account = {
    frameOwner: async (index) => ({
      publicKey: '0x' + ('0' + (index + 1)).repeat(48),
      salt: '0x' + ('0' + (index + 1)).repeat(32),
      sign: () => assert.fail('Failed request reached stateless signer'),
    }),
    reserveFrame: () => assert.fail('Failed request reserved a one-time key'),
  };
  const host = {
    current: () => {},
    nativePost: async (_, __, ___, raw) => {
      const input = JSON.parse(raw);
      calls.push(input);
      const result = await request(input.method, input.params);
      return { raw: JSON.stringify({ jsonrpc: '2.0', id: 1, result }) };
    },
  };
  return { account, host, calls, state, request };
}

test('ordinary private Frame Send uses the same chain-bound review as a single app request', async () => {
  const { account, host, calls } = fixture({ balance: '0x16' });
  const sender = await privateWalletFrameAddress(account);
  const fields = { manifest, port: '8545', feeCap: '20', tip: '1' };
  const request = { from: sender, to: recipient, value: '0x2', data: '0x' };
  const selection = {
    sender,
    chainId: 31337,
    genesis,
    expiresAt: Date.now() + 10000,
  };
  const result = await reviewPrivateFrameCall(host, account, {
    request,
    selection,
    fields,
  });
  const send = await reviewPrivateFramePayment(host, account, {
    ...fields,
    recipient,
    calldata: request.data,
    amount: '2',
  });
  assert.equal(send.summary.signingHash, result.summary.signingHash);
  assert.deepEqual(result.intent.actions, [
    {
      kind: 'native-transfer',
      frameIndex: 4,
      to: recipient,
      value: '2',
      data: '0x',
      status: 'pending',
    },
  ]);
  assert.ok(
    calls.some(
      (call) =>
        call.method === 'eth_getBalance' && call.params[1].requireCanonical
    )
  );
  assert.ok(calls.every((call) => call.method !== 'eth_sendRawTransaction'));
});

test('private custody rejects a different Frame profile before using wallet keys or RPC', async () => {
  const unexpected = () =>
    assert.fail('Profile mismatch touched custody, RPC, or storage');
  const account = { frameOwner: unexpected, reserveFrame: unexpected };
  const host = { current() {} };
  const publicPair = pairPinnedZksysFrameRpc(unexpected, {
    expectedGenesisHash: genesis,
    profileMarker: '0xf720218fa28ba623de48c9dcd9154cc40bbd14e2ece3b88479e0ea898b23f720',
    gasTank: {
      address: '0xb49943ea232624dd4aa63e18186076c6c99a68ef',
      runtimeHash: '0x041faf31b2f3576502f25fd5d106eaf411611e42dc996c28872abe487cb6e269',
    },
  });
  const journal = { list: unexpected, coordinate: unexpected };
  const ref = { genesis, id: '0x' + '44'.repeat(32) };
  const wrongProfile = /requires its paired private Frame profile/;
  await assert.rejects(
    preparePrivateWalletFrame(host, account, publicPair, {}),
    wrongProfile
  );
  await assert.rejects(
    lookupPrivateWalletFrame(host, account, publicPair, ref),
    wrongProfile
  );
  await assert.rejects(
    preparePrivateFrameReplacement(
      host,
      account,
      publicPair,
      journal,
      ref,
      'cancel',
      {}
    ),
    wrongProfile
  );
  await assert.rejects(
    retryPrivateWalletFrame(host, account, publicPair, journal, ref),
    wrongProfile
  );
});

test('a saved Frame must match the paired genesis and unlocked owner before any RPC or journal writes', async () => {
  const { account, host } = fixture();
  const calls = [];
  // Use the real pairing factory so profile provenance is correct while the
  // selected wallet and record do not belong together.
  const pair = pairPrivateFrameRpc((...args) => {
    calls.push(args);
    assert.fail('Unmatched record reached the node');
  }, genesis);
  let openAttempts = 0;
  account.openFrame = () => {
    openAttempts++;
    throw Error(
      'Fixture could not authenticate a record from a different wallet'
    );
  };
  account.noteCanonicalFrameOwner = () =>
    assert.fail('Unmatched record advanced the owner');
  const ref = {
    genesis,
    id: '0x' + '44'.repeat(32),
    encryptedFrame: '0x' + '55'.repeat(40),
    frame: { sender: recipient, currentOwner: '0x' + '55'.repeat(32) },
  };
  const journal = {
    list: async () => [ref],
    coordinate: () =>
      assert.fail('Unmatched record touched the transaction journal'),
  };
  await assert.rejects(
    lookupPrivateWalletFrame(host, account, pair, {
      ...ref,
      genesis: '0x' + '99'.repeat(32),
    }),
    /different private Frame profile/
  );
  const wrongOwner = /Unlock the wallet that authorized this Frame/;
  await assert.rejects(
    lookupPrivateWalletFrame(host, account, pair, ref),
    wrongOwner
  );
  await assert.rejects(
    preparePrivateFrameReplacement(
      host,
      account,
      pair,
      journal,
      ref,
      'cancel',
      {}
    ),
    wrongOwner
  );
  await assert.rejects(
    retryPrivateWalletFrame(host, account, pair, journal, ref),
    wrongOwner
  );
  assert.deepEqual(calls, []);
  assert.equal(
    openAttempts,
    1,
    'Only the exact retry authenticates its envelope'
  );
});

test('preview review and submit generate, check and journal the exact Frame before sending', async (t) => {
  const { account, host, calls, state, request } = fixture({ balance: '0x16' });
  const wasm = await WebAssembly.compile(
    readFileSync(new URL('./private-signer.wasm', import.meta.url))
  );
  const owners = await Promise.all(
    [0x81, 0x82].map((seed) =>
      createFixtureSigner(wasm, Buffer.alloc(48, seed), false, 'zksys')
    )
  );
  let signedRecord;
  account.frameOwner = async (index) => ({
    publicKey: '0x' + owners[index].publicKey.toString('hex'),
    salt: '0x' + ('0' + (index + 1)).repeat(32),
    sign: async (digest) =>
      owners[index].sign(Buffer.from(digest, 'hex')).toString('hex'),
  });
  account.reserveFrame = async () => undefined;
  account.sealFrame = async (_, raw) => {
    const tx = decodeFrameTransaction(raw);
    state.raw = raw;
    state.accepted = frameTransactionId(tx);
    return '0x' + '55'.repeat(40);
  };
  host.run = async ({ digest, publicKey, signature }) => ({
    verified: owners[0].verifyProof(
      Buffer.from(digest, 'hex'),
      Buffer.from(publicKey + signature, 'hex')
    ),
  });
  state.onSubmit = (raw) => {
    assert.equal(raw, state.raw);
    assert.equal(signedRecord.id, state.accepted);
    return state.accepted;
  };
  const journal = {
    coordinate: (_, __, ___, sign) => sign(),
    signed: async (record) => {
      signedRecord = record;
    },
  };
  const preview = await reviewPrivateFramePayment(host, account, {
    manifest,
    port: '8545',
    feeCap: '20',
    tip: '1',
    recipient,
    calldata: '0x',
    amount: '2',
  });
  assert.equal(preview.summary.signatureBytes, '5777');
  const result = await preview.prepared.submit(
    journal,
    (review) =>
      review.intent.actions[0].to === recipient &&
      review.signingHash === preview.summary.signingHash
  );
  assert.equal(result.id, state.accepted);
  assert.equal(result.encryptedFrame, '0x' + '55'.repeat(40));
  const tx = decodeFrameTransaction(state.raw);
  assert.equal(tx.chainId, 31337n);
  assert.equal(tx.frames.at(-1).target.toLowerCase(), recipient);
  assert.equal(tx.frames.at(-1).value, 2n);
  assert.equal(tx.maxFee, 20n);
  assert.equal(
    calls.filter((call) => call.method === 'eth_sendRawTransaction').length,
    1
  );

  await t.test('reorg and rejected retry permit a fee bump', async () => {
    const disk = new Map();
    const receipts = privateReceiptJournal(
      async () => [...disk.keys()],
      async (key, value) => disk.set(key, value),
      async (key) => disk.get(key) ?? null,
      localPaymentLock()
    );
    await receipts.signed(result);
    await receipts.settled(result);
    const raw = state.raw;
    account.openFrame = async () => raw;
    account.reserveFrame = () => assert.fail('retry reserved a signing slot');
    const rpc = pairPrivateFrameRpc(async (method, params) => {
      if (method === 'eth_getRawTransactionByHash') return null;
      if (method === 'eth_getTransactionCount' && params[1] === 'pending')
        return state.nonce;
      return request(method, params);
    }, genesis);
    const retry = () =>
      retryPrivateWalletFrame(host, account, rpc, receipts, result);
    state.canonical = { ...header, hash: genesis };
    await assert.rejects(retry(), /block changed/);
    assert.equal((await receipts.list())[0].sealed, true);
    delete state.canonical;
    state.deployed = true;
    await assert.rejects(retry(), /state changed before resubmission/);
    assert.equal((await receipts.list())[0].sealed, true);
    state.deployed = false;
    state.onSubmit = async (bytes) => {
      assert.equal(bytes, raw);
      assert.deepEqual(await receipts.list(), [result]);
      throw Error('underpriced');
    };
    await assert.rejects(retry(), /underpriced/);
    assert.deepEqual(await receipts.list(), [result]);
    await assert.rejects(
      receipts.coordinate(genesis, result.frame, [], async () =>
        assert.fail()
      ),
      /already uses this rotation/
    );
    state.balance = '0xffffffffff';
    const replacement = await preparePrivateFrameReplacement(
      host,
      account,
      rpc,
      receipts,
      result,
      'speed-up',
      { maxFee: 10000000n, tip: 2n }
    );
    assert.deepEqual(replacement.replacement.competingIds, [result.id]);
    assert.equal(replacement.review.nonce, 0n);
  });
});

test('wrong permissions, stale funding and expired requests never reserve a signer', async (t) => {
  const { account, host, calls, state } = fixture({ balance: '0x16' });
  const sender = await privateWalletFrameAddress(account);
  const request = { from: sender, to: recipient, value: '0x2' };
  const selection = {
    sender,
    chainId: 31337,
    genesis,
    expiresAt: Date.now() + 10000,
  };
  const fields = { manifest, port: '8545', feeCap: '20', tip: '1' };
  const review = (override = {}) =>
    reviewPrivateFrameCall(host, account, {
      request,
      selection,
      fields,
      ...override,
    });

  await assert.rejects(
    review({ selection: { ...selection, chainId: 5757 } }),
    /Selected Frame network/
  );
  await assert.rejects(
    review({ selection: { ...selection, genesis: recipient } }),
    /Selected Frame network/
  );
  await assert.rejects(
    review({ request: { ...request, from: recipient } }),
    /not the selected Frame account/
  );
  await assert.rejects(
    review({
      request: { ...request, from: recipient, to: sender },
      selection: { ...selection, sender: recipient },
    }),
    /does not match this wallet/
  );
  assert.deepEqual(calls, []);
  await assert.rejects(
    review({ selection: { ...selection, expiresAt: 0 } }),
    /expired/
  );
  assert.deepEqual(calls, []);

  const approved = await review();
  state.balance = '0x15';
  const feeShortfall = (err) =>
    err instanceof GuardianFundingShortfall && /maximum fee/.test(err.message);
  await assert.rejects(approved.prepared.authorize(() => true), feeShortfall);
  await assert.rejects(review(), feeShortfall);
  state.balance = '0x00';
  await assert.rejects(review(), /fee or balance quantity/);
  state.balance = '0x16';
  const expiry = await review();
  t.mock.method(Date, 'now', () => selection.expiresAt);
  await assert.rejects(
    expiry.prepared.authorize(() =>
      assert.fail('Request expired before approval')
    ),
    /expired/
  );
});

test('an app cannot select fee, nonce, deployment, rotation, or policy actions', async () => {
  const { account } = fixture();
  const sender = await privateWalletFrameAddress(account);
  const request = { from: sender, to: recipient };
  for (const field of [
    'chainId',
    'nonce',
    'gas',
    'fees',
    'frame',
    'verifier',
    'rotation',
    'recovery',
    'approver',
    'input',
  ]) {
    assert.throws(
      () => normalizeNativeFrameCall({ ...request, [field]: '0x1' }, sender),
      /single application call/
    );
  }
  assert.throws(
    () => normalizeNativeFrameCall({ ...request, to: sender }, sender),
    /separate wallet approval/
  );
  assert.throws(
    () => normalizeNativeFrameCall({ ...request, to: null }, sender),
    /explicit recipient/
  );
  assert.throws(
    () => normalizeNativeFrameCall({ ...request, data: '0x0' }, sender),
    /hex bytes/
  );
  for (const payload of [[request], { ...request, calls: [request] }]) {
    assert.throws(() => normalizeNativeFrameCall(payload, sender), /single application call/);
  }
  for (const value of ['0x00', '-1', 1, '0x1' + '0'.repeat(64)]) {
    assert.throws(
      () => normalizeNativeFrameCall({ ...request, value }, sender),
      /unsigned hexadecimal quantity/
    );
  }
});
