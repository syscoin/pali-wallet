import {
  derivePaymentWindow,
  derivePaymentSuccessor,
  discoverPaymentSuccessors,
  paymentP2MRNetwork,
  signPaymentWindowPsbt,
} from '@sidhujag/sysweb3-keyring/cjs/payment-p2mr.js';
import { Slip27PaymentAccount } from '@sidhujag/sysweb3-keyring/cjs/payment-slip27.js';
import { paymentSuccessorScript } from '@sidhujag/sysweb3-keyring/cjs/payment-successor.js';
import { SyscoinTransactionsCore } from '@sidhujag/sysweb3-keyring/cjs/transactions/syscoin-core.js';
import { PsbtUtils } from '@sidhujag/sysweb3-keyring/cjs/utils/psbt.js';
import { INetworkType } from '@sidhujag/sysweb3-network';
import { Transaction } from 'bitcoinjs-lib';
import { Buffer } from 'buffer';
import * as syscoinjs from 'syscoinjs-lib';

import { chromeStorage } from '../../source/utils/storageAPI.ts';
import {
  regtestShrincsPaymentInWorker,
  verifyRegtestShrincsInWorker,
} from '../../source/wallet/regtestShrincsPayment.ts';
import { createOwnedUtxoBlockbookRead } from '../../source/wallet/utxoBlockbookReads.ts';
import { completePaymentHistoryForSweep } from '../../source/wallet/utxoCompactDiscovery.ts';
import { extensionCompactHistoryCheckpointStore } from '../../source/wallet/utxoCompactHistoryStorage.ts';

// An offline testnet wallet and chain. No production endpoint receives these inputs.
const network = {
  kind: INetworkType.Syscoin,
  chainId: 5700,
  slip44: 1,
  currency: 'tsys',
  label: 'Testnet',
  url: 'https://offline.invalid',
};
const { genesisHash, hrp } = paymentP2MRNetwork(network);
const tip = '11'.repeat(32);
const status = {
  chain: 'test',
  blocks: 100,
  bestBlockHash: tip,
  p2mr: {
    genesisHash,
    nextBlockHeight: 101,
    preparationActive: true,
    shrincsPaymentActive: true,
    paymentSignatureSuite: 'shrincs-sha256-v1',
  },
};
const guard = () => {};
const ports = {
  readPublicShrincsPaymentStatus: async () => status,
  deriveRegtestShrincsPaymentPublicKey: async (key) =>
    (await regtestShrincsPaymentInWorker(key)).publicKey,
  signRegtestShrincsPayment: async (key, digest) =>
    (await regtestShrincsPaymentInWorker(key, digest)).signature,
  verifyRegtestShrincsPayment: verifyRegtestShrincsInWorker,
};

self.runRecovery = async function (phase) {
  const account = Slip27PaymentAccount.fromMnemonic(
    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
    1,
    0
  );
  try {
    const page = await derivePaymentWindow(
      account,
      network,
      { receiveStart: 0, changeStart: 0, count: 1 },
      ports,
      guard
    );
    const tagged = new Transaction();
    tagged.version = 2;
    tagged.addInput(Buffer.alloc(32, 91), 0);
    const seed = {
      genesis: genesisHash,
      anchorTxid: '5b'.repeat(32),
      anchorVout: 0,
      changeVout: 1,
      nonce: '53'.repeat(16),
    };
    const key = await derivePaymentSuccessor(
      account,
      network,
      seed,
      ports,
      guard
    );
    const script = Buffer.from('5220' + page.receive[0].root, 'hex');
    tagged.addOutput(script, 20000n);
    tagged.addOutput(Buffer.from(key.script, 'hex'), 250000n);
    tagged.addOutput(paymentSuccessorScript(1, seed.nonce), 0n);
    const rows = Array.from({ length: 32 }, (_, i) => {
      const tx = new Transaction();
      tx.version = 2;
      tx.addInput(Buffer.alloc(32, i + 1), 0);
      tx.addOutput(script, 20000n);
      return tx;
    });
    rows.push(tagged);
    const details = new Map(rows.map((tx) => [tx.getId(), tx]));
    const fetched = [];
    const fetch = async (url) => {
      const path = new URL(url).pathname;
      const id = decodeURIComponent(path.split('/').at(-1));
      let body;
      if (path === '/api/v2/' || path === '/api/v2')
        body = {
          backend: status,
          blockbook: { bestHeight: 100, inSync: true },
        };
      else if (path.startsWith('/api/v2/block-index/'))
        body = { blockHash: id === '0' ? genesisHash : tip };
      else if (path.startsWith('/api/v2/tx/')) {
        const tx = details.get(id);
        if (!tx) throw Error('Unknown fixture transaction');
        fetched.push(id);
        body = {
          txid: id,
          hex: tx.toHex(),
          blockHeight: 98,
          blockHash: tip,
          confirmations: 3,
        };
      } else if (path.startsWith('/api/v2/utxo/'))
        body =
          id === key.address
            ? [
                {
                  txid: tagged.getId(),
                  vout: 1,
                  address: id,
                  value: '250000',
                  height: 98,
                  confirmations: 3,
                },
              ]
            : [];
      else if (
        path.startsWith('/api/v2/xpub/') ||
        path.startsWith('/api/v2/address/')
      ) {
        const txids =
          id === page.descriptor
            ? [...details.keys()]
            : id === key.address
            ? [tagged.getId()]
            : [];
        body = {
          address: id,
          page: 1,
          totalPages: 1,
          txs: txids.length,
          unconfirmedTxs: 0,
          txids,
          tokens: [],
        };
      } else throw Error('Unexpected fixture read ' + path);
      const response = Response.json(body);
      Object.defineProperty(response, 'url', { value: String(url) });
      return response;
    };
    const walletId = '51'.repeat(16);
    const checkpoint = extensionCompactHistoryCheckpointStore(
      chromeStorage,
      walletId
    );
    const read = createOwnedUtxoBlockbookRead(
      {
        kind: 'wallet',
        paymentNetwork: 'testnet',
        xpub: page.descriptor,
        address: page.receive[0].address,
        url: network.url,
        compactHistoryCheckpoint: checkpoint,
      },
      new AbortController().signal,
      guard,
      fetch
    );
    const discover = (scoped) =>
      discoverPaymentSuccessors(
        { genesisHash, hrp },
        scoped.discoverCompactOutputs,
        guard,
        (seed) => derivePaymentSuccessor(account, network, seed, ports, guard)
      );
    const config = syscoinjs.utils.syscoinNetworks.testnet;
    const main = new syscoinjs.SyscoinJSLib(null, network.url, config);
    const scopedSweep = completePaymentHistoryForSweep(read);
    const transactions = new SyscoinTransactionsCore(
      () => {
        throw Error('MAX quote opened signer');
      },
      () => ({
        main,
        getOwnedAddress: async () => page.change[0].address,
        getPaymentWindows: async () => [page],
        getPublicPaymentFeeStatus: async () => status,
        getSuccessorOutputs: () => discover(scopedSweep),
      }),
      () => ({
        accounts: {
          HDAccount: {
            0: {
              id: 0,
              address: page.receive[0].address,
              xpub: page.descriptor,
              paymentProfile: 'p2mr-hd-v1',
            },
          },
          Imported: {},
          Ledger: {},
          Trezor: {},
        },
        activeAccountId: 0,
        activeAccountType: 'HDAccount',
        activeNetwork: network,
      }),
      {},
      () => guard,
      'session',
      guard
    );
    const max = () =>
      transactions.getEstimateSysTransactionFee(
        {
          amount: '0.0025',
          receivingAddress: page.change[0].address,
          feeRate: 0.00000001,
          nativeSweep: true,
          isMax: true,
          token: null,
        },
        scopedSweep
      );
    if (phase === 'begin') {
      let maxPending = false;
      try {
        await max();
      } catch (error) {
        if (
          error.code !== 'PAYMENT_HISTORY_PENDING' &&
          error.details?.code !== 'PAYMENT_HISTORY_PENDING'
        )
          throw error;
        maxPending = true;
      }
      let balancePending = false;
      try {
        read.successorBalance();
      } catch (error) {
        if (
          error.code !== 'PAYMENT_HISTORY_PENDING' &&
          error.details?.code !== 'PAYMENT_HISTORY_PENDING'
        )
          throw error;
        balancePending = true;
      }
      return {
        pending: maxPending && balancePending && read.compactDiscoveryPending(),
        fetched: new Set(fetched).size,
        includesLast: fetched.includes(tagged.getId()),
        boot: started,
      };
    }
    await discover(read);
    const balance = read.successorBalance();
    const quoted = await max();
    const psbt = PsbtUtils.fromPali(quoted.psbt, network);
    const signed = await signPaymentWindowPsbt(
      psbt,
      account,
      page.descriptor,
      network,
      ports,
      guard
    );
    const tx = signed.extractTransaction();
    return {
      boot: started,
      balance,
      gross: quoted.grossAmount,
      feeUnits: Math.round(quoted.fee * 1e8),
      sent: tx.outs[0].value.toString(),
      inputCount: tx.ins.length,
      spent:
        Buffer.from(tx.ins[0].hash).reverse().toString('hex') ===
          tagged.getId() && tx.ins[0].index === 1,
      witness: tx.ins[0].witness[0].length,
      rescannedAll: rows
        .slice(0, 32)
        .every((row) => fetched.includes(row.getId())),
    };
  } finally {
    account.destroy();
  }
};
const started = crypto.randomUUID();
