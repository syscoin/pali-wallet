import assert from 'node:assert/strict';
import test from 'node:test';
import { Transaction } from 'bitcoinjs-lib';
import {
  sentryP2MRAddress,
  shrincsCollateralOpening,
} from '@sidhujag/sysweb3-sentry/p2mr';
import { SENTRY_NETWORKS } from '../../../source/shared/sentryNetworks.ts';
import {
  createColdWithdrawals,
  type ColdScope,
} from '../../../source/wallet/sentryColdWithdrawal.ts';
import {
  createSentryCollateralCoordinator,
  createSentryCollateralRegistry,
  type SentryCollateralReservation,
} from '../../../source/wallet/sentryCollateral.ts';
import type { SentryAuthorityKey } from '../../../source/wallet/sentryKeyVault.ts';
import { execute } from './fixtures/sentryWorker.ts';

async function fixture(network: 'mainnet' | 'testnet', bound: boolean) {
  const chain = SENTRY_NETWORKS[network],
    genesisHash = chain.genesisHash;
  const rawKey = await execute<SentryAuthorityKey>({
    type: 'import',
    genesisHash,
    role: 'collateral',
    scheme: 'shrincs-sha256',
    secretKey: '4a'.repeat(48),
  });
  const key = {
    ...rawKey,
    ...(bound && { bootstrapOwnerRoot: 'a1'.repeat(32) }),
  };
  const { secretKey, ...summary } = key;
  const opening = shrincsCollateralOpening(
    genesisHash,
    key.publicKey,
    key.bootstrapOwnerRoot
  );
  const parent = new Transaction();
  parent.version = 2;
  parent.addInput(Buffer.alloc(32, 22), 0);
  parent.addOutput(
    Buffer.from('5220' + opening.root, 'hex'),
    BigInt(chain.collateralSatoshis)
  );
  const point = { txid: parent.getId(), vout: 0, proTxHash: '01'.repeat(32) };
  const props = {
    persisted: [point] as SentryCollateralReservation[],
    posts: [] as string[],
    signatures: 0,
    unlocks: 0,
    spent: false,
    active: true,
    alive: true,
    failSave: false,
    failRead: false,
    badAck: false,
    tip: 'ba'.repeat(32),
    limit: '100000',
    estimated: '0.00001234',
    correct: true,
    url: 'https://wallet.test/bb',
  };
  const owner = { walletIdentity: 'local', genesisHash };
  const registry = createSentryCollateralRegistry(
    {
      async keyFor() {
        return 'local';
      },
      async read() {
        return structuredClone(props.persisted);
      },
      async write(_key, next, check, old) {
        check();
        assert.deepEqual(props.persisted, old);
        if (props.failSave) throw new Error('storage unavailable');
        props.persisted = structuredClone(next);
      },
    },
    createSentryCollateralCoordinator()
  );
  const response = (url: string, data: unknown) => {
    const r = new Response(JSON.stringify(data));
    Object.defineProperty(r, 'url', { value: url });
    return r;
  };
  const scope: ColdScope = {
    ...owner,
    network,
    url: props.url,
    recipient: sentryP2MRAddress('ab'.repeat(32), chain.encoding.bech32Hrp),
    check() {
      if (!props.alive) throw new Error('wallet changed');
    },
    async settings() {
      return {
        keys: [{ ...summary, network, id: 'one', label: 'cold' }],
        maxFeeSatoshis: props.limit,
      };
    },
    registry,
    async runCrypto(job, check) {
      check();
      if (job.type === 'signColdCollateral') props.signatures++;
      return execute(job);
    },
    async fetch(input, init) {
      const url = String(input);
      assert.ok(url.startsWith(props.url + '/api/v2/'));
      assert.equal(init?.redirect, 'error');
      const path = url.slice((props.url + '/api/v2/').length);
      const blockHash = 'bb'.repeat(32);
      if (path === 'sendtx/') {
        assert.equal(init?.method, 'POST');
        const hex = String(init.body);
        assert.equal(props.persisted[0]?.signedWithdrawal, hex);
        props.posts.push(hex);
        if (props.posts.length === 1) throw new Error('lost response');
        return response(url, {
          result: props.badAck
            ? 'fc'.repeat(32)
            : Transaction.fromHex(hex).getId(),
        });
      }
      assert.equal(init?.method, 'GET');
      if (path === '')
        return response(url, {
          blockbook: { inSync: true, bestHeight: 250 },
          backend: {
            chain: network === 'testnet' ? 'test' : 'main',
            blocks: 250,
            bestBlockHash: props.tip,
            p2mr: {
              genesisHash,
              nextBlockHeight: 251,
              preparationActive: true,
              shrincsOwnerActive: props.active,
              shrincsPaymentActive: true,
              paymentSignatureSuite: 'shrincs-sha256-v1',
            },
          },
        });
      if (path === 'estimatefee/1')
        return response(url, { result: props.estimated });
      if (path === 'block-index/250')
        return response(url, { blockHash: props.tip });
      if (path === 'block-index/249')
        return response(url, {
          blockHash: props.correct ? blockHash : '01'.repeat(32),
        });
      if (path === 'tx/' + point.txid)
        return response(url, {
          txid: point.txid,
          blockHeight: 249,
          blockHash,
          hex: parent.toHex(),
        });
      if (
        path ===
        'utxo/' + sentryP2MRAddress(opening.root, chain.encoding.bech32Hrp)
      ) {
        if (props.failRead) throw new Error('RPC unavailable');
        return response(
          url,
          props.spent
            ? []
            : [
                {
                  txid: point.txid,
                  vout: 0,
                  height: 249,
                  value: chain.collateralSatoshis,
                  confirmations: 2,
                },
              ]
        );
      }
      if (props.spent && path.startsWith('tx/'))
        return response(url, {
          txid: path.slice(3),
          hex: props.posts[0],
          blockHeight: 250,
          blockHash: props.tip,
        });
      throw Error(path);
    },
  };
  const unlock = async (check: () => void) => {
    check();
    props.unlocks++;
    return async (id: string) => {
      assert.equal(id, 'one');
      return { ...key };
    };
  };
  return { props, scope, point, unlock, registry, owner, parent };
}

for (const network of ['mainnet', 'testnet'] as const)
  for (const bound of [false, true]) {
    test(`${network} ${
      bound ? 'bound' : 'unbound'
    } cold withdrawal resumes only its exact bytes`, async () => {
      const { props, scope, point, unlock, owner, registry, parent } =
        await fixture(network, bound);
      const flow = createColdWithdrawals();
      const review = await flow.prepare(scope, point);
      assert.ok('id' in review && !review.resubmit);
      assert.equal(review.recipient, scope.recipient);
      props.estimated = '0.01';
      const pending = await flow.confirm(review.id, true, unlock);
      assert.deepEqual(pending, { txid: review.txid, state: 'unknown' });
      const raw = props.posts[0]!;
      const tx = Transaction.fromHex(raw);
      assert.equal(tx.getId(), review.txid);
      assert.deepEqual(
        tx.ins[0]!.witness.map((item) => item.length),
        [5777, 48, bound ? 101 : 67, 33]
      );
      assert.equal(String(tx.outs[0]!.value), review.amountSatoshis);
      assert.equal(
        Number(review.feeSatoshis),
        Math.ceil(tx.virtualSize() * 1.234)
      );
      assert.equal(
        parent.outs[0]!.value,
        tx.outs[0]!.value + BigInt(review.feeSatoshis)
      );
      assert.deepEqual(await registry.getSentryCollateralReservations(owner), [
        point,
      ]);
      await assert.rejects(flow.confirm(review.id, true, unlock));
      const release = () =>
        registry.releaseSentryCollateral({
          ...owner,
          reservation: point,
          assertCurrent: scope.check,
        });
      await assert.rejects(release(), /outstanding Sentry withdrawal/);
      const restarted = createColdWithdrawals();
      const retry = await restarted.prepare(scope, point);
      assert.ok('id' in retry && retry.resubmit);
      assert.equal(retry.txid, review.txid);
      const sent = await restarted.confirm(retry.id, true, unlock);
      assert.deepEqual(sent, { txid: review.txid, state: 'submitted' });
      assert.deepEqual(props.posts, [raw, raw]);
      props.spent = true;
      assert.deepEqual(await restarted.prepare(scope, point), {
        txid: review.txid,
        state: 'confirmed',
      });
      assert.equal(props.signatures, 1);
      assert.equal(props.unlocks, 2);
      assert.equal(props.posts.length, 2);
      assert.equal(await registry.readColdWithdrawal(owner, point), undefined);
      await release();
      assert.deepEqual(
        await registry.getSentryCollateralReservations(owner),
        []
      );
    });
  }
test('withdrawal requires an authenticated, active, unchanged and unspent registration', async () => {
  const { props, scope, point, unlock } = await fixture('mainnet', true);
  const flow = createColdWithdrawals();
  for (const state of [
    { active: false },
    { correct: false },
    { limit: '1' },
    { failRead: true },
    { spent: true },
  ]) {
    const old = { ...props };
    Object.assign(props, state);
    await assert.rejects(flow.prepare(scope, point));
    Object.assign(props, old);
  }
  await assert.rejects(flow.prepare(scope, { ...point, vout: 1 }));
  const review = await flow.prepare(scope, point);
  assert.ok('id' in review);
  await assert.rejects(flow.confirm(review.id, false, unlock));
  const refreshed = await flow.prepare(scope, point);
  assert.ok('id' in refreshed);
  props.spent = true;
  await assert.rejects(flow.confirm(refreshed.id, true, unlock));
  props.spent = false;
  const changed = await flow.prepare(scope, point);
  assert.ok('id' in changed);
  props.alive = false;
  await assert.rejects(flow.confirm(changed.id, true, unlock));
  assert.equal(props.signatures, 0);
  assert.equal(props.posts.length, 0);
});
test('failed durable save cannot send, mismatched acknowledgement stays unresolved', async () => {
  const { props, scope, point, unlock } = await fixture('testnet', false);
  const flow = createColdWithdrawals();
  const review = await flow.prepare(scope, point);
  assert.ok('id' in review);
  props.failSave = true;
  await assert.rejects(flow.confirm(review.id, true, unlock));
  assert.equal(props.posts.length, 0);
  props.failSave = false;
  for (let i = 0; i < 2; i++) {
    const again = await flow.prepare(scope, point);
    assert.ok('id' in again);
    props.badAck = true;
    assert.equal((await flow.confirm(again.id, true, unlock)).state, 'unknown');
  }
  assert.equal(props.signatures, 2);
  assert.equal(props.posts[0], props.posts[1]);
  const changedWallet = {
    ...scope,
    recipient: sentryP2MRAddress('bc'.repeat(32), 'tsys'),
  };
  await assert.rejects(flow.prepare(changedWallet, point));
  assert.equal(props.posts.length, 2);
});
