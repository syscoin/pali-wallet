import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { regtestShrincsPaymentInWorker, verifyRegtestShrincsInWorker } from '../../source/wallet/regtestShrincsPayment.ts';
import { utxoCompactSuccessorJournal } from '../../source/wallet/utxoCompactSuccessor.ts';

const require = createRequire(import.meta.url);
const { Psbt, Transaction } = require('bitcoinjs-lib');
const { INetworkType } = require('@sidhujag/sysweb3-network');
const { derivePaymentWindow, derivePaymentSuccessor, paymentP2MRNetwork, signPaymentWindowPsbt } =
  require('@sidhujag/sysweb3-keyring/cjs/payment-p2mr.js');
const { Slip27PaymentAccount } = require('@sidhujag/sysweb3-keyring/cjs/payment-slip27.js');
const { paymentSuccessorScript, readPaymentSuccessor } = require('@sidhujag/sysweb3-keyring/cjs/payment-successor.js');

const phrase = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const current = () => undefined;
const makePsbt = (parent, index, outputs) => {
  const psbt = new Psbt();
  psbt.setVersion(2);
  psbt.addInput({ hash: parent.getHash(), index, nonWitnessUtxo: parent.toBuffer() });
  for (const output of outputs) psbt.addOutput(output);
  return psbt;
};
const script = (root) => Buffer.from('5220' + root, 'hex');
const memoryStore = () => {
  const rows = new Map();
  let tail = Promise.resolve();
  return { update(key, decide) {
    const operation = tail.then(() => {
      const value = decide(rows.get(key));
      if (value === undefined) return false;
      rows.set(key, value);
      return true;
    });
    tail = operation.catch(() => undefined);
    return operation;
  } };
};

for (const [chainId, slip44, chain, currency] of [[57, 57, 'main', 'sys'], [5700, 1, 'test', 'tsys']]) {
  test('restored payment installs an exact recoverable successor on ' + currency, async () => {
    const account = Slip27PaymentAccount.fromMnemonic(phrase, slip44, 0);
    const second = Slip27PaymentAccount.fromMnemonic(phrase, slip44, 0);
    const network = {kind: INetworkType.Syscoin, chainId, slip44, currency, label: 'offline', url: 'https://offline.invalid'};
    const { genesisHash } = paymentP2MRNetwork(network);
    const profile = {
      chain, blocks: 700, p2mr: {genesisHash, nextBlockHeight: 701, preparationActive: true,
        shrincsPaymentActive: true, paymentSignatureSuite: 'shrincs-sha256-v1'},
    };
    const ports = {
      readPublicShrincsPaymentStatus: async () => profile,
      deriveRegtestShrincsPaymentPublicKey: async key => (await regtestShrincsPaymentInWorker(key)).publicKey,
      signRegtestShrincsPayment: async (key, digest) => (await regtestShrincsPaymentInWorker(key, digest)).signature,
      verifyRegtestShrincsPayment: verifyRegtestShrincsInWorker,
    };
    const stored = memoryStore();
    const journal = utxoCompactSuccessorJournal(stored);
    try {
      const page = await derivePaymentWindow(account, network, {receiveStart: 0, changeStart: 0, count: 1}, ports, current);
      const funding = new Transaction();
      funding.version = 2;
      funding.addInput(Buffer.alloc(32, 7), 0);
      funding.addOutput(script(page.receive[0].root), 1_000_000n);
      const seed = {genesis: genesisHash, anchorTxid: funding.getId(), anchorVout: 0, changeVout: 1, nonce: '27'.repeat(16)};
      const successor = await derivePaymentSuccessor(account, network, seed, ports, current);
      const independentlyCreated = await derivePaymentSuccessor(second, network, {...seed, nonce: '28'.repeat(16)}, ports, current);
      assert.notEqual(independentlyCreated.publicKey, successor.publicKey);
      const restoredPsbt = makePsbt(funding, 0, [
        {script: script(page.change[0].root), value: 750_000n},
        {script: Buffer.from(successor.script, 'hex'), value: 240_000n},
        {script: paymentSuccessorScript(1, seed.nonce), value: 0n},
      ]);
      const old = await signPaymentWindowPsbt(restoredPsbt, account, page.descriptor, network, ports, current);
      const parent = old.extractTransaction();
      assert.equal(parent.ins[0].witness[0].length, 5777);
      const outpoint = {txid: parent.getId(), vout: 1};
      assert.deepEqual(readPaymentSuccessor(parent, outpoint, genesisHash), seed);
      const output = {genesisHash, publicKey: successor.publicKey, script: successor.script, ...outpoint};
      assert.equal(await journal.recordLocallyCreated(output, current), true);
      const next = value => makePsbt(parent, 1, [{script: script(page.change[0].root), value}]);
      let compactCalls = 0;
      const signReserved = async (key, digest, expectedPublicKey) => {
        compactCalls++;
        return (await regtestShrincsPaymentInWorker(key, digest, undefined, 0, expectedPublicKey)).signature;
      };
      const spend = async (source, owner, observation, value) => {
        const psbt = await signPaymentWindowPsbt(next(value), source, page.descriptor, network, ports, current,
          undefined, undefined, [], {reserve: (candidate, _, check) => owner.reserve(candidate, observation, check), signReserved});
        return psbt.extractTransaction().ins[0].witness[0].length;
      };
      // A later payment to this exact address has its own outpoint and value. Its
      // input uses a stateless witness even when the original compact grant is live.
      const refund = new Transaction();
      refund.version = 2;
      refund.addInput(Buffer.alloc(32, 0x49), 3);
      refund.addOutput(Buffer.from(successor.script, 'hex'), 78_900n);
      const refundPsbt = () => makePsbt(refund, 0, [{ script: script(page.receive[0].root), value: 70_000n }]);
      const reservations = [];
      const scope = { reserve: async (candidate, _, check) => {
        reservations.push(candidate.txid);
        return journal.reserve(candidate, 'confirmed', check);
      }, signReserved };
      const getOrigin = async (txid, vout) => {
        assert.equal(txid, refund.getId()); assert.equal(vout, 0);
        return { hex: parent.toHex(), vout: 1 };
      };
      const refunded = await signPaymentWindowPsbt(refundPsbt(), second, page.descriptor, network, ports, current,
        undefined, undefined, [], scope, getOrigin);
      assert.equal(refunded.extractTransaction().ins[0].witness[0].length, 5777);
      assert.deepEqual(reservations, []);
      const substituted = Transaction.fromHex(parent.toHex());
      substituted.ins[0].index += 1;
      const rejected = refundPsbt();
      await assert.rejects(signPaymentWindowPsbt(rejected, second, page.descriptor, network, ports, current,
        undefined, undefined, [], scope, async () => ({ hex: substituted.toHex(), vout: 1 })), /origin does not match/);
      assert.equal(rejected.data.inputs[0].finalScriptWitness, undefined);
      assert.deepEqual(reservations, []);
      assert.equal(await spend(account, journal, 'unknown', 220_000n), 5777);
      assert.equal(await spend(second, utxoCompactSuccessorJournal(memoryStore()), 'confirmed', 219_000n), 5777);
      const mixed = refundPsbt();
      mixed.addInput({ hash: parent.getHash(), index: 1, nonWitnessUtxo: parent.toBuffer() });
      const reopened = utxoCompactSuccessorJournal(stored);
      const mixedSpend = await signPaymentWindowPsbt(mixed, account, page.descriptor, network, ports, current,
        undefined, undefined, [], { signReserved, reserve: (candidate, _, check) => {
          reservations.push(candidate.txid);
          return reopened.reserve(candidate, 'confirmed', check);
        } }, getOrigin);
      assert.deepEqual(mixedSpend.extractTransaction().ins.map(input => input.witness[0].length), [5777, 548]);
      assert.deepEqual(reservations, [parent.getId()]);
      assert.equal(await spend(account, journal, 'confirmed', 218_000n), 5777);
      assert.equal(await spend(account, journal, 'orphaned', 217_000n), 5777);
      assert.equal(compactCalls, 1);
      assert.equal(await journal.recordLocallyCreated({...output, txid: '55'.repeat(32)}, current), false);
    } finally {
      account.destroy();
      second.destroy();
    }
  });
}
