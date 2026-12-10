import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { address, crypto, networks, Transaction } from 'bitcoinjs-lib';
import {
  sentryP2MRAddress,
  shrincsBoundCollateralOpening,
} from '@sidhujag/sysweb3-sentry/p2mr';
import { SENTRY_NETWORKS } from '../../source/shared/sentryNetworks.ts';
import {
  createSentryColdReviewSession,
  createSentryColdWithdrawal,
} from '../../source/wallet/sentryColdWithdrawal.ts';

import { createOwnedSentryColdPrevoutRead } from '../../source/wallet/sentryColdPrevoutReads.ts';

const wasm = await WebAssembly.compile(
  await readFile(process.env.PALI_COLD_WASM)
);
const { exports: core } = await WebAssembly.instantiate(wasm);
const genesis = SENTRY_NETWORKS.regtest.genesisHash;
const principal = BigInt(SENTRY_NETWORKS.regtest.collateralSatoshis);
const boot = '55'.repeat(32);
const context = 'SYS_P2MR_SHRINCS_COLD_COLLATERAL_V1';
const seed = Buffer.from(Array.from({ length: 48 }, (_, i) => i));
const PRO = 'cc'.repeat(32);
const OTHER = 'aa'.repeat(32);
const recipient = address.toBech32(Buffer.alloc(20, 6), 0, 'bcrt');
const firstAddress = address.toOutputScript(recipient, networks.regtest);
const pubFor = () => {
  mem().set(seed, core.seed_address());
  assert.equal(core.run_cold(0), 1);
  return Buffer.from(
    mem().slice(core.public_address(), core.public_address() + 48)
  ).toString('hex');
};
const mem = () => new Uint8Array(core.memory.buffer);
const sign = (digest) => {
  mem().set(seed, core.seed_address());
  mem().set(Buffer.from(digest, 'hex'), core.digest_address());
  assert.equal(core.run_cold(1), 1);
  return Buffer.from(
    mem().slice(core.signature_address(), core.signature_address() + 5777)
  ).toString('hex');
};
const verify = (key, digest, signature) => {
  mem().set(Buffer.from(key, 'hex'), core.public_address());
  mem().set(Buffer.from(digest, 'hex'), core.digest_address());
  mem().set(Buffer.from(signature, 'hex'), core.signature_address());
  return core.verify_cold() === 1;
};
const leafHash = (opening) =>
  crypto.taggedHash(
    'TapLeaf',
    Buffer.concat([
      Buffer.from([0xc4, 101]),
      Buffer.from(opening.leafScript, 'hex'),
    ])
  );

test('matches the Core #644 cold-sighash and deterministic stateless proof', () => {
  const publicKey = pubFor();
  assert.equal(
    publicKey,
    '202122232425262728292a2b2c2d2e2f017bd5a63a0ec4689a6e7ab02a58182b070d7368ea55b5e417bf875eab1a7900'
  );
  const coreGenesis = '0'.repeat(63) + '1';
  const opening = shrincsBoundCollateralOpening(coreGenesis, boot, publicKey);
  const tx = new Transaction();
  tx.version = 2;
  tx.addInput(Buffer.from(coreGenesis, 'hex').reverse(), 1);
  tx.addOutput(Buffer.from([0x51]), 110000n);
  const digest = Buffer.from(
    tx.hashForWitnessV1(
      0,
      [Buffer.from('5220' + opening.root, 'hex')],
      [120000n],
      Transaction.SIGHASH_DEFAULT,
      leafHash(opening)
    )
  ).toString('hex');
  assert.equal(
    digest,
    '9f30dc1ad8278711f5509f0a233c4cf87822dc7d7077bb8b9e9a5141bc3281ad'
  );
  const signature = sign(digest);
  assert.equal(
    createHash('sha256').update(Buffer.from(signature, 'hex')).digest('hex'),
    '1a8c17c1d243f2a2b7fe4db84ff8f825121b7738b0cd650d8088e25585d1cd86'
  );
  assert.equal(verify(publicKey, digest, signature), true);
});

function fixture() {
  const key = pubFor();
  const opening = shrincsBoundCollateralOpening(genesis, boot, key);
  const parent = new Transaction();
  parent.version = 2;
  parent.addInput(Buffer.alloc(32, 1), 0);
  parent.addOutput(Buffer.from('5220' + opening.root, 'hex'), principal);
  // Equal-value output is not our collateral and must never be substituted.
  parent.addOutput(firstAddress, principal);
  const selection = { proTxHash: PRO, txid: parent.getId(), vout: 0 };
  const reserved = [
    { ...selection },
    { proTxHash: OTHER, txid: parent.getId(), vout: 1 },
  ];
  let active = true,
    signerHook,
    signCount = 0,
    authCount = 0,
    authHook;
  let ack = (tx) => tx.getId(),
    material = {};
  const observed = [];
  const attempts = [];
  const host = {
    capture: () => 1,
    network: () => 'regtest',
    assertCurrent: () => {
      if (!active) throw new Error('wallet closed');
    },
    hasPendingAttempt: async (_, input) => {
      assert.deepEqual(input, selection);
      return attempts.length > 0;
    },
    readMaterial: async (_, input) => {
      assert.deepEqual(input, selection);
      return {
        parentHex: parent.toHex(),
        suite: 'shrincs-sha256-cold-v1',
        unspent: true,
        genesisHash: genesis,
        reservation: reserved[0],
        keyId: 'cold-one',
        maxFeeSatoshis: '100000',
        publicKey: key,
        bootstrapOwnerRoot: boot,
        ...material,
      };
    },
    authenticate: async (_, credential) => {
      assert.equal(credential, 'yes-wallet');
      authCount++;
      await authHook?.();
    },
    withAdmission: async (_, fn) => fn(),
    signStateless: async (_, keyId, digest, domain) => {
      assert.equal(keyId, 'cold-one');
      assert.equal(domain, context);
      signCount++;
      await signerHook?.();
      return sign(digest);
    },
    verifyStateless: async (k, d, s, domain) =>
      domain === context && verify(k, d, s),
    recordAttempt: async (_, candidate) => {
      if (attempts.length) return false;
      attempts.push(candidate);
      return true;
    },
    broadcast: async (_, signedHex) => {
      assert.equal(attempts[0]?.signedHex, signedHex);
      const tx = Transaction.fromHex(signedHex);
      observed.push(tx);
      return ack(tx);
    },
  };
  return {
    selection,
    opener: createSentryColdWithdrawal(host),
    reserved,
    parent,
    observed,
    attempts,
    opening,
    host,
    flip: () => {
      active = false;
    },
    afterAuth: (fn) => {
      authHook = fn;
    },
    afterSign: (fn) => {
      signerHook = fn;
    },
    setMaterial: (state) => {
      material = state;
    },
    acknowledge: (fn) => {
      ack = fn;
    },
    stats: () => ({ signCount, authCount }),
    prepare: () =>
      createSentryColdWithdrawal(host)({
        selection,
        recipient,
        feeSatoshis: '2000',
      }),
  };
}

test('the exact selected withdrawal signs without a live registration and keeps both reservations', async () => {
  const f = fixture();
  // None of the host operations exposes a live owner. Use the original bootstrap root.
  const approved = await f.prepare();
  assert.equal(approved.review.amountSatoshis, (principal - 2000n).toString());
  await assert.rejects(
    approved.confirm({ ...approved.review }, true, 'yes-wallet'),
    /exact/
  );
  await assert.rejects(
    approved.confirm(approved.review, false, 'yes-wallet'),
    /exact/
  );
  assert.deepEqual(f.stats(), { signCount: 0, authCount: 0 });
  assert.deepEqual(
    await approved.confirm(approved.review, true, 'yes-wallet'),
    { txid: approved.review.txid, status: 'submitted' }
  );
  const spend = f.observed[0];
  assert.equal(spend.ins.length, 1);
  assert.equal(spend.ins[0].index, 0);
  assert.equal(
    Buffer.from(spend.ins[0].hash).reverse().toString('hex'),
    f.parent.getId()
  );
  assert.equal(spend.outs.length, 1);
  assert.equal(spend.outs[0].value, principal - 2000n);
  assert.deepEqual(
    Buffer.from(spend.outs[0].script),
    Buffer.from(firstAddress)
  );
  assert.deepEqual(
    spend.ins[0].witness.map((x) => x.length),
    [5777, 48, 101, 33]
  );
  assert.equal(f.reserved.length, 2);
  await assert.rejects(
    approved.confirm(approved.review, true, 'yes-wallet'),
    /exact/
  );
  assert.deepEqual(f.stats(), { signCount: 1, authCount: 1 });
});

test('missing typed policy, replacement reservation, and current owner instead of bootstrap fail closed', async () => {
  const f = fixture();
  f.setMaterial({ suite: 'shrincs-sha256-v1' });
  await assert.rejects(f.prepare(), /unavailable/);
  f.setMaterial({ genesisHash: 'a2'.repeat(32) });
  await assert.rejects(f.prepare(), /unavailable/);
  f.setMaterial({ reservation: f.reserved[1] });
  await assert.rejects(f.prepare(), /unavailable/);
  f.setMaterial({ bootstrapOwnerRoot: '77'.repeat(32) });
  await assert.rejects(f.prepare(), /cold authority/);
  assert.deepEqual(f.stats(), { signCount: 0, authCount: 0 });
  assert.equal(f.observed.length, 0);
});

test('rechecks exact material after authentication and after a real signature', async () => {
  const f = fixture();
  const initial = await f.prepare();
  f.afterAuth(() =>
    f.setMaterial({ reservation: { ...f.selection, rolloverFor: OTHER } })
  );
  await assert.rejects(
    initial.confirm(initial.review, true, 'yes-wallet'),
    /unavailable/
  );
  assert.equal(f.stats().signCount, 0);
  f.afterAuth(null);
  f.setMaterial({});
  const next = await f.prepare();
  f.afterSign(() => f.setMaterial({ unspent: false }));
  await assert.rejects(
    next.confirm(next.review, true, 'yes-wallet'),
    /unavailable/
  );
  assert.equal(f.stats().signCount, 1);
  assert.equal(f.observed.length, 0);
  assert.equal(f.reserved.length, 2);
});

test('ambiguity never releases protection or reuses the same approval', async () => {
  const f = fixture();
  const ready = await f.prepare();
  f.acknowledge(() => {
    throw new Error('ack missing');
  });
  assert.deepEqual(await ready.confirm(ready.review, true, 'yes-wallet'), {
    txid: ready.review.txid,
    status: 'submission-unknown',
  });
  assert.equal(f.observed.length, 1);
  assert.equal(f.reserved.length, 2);
  assert.equal(f.attempts[0].signedHex, f.observed[0].toHex());
  await assert.rejects(
    ready.confirm(ready.review, true, 'yes-wallet'),
    /exact/
  );
  await assert.rejects(f.prepare(), /attempt is already pending/);
  assert.equal(f.observed.length, 1);
});

test('a structurally correct but cryptographically bad signature is not submitted', async () => {
  const f = fixture();
  f.host.signStateless = async () => 'ff' + '00'.repeat(5776);
  const ready = await f.prepare();
  await assert.rejects(
    ready.confirm(ready.review, true, 'yes-wallet'),
    /Invalid stateless/
  );
  assert.equal(f.observed.length, 0);
  assert.equal(f.reserved.length, 2);
});

function indexedFixture(options = {}) {
  const f = fixture();
  const endpoint = 'https://wallet-blockbook.example';
  const rootAddress = sentryP2MRAddress(f.opening.root, 'bcrt');
  const paths = [];
  let statuses = 0;
  const status = (tip) => ({
    backend: {
      chain: 'regtest',
      bestBlockHash: tip,
      blocks: 21,
      p2mr: {
        genesisHash: genesis,
        nextBlockHeight: 22,
        preparationActive: true,
        shrincsColdCollateralActive: !options.noCapability,
        coldCollateralSignatureSuite: 'shrincs-sha256-cold-v1',
      },
    },
    blockbook: { inSync: true, bestHeight: 21 },
  });
  const tx = {
    txid: f.parent.getId(),
    blockHeight: 5,
    blockHash: 'b2'.repeat(32),
    hex: f.parent.toHex(),
  };
  const utxo = {
    txid: tx.txid,
    vout: 0,
    value: principal.toString(),
    height: 5,
    confirmations: 17,
  };
  const lookup = createOwnedSentryColdPrevoutRead(
    { url: endpoint, network: 'regtest' },
    new AbortController().signal,
    options.guard || (() => {}),
    async (url, init) => {
      assert.equal(init.credentials, 'omit');
      assert.equal(init.redirect, 'error');
      assert.equal(init.method, 'GET');
      const path = new URL(url).pathname;
      paths.push(path);
      let result;
      switch (path) {
        case '/api/v2/':
          result = status(
            options.reorg && statuses > 0 ? 'ff'.repeat(32) : 'e1'.repeat(32)
          );
          statuses++;
          break;
        case '/api/v2/block-index/21':
          result = { blockHash: 'e1'.repeat(32) };
          break;
        case '/api/v2/block-index/5':
          result = {
            blockHash: options.parentFork ? 'bb'.repeat(32) : tx.blockHash,
          };
          break;
        case '/api/v2/tx/' + tx.txid:
          result = { ...tx, ...options.transaction };
          break;
        case '/api/v2/utxo/' + rootAddress:
          result = options.spent
            ? []
            : options.duplicate
            ? [utxo, utxo]
            : [{ ...utxo, ...options.utxo }];
          break;
        default:
          assert.fail('Unexpected route ' + path);
      }
      const response = new Response(JSON.stringify(result));
      Object.defineProperty(response, 'url', { value: url });
      return response;
    }
  );
  const custody = {
    reservation: f.reserved[0],
    keyId: 'cold-one',
    maxFeeSatoshis: '100000',
    publicKey: pubFor(),
    bootstrapOwnerRoot: boot,
  };
  return { f, lookup, paths, custody };
}

test('wallet-owned indexed prevout resolves a stopped node with no current proTx record', async () => {
  const { f, lookup, paths, custody } = indexedFixture();
  const candidate = await lookup(f.selection, custody);
  assert.equal(candidate.parentHex, f.parent.toHex());
  assert.equal(candidate.unspent, true);
  assert.equal(candidate.bootstrapOwnerRoot, boot);
  assert(paths.every((path) => !path.toLowerCase().includes('protx')));
  assert.equal(paths[0], '/api/v2/');
  assert.equal(paths.at(-1), '/api/v2/block-index/21');

  f.host.readMaterial = (_, selected) => lookup(selected, custody);
  const approval = await f.prepare();
  assert.equal(
    (await approval.confirm(approval.review, true, 'yes-wallet')).status,
    'submitted'
  );
  assert.equal(f.reserved.length, 2);
});

test('the stopped-node lookup fails closed for dormant Core, fork, spent or equivocal utxo', async () => {
  for (const [options, error] of [
    [{ noCapability: true }, /profile is unavailable/],
    [{ parentFork: true }, /chain evidence changed/],
    [{ reorg: true }, /chain evidence changed/],
    [{ spent: true }, /not confirmed unspent/],
    [{ duplicate: true }, /not confirmed unspent/],
    [{ utxo: { value: '1' } }, /not confirmed unspent/],
  ]) {
    const { f, lookup, paths, custody } = indexedFixture(options);
    await assert.rejects(lookup(f.selection, custody), error);
    if (options.noCapability) assert.deepEqual(paths, ['/api/v2/']);
  }
});

test('a durable record failure occurs before any broadcast', async () => {
  const f = fixture();
  f.host.recordAttempt = async () => {
    throw new Error('disk not writable');
  };
  const ready = await f.prepare();
  await assert.rejects(
    ready.confirm(ready.review, true, 'yes-wallet'),
    /disk not writable/
  );
  assert.equal(f.observed.length, 0);
  assert.equal(f.reserved.length, 2);
});

test('a serialized private UI review uses a one-shot exact ID and fails after cancellation or expiry', async () => {
  const f = fixture();
  let now = 0;
  let token = 0;
  const view = createSentryColdReviewSession(f.host, {
    now: () => now,
    createId: () => String(++token),
  });
  const request = { selection: f.selection, recipient, feeSatoshis: '2000' };
  const first = await view.prepare(request);
  const second = JSON.parse(JSON.stringify(await view.prepare(request)));
  await assert.rejects(
    view.confirm({
      id: first.id,
      acknowledgeNodeStops: true,
      credential: 'yes-wallet',
    }),
    /exact/
  );
  f.afterAuth(() => view.cancel(second.id));
  await assert.rejects(
    view.confirm({
      id: second.id,
      acknowledgeNodeStops: true,
      credential: 'yes-wallet',
    }),
    /stale/
  );
  assert.equal(f.stats().signCount, 0);
  f.afterAuth(null);
  const third = await view.prepare(request);
  now += 10 * 60_000;
  await assert.rejects(
    view.confirm({
      id: third.id,
      acknowledgeNodeStops: true,
      credential: 'yes-wallet',
    }),
    /stale/
  );
  assert.equal(f.stats().signCount, 0);
  const live = JSON.parse(JSON.stringify(await view.prepare(request)));
  assert.equal(
    (
      await view.confirm({
        id: live.id,
        acknowledgeNodeStops: true,
        credential: 'yes-wallet',
      })
    ).status,
    'submitted'
  );
  assert.equal(f.observed.length, 1);
  await assert.rejects(
    view.confirm({
      id: live.id,
      acknowledgeNodeStops: true,
      credential: 'yes-wallet',
    }),
    /exact/
  );
});

test('a stale high-fee review cannot bypass the current wallet cap', async () => {
  const f = fixture();
  const signedReview = await f.prepare();
  f.afterAuth(() => f.setMaterial({ maxFeeSatoshis: '1999' }));
  await assert.rejects(
    signedReview.confirm(signedReview.review, true, 'yes-wallet'),
    /maximum fee/
  );
  assert.equal(f.stats().signCount, 0);
  assert.equal(f.observed.length, 0);
});
