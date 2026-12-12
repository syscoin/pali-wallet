import {
  localPaymentLock,
  privateReceiptJournal,
} from '../../../source/wallet/privateReceiptJournal.ts';
import {
  pairNativeFrameNode,
  reviewPrivateFramePayment,
} from '../../../source/wallet/privateNativeFrameProfile.ts';
import { pairPrivateFrameRpc } from '../../../source/wallet/eip8141PrivateRpc.mjs';
import { createRequire } from 'node:module';
import { createFreshP2mrCustody } from '../../../source/wallet/freshP2mrCustody.ts';
import { bindRegtestShrincsPayment } from '../../../source/wallet/p2mrPaymentSigner.ts';
import { openFreshChannel } from './fixtures/freshNativeSigner.ts';
// Runs the shipped, fixed native signing page with its native message contract.
import assert from 'node:assert/strict';
import { randomBytes, webcrypto } from 'node:crypto';
import { chromium } from '@playwright/test';
import { concat, ZeroHash } from 'ethers';
import {
  decodeFrameTransaction,
  frameTransactionId,
} from '../../../source/wallet/eip8141Frame.mjs';
import {
  privateWalletFrameAddress,
  preparePrivateWalletFrame,
  preparePrivateFrameReplacement,
  retryPrivateWalletFrame,
} from '../../../source/wallet/privateFrameSigning.ts';
import {
  privateRpc,
  recipient as frameRecipient,
  block as frameBlock,
} from '../../../scripts/shrincs-dev/eip8141-rpc-fixture.mjs';
import { privateFrameSlots } from '../../../source/wallet/privateFrameSlots.ts';
import { createRetainedPrivateSigner } from '../../../source/wallet/privateFreshCapability.ts';
import {
  preparePrivateOwnerSignature,
  unlockPrivateProfile,
} from '../../../source/wallet/privateZksysProfile.ts';
import { execute } from './fixtures/sentryWorker.ts';
import type { RunSentryCrypto } from '../../../source/wallet/sentryCryptoJobs.ts';
const browser = await chromium.launch({ channel: 'chromium', headless: true });
try {
  const { channel, calls } = await openFreshChannel(browser);
  const password = randomBytes(24).toString('hex');
  const fresh = await createRetainedPrivateSigner(password, channel);
  const host = {
    crypto: webcrypto as unknown as Crypto,
    run: execute as RunSentryCrypto,
    fetch,
    current() {},
  };
  const restored = await unlockPrivateProfile(host, password, fresh.backup);
  const { channel: frameChannel, calls: frameCalls } = await openFreshChannel(
    browser
  );
  let installedFrame: string | null = null;
  const allocationLock = localPaymentLock();
  const frameSlots = privateFrameSlots({
    read: async () => installedFrame,
    write: async (value) => {
      installedFrame = value;
    },
    lock: (task) => allocationLock('frame-allocator', task),
  });
  let frameHost = await createRetainedPrivateSigner(password, frameChannel, {
    slots: frameSlots,
  });
  await frameSlots.save(frameHost.backup, true);
  let liveFrame = await unlockPrivateProfile(
    { ...host, frameSlots, createFresh: async () => frameHost },
    password,
    ''
  );
  const recoveredFrame = await unlockPrivateProfile(
    host,
    password,
    frameHost.backup
  );
  const nativeAddress = await privateWalletFrameAddress(liveFrame);
  assert.equal(await privateWalletFrameAddress(recoveredFrame), nativeAddress);
  assert.notEqual(nativeAddress.toLowerCase(), liveFrame.sender.toLowerCase());
  assert.notEqual(
    (await liveFrame.frameOwner(0)).publicKey,
    (await liveFrame.owner(0)).publicKey
  );
  const disk = new Map<string, string>();
  const sharedLock = localPaymentLock();
  const openJournal = () =>
    privateReceiptJournal(
      async () => [...disk.keys()],
      async (key, value) => {
        disk.set(key, value);
      },
      async (key) => disk.get(key) ?? null,
      sharedLock
    );
  const pair = privateRpc({
    async onSubmit(raw: string) {
      const [saved] = await openJournal().list();
      assert.ok(saved?.frame);
      assert.equal(saved.frame.sender, nativeAddress);
      assert.equal(saved.frame.rotation, 1);
      assert.equal(saved.frame.nonce, '2');
      assert.ok(raw.startsWith('0x06'));
      assert.ok(![...disk.values()].some((v) => v.includes(raw.slice(2))));
      return saved.id;
    },
  });
  const intent = {
    action: {
      kind: 'execute' as const,
      target: frameRecipient,
      value: 1n,
      data: '0x',
    },
    fees: { maxFee: 1000000000n, tip: 1n },
    limits: {
      deploy: { execution: 64000n, state: 300000n },
      proof: { execution: 250100n, state: 0n },
      verify: { execution: 65536n, state: 0n },
      rotate: { execution: 64000n, state: 100000n },
      send: { execution: 120000n, state: 250000n },
    },
  };
  await assert.rejects(
    preparePrivateWalletFrame(host, liveFrame, pair.client, {
      ...intent,
      action: { ...intent.action, data: '0x' + '55'.repeat(32768) },
    }),
    /message size limit/
  );
  const planned = await preparePrivateWalletFrame(
    host,
    liveFrame,
    pair.client,
    intent
  );
  await assert.rejects(
    frameHost.reserveFrame(ZeroHash, {
      ...planned.review,
      action: { ...planned.review.action, value: 2n },
    })
  );
  assert.equal((await frameHost.frameOwner(0)).nextSignatureBytes, 548);
  const signedFrame = await planned.authorize(
    (r) => r.sender === nativeAddress && r.action.value === 1n
  );
  const storedFrameBackup = liveFrame.backup;
  const originalFrameKey = (await liveFrame.frameOwner(0)).publicKey;
  liveFrame.close();
  const resumed = await openFreshChannel(browser);
  liveFrame = await unlockPrivateProfile(
    {
      ...host,
      frameSlots,
      createFresh: async (pass, options) => {
        frameHost = await createRetainedPrivateSigner(
          pass,
          resumed.channel,
          options
        );
        return frameHost;
      },
    },
    password,
    storedFrameBackup
  );
  const assertRetainedFrameSlot = async () => {
    const owner = await liveFrame.frameOwner(0);
    assert.equal(owner.publicKey, originalFrameKey);
    assert('nextSignatureBytes' in owner);
    assert.equal(owner.nextSignatureBytes, 564);
  };
  await assertRetainedFrameSlot();
  const falseRotation = privateRpc({
    deployed: true,
    nonce: '0x2',
    rotation: 1n,
    commitment: '0x' + '7e'.repeat(32),
  });
  await assert.rejects(
    preparePrivateWalletFrame(host, liveFrame, falseRotation.client, intent),
    /Owner opening does not match/
  );
  await assertRetainedFrameSlot();

  assert.equal(
    (await recoveredFrame.frameOwner(0)).publicKey,
    originalFrameKey
  );
  assert.equal(
    'nextSignatureBytes' in (await recoveredFrame.frameOwner(0)),
    false
  );
  Object.assign(pair.state, {
    deployed: true,
    nonce: '0x2',
    rotation: 1n,
    commitment: planned.review.nextOwner,
  });
  assert.equal(
    await planned.confirm(signedFrame, {
      transactionHash: signedFrame.id,
      blockHash: frameBlock,
      status: '0x0',
    }),
    1n
  );
  // Exercise real WASM reservations without publishing the competing envelopes.
  const rotationProbe = privateRpc();
  let successor = planned.review.nextOwner;
  for (let rotation = 1; rotation <= 4; rotation++) {
    Object.assign(rotationProbe.state, {
      deployed: true,
      nonce: '0x' + (rotation + 1).toString(16),
      rotation: BigInt(rotation),
      commitment: successor,
    });
    for (const expected of [548, 564, 580, 5777]) {
      const probe = await preparePrivateWalletFrame(
        host,
        liveFrame,
        rotationProbe.client,
        intent
      );
      assert.equal(probe.review.signatureBytes, expected);
      const slot = await frameHost.reserveFrame(ZeroHash, probe.review);
      assert.equal(slot.length, expected);
      successor = probe.review.nextOwner;
    }
  }
  assert.equal((await frameHost.frameOwner(1)).nextSignatureBytes, 5777);
  assert.equal((await frameHost.frameOwner(100)).nextSignatureBytes, 548);
  assert.equal((await frameHost.frameOwner(4)).nextSignatureBytes, 5777);
  const reorg = await preparePrivateWalletFrame(
    host,
    liveFrame,
    pair.client,
    intent
  );
  const oldSlot = await frameHost.reserveFrame(ZeroHash, reorg.review);
  assert.equal(oldSlot.length, 5777);
  assert.equal((await frameHost.sign(oldSlot)).length, 5777 * 2);
  assert.equal((await frameHost.owner(0)).nextSignatureBytes, 5777);
  {
    // Keep all three competitors pending while exercising the real signing page.
    const poolState = privateRpc({
      deployed: true,
      nonce: '0x6',
      rotation: 5n,
      commitment: successor,
    });
    const submissions: string[] = [];
    let headId: string | null = null;
    const poolRpc = pairPrivateFrameRpc(
      async (method: string, params: any[]) => {
        if (method === 'eth_getTransactionReceipt') return null;
        if (method === 'eth_getTransactionCount' && params[1] === 'pending')
          return headId ? '0x7' : '0x6';
        if (method === 'eth_getTransactionByHash')
          return params[0] !== headId
            ? null
            : {
                hash: headId,
                from: nativeAddress,
                nonce: '0x6',
                blockHash: null,
              };
        if (method === 'eth_sendRawTransaction') {
          const tx = decodeFrameTransaction(params[0]);
          assert.equal(tx.nonce, 6n);
          headId = frameTransactionId(tx);
          submissions.push(params[0]);
          return headId;
        }
        return poolState.request(method, params);
      },
      poolState.client.genesis
    );
    const familyStore = new Map<string, string>();
    const familyJournal = privateReceiptJournal(
      async () => [...familyStore.keys()],
      async (key, value) => {
        familyStore.set(key, value);
      },
      async (key) => familyStore.get(key) ?? null,
      localPaymentLock()
    );
    const original = await preparePrivateWalletFrame(
      host,
      liveFrame,
      poolRpc,
      intent
    );
    assert.equal(original.review.signatureBytes, 548);
    const source = await original.submit(familyJournal, () => true);
    await retryPrivateWalletFrame(
      host,
      liveFrame,
      poolRpc,
      familyJournal,
      source
    );
    assert.equal(submissions[0], submissions[1]);
    assert.equal((await frameHost.frameOwner(5)).nextSignatureBytes, 564);
    const speedUp = await preparePrivateFrameReplacement(
      host,
      liveFrame,
      poolRpc,
      familyJournal,
      source,
      'speed-up',
      { maxFee: 2000000000n, tip: 2n }
    );
    assert.equal(speedUp.review.signatureBytes, 564);
    assert.deepEqual(speedUp.review.action, original.review.action);
    const staleCancel = await preparePrivateFrameReplacement(
      host,
      liveFrame,
      poolRpc,
      familyJournal,
      source,
      'cancel',
      { maxFee: 3000000000n, tip: 3n }
    );
    const spedUp = await speedUp.submit(familyJournal, () => true);
    await assert.rejects(
      staleCancel.submit(familyJournal, () =>
        assert.fail('stale candidate reached signing')
      ),
      /already uses this rotation/
    );
    const cancel = await preparePrivateFrameReplacement(
      host,
      liveFrame,
      poolRpc,
      familyJournal,
      spedUp,
      'cancel',
      { maxFee: 4000000000n, tip: 4n }
    );
    assert.equal(cancel.review.signatureBytes, 580);
    assert.equal(cancel.review.action.value, 0n);
    assert.equal(cancel.review.action.data, '0x91ee7961');
    assert.equal(
      cancel.review.action.target,
      '0x9571232F062B6661F4259779cDDB58654FD36469'
    );
    assert.equal(cancel.review.nextOwner, original.review.nextOwner);
    const cancelRecord = await cancel.submit(familyJournal, () => true);
    assert.equal(new Set([source.id, spedUp.id, cancelRecord.id]).size, 3);
    assert.equal((await frameHost.frameOwner(5)).nextSignatureBytes, 5777);
    await retryPrivateWalletFrame(
      host,
      liveFrame,
      poolRpc,
      familyJournal,
      cancelRecord
    );
    assert.equal(submissions[3], submissions[4]);
    for (const prior of [source, spedUp]) {
      await assert.rejects(
        retryPrivateWalletFrame(host, liveFrame, poolRpc, familyJournal, prior),
        /already uses this rotation/
      );
    }
    assert.equal(submissions.length, 5);
    assert.equal((await frameHost.frameOwner(6)).nextSignatureBytes, 548);
  }
  const profileHost = {
    ...host,
    nativePost: async (
      port: number,
      nonce: string,
      auth: string,
      body: string
    ) => {
      assert.equal(port, 3050);
      assert.equal(nonce, '');
      assert.equal(auth, '');
      const req = JSON.parse(body);
      return {
        raw: JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: await pair.request(req.method, req.params),
        }),
        auth: '',
      };
    },
  };
  const fields = {
    manifest: JSON.stringify({
      schema: 'private-native-frame-v1',
      chainId: '0x7a69',
      genesisBlockHash: pair.client.genesis,
    }),
    port: '3050',
    recipient: frameRecipient,
    amount: '1',
    calldata: '0x',
    feeCap: '1000000000',
    tip: '1',
  };
  await assert.rejects(
    reviewPrivateFramePayment(profileHost, recoveredFrame, {
      ...fields,
      port: 'https://example.org',
    }),
    /loopback/
  );
  await assert.rejects(
    reviewPrivateFramePayment(profileHost, recoveredFrame, {
      ...fields,
      amount: '-1',
    }),
    /whole number/
  );
  const display = await reviewPrivateFramePayment(
    profileHost,
    recoveredFrame,
    fields
  );
  const recoveredSpend = display.prepared;
  assert.equal(display.summary.sender, nativeAddress);
  assert.equal(display.summary.totalFeeCap, fields.feeCap);
  assert.equal(display.summary.signingHash, recoveredSpend.review.signingHash);
  assert.equal(recoveredSpend.review.signatureBytes, 5777);
  assert.equal(recoveredSpend.review.nonce, 2n);
  assert.equal(recoveredSpend.review.rotation, 1n);
  const record = await recoveredSpend.submit(
    openJournal(),
    (r) => r.sender === nativeAddress
  );
  assert.deepEqual(await openJournal().list(), [record]);
  await assert.rejects(
    openJournal().coordinate(record.genesis, record.frame, [], async () =>
      assert.fail('pending rotation signed twice')
    ),
    /already uses this rotation/
  );
  Object.assign(pair.state, {
    nonce: '0x3',
    rotation: 2n,
    commitment: recoveredSpend.review.nextOwner,
    accepted: record.id,
    transactions: [record.id],
    receipt: {
      blockNumber: '0x4',
      blockHash: frameBlock,
      transactionHash: record.id,
      transactionIndex: '0x0',
      from: nativeAddress,
      payer: nativeAddress,
      type: '0x6',
      status: '0x0',
      frameReceipts: [1, 1, 1, 0].map((s) => ({ status: '0x' + s })),
      gasUsed: '0x61c4c',
      effectiveGasPrice: '0x2',
      frameFeePaid: '0xc3898',
    },
  });
  const [reopened] = await openJournal().list();
  assert.ok(reopened);
  const included = await pairNativeFrameNode(
    profileHost,
    fields.manifest,
    fields.port
  ).lookupSaved(reopened);
  assert.equal(included?.rotation, 2n);
  assert.equal(included?.action, '0x0');
  assert.equal(included?.fee, 800920n);
  await openJournal().settled(reopened);
  assert.equal((await openJournal().list())[0]?.sealed, true);
  assert.deepEqual([...frameCalls, ...resumed.calls], []);
  console.log(
    'Private frame custody verified a 548-byte fresh authorization and a 5777-byte restored authorization at the same native address; the altered review used no fresh leaf.'
  );
  // A different ordinary journal is used to reproduce a lost acknowledgement
  // without changing the already-included transfer above.
  const retryDisk = new Map<string, string>();
  const retryJournal = () =>
    privateReceiptJournal(
      async () => [...retryDisk.keys()],
      async (k, v) => {
        retryDisk.set(k, v);
      },
      async (k) => retryDisk.get(k) ?? null,
      sharedLock
    );
  const attempts: string[] = [];
  const dropped = privateRpc({
    onSubmit: async (raw: string) => {
      const [saved] = await retryJournal().list();
      assert.ok(saved?.encryptedFrame);
      assert.ok(![...retryDisk.values()].some((v) => v.includes(raw.slice(2))));
      attempts.push(raw);
      if (attempts.length === 1) throw Error('simulated lost submission');
      return saved.id;
    },
  });
  const firstSpend = await preparePrivateWalletFrame(
    host,
    liveFrame,
    dropped.client,
    intent
  );
  await assert.rejects(
    firstSpend.submit(retryJournal(), () => true),
    /lost submission/
  );
  const [pending] = await retryJournal().list();
  assert.ok(pending?.frame && pending.encryptedFrame);
  Object.assign(dropped.state, { accepted: pending.id });
  liveFrame.close();
  const retry = (account: typeof recoveredFrame = recoveredFrame) =>
    retryPrivateWalletFrame(
      host,
      account,
      dropped.client,
      retryJournal(),
      pending
    );
  await assert.rejects(retry(restored)); // Different encrypted backup.
  const [retryEntry] = retryDisk.keys();
  assert.ok(retryEntry);
  const pristine = retryDisk.get(retryEntry);
  assert.ok(pristine);
  const changed = JSON.parse(pristine);
  changed.encryptedFrame =
    changed.encryptedFrame.slice(0, -2) +
    (changed.encryptedFrame.endsWith('00') ? '01' : '00');
  retryDisk.set(retryEntry, JSON.stringify(changed));
  await assert.rejects(retry());
  retryDisk.set(retryEntry, pristine);
  Object.assign(dropped.state, { nonce: '0x1' });
  await assert.rejects(retry());
  Object.assign(dropped.state, { nonce: '0x0' });
  const transplanted = JSON.parse(pristine);
  transplanted.frame.currentOwner = ZeroHash;
  retryDisk.set(retryEntry, JSON.stringify(transplanted));
  await assert.rejects(retry());
  retryDisk.set(retryEntry, pristine);
  await assert.rejects(
    dropped.client.resubmitExact(
      { ...pending, id: ZeroHash },
      attempts[0],
      host.current
    ),
    /differs/
  );
  assert.equal(attempts.length, 1);
  assert.equal(
    await retry({
      ...recoveredFrame,
      reserveFrame: async () => assert.fail('retry reserved a leaf'),
      frameOwner: async () => assert.fail('retry derived a signing key'),
    }),
    pending.id
  );
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0], attempts[1]);
  let rawPending: string | Error = '0x';
  const uncertain = pairPrivateFrameRpc(
    async (method: string, params: unknown[]) => {
      if (method === 'eth_sendRawTransaction') throw Error('Already imported');
      if (method === 'eth_getRawTransactionByHash') {
        assert.deepEqual(params, [pending.id]);
        if (rawPending instanceof Error) throw rawPending;
        return rawPending;
      }
      return dropped.request(method, params);
    },
    pending.genesis
  );
  const retryUncertain = () =>
    retryPrivateWalletFrame(
      host,
      recoveredFrame,
      uncertain,
      retryJournal(),
      pending
    );
  await assert.rejects(retryUncertain(), /Already imported/);
  rawPending = Error('Private RPC method unavailable');
  await assert.rejects(retryUncertain(), /Already imported/);
  assert.ok(attempts[0]);
  rawPending = attempts[0];
  await retryJournal().settled(pending);
  assert.equal((await retryJournal().list())[0]?.sealed, true);

  assert.equal(await retryUncertain(), pending.id);
  assert.equal((await retryJournal().list())[0]?.sealed, undefined);

  await assert.rejects(
    retryJournal().coordinate(pending.genesis, pending.frame, [], async () =>
      assert.fail('unexpected new signature')
    ),
    /already uses this rotation/
  );
  assert.equal(
    await retryPrivateWalletFrame(
      host,
      recoveredFrame,
      pair.client,
      openJournal(),
      record
    ),
    record.id
  );
  // Advance three observed rotations, then reopen the journal against the
  // original pre-deployment state after those observations disappear.
  const advancing = privateRpc({
    onSubmit: (raw: string) => frameTransactionId(decodeFrameTransaction(raw)),
  });
  let prior = pending.frame;
  for (let rotation = 1; rotation <= 3; rotation++) {
    Object.assign(advancing.state, {
      deployed: true,
      nonce: '0x' + (rotation + 1).toString(16),
      rotation: BigInt(rotation),
      commitment: prior.successor,
    });
    const next = await preparePrivateWalletFrame(
      host,
      recoveredFrame,
      advancing.client,
      intent
    );
    const signed = await next.submit(retryJournal(), () => true);
    assert.equal(signed.frame.rotation, rotation);
    await retryJournal().settled(signed);
    prior = signed.frame;
  }
  await retryJournal().settled(pending);
  assert.deepEqual(
    (await retryJournal().list()).find((r) => r.id === pending.id),
    { ...pending, sealed: true }
  );
  await assert.rejects(
    firstSpend.submit(retryJournal(), () =>
      assert.fail('requested a new signature')
    ),
    /already uses this rotation/
  );
  assert.equal(await retry(), pending.id);
  assert.equal(attempts.length, 3);
  assert.equal(attempts[2], attempts[0]);

  // Upgraded wallets may already have metadata without the original signed bytes.
  const legacy = JSON.parse(pristine);
  delete legacy.encryptedFrame;
  retryDisk.set(retryEntry, JSON.stringify({ ...legacy, sealed: true }));
  await assert.rejects(retry(), /No recoverable signed envelope/);
  await assert.rejects(
    firstSpend.submit(retryJournal(), () =>
      assert.fail('re-signed a pruned authorization')
    ),
    /already uses this rotation/
  );
  assert.equal(attempts.length, 3);
  recoveredFrame.close();
  const owner = await restored.owner(0);
  const tx = {
    chainId: 31337n,
    nonce: 0n,
    sender: restored.sender,
    recipient: '0x' + '95'.repeat(20),
    value: 1n,
    calldata: '0x',
    maxFee: 4000000n,
    tip: 1000000000n,
    verifyStateGas: 183600n,
    authorization: concat([owner.salt, randomBytes(32)]),
  };
  assert.equal(await restored.reserve(0, owner.publicKey, null, tx), null);
  assert.equal((await fresh.owner(0)).nextSignatureBytes, 548);
  const [a] = await Promise.all([
    fresh.reserve(0, owner.publicKey, null, tx, 548),
    assert.rejects(fresh.reserve(0, owner.publicKey, null, tx, 548)),
  ]);
  const retained = await unlockPrivateProfile(
    { ...host, createFresh: async () => fresh },
    password,
    ''
  );
  await assert.rejects(
    preparePrivateOwnerSignature(
      host,
      retained,
      0,
      null,
      tx,
      async (limits) => {
        assert.equal(limits.length, 1);
        throw Error('Insufficient budget for the quoted leaf');
      }
    ),
    /Insufficient budget/
  );
  assert.equal((await fresh.owner(0)).nextSignatureBytes, 564);
  const b = await fresh.reserve(0, owner.publicKey, null, tx, 564);
  assert.equal(a?.length, 548);
  assert.equal(b?.length, 564);
  await assert.rejects(fresh.sign(a!));
  await assert.rejects(fresh.sign({ ...b!, digest: '00'.repeat(32) }));
  await assert.rejects(fresh.sign(b!));
  const c = await fresh.reserve(0, owner.publicKey, null, tx);
  assert.equal(c?.length, 580);
  const signature = await fresh.sign(c!);
  assert.equal(signature.length, 1160);
  await assert.rejects(fresh.sign(c!));
  assert.deepEqual(
    await execute({
      type: 'verifyRegtestShrincsPayment',
      domain: 'private-zksys',
      publicKey: owner.publicKey.slice(2),
      signature,
      digest: c!.digest,
    }),
    { verified: true }
  );
  assert.deepEqual(await fresh.owner(0), {
    nextSignatureBytes: 5777,
    publicKey: owner.publicKey,
    salt: owner.salt,
  });
  const long = await fresh.reserve(0, owner.publicKey, null, tx);
  assert.equal(long?.length, 5777);
  assert.equal((await fresh.sign(long!)).length, 11554);
  assert.equal(calls.length, 0);
  fresh.close();
  restored.close();
  await assert.rejects(fresh.sign(c!));
  const cancelled = createFreshP2mrCustody();
  const { channel: cancelledChannel } = await openFreshChannel(browser);
  let reached!: () => void, finish!: () => void, wasClosed!: () => boolean;
  const writing = new Promise<void>((r) => {
    reached = r;
  });
  const written = new Promise<void>((r) => {
    finish = r;
  });
  const enrollment = cancelled.enroll(
    async (key) => {
      const host = await createRetainedPrivateSigner(
        key,
        cancelledChannel,
        true
      );
      wasClosed = () => !host.available();
      return host;
    },
    () => {},
    async () => {
      reached();
      await written;
      return { id: 0, address: 'pending' };
    }
  );
  await writing;
  await assert.rejects(
    cancelled.enroll(
      async () => {
        throw Error('second host should not open');
      },
      () => {},
      async () => ({ id: 1, address: 'second' })
    ),
    /already in progress/
  );
  assert.equal(wasClosed(), false);
  cancelled.clear();
  assert.equal(wasClosed(), true);
  finish();
  await assert.rejects(enrollment, /enrollment ended/);
  const { channel: parallelChannel } = await openFreshChannel(browser);
  const parallel = await createRetainedPrivateSigner(
    randomBytes(32).toString('hex'),
    parallelChannel,
    true
  );
  const proofs = await Promise.all(
    [1, 2, 3, 4].map((i) =>
      parallel.sign(i.toString().padStart(2, '0').repeat(32))
    )
  );
  assert.deepEqual(
    proofs.map((v) => v?.length),
    [1096, 1128, 1160, undefined]
  );
  assert.equal(parallel.available(), false);
  const freshUtxo = createFreshP2mrCustody();
  const { channel: paymentChannel } = await openFreshChannel(browser);
  const guard = () => {};
  const registration = {
    kind: 'syscoin',
    chainId: 31337,
    slip44: 1,
    url: 'http://127.0.0.1',
    currency: 'rsys',
  };
  const portablePorts = bindRegtestShrincsPayment(
    execute as RunSentryCrypto,
    async (_, g) => g()
  );
  const require = createRequire(import.meta.url);
  const entry = require.resolve(
    '@sidhujag/sysweb3-keyring/cjs/payment-p2mr.js'
  );
  const sdk = require(entry);
  const { Psbt, Transaction } = createRequire(entry)('bitcoinjs-lib');
  const {
    SoftwareKeyring,
    createKeyringHost,
  } = require('@sidhujag/sysweb3-keyring/cjs/software.js');
  async function vault(phrase: string, custody = freshUtxo) {
    const data = new Map<string, unknown>();
    const ring = new SoftwareKeyring(
      createKeyringHost({
        get: async (k: string) => data.get(k),
        set: async (k: string, v: unknown) => {
          data.set(k, v);
        },
        deleteItem: async (k: string) => {
          data.delete(k);
        },
        createManyIfAbsent: async (items: Record<string, unknown>) => {
          if (Object.keys(items).some((k) => data.has(k))) return false;
          for (const [k, v] of Object.entries(items)) data.set(k, v);
          return true;
        },
      }),
      {
        captureEvmSubmission: null,
        ...portablePorts,
        signFreshRegtestShrincsPayment: custody.sign,
      }
    );
    const state = {
      activeNetwork: {
        ...registration,
        label: 'Syscoin Regtest',
        isTestnet: true,
      },
      activeAccount: { id: 0, type: 'HDAccount' },
      accounts: {
        HDAccount: {} as Record<number, unknown>,
        Imported: {} as Record<number, unknown>,
        Trezor: {},
        Ledger: {},
        SmartAccount: {},
      },
    };
    ring.setVaultStateGetter(() => state);
    state.accounts.HDAccount[0] = await ring.initializeWalletSecurely(
      phrase,
      'test vault password'
    );
    return { ring, state };
  }
  const original = await vault('abandon '.repeat(23) + 'art');
  let backup = '',
    script = Buffer.alloc(0);
  let effectiveHost!: Awaited<ReturnType<typeof createRetainedPrivateSigner>>;
  const account = await freshUtxo.enroll(
    async (key) => {
      effectiveHost = await createRetainedPrivateSigner(
        key,
        paymentChannel,
        true
      );
      return effectiveHost;
    },
    guard,
    async (encoded, publicKey) => {
      const desc = await sdk.regtestShrincsDescriptor(
        encoded,
        registration,
        portablePorts,
        guard
      );
      assert.equal(desc.publicKey, publicKey);
      const saved = await original.ring.importAccount(
        encoded,
        'Fresh random payment'
      );
      original.state.accounts.Imported[saved.id] = saved;
      assert.equal(saved.address, desc.address);
      assert.equal(saved.paymentDerivationIndex, undefined);
      assert.equal(saved.paymentSuite, 'regtest-shrincs');
      assert.ok(saved.xprv !== encoded);
      await assert.rejects(
        original.ring.getPrivateKeyByAccountId(saved.id, 'Imported', 'wrong')
      );
      backup = await original.ring.getPrivateKeyByAccountId(
        saved.id,
        'Imported',
        'test vault password'
      );
      assert.equal(backup, encoded);
      script = Buffer.from(desc.opening.scriptPubKey, 'hex');
      return {
        id: saved.id,
        address: desc.address,
        publicKey,
        genesisHash:
          '28a2c2d251f46fac05ade79085cbcb2ae4ec67ea24f1f1c7b40a348c00521194',
      };
    }
  );
  assert.equal(
    await freshUtxo.sign({ ...account, id: 3 }, 'ab'.repeat(32), guard),
    undefined
  );
  const parentTx = (i: number) => {
    const tx = new Transaction();
    tx.addInput(Buffer.alloc(32, i + 1), 0);
    tx.addOutput(script, 250000n);
    return tx;
  };
  async function spend(count: number, restore: boolean) {
    const psbt = new Psbt();
    psbt.setVersion(2);
    for (let i = 0; i < count; i++) {
      const parent = parentTx(i);
      psbt.addInput({
        hash: parent.getHash(),
        index: 0,
        nonWitnessUtxo: parent.toBuffer(),
      });
    }
    psbt.addOutput({ script, value: 248000n * BigInt(count) });
    const device = restore ? replacement : original;
    device.state.activeAccount = { id: account.id, type: 'Imported' };
    const {
      PsbtUtils,
    } = require('@sidhujag/sysweb3-keyring/cjs/utils/psbt.js');
    const signed = await device.ring.syscoinTransaction.signPSBT(
      { psbt: PsbtUtils.toPali(psbt) },
      {
        assertCurrent: guard,
        signal: new AbortController().signal,
        fetch: async (input: unknown) => {
          const url = String(input);
          const parent = Array.from({ length: count }, (_, i) =>
            parentTx(i)
          ).find((tx) => url.endsWith('/' + tx.getId()));
          if (!parent) throw Error('Unexpected public Blockbook read: ' + url);
          const response = Response.json({ hex: parent.toHex() });
          Object.defineProperty(response, 'url', { value: url });
          return response;
        },
      }
    );
    return PsbtUtils.fromPali(signed, device.state.activeNetwork)
      .extractTransaction()
      .ins.map((input: { witness: Uint8Array[] }) => input.witness[0]!.length);
  }
  const replacement = await vault(
    'abandon '.repeat(11) + 'about',
    createFreshP2mrCustody()
  );
  const recovered = await replacement.ring.importAccount(
    backup,
    'Recovered on replacement device'
  );
  replacement.state.accounts.Imported[recovered.id] = recovered;
  assert.equal(recovered.address, account.address);
  assert.equal(recovered.paymentSuite, 'regtest-shrincs');
  assert.equal(recovered.paymentDerivationIndex, undefined);
  assert.equal(
    await replacement.ring.getPrivateKeyByAccountId(
      recovered.id,
      'Imported',
      'test vault password'
    ),
    backup
  );
  assert.deepEqual(await spend(1, true), [5777]);
  assert.deepEqual(await spend(5, false), [548, 564, 580, 5777, 5777]);
  assert.equal(effectiveHost.available(), false);
  freshUtxo.clear();
  assert.deepEqual(await spend(1, false), [5777]);
  console.log(
    'Core-domain 5-input SDK finalizer verified 548,564,580,5777,5777; simultaneous restored clone and locked original both used 5777.'
  );
  console.log(
    'Offline mobile signer verified reservations 548, 564, 580, cancellation, digest mismatch, double-use refusal, exhaustion and stateless restoration.'
  );
} finally {
  await browser.close();
}
