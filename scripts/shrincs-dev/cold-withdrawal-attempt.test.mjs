import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { address, Transaction } from 'bitcoinjs-lib';
import { shrincsBoundCollateralOpening } from '@sidhujag/sysweb3-sentry/p2mr';
import { SENTRY_NETWORKS } from '../../source/shared/sentryNetworks.ts';
import { extensionSentryColdAttemptStore } from '../../source/wallet/sentryColdAttemptDb.ts';
import { bindSentryColdAttemptJournal } from '../../source/wallet/sentryColdAttemptJournal.ts';
import {
  createSentryColdReplayVerifier,
  createSentryColdWithdrawal,
} from '../../source/wallet/sentryColdWithdrawal.ts';

const { IDBFactory } = await import(
  pathToFileURL(process.env.PALI_COLD_IDB_MODULE).href
);
const wasm = await WebAssembly.compile(
  await readFile(process.env.PALI_COLD_WASM)
);
const { exports: core } = await WebAssembly.instantiate(wasm);
const seed = Buffer.from(Array.from({ length: 48 }, (_, i) => i));
const capability = 'shrincs-sha256-cold-v1';
const genesisHash = SENTRY_NETWORKS.regtest.genesisHash;
const amount = SENTRY_NETWORKS.regtest.collateralSatoshis;
const bootstrapOwnerRoot = '55'.repeat(32);
const owner = { ownerId: '99'.repeat(32), genesisHash };
const mem = () => new Uint8Array(core.memory.buffer);
function sign(digest) {
  mem().set(seed, core.seed_address());
  mem().set(Buffer.from(digest, 'hex'), core.digest_address());
  assert.equal(core.run_cold(1), 1);
  return Buffer.from(
    mem().slice(core.signature_address(), core.signature_address() + 5777)
  ).toString('hex');
}
function verify(publicKey, digest, signature) {
  mem().set(Buffer.from(publicKey, 'hex'), core.public_address());
  mem().set(Buffer.from(digest, 'hex'), core.digest_address());
  mem().set(Buffer.from(signature, 'hex'), core.signature_address());
  return core.verify_cold() === 1;
}
function fixture(db = new IDBFactory()) {
  mem().set(seed, core.seed_address());
  assert.equal(core.run_cold(0), 1);
  const publicKey = Buffer.from(
    mem().slice(core.public_address(), core.public_address() + 48)
  ).toString('hex');
  const opening = shrincsBoundCollateralOpening(
    genesisHash,
    bootstrapOwnerRoot,
    publicKey
  );
  const parent = new Transaction();
  parent.version = 2;
  parent.addInput(Buffer.alloc(32, 8), 0);
  parent.addOutput(Buffer.from('5220' + opening.root, 'hex'), BigInt(amount));
  const selection = {
    proTxHash: '23'.repeat(32),
    txid: parent.getId(),
    vout: 0,
  };
  const protectedReservations = [
    selection,
    { proTxHash: '24'.repeat(32), txid: 'be'.repeat(32), vout: 1 },
  ];
  let active = true;
  let authentications = 0;
  let signatures = 0;
  let attempts = 0;
  let ack = () => {
    throw new Error('ack lost');
  };
  let material = {};
  let verifierHook;
  const sent = [];
  const assertCurrent = () => {
    if (!active) throw new Error('scope closed');
  };
  const scope = 'wallet';
  const verifyPorts = {
    network: () => 'regtest',
    assertCurrent,
    readMaterial: async (_, input) => {
      assert.deepEqual(input, selection);
      return {
        suite: capability,
        genesisHash,
        parentHex: parent.toHex(),
        unspent: true,
        reservation: selection,
        keyId: 'cold-one',
        maxFeeSatoshis: '100000',
        publicKey,
        bootstrapOwnerRoot,
        ...material,
      };
    },
    verifyStateless: async (key, digest, proof, context) => {
      assert.equal(context, 'SYS_P2MR_SHRINCS_COLD_COLLATERAL_V1');
      return verify(key, digest, proof);
    },
  };
  const verifyReplay = createSentryColdReplayVerifier(verifyPorts);
  const exclusive = async (job) => job();
  const broadcast = async (raw) => {
    sent.push(raw);
    return ack(Transaction.fromHex(raw));
  };
  const open = (o = owner, store = extensionSentryColdAttemptStore(db)) =>
    bindSentryColdAttemptJournal(store, o, {
      exclusive,
      assertCurrent,
      broadcast,
      verifyReplay: async (a) => {
        const verified = await verifyReplay(scope, a);
        await verifierHook?.();
        return verified;
      },
    });
  const preview = async (journal, payTo = 11) =>
    createSentryColdWithdrawal({
      ...verifyPorts,
      capture: () => scope,
      authenticate: async () => {
        authentications++;
      },
      withAdmission: (_, callback) => exclusive(callback),
      signStateless: async (_, keyId, digest) => {
        assert.equal(keyId, 'cold-one');
        signatures++;
        return sign(digest);
      },
      hasPendingAttempt: (_, current) => journal.hasPendingAttempt(current),
      recordAttempt: (_, attempt) => {
        attempts++;
        return journal.recordAttempt(attempt);
      },
      broadcast: (_, bytes) => broadcast(bytes),
    })({
      selection,
      recipient: address.toBech32(Buffer.alloc(20, payTo), 0, 'bcrt'),
      feeSatoshis: '2000',
    });
  return {
    db,
    open,
    selection,
    protectedReservations,
    preview,
    sent,
    verifyReplay: (attempt) => verifyReplay(scope, attempt),
    setAck: (fn) => {
      ack = fn;
    },
    setMaterial: (m) => {
      material = m;
    },
    resetGuard: () => {
      active = true;
    },
    cancelGuard: () => {
      active = false;
    },
    afterVerification: (fn) => {
      verifierHook = fn;
    },
    counts: () => ({ authentications, signatures, attempts }),
  };
}
const confirm = (approval) =>
  approval.confirm(approval.review, true, 'fixture-credential');
const evidence = (signed) => {
  const tx = Transaction.fromHex(signed);
  return {
    txid: tx.getId(),
    wtxid: Buffer.from(tx.getHash(true)).reverse().toString('hex'),
    height: 71,
    blockHash: 'c3'.repeat(32),
  };
};

test('original approval persists before broadcast; restart replays identical bytes without another auth/sign', async () => {
  const f = fixture();
  const first = f.open();
  const approval = await f.preview(first);
  f.setAck(async (tx) => {
    assert.equal(await f.open().hasPendingAttempt(f.selection), true);
    throw new Error('transport timed out despite submission');
  });
  assert.equal((await confirm(approval)).status, 'submission-unknown');
  assert.deepEqual(f.counts(), {
    authentications: 1,
    signatures: 1,
    attempts: 1,
  });
  const reopened = f.open();
  await assert.rejects(f.preview(reopened), /attempt is already pending/);
  f.setAck((tx) => tx.getId());
  assert.equal((await reopened.replay(f.selection)).status, 'submitted');
  assert.equal(f.sent[0], f.sent[1]);
  assert.deepEqual(f.counts(), {
    authentications: 1,
    signatures: 1,
    attempts: 1,
  });
  assert.equal(f.protectedReservations.length, 2);
});

test('a suspension directly after commit permits exact recovery without first send or reauthorization', async () => {
  const f = fixture();
  const store = extensionSentryColdAttemptStore(f.db);
  const approval = await f.preview(
    f.open(owner, {
      read: store.read,
      async compareAndSet(...args) {
        const stored = await store.compareAndSet(...args);
        f.cancelGuard();
        return stored;
      },
    })
  );
  await assert.rejects(confirm(approval), /scope closed/);
  assert.equal(f.sent.length, 0);
  f.resetGuard();
  f.setAck((tx) => tx.getId());
  assert.equal((await f.open().replay(f.selection)).status, 'submitted');
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.counts(), {
    authentications: 1,
    signatures: 1,
    attempts: 1,
  });
});

test('two open instances cannot admit competing withdrawals for the same exact outpoint', async () => {
  const f = fixture();
  const left = await f.preview(f.open(), 11);
  const right = await f.preview(f.open(), 12);
  const results = await Promise.allSettled([confirm(left), confirm(right)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(f.sent.length, 1);
  assert.equal(f.protectedReservations.length, 2);
  const alias = { ...f.selection, proTxHash: 'bc'.repeat(32) };
  assert.equal(await f.open().hasPendingAttempt(alias), true);
  await assert.rejects(
    f.open({ ...owner, ownerId: '00'.repeat(31) + '03' }).replay(f.selection),
    /another wallet/
  );
});

test('confirmed bytes are not retried, and a positively proven reorg still retains the original approval', async () => {
  const f = fixture();
  await confirm(await f.preview(f.open()));
  const indexed = evidence(f.sent[0]);
  let reopened = f.open();
  await assert.rejects(
    reopened.recordConfirmation(f.selection, {
      ...indexed,
      wtxid: 'a5'.repeat(32),
    }),
    /exact/
  );
  assert.equal(await reopened.recordConfirmation(f.selection, indexed), true);
  reopened = f.open();
  assert.equal((await reopened.replay(f.selection)).status, 'confirmed');
  assert.equal(
    await reopened.recordReorg(f.selection, async () => false),
    false
  );
  assert.equal((await reopened.replay(f.selection)).status, 'confirmed');
  assert.equal(f.sent.length, 1);
  assert.equal(
    await reopened.recordReorg(
      f.selection,
      async (old) => old.blockHash === indexed.blockHash
    ),
    true
  );
  f.setMaterial({ unspent: false });
  await assert.rejects(reopened.replay(f.selection), /not currently safe/);
  f.setMaterial({ suite: 'shrincs-sha256-v1' });
  await assert.rejects(reopened.replay(f.selection), /not currently safe/);
  f.setMaterial({});
  f.setAck((tx) => tx.getId());
  assert.equal((await f.open().replay(f.selection)).status, 'submitted');
  assert.equal(f.sent[0], f.sent[1]);
  assert.equal(f.protectedReservations.length, 2);
});

test('concurrent confirmation and reorg cannot ABA the bytes observed by an in-flight replay', async () => {
  const f = fixture();
  await confirm(await f.preview(f.open()));
  const indexed = evidence(f.sent[0]);
  f.afterVerification(async () => {
    const other = f.open();
    await other.recordConfirmation(f.selection, indexed);
    await other.recordReorg(
      f.selection,
      async (old) => old.blockHash === indexed.blockHash
    );
  });
  await assert.rejects(
    f.open().replay(f.selection),
    /status changed before retry/
  );
  assert.equal(f.sent.length, 1);
});

test('corrupted approval storage and mutated witness bytes fail before replay', async () => {
  const f = fixture();
  await confirm(await f.preview(f.open()));
  const original = f.sent[0];
  const key = [genesisHash, f.selection.txid, f.selection.vout].join(':');
  const store = extensionSentryColdAttemptStore(f.db);
  const row = await store.read(key);
  const mutated = Transaction.fromHex(original);
  mutated.ins[0].witness[0][1] ^= 1;
  assert.equal(mutated.getId(), Transaction.fromHex(original).getId());
  const saved = JSON.parse(row);
  const attempt = { ...saved.attempt, signedHex: mutated.toHex() };
  assert.equal(await f.verifyReplay(attempt), false);
  assert.equal(
    await store.compareAndSet(
      key,
      row,
      JSON.stringify({ ...saved, attempt }),
      () => {}
    ),
    true
  );
  await assert.rejects(f.open().replay(f.selection), /journal record changed/);
  assert.equal(f.sent.length, 1);
});

test('a browser that does not acknowledge strict durability cannot admit or submit', async () => {
  const db = new IDBFactory();
  const originalOpen = db.open.bind(db);
  db.open = (...args) => {
    const request = originalOpen(...args);
    request.addEventListener('success', () => {
      const idb = request.result;
      const transaction = idb.transaction.bind(idb);
      idb.transaction = (...args) => {
        const tx = transaction(...args);
        Object.defineProperty(tx, 'durability', { value: 'relaxed' });
        return tx;
      };
    });
    return request;
  };
  const f = fixture(db);
  await assert.rejects(
    confirm(await f.preview(f.open())),
    /Strict cold withdrawal durability is unavailable/
  );
  assert.equal(f.sent.length, 0);
  assert.equal(await f.open().hasPendingAttempt(f.selection), false);
});

test('an orphaned prevout during journal commit prevents dispatch but preserves the approval', async () => {
  const f = fixture();
  const store = extensionSentryColdAttemptStore(f.db);
  const approval = await f.preview(
    f.open(owner, {
      read: store.read,
      async compareAndSet(...args) {
        const stored = await store.compareAndSet(...args);
        f.setMaterial({ unspent: false });
        return stored;
      },
    })
  );
  await assert.rejects(confirm(approval), /withdrawal is unavailable/);
  assert.equal(f.sent.length, 0);
  assert.equal(await f.open().hasPendingAttempt(f.selection), true);
  f.setMaterial({});
  f.setAck((tx) => tx.getId());
  assert.equal((await f.open().replay(f.selection)).status, 'submitted');
  assert.deepEqual(f.counts(), {
    authentications: 1,
    signatures: 1,
    attempts: 1,
  });
});
