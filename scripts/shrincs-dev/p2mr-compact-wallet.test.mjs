import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { regtestShrincsPaymentInWorker, verifyRegtestShrincsInWorker } from '../../source/wallet/regtestShrincsPayment.ts';
import { utxoCompactSuccessorJournal } from '../../source/wallet/utxoCompactSuccessor.ts';

// Run against the reviewed candidate after compiling its SDK; do not silently
// fall back to the app's currently published, stateless-only dependency.
const root = process.env.PALI_SUCCESSOR_SDK;
if (!root) throw Error('Set PALI_SUCCESSOR_SDK to the compiled SDK keyring package');
const require = createRequire(root + '/package.json');
const { Psbt, Transaction } = require('bitcoinjs-lib');
const { INetworkType } = require('@sidhujag/sysweb3-network');
const { derivePaymentWindow, derivePaymentSuccessor, paymentP2MRNetwork, signPaymentWindowPsbt } = require('./dist/cjs/payment-p2mr');
const { Slip27PaymentAccount } = require('./dist/cjs/payment-slip27');
const { paymentSuccessorScript, readPaymentSuccessor } = require('./dist/cjs/payment-successor');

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
      const signReserved = async (key, digest) => {
        compactCalls++;
        return (await regtestShrincsPaymentInWorker(key, digest, undefined, 0)).signature;
      };
      const spend = async (source, owner, observation, value) => {
        const psbt = await signPaymentWindowPsbt(next(value), source, page.descriptor, network, ports, current,
          undefined, undefined, [], {reserve: (candidate, _, check) => owner.reserve(candidate, observation, check), signReserved});
        return psbt.extractTransaction().ins[0].witness[0].length;
      };
      assert.equal(await spend(account, journal, 'unknown', 220_000n), 5777);
      assert.equal(await spend(second, utxoCompactSuccessorJournal(memoryStore()), 'confirmed', 219_000n), 5777);
      assert.equal(await spend(account, utxoCompactSuccessorJournal(stored), 'confirmed', 221_000n), 548);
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
