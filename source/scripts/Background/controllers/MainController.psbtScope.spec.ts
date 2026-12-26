jest.unmock('syscoinjs-lib');

jest.mock('..', () => ({ getController: jest.fn() }));
jest.mock('./providers/walletHttpIdentity', () => ({
  withWalletBackend: jest.fn(
    (_endpoint: string, read: () => Promise<unknown>) => read()
  ),
}));
jest.mock('./providers/patchFetchWithPaliHeaders', () => ({
  patchFetchWithPaliHeaders: jest.fn(),
}));
jest.mock('@sidhujag/sysweb3-keyring', () => ({
  KeyringManager: jest.fn(),
  CustomJsonRpcProvider: jest.fn(),
  PsbtUtils: {
    toPali: (psbt: unknown) =>
      jest
        .requireActual('@sidhujag/sysweb3-keyring/cjs/utils/psbt.js')
        .PsbtUtils.toPali(psbt),
    fromPali: jest.fn(),
  },
}));
jest.mock('@sidhujag/sysweb3-keyring/cjs/utils/psbt.js', () => ({
  ...jest.requireActual('@sidhujag/sysweb3-keyring/cjs/utils/psbt.js'),
  PsbtUtils: {
    toPali: (psbt: unknown) =>
      jest
        .requireActual('@sidhujag/sysweb3-keyring/cjs/utils/psbt.js')
        .PsbtUtils.toPali(psbt),
    fromPali: (...args: unknown[]) =>
      jest.requireMock('@sidhujag/sysweb3-keyring').PsbtUtils.fromPali(...args),
  },
}));
jest.mock('utils/navigationState', () => ({
  clearNavigationState: jest.fn().mockResolvedValue(undefined),
  clearTransactionNavigationState: jest.fn().mockResolvedValue(undefined),
}));

import { PsbtUtils } from '@sidhujag/sysweb3-keyring';
import {
  decryptPrivateRecordBytes,
  encryptPrivateRecordBytes,
  privateRecordProfileId,
} from '@sidhujag/sysweb3-keyring/cjs/private-records.js';
import { excludedOutpointIds } from '@sidhujag/sysweb3-keyring/cjs/utils/excluded-utxos.js';
import {
  findUtxoCoinByRegistration,
  getNetworkConfigFromCoin,
} from '@sidhujag/sysweb3-network';
import { webcrypto } from 'crypto';
import { utils as syscoinUtils } from 'syscoinjs-lib';

import { UTXO_PREVIOUS_SUBMISSION_UNCONFIRMED } from '../../../shared/utxoSendErrors';
import {
  bindP2MRPaymentSigner,
  bindRegtestShrincsPayment,
} from '../../../wallet/p2mrPaymentSigner';
import { executeSentryCryptoJob } from '../../../wallet/sentryCryptoExecution';
import * as compactDatabase from '../../../wallet/utxoCompactSuccessorDb';
import * as utxoReplacement from '../../../wallet/utxoReplacement';
import {
  UtxoSignedRecords,
  type UtxoDurableSubmission,
  type UtxoRecordSession,
} from '../../../wallet/utxoSignedRecords';
import {
  captureDappUtxoSubmission,
  watchApprovalSubmission,
} from '../handlers/approvalSubmission';
import { controllerErrorResponse } from '../handlers/handleMasterControllerResponses';
import store from 'state/store';
import vaultReducer from 'state/vault';
import { INetworkType, KeyringAccountType } from 'types/network';
import { clearTransactionNavigationState } from 'utils/navigationState';
import {
  captureSentryCollateralAdmission,
  reserveSentryCollateral,
} from 'utils/sentry/collateral';
import { SENTRY_NETWORKS } from 'utils/sentry/network';
import { chromeStorage } from 'utils/storageAPI';
import {
  createUtxoFeeReview,
  getVerifiedSyscoinPsbtValueSummary,
} from 'utils/syscoinPsbtValues';
import {
  createUtxoAcknowledgedInputs,
  UTXO_NETWORK_CATCHING_UP,
} from 'utils/utxoAcknowledgedInputs';
import { UTXO_SIGNING_CONTEXT_CHANGED } from 'utils/utxoSigningContext';

import MainController from './MainController';
import { withWalletBackend } from './providers/walletHttpIdentity';

// A structurally finalized public fixture, with dummy witness bytes only. No
// private key or cryptographic signature is generated, and no network is used.
const syntheticPsbt = (fee: bigint, finalized = true, replaceable = false) => {
  const psbt = new syscoinUtils.bitcoinjs.Psbt();
  const script = Buffer.from('0014' + '00'.repeat(20), 'hex');
  psbt.addInput({
    hash: Buffer.alloc(32, 1),
    index: 0,
    witnessUtxo: { script, value: BigInt(10000000) },
  });
  if (replaceable) psbt.setInputSequence(0, 0xfffffffd);
  psbt.addOutput({ script, value: BigInt(10000000) - fee });
  if (finalized)
    psbt.updateInput(0, {
      finalScriptWitness: Buffer.concat([
        Buffer.from([2, 72]),
        Buffer.alloc(72),
        Buffer.from([33]),
        Buffer.alloc(33),
      ]),
    });
  return psbt;
};

const quoteEnvelope = (psbt = syntheticPsbt(BigInt(1000), false)) => ({
  psbt: psbt.toBase64(),
  assets: '[]',
});

const signedEnvelope = () => ({
  psbt: syntheticPsbt(BigInt(1000)).toBase64(),
  assets: '[]',
});

const syntheticSummary = (psbt: ReturnType<typeof syntheticPsbt>) => ({
  feeSatoshis: (
    psbt.data.inputs.reduce(
      (sum, input) => sum + input.witnessUtxo!.value,
      BigInt(0)
    ) - psbt.txOutputs.reduce((sum, output) => sum + output.value, BigInt(0))
  ).toString(),
  inputScripts: psbt.data.inputs.map((input) => input.witnessUtxo!.script),
});

describe('PSBT approval context', () => {
  let wallet: any;
  let state: any;
  let keyring: any;
  const selectUtxoNetwork = (
    chainId: number,
    slip44: number,
    currency: string
  ) => {
    state.vault.activeNetwork = {
      ...state.vault.activeNetwork,
      chainId,
      slip44,
      currency,
    };
    state.vaultGlobal.activeSlip44 = slip44;
    state.vaultGlobal.networks.syscoin[chainId] = {
      ...state.vault.activeNetwork,
      utxoBackendChain: slip44 === 1 ? 'test' : 'main',
    };
  };
  const { parsePaymentWindow } = jest.requireActual(
    '@sidhujag/sysweb3-sentry/payment-window'
  );
  const usePaymentRecords = () => {
    let value: string | undefined;
    const storage = {
      async read() {
        return value;
      },
      async compareAndSet(
        _profile: string,
        before: string | undefined,
        next: string,
        check: () => void
      ) {
        check();
        if (value !== before) return false;
        value = next;
        return true;
      },
    };
    wallet.getRetainedUtxoRecords.mockReturnValue(
      new UtxoSignedRecords(storage, storage)
    );
  };
  const reviewedFee = (
    psbt: ReturnType<typeof syntheticPsbt>,
    feeSatoshis: string
  ) =>
    wallet.attestUtxoWalletReview(
      wallet.captureUtxoSigningContext().walletReviewScope,
      createUtxoFeeReview(psbt, feeSatoshis),
      quoteEnvelope(psbt)
    );
  const authorize = {
    assertCurrent: () => undefined,
    signal: new AbortController().signal,
  };
  const approveExternalPsbt = async (
    method: 'signSyscoinPsbt' | 'signSendAndSaveTransaction',
    psbt: ReturnType<typeof syntheticPsbt>
  ) => {
    const reviewed = { psbt: psbt.toBase64(), assets: '[]' };
    const context = wallet.captureUtxoSigningContext().context;
    const documentId = 'approved-document';
    const signal = new AbortController().signal;
    const release = watchApprovalSubmission(documentId, jest.fn(), undefined, {
      method,
      psbt: reviewed,
      context,
      assertCurrent: () => undefined,
      checkDocument: async () => undefined,
      getSignal: () => signal,
    });
    const { id, getURL } = chrome.runtime;
    Object.assign(chrome.runtime, {
      id: 'pali',
      getURL: (path: string) => `chrome-extension://pali/${path}`,
    });
    try {
      const approval = captureDappUtxoSubmission(
        {
          id: 'pali',
          documentId,
          url: 'chrome-extension://pali/external.html',
        },
        method,
        { psbt: reviewed }
      );
      if (!approval) throw new Error('Fixture approval is unavailable');
      await approval.checkDocument();
      return await wallet[method](approval.input, approval.authority);
    } finally {
      Object.assign(chrome.runtime, { id, getURL });
      release();
    }
  };
  const prepareScriptPsbt = (
    script: Uint8Array,
    location: 'recipient' | 'prevout' | 'data'
  ) => {
    const bitcoin = syscoinUtils.bitcoinjs;
    const v0 = Buffer.from('0014' + '01'.repeat(20), 'hex');
    const previous = new bitcoin.Transaction();
    previous.addInput(Buffer.alloc(32, 3), 0);
    previous.addOutput(location === 'prevout' ? script : v0, BigInt(100000));
    const psbt = new bitcoin.Psbt();
    psbt.addInput({
      hash: previous.getId(),
      index: 0,
      nonWitnessUtxo: previous.toBuffer(),
    });
    psbt.addOutput({
      script: location === 'recipient' ? script : v0,
      value: BigInt(99000),
    });
    if (location === 'data') psbt.addOutput({ script, value: BigInt(0) });
    psbt.updateInput(0, {
      finalScriptWitness: Buffer.concat([
        Buffer.from([1, 64]),
        Buffer.alloc(64),
      ]),
    });
    wallet.verifySyscoinPsbt.mockImplementation(async () => ({
      psbt,
      summary: await getVerifiedSyscoinPsbtValueSummary(psbt, jest.fn()),
    }));
    (PsbtUtils.fromPali as jest.Mock).mockReturnValue(psbt);
    return psbt;
  };
  const defaultTxid = syntheticPsbt(BigInt(1000)).extractTransaction().getId();
  const savedRecord = (
    url = 'https://rpc-a.invalid/api/v2/sendtx/'
  ): UtxoDurableSubmission => {
    const transaction = syntheticPsbt(BigInt(1000)).extractTransaction();
    return {
      owner: wallet.utxoRecordOwner(
        state.vault.activeNetwork,
        wallet.captureUtxoSigningContext().context.account
      ),
      operation: 'wallet',
      txid: transaction.getId(),
      url,
      rawTransaction: transaction.toHex(),
      outpoints: [`${'01'.repeat(32)}:0`],
      feeSatoshis: '1000',
      virtualSize: transaction.virtualSize(),
    };
  };
  const jsonFrom = (url: unknown, data: unknown, status = 200) => {
    const response = Response.json(data, { status });
    Object.defineProperty(response, 'url', { value: url });
    return response;
  };
  const dispatch = async (raw: string, port: any) => {
    const url = 'https://rpc-a.invalid/api/v2/sendtx/';
    const id = syscoinUtils.bitcoinjs.Transaction.fromHex(raw).getId();
    await port.prepare({ url, rawTransaction: raw, txid: id });
    port.assertCurrent();
    await port.fetch(url, { method: 'POST', body: raw, signal: port.signal });
    return { txid: id };
  };
  beforeEach(() => {
    jest.mocked(clearTransactionNavigationState).mockClear();
    jest.mocked(withWalletBackend).mockClear();
    Object.defineProperty(global, 'crypto', {
      value: webcrypto,
      configurable: true,
    });
    state = {
      vault: {
        isBitcoinBased: true,
        activeAccount: { id: 0, type: KeyringAccountType.HDAccount },
        accounts: {
          HDAccount: {
            0: { address: 'account-0', xpub: 'xpub-0' },
            1: { address: 'account-1', xpub: 'xpub-1' },
          },
        },
        accountTransactions: {
          HDAccount: { 0: { syscoin: { 57: [] } } },
        },
        activeNetwork: {
          kind: INetworkType.Syscoin,
          chainId: 57,
          slip44: 57,
          url: 'https://rpc-a.invalid',
          currency: 'sys',
        },
      },
      vaultGlobal: {
        activeSlip44: 57,
        networks: {
          syscoin: {
            57: {
              kind: INetworkType.Syscoin,
              chainId: 57,
              slip44: 57,
              currency: 'sys',
              url: 'https://rpc-a.invalid',
              utxoBackendChain: 'main',
            },
          },
        },
      },
    };
    jest.spyOn(store, 'getState').mockImplementation(() => state);
    keyring = {
      isUnlocked: jest.fn().mockReturnValue(true),
      syscoinTransaction: {
        getEstimateSysTransactionFee: jest
          .fn()
          .mockResolvedValue({ psbt: quoteEnvelope(), fee: 0.00001 }),
        signPSBT: jest.fn(async () => signedEnvelope()),
        decodeRawTransaction: jest.fn(),
        sendTransaction: jest.fn(dispatch),
      },
    };
    wallet = Object.create(MainController.prototype);
    wallet.walletSessionGeneration = 0;
    wallet.networkRequestGeneration = 0;
    wallet.getActiveKeyring = jest.fn(() => keyring);
    wallet.verifySyscoinPsbt = jest.fn(async () => {
      const psbt = syntheticPsbt(BigInt(1000));
      return { psbt, summary: syntheticSummary(psbt) };
    });
    wallet.sendAndSaveTransaction = jest.fn();
    wallet.getProtectedSentryOutpoints = jest.fn().mockResolvedValue([]);
    wallet.getRetainedUtxoRecords = jest.fn(() => ({
      fundingExclusions: jest.fn(async () => ({
        outpoints: [],
        pending: [],
        submitted: new Set(),
      })),
      admit: async (
        _session: unknown,
        _record: unknown,
        submit: (
          prepare: () => Promise<void>,
          release: () => void
        ) => Promise<unknown>
      ) =>
        submit(
          async () => undefined,
          () => undefined
        ),
      acknowledge: async () => undefined,
    }));
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (init?.method === 'GET') {
        const coin = findUtxoCoinByRegistration(state.vault.activeNetwork)!;
        if (String(url).endsWith('/api/v2/'))
          return jsonFrom(url, {
            blockbook: {
              coin: coin.coinLabel,
              network: coin.chainId === 31337 ? 'regtest' : coin.coinShortcut,
              decimals: coin.decimals,
            },
            backend: {
              chain:
                state.vaultGlobal.networks.syscoin[
                  state.vault.activeNetwork.chainId
                ].utxoBackendChain,
            },
          });
        if (String(url).endsWith('/api/v2/block-index/0'))
          return jsonFrom(url, { blockHash: coin.hashGenesisBlock });
        if (String(url).includes('/api/v2/utxo/'))
          return jsonFrom(url, [{ txid: '01'.repeat(32), vout: 0 }]);
      }
      if (init?.method !== 'POST')
        throw new Error('Unexpected fixture network call');
      const raw = syscoinUtils.bitcoinjs.Transaction.fromHex(
        init.body as string
      );
      return jsonFrom(url, { result: raw.getId() });
    });
    (PsbtUtils.fromPali as jest.Mock)
      .mockReset()
      .mockImplementation(() => syntheticPsbt(BigInt(1000)));
  });
  afterEach(() => jest.restoreAllMocks());

  it('keeps ordinary Bitcoin signing available and confines a Syscoin payment account to its registered chain', () => {
    selectUtxoNetwork(0, 0, 'btc');
    expect(wallet.captureUtxoSigningContext().context.chainId).toBe(0);
    const account = state.vault.accounts.HDAccount[0];
    account.address = syscoinUtils.bitcoinjs.address.toBech32(
      Buffer.alloc(32, 7),
      2,
      'sys'
    );
    account.paymentProfile = 'p2mr-hd-v1';
    account.slip44 = 57;
    expect(() => wallet.captureUtxoSigningContext()).toThrow();
    selectUtxoNetwork(57, 57, 'sys');
    const approved = wallet.captureUtxoSigningContext();
    expect(approved.context.chainId).toBe(57);
    state.vaultGlobal.networks.syscoin[57].utxoBackendChain = 'test';
    expect(() => approved.assertCurrent()).toThrow();
    expect(() => wallet.captureUtxoSigningContext()).toThrow();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('retains the replacement binding under its wallet scope after the quote document closes', async () => {
    const document = new AbortController();
    const authority = {
      signal: document.signal,
      assertCurrent: () => document.signal.throwIfAborted(),
    };
    wallet.readUtxoReplacementCandidate = jest.fn(async () => ({
      txid: 'ab'.repeat(32),
    }));
    keyring.getPrivateRecordProfileId = jest.fn(
      async () => '0x' + 'ab'.repeat(32)
    );
    jest
      .spyOn(utxoReplacement, 'availableUtxoReplacementKinds')
      .mockReturnValue(['cancel']);
    jest
      .spyOn(utxoReplacement, 'readUtxoReplacementFee')
      .mockResolvedValue(undefined);
    let assertBindingScope!: () => void;
    jest
      .spyOn(utxoReplacement, 'prepareUtxoReplacement')
      .mockImplementation(async (request) => {
        assertBindingScope = request.assertCurrent;
        const recipient = { address: 'wallet-change', amountSatoshis: '5000' };
        return {
          kind: request.kind,
          psbt: quoteEnvelope(),
          bindSigned: jest.fn(),
          bindSignedVerified: jest.fn(),
          paymentSuccessor: undefined,
          review: {
            outpoints: [],
            outputs: [recipient],
            recipient,
            feeSatoshis: '1000',
            minimumFeeSatoshis: '900',
            previousFeeSatoshis: '800',
          },
        };
      });
    const review = await wallet.prepareUtxoReplacement(
      'ab'.repeat(32),
      'cancel',
      undefined,
      authority
    );
    try {
      document.abort();
      expect(assertBindingScope).not.toThrow();
      wallet.networkRequestGeneration++;
      expect(assertBindingScope).toThrow(UTXO_SIGNING_CONTEXT_CHANGED);
    } finally {
      wallet.discardUtxoReplacement(review.id);
    }
  });

  const decoderController = () => {
    // Initialize the actual decoder arrow field without starting unrelated
    // keyring/service startup. Its owned read and publication remain real.
    const initialize = jest
      .spyOn(MainController.prototype as any, 'initializeKeyring')
      .mockImplementation(() => undefined);
    const startup = jest
      .spyOn(globalThis, 'setTimeout')
      .mockReturnValue(0 as unknown as ReturnType<typeof setTimeout>);
    try {
      return Object.assign(new MainController(), wallet);
    } finally {
      initialize.mockRestore();
      startup.mockRestore();
    }
  };

  it.each([false, true])(
    'binds decoded burn publication to the verified PSBT version (mismatch=%s)',
    async (mismatch) => {
      const psbt = syntheticPsbt(BigInt(1000));
      psbt.setVersion(141);
      const destination = `0x${'22'.repeat(20)}`;
      wallet.verifySyscoinPsbt.mockResolvedValue({
        psbt,
        summary: {
          ...syntheticSummary(psbt),
          outputValuesSatoshis: psbt.txOutputs.map(({ value }) =>
            value.toString()
          ),
          assetAllocations: [],
          inputAssets: [],
          burnDestination: destination,
        },
      });
      keyring.syscoinTransaction.decodeRawTransaction.mockReturnValue({
        version: 2,
        vout: psbt.txOutputs.map(() => ({})),
        syscoin: {
          burn: {
            ethaddress: (mismatch ? '11' : '22').repeat(20),
            allocation: ['legacy-decoy'],
          },
        },
      });
      const decoder = decoderController();
      if (mismatch)
        await expect(
          decoder.decodeRawTransaction(signedEnvelope())
        ).rejects.toThrow('Unable to verify Syscoin bridge burn destination');
      else {
        const decoded = await decoder.decodeRawTransaction(signedEnvelope());
        expect(decoded.syscoin.burn).toEqual({ ethaddress: destination });
        expect(decoded.syscoin.allocations).toBeNull();
      }
      expect(wallet.getRetainedUtxoRecords).not.toHaveBeenCalled();
      expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }
  );

  it.each([138, 2])(
    'preserves non-NEVM-burn decoder shape for verified version %s',
    async (version) => {
      const psbt = syntheticPsbt(BigInt(1000));
      psbt.setVersion(version);
      wallet.verifySyscoinPsbt.mockResolvedValue({
        psbt,
        summary: {
          ...syntheticSummary(psbt),
          outputValuesSatoshis: psbt.txOutputs.map(({ value }) =>
            value.toString()
          ),
          assetAllocations: [],
          inputAssets: [],
        },
      });
      const burn = { ethaddress: '', allocation: ['legacy-non-NEVM'] };
      keyring.syscoinTransaction.decodeRawTransaction.mockReturnValue({
        version: 141,
        vin: [{ assetInfo: { symbol: 'unverified' } }],
        vout: psbt.txOutputs.map(() => ({ assetInfo: { value: '99' } })),
        ...(version === 138 ? { syscoin: { burn } } : {}),
      });
      const decoded = await decoderController().decodeRawTransaction(
        signedEnvelope()
      );
      expect(decoded.vin[0]).not.toHaveProperty('assetInfo');
      expect(decoded.vout[0]).not.toHaveProperty('assetInfo');
      if (version === 138) expect(decoded.syscoin.burn).toBe(burn);
      else expect(decoded.syscoin).toBeUndefined();
    }
  );

  it('verifies an ordinary PSBT without opening the unused address-allocation journal', async () => {
    const psbt = syntheticPsbt(BigInt(1000));
    const outputValuesSatoshis = psbt.txOutputs.map(({ value }) =>
      value.toString()
    );
    wallet.verifySyscoinPsbt.mockResolvedValue({
      psbt,
      summary: {
        ...syntheticSummary(psbt),
        outputValuesSatoshis,
        assetAllocations: [],
        inputAssets: [],
      },
    });
    await expect(
      wallet
        .captureUtxoSigningContext()
        .withRead((read: any) =>
          wallet.verifySyscoinPsbt(signedEnvelope(), read)
        )
    ).resolves.toMatchObject({
      summary: { feeSatoshis: '1000', outputValuesSatoshis },
    });
    expect(wallet.verifySyscoinPsbt).toHaveBeenCalledTimes(1);
    expect(wallet.getRetainedUtxoRecords).not.toHaveBeenCalled();
    expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('admits a cold-restored Syscoin selection only against its matching registered endpoint and backend', () => {
    const active = state.vault.activeNetwork;
    const registered = state.vaultGlobal.networks.syscoin[57];
    expect(active.utxoBackendChain).toBeUndefined();
    expect(() => wallet.captureUtxoSigningContext()).not.toThrow();
    active.utxoBackendChain = 'test';
    expect(() => wallet.captureUtxoSigningContext()).toThrow(/unavailable/);
    active.utxoBackendChain = 'main';
    registered.url = 'https://other.invalid';
    expect(() => wallet.captureUtxoSigningContext()).toThrow(/unavailable/);
    expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
  });

  it('keeps actual address allocation unavailable on an unverified network before selecting or signing', async () => {
    delete state.vaultGlobal.networks.syscoin[57].utxoBackendChain;
    const select = jest.fn();
    expect(() => wallet.captureUtxoSigningContext()).toThrow(/unavailable/);
    expect(select).not.toHaveBeenCalled();
    expect(wallet.getRetainedUtxoRecords).not.toHaveBeenCalled();
    expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('refuses lazy allocation after its captured wallet session retires', async () => {
    const select = jest.fn();
    await expect(
      wallet.captureUtxoSigningContext().withRead(async (read: any) => {
        wallet.walletSessionGeneration++;
        return read.allocateUtxoAddress(select);
      })
    ).rejects.toThrow(UTXO_SIGNING_CONTEXT_CHANGED);
    expect(select).not.toHaveBeenCalled();
    expect(wallet.getRetainedUtxoRecords).not.toHaveBeenCalled();
    expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
  });

  it('does not let an allocation callback outlive its owned read', async () => {
    const select = jest.fn();
    let allocate!: (choose: unknown) => Promise<unknown>;
    await wallet.captureUtxoSigningContext().withRead(async (read: any) => {
      allocate = read.allocateUtxoAddress;
    });
    expect(() => allocate(select)).toThrow();
    expect(select).not.toHaveBeenCalled();
    expect(wallet.getRetainedUtxoRecords).not.toHaveBeenCalled();
    expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
  });

  it.each(['quote', 'submit'])(
    'refuses a Bitcoin Gold ordinary software %s before funding or signing',
    async (operation) => {
      selectUtxoNetwork(156, 156, 'btg');
      await expect(
        operation === 'quote'
          ? wallet.getEstimateSysTransactionFee({ amount: '1' })
          : wallet.signSendAndSaveTransaction({
              psbt: quoteEnvelope(syntheticPsbt(BigInt(1000))),
              ordinaryWalletSend: true,
              isLedger: true, // The caller cannot change the signer route.
              utxoFeeReview: createUtxoFeeReview(
                syntheticPsbt(BigInt(1000)),
                '1000'
              ),
            })
      ).rejects.toThrow(/unavailable/);
      expect(
        keyring.syscoinTransaction.getEstimateSysTransactionFee
      ).not.toHaveBeenCalled();
      expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
      expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }
  );

  it.each(['signSyscoinPsbt', 'signSendAndSaveTransaction'] as const)(
    'refuses a Bitcoin Gold software PSBT before owned reads through %s',
    async (method) => {
      selectUtxoNetwork(156, 156, 'btg');
      await expect(
        approveExternalPsbt(method, syntheticPsbt(BigInt(1000)))
      ).rejects.toThrow(/unavailable/);
      expect(wallet.verifySyscoinPsbt).not.toHaveBeenCalled();
      expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
      expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['recipient', 'quote'],
    ['recipient', 'submit'],
    ['prevout', 'quote'],
    ['prevout', 'submit'],
    ['recipient', 'signSyscoinPsbt'],
    ['prevout', 'signSyscoinPsbt'],
    ['recipient', 'signSendAndSaveTransaction'],
    ['prevout', 'signSendAndSaveTransaction'],
  ] as const)(
    'refuses a witness-v1 %s on disabled Litecoin during %s',
    async (location, operation) => {
      selectUtxoNetwork(2, 2, 'ltc');
      const v1 = Buffer.from('5120' + '02'.repeat(32), 'hex');
      const psbt = prepareScriptPsbt(v1, location);
      let result: Promise<unknown>;
      if (operation === 'quote') {
        result = wallet.getEstimateSysTransactionFee({ amount: '0.00099' });
      } else if (operation === 'submit') {
        result = wallet.signSendAndSaveTransaction({
          psbt: quoteEnvelope(psbt),
          ordinaryWalletSend: true,
          utxoFeeReview: createUtxoFeeReview(psbt, '1000'),
        });
      } else {
        result = approveExternalPsbt(operation, psbt);
      }
      await expect(result).rejects.toThrow(/unavailable/);
      expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
      expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }
  );

  it.each([
    [0, 21, 'recipient', 'signSyscoinPsbt'],
    [0, 33, 'prevout', 'signSendAndSaveTransaction'],
    [1, 31, 'recipient', 'signSendAndSaveTransaction'],
    [1, 33, 'prevout', 'signSyscoinPsbt'],
  ] as const)(
    'refuses an invalid built-in v%i %i-byte witness program in a %s via %s',
    async (version, length, location, method) => {
      selectUtxoNetwork(57, 57, 'sys');
      const script = Buffer.concat([
        Buffer.from([version === 0 ? 0 : 0x51, length]),
        Buffer.alloc(length, 2),
      ]);
      await expect(
        approveExternalPsbt(method, prepareScriptPsbt(script, location))
      ).rejects.toMatchObject({ code: 'UTXO_SOFTWARE_SPEND_UNSUPPORTED' });
      expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
      expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['Legacy', '76a914' + '01'.repeat(20) + '88ac', 'recipient'],
    ['OP_RETURN', '6a01ff', 'data'],
    ['P2WPKH', '0014' + '01'.repeat(20), 'recipient'],
    ['P2WSH', '0020' + '01'.repeat(32), 'recipient'],
    [
      'Taproot',
      '512079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
      'recipient',
    ],
  ] as const)(
    'keeps the standard %s output in the built-in software signing lane',
    async (_name, hex, location) => {
      selectUtxoNetwork(57, 57, 'sys');
      await expect(
        approveExternalPsbt(
          'signSyscoinPsbt',
          prepareScriptPsbt(Buffer.from(hex, 'hex'), location)
        )
      ).resolves.toEqual(signedEnvelope());
      expect(keyring.syscoinTransaction.signPSBT).toHaveBeenCalledTimes(1);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }
  );

  it('binds a typed full-balance spend to the recipient and gross before approval', async () => {
    const approval = jest.spyOn(wallet, 'attestUtxoWalletReview');
    const receivingAddress = syscoinUtils.bitcoinjs.address.toBech32(
      Buffer.alloc(20),
      0,
      'sys'
    );
    // Verified input 10,000,000, recipient 9,999,000 and correctly reported fee 1,000.
    const request = { amount: '0.099995', isMax: true, receivingAddress };
    const changed = {
      code: 'UTXO_QUOTE_FEE_CHANGED',
      transactionNotBroadcast: true,
    };
    await expect(
      wallet.getEstimateSysTransactionFee(request)
    ).rejects.toMatchObject(changed);
    const full = { ...request, amount: '0.1' };
    await expect(
      wallet.getEstimateSysTransactionFee({
        ...full,
        receivingAddress: syscoinUtils.bitcoinjs.address.toBech32(
          Buffer.alloc(20, 1),
          0,
          'sys'
        ),
      })
    ).rejects.toMatchObject(changed);
    expect(approval).not.toHaveBeenCalled();
    await expect(
      wallet.getEstimateSysTransactionFee(full)
    ).resolves.toHaveProperty('utxoFeeReview');
  });

  it('preserves ordinary Syscoin quote and send for the selected hardware signer', async () => {
    selectUtxoNetwork(57, 57, 'sys');
    state.vault.activeAccount.type = KeyringAccountType.Ledger;
    state.vault.accounts.Ledger = { 0: { address: 'ledger', xpub: 'ledger' } };
    const quote = await wallet.getEstimateSysTransactionFee({ amount: '1' });
    wallet.verifySyscoinPsbt.mockClear();
    const fetch = jest.mocked(globalThis.fetch);
    fetch.mockClear();
    await expect(
      wallet.signSendAndSaveTransaction({
        psbt: quote.psbt,
        ordinaryWalletSend: true,
        utxoFeeReview: quote.utxoFeeReview,
      })
    ).resolves.toEqual({ txid: defaultTxid });
    expect(wallet.verifySyscoinPsbt).toHaveBeenCalledTimes(1);
    const fundingRead = fetch.mock.calls.findIndex(
      ([input, init]) =>
        init?.method === 'GET' && String(input).endsWith('/api/v2/utxo/ledger')
    );
    expect(fundingRead).toBeGreaterThanOrEqual(0);
    const fundingOrder = fetch.mock.invocationCallOrder[fundingRead]!;
    expect(wallet.verifySyscoinPsbt.mock.invocationCallOrder[0]).toBeLessThan(
      fundingOrder
    );
    expect(fundingOrder).toBeLessThan(
      keyring.syscoinTransaction.signPSBT.mock.invocationCallOrder[0]
    );
    expect(keyring.syscoinTransaction.signPSBT).toHaveBeenCalledTimes(1);
    expect(keyring.syscoinTransaction.sendTransaction).toHaveBeenCalledTimes(1);
    expect(wallet.sendAndSaveTransaction).toHaveBeenCalledWith(
      { txid: defaultTxid },
      expect.any(Object),
      expect.objectContaining({ clearNavigation: false })
    );
    await expect(
      approveExternalPsbt('signSyscoinPsbt', syntheticPsbt(BigInt(1000)))
    ).resolves.toEqual(signedEnvelope());
    expect(keyring.syscoinTransaction.signPSBT).toHaveBeenCalledTimes(2);
  });

  it('signs and posts once when the fresh funding read recovers', async () => {
    const quote = await wallet.getEstimateSysTransactionFee({ amount: '1' });
    const fetch = jest.mocked(globalThis.fetch);
    const backend = fetch.getMockImplementation()!;
    const fundingReads: unknown[] = [];
    fetch.mockImplementation((url, init) => {
      if (String(url).includes('/api/v2/utxo/')) {
        fundingReads.push(url);
        if (fundingReads.length === 1)
          return Promise.reject(new TypeError('Failed to fetch'));
      }
      return backend(url, init);
    });
    await expect(
      wallet.signSendAndSaveTransaction({
        psbt: quote.psbt,
        ordinaryWalletSend: true,
        utxoFeeReview: quote.utxoFeeReview,
      })
    ).resolves.toEqual({ txid: defaultTxid });
    expect(wallet.verifySyscoinPsbt).toHaveBeenCalledTimes(1);
    expect(fundingReads).toHaveLength(2);
    expect(fundingReads[0]).toBe(fundingReads[1]);
    expect(keyring.syscoinTransaction.signPSBT).toHaveBeenCalledTimes(1);
    expect(keyring.syscoinTransaction.sendTransaction).toHaveBeenCalledTimes(1);
  });

  it.each(['value', 'script', 'assets', 'account', 'network'] as const)(
    'rejects a wallet fee review when its %s changes before Confirm',
    async (change) => {
      const quote = await wallet.getEstimateSysTransactionFee({ amount: '1' });
      const envelope = { ...quote.psbt };
      if (change === 'value' || change === 'script') {
        const psbt = syscoinUtils.bitcoinjs.Psbt.fromBase64(envelope.psbt);
        const witness = psbt.data.inputs[0]!.witnessUtxo!;
        if (change === 'value') witness.value += BigInt(1);
        else witness.script = Buffer.from('0014' + '01'.repeat(20), 'hex');
        envelope.psbt = psbt.toBase64();
        expect(
          createUtxoFeeReview(psbt, quote.utxoFeeReview.feeSatoshis)
            .unsignedHash
        ).toBe(quote.utxoFeeReview.unsignedHash);
      } else if (change === 'assets') envelope.assets = '[ ]';
      else if (change === 'account') wallet.walletSessionGeneration++;
      else wallet.networkRequestGeneration++;
      await expect(
        wallet.signSendAndSaveTransaction({
          psbt: envelope,
          ordinaryWalletSend: true,
          utxoFeeReview: quote.utxoFeeReview,
        })
      ).rejects.toMatchObject({
        code: UTXO_SIGNING_CONTEXT_CHANGED,
        transactionNotBroadcast: true,
      });
      expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
      expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
    }
  );

  it('verifies the parent again when the reviewed envelope lacks witness data', async () => {
    const psbt = syntheticPsbt(BigInt(1000), false);
    const summary = syntheticSummary(psbt);
    delete psbt.data.inputs[0]!.witnessUtxo;
    (PsbtUtils.fromPali as jest.Mock).mockReturnValue(psbt);
    keyring.syscoinTransaction.getEstimateSysTransactionFee.mockResolvedValue({
      fee: 0.00001,
      psbt: quoteEnvelope(psbt),
    });
    wallet.verifySyscoinPsbt
      .mockResolvedValueOnce({ psbt, summary })
      .mockRejectedValueOnce(new Error('Previous transaction unavailable'));
    const quote = await wallet.getEstimateSysTransactionFee({ amount: '1' });
    await expect(
      wallet.signSendAndSaveTransaction({
        ordinaryWalletSend: true,
        psbt: quote.psbt,
        utxoFeeReview: quote.utxoFeeReview,
      })
    ).rejects.toThrow('Previous transaction unavailable');
    expect(wallet.verifySyscoinPsbt).toHaveBeenCalledTimes(2);
    expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
  });

  it.each(['missing', 'unavailable'])(
    'retires a reviewed wallet send if its funding is %s before signing',
    async (condition) => {
      const quote = await wallet.getEstimateSysTransactionFee({ amount: '1' });
      wallet.getRetainedUtxoRecords.mockClear();
      const fetch = jest.mocked(globalThis.fetch);
      const backend = fetch.getMockImplementation()!;
      fetch.mockImplementation((url, init) => {
        if (!String(url).includes('/api/v2/utxo/')) return backend(url, init);
        if (condition === 'missing') return Promise.resolve(jsonFrom(url, []));
        const response = new Response('Unavailable', {
          status: 503,
          headers: { 'Retry-After': '30' },
        });
        Object.defineProperty(response, 'url', { value: String(url) });
        return Promise.resolve(response);
      });

      await expect(
        wallet.signSendAndSaveTransaction({
          psbt: quote.psbt,
          ordinaryWalletSend: true,
          utxoFeeReview: quote.utxoFeeReview,
        })
      ).rejects.toMatchObject({
        code:
          condition === 'missing'
            ? 'UTXO_REVIEW_FUNDING_CHANGED'
            : 'UTXO_FUNDING_UNAVAILABLE',
        transactionNotBroadcast: true,
      });
      expect(
        fetch.mock.calls.filter(([url]) =>
          String(url).includes('/api/v2/utxo/')
        )
      ).toHaveLength(1);
      expect(wallet.getRetainedUtxoRecords).not.toHaveBeenCalled();
      expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
      expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
      expect(clearTransactionNavigationState).not.toHaveBeenCalled();
    }
  );

  it('checks a reorg on the original route using the registered pin', async () => {
    state.vault.accounts.HDAccount[0].xpub = 'retired-route-sentry-owner';
    const origin = 'https://rpc-a.invalid';
    const original = `${origin}/private-tenant`;
    state.vault.activeNetwork.url = original;
    state.vaultGlobal.networks.syscoin[57].url = original;
    const api = `${original}/api/v2/`;
    const record = savedRecord(`${api}sendtx/`);
    const secret = new Uint8Array(32).fill(17);
    const assertCurrent = () => undefined;
    const session: UtxoRecordSession = {
      assertCurrent,
      keyring: {
        getPrivateRecordProfileId: () =>
          privateRecordProfileId(secret, assertCurrent),
        encryptPrivateRecord: (params) =>
          encryptPrivateRecordBytes(secret, params, assertCurrent),
        decryptPrivateRecord: (params) =>
          decryptPrivateRecordBytes(secret, params, assertCurrent),
      },
    };
    Object.assign(keyring, session.keyring);
    let disk: string | undefined;
    const storage = {
      async read() {
        return disk;
      },
      async compareAndSet(
        _profile: string,
        expected: string | undefined,
        next: string,
        check: () => void
      ) {
        check();
        if (disk !== expected) return false;
        disk = next;
        return true;
      },
    };
    const journal = new UtxoSignedRecords(storage, storage);
    wallet.getRetainedUtxoRecords.mockReturnValue(journal);
    await journal.admit(session, record, async (prepare, release) => {
      await prepare();
      release();
    });
    await expect(
      journal.observeRetained(session, record.owner, record.txid, async () => ({
        txid: record.txid,
        hex: record.rawTransaction,
        confirmations: 1,
        blockHash: 'b'.repeat(64),
      }))
    ).resolves.toBe('confirmed');

    const replacement = 'https://rpc-b.invalid/wallet';
    state.vault.activeNetwork = {
      ...state.vault.activeNetwork,
      url: replacement,
    };
    state.vaultGlobal.networks.syscoin[57] = {
      ...state.vaultGlobal.networks.syscoin[57],
      url: replacement,
    };
    expect(state.vault.activeNetwork.utxoBackendChain).toBeUndefined();
    const scope = wallet.getSentryCollateralScope();
    const before = await captureSentryCollateralAdmission(scope);
    const fetch = jest.mocked(globalThis.fetch);
    const wire = fetch.getMockImplementation()!;
    fetch.mockImplementation(async (input, init) => {
      if (init?.method === 'POST') {
        await expect(captureSentryCollateralAdmission(scope)).rejects.toThrow(
          'authorization is in progress'
        );
      } else {
        await expect(captureSentryCollateralAdmission(scope)).resolves.toEqual(
          before
        );
      }
      if (input === `${api}tx/${record.txid}`)
        return jsonFrom(input, null, 404);
      return wire(input, init);
    });
    await expect(wallet.checkRetainedUtxoTransfer(record.txid)).resolves.toBe(
      'unknown'
    );
    await expect(journal.list(session, record.owner)).resolves.toEqual([
      { accepted: false, txid: record.txid },
    ]);
    expect(fetch.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      [api, 'GET'],
      [`${api}block-index/0`, 'GET'],
      [`${api}tx/${record.txid}`, 'GET'],
    ]);
    expect(state.vault.activeNetwork.url).toBe(replacement);
    expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
    expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
  });

  function makePaymentTestKeyring(storage = new Map<string, unknown>()) {
    const { SoftwareKeyring, createKeyringHost } = jest.requireActual(
      '@sidhujag/sysweb3-keyring/cjs/software.js'
    );
    return new SoftwareKeyring(
      createKeyringHost({
        get: async (key: string) => storage.get(key),
        set: async (key: string, value: unknown) => {
          storage.set(key, value);
        },
        deleteItem: async (key: string) => {
          storage.delete(key);
        },
        createManyIfAbsent: async (items: Record<string, unknown>) => {
          if (Object.keys(items).some((key) => storage.has(key))) return false;
          for (const [key, value] of Object.entries(items))
            storage.set(key, value);
          return true;
        },
      }),
      {
        captureEvmSubmission: null,
        signP2MRPayment: bindP2MRPaymentSigner(executeSentryCryptoJob),
        readPublicShrincsPaymentStatus: (
          network: typeof state.vault.activeNetwork,
          check: () => void
        ) => wallet.readWalletPublicShrincsPaymentStatus(network, check),
        ...bindRegtestShrincsPayment(
          executeSentryCryptoJob,
          async (network, guard) => {
            guard();
            if (!(await wallet.getP2MRPaymentActive()))
              throw new Error('Regtest SHRINCS payments are inactive');
            guard();
          }
        ),
      }
    );
  }

  it.each([
    {
      chainId: 5700,
      slip44: 1,
      currency: 'tsys',
      label: 'Syscoin Testnet',
      backend: 'test',
    },
    {
      chainId: 57,
      slip44: 57,
      currency: 'sys',
      label: 'Syscoin Mainnet',
      backend: 'main',
    },
  ])('rejects a mismatched $label WIF prevout', async (registration) => {
    const actualPsbtUtils = jest.requireActual(
      '@sidhujag/sysweb3-keyring/cjs/utils/psbt.js'
    ).PsbtUtils;
    const ring = makePaymentTestKeyring();
    const bitcoin = syscoinUtils.bitcoinjs;
    const coin = findUtxoCoinByRegistration(registration)!;
    const { networks } = getNetworkConfigFromCoin(coin);
    const network =
      registration.slip44 === 1 ? networks.testnet : networks.mainnet;
    const key = bitcoin.ECPair.fromPrivateKey(Buffer.alloc(32, 18), {
      network,
    });
    const payer = bitcoin.payments.p2pkh({ pubkey: key.publicKey, network });
    const recipient = bitcoin.payments.p2pkh({
      hash: Buffer.alloc(20, 19),
      network,
    }).address;
    const previous = new bitcoin.Transaction();
    previous.addInput(Buffer.alloc(32, 20), 0);
    previous.addOutput(payer.output, BigInt(100000));
    const endpoint = 'https://offline.invalid';
    const txid = previous.getId();
    state.vault.activeNetwork = {
      kind: INetworkType.Syscoin,
      chainId: registration.chainId,
      slip44: registration.slip44,
      currency: registration.currency,
      label: registration.label,
      url: endpoint,
    };
    state.vaultGlobal.activeSlip44 = registration.slip44;
    state.vaultGlobal.networks.syscoin[registration.chainId] = {
      ...state.vault.activeNetwork,
      utxoBackendChain: registration.backend,
    };
    state.vault.accounts = {
      HDAccount: {},
      Imported: {},
      Ledger: {},
      Trezor: {},
      SmartAccount: {},
    };
    ring.setVaultStateGetter(() => state.vault);
    try {
      const initial = await ring.initializeWalletSecurely(
        'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
        'synthetic test password'
      );
      state.vault.accounts.HDAccount[0] = initial;
      const imported = await ring.importAccount(key.toWIF(), undefined, {
        utxoAddressType: 'p2pkh',
      });
      state.vault.accounts.Imported[imported.id] = imported;
      state.vault.activeAccount = {
        id: imported.id,
        type: KeyringAccountType.Imported,
      };
      wallet.getActiveKeyring.mockReturnValue(ring);
      wallet.verifySyscoinPsbt = async (data: any) => {
        const psbt = actualPsbtUtils.fromPali(data, state.vault.activeNetwork);
        const summary = await getVerifiedSyscoinPsbtValueSummary(
          psbt,
          async () => ({ hex: previous.toHex() })
        );
        return { psbt, summary };
      };
      (PsbtUtils.fromPali as jest.Mock).mockImplementation(
        actualPsbtUtils.fromPali
      );
      jest
        .spyOn(PsbtUtils, 'toPali')
        .mockImplementation(actualPsbtUtils.toPali);
      let advertised = 70000;
      const reply = (url: string, body: unknown) => {
        const response = Response.json(body);
        Object.defineProperty(response, 'url', { value: url });
        return response;
      };
      const fetch = jest
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (url, init) => {
          if (init?.method === 'POST')
            throw new Error('A POST is forbidden in this test');
          if (url === `${endpoint}/api/v2/utxo/${payer.address}`)
            return reply(url, [
              { txid, vout: 0, value: String(advertised), confirmations: 10 },
            ]);
          if (url === `${endpoint}/api/v2/tx/${txid}`)
            return reply(url, { hex: previous.toHex() });
          throw new Error('Unexpected fixture URL');
        });
      const request = {
        amount: '0.0004',
        receivingAddress: recipient,
        feeRate: 0.00000002,
      };
      const sign = jest.spyOn(ring.syscoinTransaction, 'signPSBT');
      await expect(
        wallet.getEstimateSysTransactionFee(request)
      ).rejects.toMatchObject({
        message: 'Mismatched owned legacy previous transaction value',
      });
      expect(sign).not.toHaveBeenCalled();
      advertised = 100000;
      const honest = await wallet.getEstimateSysTransactionFee(request);
      // Coinselect 1.2.2 reserves 148 bytes for a compressed P2PKH input.
      const estimatedVbytes = 11 + 148 + 2 * 34;
      expect(honest.utxoFeeReview.feeSatoshis).toBe(
        String(estimatedVbytes * 2)
      );
      await expect(
        wallet.signSyscoinPsbt({
          psbt: honest.psbt,
          utxoFeeReview: honest.utxoFeeReview,
        })
      ).resolves.toBeDefined();
      expect(sign).toHaveBeenCalledTimes(1);
      expect(
        fetch.mock.calls.every(([, init]) => init?.method !== 'POST')
      ).toBe(true);
    } finally {
      await ring.destroy();
    }
  });

  it.each(['abandon '.repeat(11) + 'about', 'abandon '.repeat(23) + 'art'])(
    'restores successive payment addresses from a fresh phrase-only wallet',
    async (phrase) => {
      async function derive(network: typeof state.vault.activeNetwork) {
        const ring = makePaymentTestKeyring();
        const vault = {
          ...state.vault,
          activeNetwork: network,
          accounts: {
            HDAccount: {},
            Imported: {},
            Ledger: {},
            Trezor: {},
            SmartAccount: {},
          },
        };
        ring.setVaultStateGetter(() => vault);
        try {
          await ring.initializeWalletSecurely(phrase, 'synthetic password');
          const first = await ring.generateP2MRPaymentBackup();
          const imported = await ring.importAccount(first.backup);
          Object.assign(vault.accounts.Imported, { 7: imported });
          const next = await ring.generateP2MRPaymentBackup();
          expect([
            first.paymentDerivationIndex,
            next.paymentDerivationIndex,
          ]).toEqual([0, 1]);
          const second = await ring.previewP2MRPaymentBackup(next.backup);
          expect(imported.address).not.toBe(second.address);
          return [imported.paymentCommitment, second.paymentCommitment];
        } finally {
          await ring.destroy();
        }
      }
      const main = state.vault.activeNetwork;
      const original = await derive(main);
      expect(original.every((value) => /^[a-f0-9]{64}$/.test(value))).toBe(
        true
      );
      expect(await derive(main)).toEqual(original);
      const testnet = {
        ...main,
        chainId: 5700,
        slip44: 1,
        currency: 'tsys',
        isTestnet: true,
      };
      expect(await derive(testnet)).not.toEqual(original);
    },
    90000
  );

  it('quotes and signs a prepared legacy P2MR payment with verified parents and change', async () => {
    usePaymentRecords();
    const tip = '2'.repeat(64);
    const inactive = 'requires active PQ preparation';
    const actualPsbtUtils = jest.requireActual(
      '@sidhujag/sysweb3-keyring/cjs/utils/psbt.js'
    ).PsbtUtils;
    const ring = makePaymentTestKeyring();
    const bitcoin = syscoinUtils.bitcoinjs;
    const network = state.vault.activeNetwork;
    const coin = findUtxoCoinByRegistration(network)!;
    const bitcoinNetwork = getNetworkConfigFromCoin(coin).networks.mainnet;
    state.vault.accounts = {
      HDAccount: {},
      Imported: {},
      Ledger: {},
      Trezor: {},
      SmartAccount: {},
    };
    ring.setVaultStateGetter(() => state.vault);
    wallet.getActiveKeyring.mockReturnValue(ring);
    wallet.verifySyscoinPsbt = MainController.prototype['verifySyscoinPsbt'];
    jest
      .mocked(PsbtUtils.fromPali)
      .mockImplementation(actualPsbtUtils.fromPali);
    jest.spyOn(PsbtUtils, 'toPali').mockImplementation(actualPsbtUtils.toPali);
    try {
      state.vault.accounts.HDAccount[0] = await ring.initializeWalletSecurely(
        'abandon '.repeat(23) + 'art',
        'synthetic test password'
      );
      const fetch = jest.mocked(globalThis.fetch);
      const fallback = fetch.getMockImplementation()!;
      let preparationActive = false;
      fetch.mockImplementation(async (url, init) => {
        if (String(url).endsWith('/api/v2/'))
          return jsonFrom(url, {
            blockbook: {
              coin: coin.coinLabel,
              inSync: true,
              bestHeight: 99,
              network: coin.coinShortcut,
              decimals: coin.decimals,
            },
            backend: {
              chain: 'main',
              blocks: 99,
              bestBlockHash: tip,
              p2mr: {
                genesisHash: coin.hashGenesisBlock,
                nextBlockHeight: 100,
                preparationActive,
                shrincsPaymentActive: preparationActive,
                paymentSignatureSuite: 'shrincs-sha256-v1',
              },
            },
          });
        if (String(url).endsWith('/api/v2/block-index/0'))
          return jsonFrom(url, { blockHash: coin.hashGenesisBlock });
        if (String(url).endsWith('/api/v2/block-index/99'))
          return jsonFrom(url, { blockHash: tip });
        return fallback(url, init);
      });
      wallet.storeCreatedAccount = jest.fn(async (record, _type, check) => {
        check();
        state.vault.accounts.Imported[record.id] = record;
      });
      const create = () => wallet.createP2MRPaymentAccount('Payment account');
      await expect(create()).rejects.toThrow(inactive);
      preparationActive = true;
      const account = await create();
      expect(account.paymentCommitment).toMatch(/^[0-9a-f]{64}$/);
      const { projectWalletAccount } = jest.requireActual(
        '../../../shared/dappWalletReads'
      );
      expect(
        projectWalletAccount(account, state.vault.activeNetwork)
      ).toMatchObject({
        address: account.address,
        xpub: account.address,
        paymentCommitment: account.paymentCommitment,
        paymentSignatureSuite: 'shrincs-sha256-v1',
      });
      const recovery = wallet.storeCreatedAccount.mock.calls[0][3];
      const { readImportedRecoverySecret } = jest.requireActual(
        '../../../wallet/importedAccountRecovery'
      );
      const recovered = await readImportedRecoverySecret(
        ring,
        recovery,
        recovery.identity,
        () => undefined
      );
      expect(await wallet.previewP2MRPaymentBackup(recovered.secret)).toEqual({
        address: account.address,
      });
      state.vault.activeAccount = {
        id: account.id,
        type: KeyringAccountType.Imported,
      };
      const expectedChange = account.address;
      const previous = new bitcoin.Transaction();
      previous.addInput(Buffer.alloc(32, 20), 0);
      previous.addOutput(
        bitcoin.address.toOutputScript(account.address, bitcoinNetwork),
        BigInt(100000)
      );
      const txid = previous.getId();
      const statusRead = fetch.getMockImplementation()!;
      preparationActive = false;
      fetch.mockImplementation(async (url, init) => {
        if (String(url).endsWith('/api/v2/utxo/' + account.address))
          return jsonFrom(url, [
            { txid, vout: 0, value: '100000', confirmations: 10 },
          ]);
        if (String(url).endsWith('/api/v2/tx/' + txid))
          return jsonFrom(url, { hex: previous.toHex() });
        return statusRead(url, init);
      });
      const request = {
        amount: '0.0004',
        receivingAddress: bitcoin.payments.p2pkh({
          hash: Buffer.alloc(20, 19),
          network: bitcoinNetwork,
        }).address,
        feeRate: 0.00000002,
      };
      await expect(
        wallet.getEstimateSysTransactionFee(request)
      ).rejects.toMatchObject({
        code: 'TRANSACTION_CREATION_FAILED',
        message: 'SHRINCS payment release capability is unavailable',
      });
      preparationActive = true;
      const quote = await wallet.getEstimateSysTransactionFee(request);
      // 2 sat/vB for one stateless SHRINCS input, a P2PKH recipient and P2MR change.
      expect(quote.fee).toBe(((11 + 1525 + 34 + 43) * 2) / 1e8);
      expect(quote.utxoFeeReview.feeSatoshis).toBe('3226');
      for (const nativeSweep of [false, true]) {
        const max = await wallet.getEstimateSysTransactionFee({
          ...request,
          amount: '0.0009',
          isMax: true,
          token: null,
          ...(nativeSweep && { nativeSweep }),
        });
        const outputs = actualPsbtUtils.fromPali(max.psbt, network).txOutputs;
        expect(outputs.map(({ address }) => address)).toEqual(
          nativeSweep
            ? [request.receivingAddress]
            : [request.receivingAddress, expectedChange]
        );
        expect(outputs[0].value + BigInt(max.utxoFeeReview.feeSatoshis)).toBe(
          BigInt(nativeSweep ? 100000 : 90000)
        );
      }
      const unsigned = actualPsbtUtils.fromPali(quote.psbt, network);
      expect(unsigned.txOutputs.map(({ address }) => address)).toContain(
        expectedChange
      );
      const { getCanonicalOutputRecipient } = jest.requireActual(
        'utils/syscoinPsbtReview'
      );
      const decoded = ring.syscoinTransaction.decodeRawTransaction(quote.psbt);
      const change =
        decoded.vout[
          unsigned.txOutputs.findIndex(
            ({ address }) => address === expectedChange
          )
        ];
      expect(getCanonicalOutputRecipient(change, network)).toBe(expectedChange);
      expect(
        getCanonicalOutputRecipient(change, { chainId: 5700, slip44: 1 })
      ).toBeUndefined();
      const { preparePsbtApproval } = jest.requireActual(
        '../../../wallet/psbtApprovals'
      );
      const scope = wallet.captureUtxoSigningContext();
      const approval = await preparePsbtApproval(
        {
          network,
          sdk: ring.syscoinTransaction,
          assertCurrent: scope.assertCurrent,
          assertSoftwareSpend: scope.assertSoftwareSpend,
          assertUnprotected: jest.fn(),
          withSignatureRelease: jest.fn(),
          withRead: (_check, _signal, operation) => scope.withRead(operation),
          fee: { verify: async () => null, acquire: jest.fn() },
          broadcast: {
            owner: jest.fn(),
            records: {},
            session: {},
            withAdmission: jest.fn(),
          },
          readAssetMetadata: jest.fn(),
        },
        {
          method: 'sys_sign',
          origin: 'https://dapp.invalid',
          psbt: quote.psbt,
          feeAuthorization: null,
        }
      );
      expect(approval.review.outputs.map(({ address }) => address)).toContain(
        expectedChange
      );
      approval.dispose();
      const sign = () =>
        wallet.signSyscoinPsbt({
          psbt: quote.psbt,
          utxoFeeReview: quote.utxoFeeReview,
        });
      preparationActive = false;
      await expect(sign()).rejects.toThrow(inactive);
      preparationActive = true;
      const signed = actualPsbtUtils
        .fromPali(await sign(), network)
        .extractTransaction();
      expect(signed.ins[0].witness.map((value) => value.length)).toEqual([
        5777, 48, 68, 33,
      ]);
      expect(Number(quote.utxoFeeReview.feeSatoshis)).toBeGreaterThanOrEqual(
        signed.virtualSize() * 2
      );
    } finally {
      await ring.destroy();
    }
  }, 90000);

  it.each(
    [
      {
        chainId: 57,
        slip44: 57,
        currency: 'sys',
        chain: 'main',
        payment: 'mainnet' as const,
      },
      {
        chainId: 5700,
        slip44: 1,
        currency: 'tsys',
        chain: 'test',
        payment: 'testnet' as const,
      },
    ].flatMap((registration) => [
      ...(registration.chainId === 57
        ? [
            {
              ...registration,
              highRate: 0.000011,
              replacement: undefined,
              scenario:
                'rejects a high-rate quote only for locally available compact change',
            },
          ]
        : []),
      {
        ...registration,
        highRate: undefined,
        replacement: undefined,
        scenario:
          'restores a mnemonic and spends confirmed change once through ordinary extension Send',
      },
      {
        ...registration,
        highRate: undefined,
        replacement:
          registration.chainId === 57
            ? ('speed-up' as const)
            : ('cancel' as const),
        scenario:
          registration.chainId === 57
            ? 'confirms the speed-up and spends only its winning change through ordinary extension Send'
            : 'recovers an uncertain cancel by exact bytes and spends only its winning change through ordinary extension Send',
      },
    ])
  )(
    '$scenario on $currency',
    async ({
      chainId,
      slip44,
      currency,
      chain,
      payment,
      replacement,
      highRate,
    }) => {
      // Fund the high-rate case enough to isolate the fee guard from selection.
      const fundingSats = highRate ? 15_000_000 : 150_000;
      selectUtxoNetwork(chainId, slip44, currency);
      state.vault.activeNetwork.utxoBackendChain = chain;
      const actualPsbtUtils = jest.requireActual(
        '@sidhujag/sysweb3-keyring/cjs/utils/psbt.js'
      ).PsbtUtils;
      const vaults = [new Map<string, unknown>(), new Map<string, unknown>()];
      let restoredDevice = false;
      jest
        .spyOn(chromeStorage, 'getItem')
        .mockImplementation(async (key) =>
          vaults[restoredDevice ? 1 : 0]!.get(
            key === 'sysweb3-vault-keys' ? 'vault-keys' : key
          )
        );
      jest
        .spyOn(chromeStorage, 'setItem')
        .mockImplementation(async (key, value) => {
          vaults[restoredDevice ? 1 : 0]!.set(key, structuredClone(value));
        });
      let ring = makePaymentTestKeyring(vaults[0]);
      wallet.getActiveKeyring.mockReturnValue(ring);
      wallet.verifySyscoinPsbt = MainController.prototype['verifySyscoinPsbt'];
      jest
        .mocked(PsbtUtils.fromPali)
        .mockImplementation(actualPsbtUtils.fromPali);
      jest
        .spyOn(PsbtUtils, 'toPali')
        .mockImplementation(actualPsbtUtils.toPali);
      state.vault.accounts = {
        HDAccount: {},
        Imported: {},
        Ledger: {},
        Trezor: {},
      };
      ring.setVaultStateGetter(() => state.vault);
      const network = state.vault.activeNetwork;
      const { genesisHash } = SENTRY_NETWORKS[payment];
      let tip = '2'.repeat(64);
      const coin = findUtxoCoinByRegistration(network)!;
      const bitcoin = syscoinUtils.bitcoinjs;
      const bitcoinNetwork = getNetworkConfigFromCoin(coin).networks[payment];
      let page: ReturnType<typeof parsePaymentWindow> | undefined;
      let prior: ReturnType<typeof bitcoin.Transaction.fromHex> | undefined;
      let indexed = tip;
      type Tx = ReturnType<typeof bitcoin.Transaction.fromHex>;
      const submitted: Tx[] = [];
      const confirmed: Tx[] = [];
      let refund: Tx | undefined;
      let alternateWitnessFor: string | undefined;
      let loseAcknowledgment = false;
      let disconnectOnce = false;
      const posts: string[] = [];
      const changeIndex = (tx: Tx) => tx.outs.length - 2;
      let changeAvailable = true;
      let confirmationHash = tip;
      // Both wallet installations see the same device database, including its old grants.
      const grants = new Map<string, string>();
      const slotStoreSpy = jest.spyOn(
        compactDatabase,
        'extensionUtxoCompactSuccessorStore'
      );
      slotStoreSpy.mockImplementation(() => ({
        async update(key, decide) {
          const next = decide(grants.get(key));
          if (next === undefined) return false;
          grants.set(key, next);
          return true;
        },
      }));
      const fetch = jest.mocked(globalThis.fetch);
      fetch.mockImplementation(async (url, init) => {
        const request = new URL(String(url));
        const path = request.pathname;
        if (init?.method === 'POST' && path === '/api/v2/sendtx/') {
          const raw = String(init.body);
          posts.push(raw);
          if (disconnectOnce) {
            disconnectOnce = false;
            throw new TypeError(
              'Fixture connection lost before acknowledgement'
            );
          }
          const tx = bitcoin.Transaction.fromHex(raw);
          submitted.push(tx);
          if (loseAcknowledgment) {
            loseAcknowledgment = false;
            throw new Error(
              'Fixture lost acknowledgement after receiving the exact bytes'
            );
          }
          return jsonFrom(url, { result: tx.getId() });
        }
        if (init?.method !== 'GET')
          throw new Error('Unexpected fixture request');
        if (path === '/api/v2/')
          return jsonFrom(url, {
            blockbook: {
              coin: coin.coinLabel,
              network: coin.coinShortcut,
              decimals: 8,
              inSync: true,
              bestHeight: 99,
            },
            backend: {
              chain,
              blocks: 99,
              bestBlockHash: tip,
              p2mr: {
                genesisHash,
                nextBlockHeight: 100,
                preparationActive: true,
                shrincsPaymentActive: true,
                paymentSignatureSuite: 'shrincs-sha256-v1',
              },
            },
          });
        if (path === '/api/v2/estimatefee/1')
          return jsonFrom(url, { result: '0' });
        if (path === '/api/v2/block-index/0')
          return jsonFrom(url, { blockHash: genesisHash });
        if (path === '/api/v2/block-index/99')
          return jsonFrom(url, { blockHash: indexed });
        if (path === '/api/v2/block-index/98')
          return jsonFrom(url, { blockHash: confirmationHash });
        const id = decodeURIComponent(path.split('/').at(-1)!);
        const root = page && id === page.descriptor;
        const funding =
          root && prior && (!replacement || !submitted.length)
            ? [
                {
                  txid: prior.getId(),
                  vout: 0,
                  address: page!.receive[0]!.address,
                  path: 'p2mr/0/0',
                  value: String(fundingSats),
                  confirmations: 2,
                  height: 98,
                },
              ]
            : [];
        const parent = confirmed.at(-1);
        const change =
          parent &&
          bitcoin.address.fromOutputScript(
            parent.outs[changeIndex(parent)]!.script,
            bitcoinNetwork
          );
        if (
          path.startsWith('/api/v2/xpub/') ||
          path.startsWith('/api/v2/address/')
        ) {
          const txids = root
            ? [prior?.getId(), confirmed[0]?.getId()].filter(Boolean)
            : confirmed.flatMap((tx, index) => {
                const ownChange = bitcoin.address.fromOutputScript(
                  tx.outs[changeIndex(tx)]!.script,
                  bitcoinNetwork
                );
                return id === ownChange
                  ? [tx.getId(), confirmed[index + 1]?.getId()].filter(Boolean)
                  : [];
              });
          if (
            refund &&
            confirmed[0] &&
            id ===
              bitcoin.address.fromOutputScript(
                confirmed[0].outs[1]!.script,
                bitcoinNetwork
              )
          )
            txids.push(refund.getId());
          return jsonFrom(url, {
            address: id,
            txs: txids.length,
            unconfirmedTxs: 0,
            page: 1,
            totalPages: 1,
            txids,
            tokens: root
              ? [
                  {
                    path: 'p2mr/0/0',
                    name: page!.receive[0]!.address,
                    transfers: 1,
                  },
                ]
              : [],
          });
        }
        if (path.startsWith('/api/v2/utxo/')) {
          if (
            refund &&
            id ===
              bitcoin.address.fromOutputScript(
                refund.outs[0]!.script,
                bitcoinNetwork
              )
          )
            return jsonFrom(url, [
              {
                txid: refund.getId(),
                vout: 0,
                address: id,
                value: String(refund.outs[0]!.value),
                confirmations: 2,
                height: 98,
              },
            ]);
          return jsonFrom(
            url,
            !parent
              ? funding
              : changeAvailable && id === change
              ? [
                  {
                    txid: parent.getId(),
                    vout: changeIndex(parent),
                    address: change,
                    value: String(parent.outs[changeIndex(parent)]!.value),
                    confirmations: 2,
                    height: 98,
                  },
                ]
              : []
          );
        }
        if (path.startsWith('/api/v2/tx/')) {
          const entry = [prior, refund, ...submitted].find(
            (tx) => tx?.getId() === id
          );
          const isConfirmed =
            !replacement || entry === prior || confirmed.includes(entry);
          const observed = entry && bitcoin.Transaction.fromHex(entry.toHex());
          if (observed && alternateWitnessFor === id) {
            const signature = observed.ins[0].witness[0];
            signature[10] ^= 1;
          }
          return jsonFrom(
            url,
            entry
              ? {
                  txid: id,
                  hex: observed.toHex(),
                  confirmations: isConfirmed ? 2 : 0,
                  ...(isConfirmed && {
                    blockHash: confirmationHash,
                    blockHeight: 98,
                  }),
                }
              : null,
            entry ? 200 : 404
          );
        }
        throw new Error('Unexpected wallet fixture read ' + path);
      });
      usePaymentRecords();
      try {
        const root = await ring.initializeWalletSecurely(
          'abandon '.repeat(11) + 'about',
          'synthetic password'
        );
        expect(root.paymentProfile).toBe('shrincs-pending');
        state.vault.accounts.HDAccount[0] = root;
        indexed = '3'.repeat(64);
        await expect(ring.activateP2MRPaymentAccount()).rejects.toThrow(
          /release capability/
        );
        indexed = tip;
        const account = await ring.activateP2MRPaymentAccount();
        const { projectWalletAccount } = jest.requireActual(
          '../../../shared/dappWalletReads'
        );
        const projection = projectWalletAccount(
          account,
          state.vault.activeNetwork
        );
        expect(projection).toMatchObject({
          address: account.address,
          paymentFundingAddress: account.address,
          paymentCommitment: expect.stringMatching(/^[0-9a-f]{64}$/),
          paymentSignatureSuite: 'shrincs-sha256-v1',
        });
        expect(projection).not.toHaveProperty('xpub');
        state.vault.accounts.HDAccount[0] = account;
        const nextPage = await ring.deriveP2MRPaymentWindow({
          receiveStart: 20,
          changeStart: 20,
          count: 20,
        });
        state.vault.accounts.HDAccount[0] = {
          ...account,
          paymentWatchPages: [nextPage.descriptor],
        };
        page = parsePaymentWindow(
          account.xpub,
          genesisHash,
          bitcoinNetwork.bech32
        );
        prior = new bitcoin.Transaction();
        prior.addInput(Buffer.alloc(32, 20), 0);
        prior.addOutput(
          bitcoin.address.toOutputScript(account.address, bitcoinNetwork),
          BigInt(fundingSats)
        );
        const recipient = bitcoin.payments.p2wpkh({
          hash: Buffer.alloc(20, 42),
          network: bitcoinNetwork,
        }).address!;
        const quote = (amount: string, feeRate = 0.00000001) =>
          wallet.getEstimateSysTransactionFee({
            amount,
            receivingAddress: recipient,
            feeRate,
          });
        const send = (review: Awaited<ReturnType<typeof quote>>) =>
          wallet.signSendAndSaveTransaction({
            ordinaryWalletSend: true,
            psbt: review.psbt,
            utxoFeeReview: review.utxoFeeReview,
          });

        const first = await quote('0.0006');
        expect(first.mayUseCompactSignature).toBeUndefined();
        await send(first);
        const firstTx = submitted[0]!;
        if (replacement) {
          // Keep the real cryptographic job and WASM while running the browser worker transport in process.
          jest
            .spyOn(
              jest.requireActual('utils/sentry/workerClient'),
              'runSentryCrypto'
            )
            .mockImplementation((job, check) => {
              (check as () => void)();
              return executeSentryCryptoJob(
                job as Parameters<typeof executeSentryCryptoJob>[0],
                check as () => void
              );
            });
          const signer = jest.spyOn(ring.syscoinTransaction, 'signPSBT');
          expect(
            await wallet.getUtxoReplacementActions(firstTx.getId())
          ).toMatchObject({ speedUp: true, cancel: true });
          const review = await wallet.prepareUtxoReplacement(
            firstTx.getId(),
            replacement
          );
          expect(signer).not.toHaveBeenCalled();
          expect(review.outputs.length).toBe(
            replacement === 'speed-up' ? 2 : 1
          );
          expect(BigInt(review.feeSatoshis)).toBeGreaterThan(
            BigInt(first.utxoFeeReview.feeSatoshis)
          );
          const confirm = () =>
            wallet.confirmUtxoReplacement(review.id, authorize);
          disconnectOnce = replacement === 'speed-up';
          loseAcknowledgment = replacement === 'cancel';
          if (loseAcknowledgment)
            await expect(confirm()).rejects.toMatchObject({
              code: 'UTXO_SUBMISSION_UNKNOWN',
            });
          else
            await expect(confirm()).resolves.toMatchObject({
              txid: expect.any(String),
            });
          expect(signer).toHaveBeenCalledTimes(1);
          expect(submitted).toHaveLength(2);
          const winner = submitted[1]!;
          const expectedPosts = replacement === 'speed-up' ? 2 : 1;
          expect(posts.slice(1)).toEqual(
            Array(expectedPosts).fill(winner.toHex())
          );
          const winningVout = changeIndex(winner);
          expect(winner.ins[0].witness[0]).toHaveLength(5777);
          expect(Buffer.from(winner.ins[0].hash)).toEqual(
            Buffer.from(firstTx.ins[0].hash)
          );
          expect(winner.ins[0].index).toBe(firstTx.ins[0].index);
          expect(winner.outs[winningVout].script).not.toEqual(
            firstTx.outs[1].script
          );
          if (replacement === 'speed-up') {
            expect(winner.outs[0].script).toEqual(firstTx.outs[0].script);
            expect(winner.outs[0].value).toBe(firstTx.outs[0].value);
          }
          const observedCalls = signer.mock.calls.length;
          await expect(confirm()).rejects.toMatchObject({
            transactionNotBroadcast: true,
          });
          alternateWitnessFor = winner.getId();
          await expect(
            wallet.checkRetainedUtxoTransfer(winner.getId())
          ).resolves.toBe('unknown');
          alternateWitnessFor = undefined;
          await expect(
            wallet.checkRetainedUtxoTransfer(winner.getId())
          ).resolves.toBe('seen');
          expect(signer).toHaveBeenCalledTimes(observedCalls);
          expect(posts).toHaveLength(1 + expectedPosts);
          expect(submitted).toHaveLength(2);
          expect(
            [...grants.values()].filter((grant) => grant.includes(':reserved:'))
          ).toHaveLength(0);
          confirmed.push(winner);
          tip = indexed = '7'.repeat(64);
          await expect(
            wallet.checkRetainedUtxoTransfer(winner.getId())
          ).resolves.toBe('confirmed');
          await send(await quote('0.0002'));
          const spend = submitted[2]!;
          expect(Buffer.from(spend.ins[0].hash).reverse().toString('hex')).toBe(
            winner.getId()
          );
          expect(spend.ins[0].index).toBe(winningVout);
          expect(spend.ins[0].witness[0]).toHaveLength(548);
          const reservations = [...grants.values()].filter((grant) =>
            grant.includes(':reserved:')
          );
          expect(reservations).toHaveLength(1);
          expect(reservations[0]).toContain(
            winner.getId() + ':' + winningVout + ':'
          );
          return;
        }
        confirmed.push(firstTx);
        expect(
          firstTx.ins[0]!.witness.map((w: Uint8Array) => w.length)
        ).toEqual([5777, 48, 68, 33]);
        expect(firstTx.outs[0]!.value).toBe(BigInt(60000));
        expect(firstTx.outs).toHaveLength(3);
        expect(firstTx.outs[2]!.value).toBe(BigInt(0));
        expect(
          BigInt(fundingSats) - firstTx.outs[0]!.value - firstTx.outs[1]!.value
        ).toBe(BigInt(first.utxoFeeReview.feeSatoshis));

        // An independent restore finds the same coins from chain history. It has no local grant.
        restoredDevice = true;
        await ring.destroy();
        ring = makePaymentTestKeyring(vaults[1]);
        wallet.getActiveKeyring.mockReturnValue(ring);
        ring.setVaultStateGetter(() => state.vault);
        const savedAccount = state.vault.accounts.HDAccount[0];
        state.vault.accounts.HDAccount = {};
        state.vault.accounts.HDAccount[0] = await ring.initializeWalletSecurely(
          'abandon '.repeat(11) + 'about',
          'independent fixture password'
        );
        const restored = await ring.activateP2MRPaymentAccount();
        state.vault.accounts.HDAccount[0] = {
          ...restored,
          paymentWatchPages: [nextPage.descriptor],
        };
        usePaymentRecords();
        const otherDevice = await quote('0.0003', highRate);
        await send(otherDevice);
        expect(submitted[1]!.ins[0]!.index).toBe(1);
        expect(
          Buffer.from(submitted[1]!.ins[0]!.hash).reverse().toString('hex')
        ).toBe(firstTx.getId());
        expect(submitted[1]!.ins[0]!.witness[0]).toHaveLength(5777);
        await ring.destroy();

        // Reopen the original persisted vault on the fork where its change is still available.
        restoredDevice = false;
        ring = makePaymentTestKeyring(vaults[0]);
        ring.setVaultStateGetter(() => state.vault);
        wallet.getActiveKeyring.mockReturnValue(ring);
        state.vault.accounts.HDAccount[0] = savedAccount;
        expect((await ring.unlock('synthetic password')).canLogin).toBe(true);
        usePaymentRecords();
        if (highRate) {
          const before = new Map(grants);
          const priorPosts = posts.length;
          await expect(quote('0.0003', highRate)).rejects.toMatchObject({
            code: 'UTXO_FEE_RATE_EXCEEDED',
          });
          expect(grants).toEqual(before);
          expect(posts).toHaveLength(priorPosts);
          expect(submitted).toHaveLength(2);
        }
        const localReview = await quote('0.0003');
        expect(localReview.mayUseCompactSignature).toBe(true);
        await send(localReview);
        const compact = submitted[2]!;
        expect(compact.ins[0]!.witness[0]).toHaveLength(548);
        expect(
          Buffer.from(compact.ins[0]!.hash).reverse().toString('hex')
        ).toBe(firstTx.getId());
        // Both devices spend the same change output. Only the original
        // installation can use the shorter signature after approval.
        const restoredSpend = submitted[1]!;
        expect(otherDevice.mayUseCompactSignature).toBe(true);
        expect(compact.virtualSize()).toBeLessThan(restoredSpend.virtualSize());
        for (const [spend, review] of [
          [restoredSpend, otherDevice],
          [compact, localReview],
        ] as const) {
          const fee = spend.outs.reduce(
            (remaining, output) => remaining - output.value,
            firstTx.outs[1]!.value
          );
          expect(fee).toBe(BigInt(review.utxoFeeReview.feeSatoshis));
        }
        if (highRate) return;
        confirmed.push(compact);

        // Interrupt an attempt on the next confirmed change after signing but before POST.
        const next = await quote('0.0002');
        let interrupted: Tx | undefined;
        jest
          .spyOn(ring.syscoinTransaction, 'sendTransaction')
          .mockImplementationOnce(async (raw) => {
            interrupted = bitcoin.Transaction.fromHex(String(raw));
            throw new Error('Interrupted before submission');
          });
        await expect(send(next)).rejects.toThrow();
        expect(interrupted!.ins[0]!.witness[0]).toHaveLength(548);
        expect(interrupted!.ins[0]!.index).toBe(1);
        expect(
          Buffer.from(interrupted!.ins[0]!.hash).reverse().toString('hex')
        ).toBe(compact.getId());
        expect(submitted).toHaveLength(3);

        // The output disappears and then confirms in a new block. Its consumed slot stays spent.
        const orphan = await quote('0.00028');
        changeAvailable = false;
        await expect(send(orphan)).rejects.toMatchObject({
          transactionNotBroadcast: true,
        });
        expect(submitted).toHaveLength(3);
        changeAvailable = true;
        tip = indexed = '5'.repeat(64);
        confirmationHash = '4'.repeat(64);
        await send(await quote('0.00028'));
        expect(submitted[3]!.ins[0]!.witness[0]).toHaveLength(5777);
        expect(submitted[3]!.outs[0]!.value).toBe(BigInt(28000));

        // A third party can refund an older change address in an ordinary unmarked output.
        refund = new bitcoin.Transaction();
        refund.addInput(Buffer.alloc(32, 91), 7);
        refund.addOutput(firstTx.outs[1]!.script, BigInt(80000));
        changeAvailable = false;
        tip = indexed = '6'.repeat(64);
        await ring.destroy();
        restoredDevice = true;
        vaults[1]!.clear();
        ring = makePaymentTestKeyring(vaults[1]);
        wallet.getActiveKeyring.mockReturnValue(ring);
        ring.setVaultStateGetter(() => state.vault);
        state.vault.accounts.HDAccount = {};
        state.vault.accounts.HDAccount[0] = await ring.initializeWalletSecurely(
          'abandon '.repeat(11) + 'about',
          'new refund recovery password'
        );
        state.vault.accounts.HDAccount[0] =
          await ring.activateP2MRPaymentAccount();
        usePaymentRecords();
        // The fresh vault starts with only the root page. Publish newly derived
        // pages through the real persistence path against this installation's storage.
        jest
          .spyOn(chromeStorage, 'setItems')
          .mockImplementation(async (items) => {
            for (const [key, value] of Object.entries(items))
              vaults[1]!.set(key, structuredClone(value));
          });
        jest.spyOn(store, 'dispatch').mockImplementation((action) => {
          state = { ...state, vault: vaultReducer(state.vault, action) };
          return action;
        });
        const refundReview = await quote('0.0003');
        expect(refundReview.mayUseCompactSignature).toBeUndefined();
        expect(state.vault.accounts.HDAccount[0].paymentWatchPages).toContain(
          nextPage.descriptor
        );
        const durable = vaults[1]!.get(
          'state-vault-' + slip44
        ) as typeof state.vault;
        expect(durable.accounts.HDAccount[0].paymentWatchPages).toContain(
          nextPage.descriptor
        );
        await send(refundReview);
        const fromRefund = submitted[4]!;
        expect(fromRefund.ins).toHaveLength(1);
        expect(
          Buffer.from(fromRefund.ins[0]!.hash).reverse().toString('hex')
        ).toBe(refund.getId());
        expect(fromRefund.ins[0]!.index).toBe(0);
        expect(fromRefund.ins[0]!.witness[0]).toHaveLength(5777);
        expect(fromRefund.outs[0]!.value).toBe(BigInt(30000));
        expect(
          BigInt(80000) - fromRefund.outs[0]!.value - fromRefund.outs[1]!.value
        ).toBe(BigInt(refundReview.utxoFeeReview.feeSatoshis));
      } finally {
        slotStoreSpy.mockRestore();
        await ring.destroy();
      }
    },
    240000
  );

  it('signs an unchanged account after prevout verification', async () => {
    await expect(
      wallet.signSyscoinPsbt({ psbt: 'public-fixture' })
    ).resolves.toEqual(signedEnvelope());
    expect(wallet.verifySyscoinPsbt).toHaveBeenCalledTimes(1);
    expect(keyring.syscoinTransaction.signPSBT).toHaveBeenCalledTimes(1);
    expect(keyring.syscoinTransaction.signPSBT).toHaveBeenCalledWith(
      {
        psbt: expect.objectContaining({
          psbt: expect.any(String),
          assets: expect.any(String),
        }),
      },
      expect.objectContaining({
        assertCurrent: expect.any(Function),
        fetch: expect.any(Function),
        signal: expect.any(AbortSignal),
      })
    );
  });

  it.each(['match', 'amount', 'script', 'parent'] as const)(
    'verifies witness-only Sentry fee inputs against the grant during decode and signing (%s)',
    async (change) => {
      // Leave the fixture gateway unavailable for this parent, as with an oversized Blockbook response.
      delete wallet.verifySyscoinPsbt;
      const controller = decoderController();
      const previous = new syscoinUtils.bitcoinjs.Transaction();
      const script = Buffer.from('0014' + '31'.repeat(20), 'hex');
      previous.addInput(Buffer.alloc(32, 2), 0);
      previous.addOutput(script, BigInt(1000000));
      const psbt = new syscoinUtils.bitcoinjs.Psbt();
      psbt.setVersion(82);
      psbt.addInput({
        hash: previous.getId(),
        index: 0,
        witnessUtxo: {
          script:
            change === 'script'
              ? Buffer.from('0014' + '32'.repeat(20), 'hex')
              : script,
          value: BigInt(change === 'amount' ? 1001000 : 1000000),
        },
      });
      psbt.addOutput({ script, value: BigInt(999000) });
      const bytes = Buffer.from(
        psbt.data.globalMap.unsignedTx.toBuffer()
      ).toString('hex');
      const grant = 'local-token';
      const review = { operation: 'updateRegistrar', feeSatoshis: '1000' };
      const parents = jest.fn(() =>
        change === 'parent' ? [] : [previous.toHex()]
      );
      controller.getSentryController = jest.fn(async () => ({
        getFeeParents: parents,
        reviewFeePsbt: jest.fn(async () => review),
        beginFeeSigning: () => jest.fn(),
      }));
      const envelope = {
        ...quoteEnvelope(psbt),
        sentryFeeAuthorization: grant,
      };
      (PsbtUtils.fromPali as jest.Mock).mockReturnValue(psbt);
      keyring.syscoinTransaction.decodeRawTransaction.mockImplementation(
        () => ({ vout: [{}] })
      );
      keyring.syscoinTransaction.signPSBT.mockResolvedValue(
        quoteEnvelope(psbt)
      );
      if (change === 'match') {
        await expect(
          controller.decodeRawTransaction(envelope)
        ).resolves.toMatchObject({ feeSatoshis: '1000', sentry: review });
        await expect(
          controller.signSyscoinPsbt({ psbt: envelope })
        ).resolves.toEqual(quoteEnvelope(psbt));
        expect(keyring.syscoinTransaction.signPSBT).toHaveBeenCalledTimes(1);
      } else {
        const error =
          change === 'parent'
            ? /Missing reviewed parent/
            : /Conflicting PSBT input/;
        await expect(controller.decodeRawTransaction(envelope)).rejects.toThrow(
          error
        );
        await expect(
          controller.signSyscoinPsbt({ psbt: envelope })
        ).rejects.toThrow(error);
        expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
      }
      expect(parents.mock.calls).toEqual([
        [grant, bytes],
        [grant, bytes],
      ]);
      expect(
        jest
          .mocked(globalThis.fetch)
          .mock.calls.some(([url]) => String(url).includes('/api/v2/tx/'))
      ).toBe(false);
    }
  );

  it('rejects direct Sentry fee signing without a local authorization token before the signer', async () => {
    const psbt = syntheticPsbt(BigInt(1000), false);
    psbt.setVersion(81);
    wallet.verifySyscoinPsbt.mockResolvedValue({
      psbt,
      summary: syntheticSummary(psbt),
    });
    await expect(
      wallet.signSyscoinPsbt({ psbt: { psbt: 'sentry' } })
    ).rejects.toThrow('SENTRY_FEE_AUTHORIZATION_REQUIRED');
    expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
  });

  it('keeps Sentry sign-and-send unsupported while allowing ordinary PSBT routing', async () => {
    const psbt = syntheticPsbt(BigInt(1000), false);
    psbt.setVersion(81);
    (PsbtUtils.fromPali as jest.Mock).mockReturnValue(psbt);
    await expect(
      wallet.prepareSentryFeePsbt('sentry', 'https://site.test', false)
    ).rejects.toThrow('require sys_sign');
    psbt.setVersion(2);
    await expect(
      wallet.prepareSentryFeePsbt('ordinary', 'https://site.test', false)
    ).resolves.toBeUndefined();
  });

  it.each(['fresh context', 'returned transaction'])(
    'does not disclose a fee signature if %s changes after signing',
    async (failure) => {
      const psbt = syntheticPsbt(BigInt(1000), false);
      psbt.setVersion(81);
      const unsigned = Buffer.from(
        psbt.data.globalMap.unsignedTx.toBuffer()
      ).toString('hex');
      const finish = jest.fn();
      const review = jest.fn(async (_token, bytes) => {
        if (bytes !== unsigned) throw new Error('changed transaction');
        return { operation: 'updateService', feeSatoshis: '1000' };
      });
      wallet.getSentryController = jest.fn(async () => ({
        reviewFeePsbt: review,
        beginFeeSigning: () => finish,
      }));
      wallet.verifySyscoinPsbt.mockResolvedValue({
        psbt,
        summary: syntheticSummary(psbt),
      });
      const changed = syntheticPsbt(BigInt(1000), false);
      changed.setVersion(81);
      if (failure === 'returned transaction') changed.setLocktime(99);
      (PsbtUtils.fromPali as jest.Mock).mockReturnValue(changed);
      if (failure === 'fresh context')
        review
          .mockResolvedValueOnce({
            operation: 'updateService',
            feeSatoshis: '1000',
          })
          .mockRejectedValueOnce(new Error('changed node state'));
      await expect(
        wallet.signSyscoinPsbt({
          psbt: { psbt: 'sentry', sentryFeeAuthorization: 'local-token' },
        })
      ).rejects.toThrow(/changed/);
      expect(keyring.syscoinTransaction.signPSBT).toHaveBeenCalledTimes(1);
      expect(finish).not.toHaveBeenCalledWith(true);
      expect(finish).toHaveBeenCalledWith();
    }
  );

  it('rechecks the complete Sentry authorization and consumes it only at successful disclosure', async () => {
    const psbt = syntheticPsbt(BigInt(1000), false);
    psbt.setVersion(81);
    const finish = jest.fn();
    const review = jest.fn(async () => ({
      operation: 'updateService',
      feeSatoshis: '1000',
    }));
    wallet.getSentryController = jest.fn(async () => ({
      reviewFeePsbt: review,
      beginFeeSigning: () => finish,
    }));
    wallet.verifySyscoinPsbt.mockResolvedValue({
      psbt,
      summary: syntheticSummary(psbt),
    });
    (PsbtUtils.fromPali as jest.Mock).mockReturnValue(psbt);
    await expect(
      wallet.signSyscoinPsbt({
        psbt: { psbt: 'sentry', sentryFeeAuthorization: 'local-token' },
      })
    ).resolves.toEqual(signedEnvelope());
    expect(review).toHaveBeenCalledTimes(2);
    expect(finish.mock.calls).toEqual([[true], []]);
  });

  it('rejects protected collateral in a dapp sign-only PSBT before signing', async () => {
    wallet.getProtectedSentryOutpoints.mockResolvedValue([
      { txid: '01'.repeat(32), vout: 0, proTxHash: '02'.repeat(32) },
    ]);
    wallet.verifySyscoinPsbt.mockResolvedValue({
      psbt: syntheticPsbt(BigInt(1000), false),
      summary: syntheticSummary(syntheticPsbt(BigInt(1000), false)),
    });
    await expect(wallet.signSyscoinPsbt({ psbt: 'dapp-psbt' })).rejects.toThrow(
      'protected Sentry Node collateral'
    );
    expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
  });

  it('passes only background-owned exclusions to the builder', async () => {
    const reservation = {
      txid: '02'.repeat(32),
      vout: 3,
      proTxHash: '03'.repeat(32),
    };
    wallet.getProtectedSentryOutpoints.mockResolvedValue([reservation]);
    await wallet.getEstimateSysTransactionFee({
      amount: '1',
      excludedOutpoints: [],
    });
    expect(
      keyring.syscoinTransaction.getEstimateSysTransactionFee
    ).toHaveBeenCalledWith(
      {
        amount: '1',
        excludedOutpoints: [{ txid: reservation.txid, vout: reservation.vout }],
      },
      expect.objectContaining({ fetch: expect.any(Function) })
    );
  });

  it.each([1000, 1001])(
    'applies the SDK exclusion bound to %i unique outpoints across overlapping protection sources',
    async (uniqueCount) => {
      const points = Array.from({ length: uniqueCount }, (_, index) => ({
        txid: index.toString(16).padStart(64, '0'),
        vout: index % 4,
      }));
      const collateral = points.slice(0, 750).map((point) => ({
        ...point,
        proTxHash: 'ab'.repeat(32),
      }));
      const journal = points.slice(250).map((point) => ({
        ...point,
        txid: point.txid.toUpperCase(),
      }));
      expect(collateral.length + journal.length).toBeGreaterThan(1000);
      wallet.getProtectedSentryOutpoints.mockResolvedValue(collateral);
      wallet.getRetainedUtxoRecords.mockReturnValue({
        fundingExclusions: jest.fn(async () => ({
          outpoints: journal,
          pending: [],
          submitted: new Set(),
        })),
      });
      keyring.syscoinTransaction.getEstimateSysTransactionFee.mockImplementationOnce(
        async ({ excludedOutpoints }) => {
          // Exercise the pinned SDK's real pre-deduplication length and entry
          // validation, rather than a permissive quote fixture.
          const ids = excludedOutpointIds(excludedOutpoints);
          expect(excludedOutpoints).toHaveLength(uniqueCount);
          expect(ids).toEqual(
            new Set(points.map(({ txid, vout }) => `${txid}:${vout}`))
          );
          return { psbt: quoteEnvelope(), fee: 0.00001 };
        }
      );
      const quoted = wallet.getEstimateSysTransactionFee({ amount: '1' });
      if (uniqueCount === 1000) {
        await expect(quoted).resolves.toMatchObject({ fee: 0.00001 });
        expect(
          keyring.syscoinTransaction.getEstimateSysTransactionFee
        ).toHaveBeenCalledTimes(1);
      } else {
        await expect(quoted).rejects.toMatchObject({
          error: true,
          code: 'INVALID_EXCLUDED_UTXOS',
        });
        expect(
          keyring.syscoinTransaction.getEstimateSysTransactionFee
        ).not.toHaveBeenCalled();
      }
      expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
      expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['acknowledged', true, '01'.repeat(32) + ':0', UTXO_NETWORK_CATCHING_UP],
    [
      'uncertain',
      true,
      '01'.repeat(32) + ':0',
      UTXO_PREVIOUS_SUBMISSION_UNCONFIRMED,
    ],
    [
      'overlapping uncertain replacements',
      true,
      '01'.repeat(32) + ':0',
      UTXO_PREVIOUS_SUBMISSION_UNCONFIRMED,
    ],
    [
      'acknowledged competing transaction',
      true,
      '01'.repeat(32) + ':0',
      UTXO_NETWORK_CATCHING_UP,
    ],
    ['another account', true, '01'.repeat(32) + ':0', undefined],
    ['protected collateral', true, '02'.repeat(32) + ':0', undefined],
    ['other outpoint', true, '01'.repeat(32) + ':1', undefined],
    ['ordinary send', false, '01'.repeat(32) + ':0', undefined],
    ['empty wallet', true, undefined, undefined],
  ] as const)(
    'classifies an empty native quote using only matching account exclusions (%s)',
    async (scenario, nativeSweep, observed, expectedCode) => {
      const input = { txid: '01'.repeat(32), vout: 0 };
      const collateral = { txid: '02'.repeat(32), vout: 0 };
      const point = input.txid + ':0';
      const prior = { txid: '03'.repeat(32), outpoints: [point] };
      const pending = scenario === 'another account' ? [] : [prior];
      if (scenario === 'overlapping uncertain replacements')
        pending.push({ ...prior, txid: '04'.repeat(32) });
      const acknowledged =
        scenario === 'acknowledged' ||
        scenario === 'acknowledged competing transaction';

      wallet.getRetainedUtxoRecords.mockReturnValue({
        fundingExclusions: jest.fn(async () => ({
          outpoints: [input],
          pending: scenario === 'acknowledged' ? [] : pending,
          submitted: acknowledged ? new Set([point]) : new Set(),
        })),
      });
      wallet.getProtectedSentryOutpoints.mockResolvedValue([collateral]);
      const insufficient = {
        error: true,
        code: 'INSUFFICIENT_FUNDS',
        message: 'No native UTXOs are available to sweep.',
        txid: 'ff'.repeat(32),
        ...(observed && { excludedNativeOutpoints: [observed] }),
      };
      keyring.syscoinTransaction.getEstimateSysTransactionFee.mockRejectedValueOnce(
        insufficient
      );
      const result = wallet.getEstimateSysTransactionFee({
        amount: '1',
        nativeSweep,
      });
      if (expectedCode) {
        await expect(result).rejects.toMatchObject({
          code: expectedCode,
          transactionNotBroadcast: true,
        });
        if (expectedCode === UTXO_PREVIOUS_SUBMISSION_UNCONFIRMED) {
          const response = await result.catch((error: unknown) =>
            controllerErrorResponse(error)
          );
          expect(response.error).toEqual({
            code: expectedCode,
            message: expect.any(String),
            transactionNotBroadcast: true,
            ...(scenario === 'uncertain' && { txid: prior.txid }),
          });
        }
      } else await expect(result).rejects.toBe(insufficient);
      expect(
        keyring.syscoinTransaction.getEstimateSysTransactionFee
      ).toHaveBeenCalledTimes(1);
      expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
      expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
    }
  );

  it('discards a delayed empty-sweep explanation after the wallet endpoint changes', async () => {
    const pending = { txid: '01'.repeat(32), vout: 0 };
    wallet.getRetainedUtxoRecords.mockReturnValue({
      fundingExclusions: jest.fn(async () => ({
        outpoints: [pending],
        pending: [],
        submitted: new Set([`${pending.txid}:${pending.vout}`]),
      })),
    });
    keyring.syscoinTransaction.getEstimateSysTransactionFee.mockImplementationOnce(
      async () => {
        state.vault.activeNetwork.url = 'https://rpc-b.invalid';
        throw Object.assign(
          new Error('No native UTXOs are available to sweep.'),
          {
            error: true,
            code: 'INSUFFICIENT_FUNDS',
            excludedNativeOutpoints: [`${pending.txid}:${pending.vout}`],
          }
        );
      }
    );
    await expect(
      wallet.getEstimateSysTransactionFee({ amount: '1', nativeSweep: true })
    ).rejects.toThrow(UTXO_SIGNING_CONTEXT_CHANGED);
  });

  it('quotes and sends Bitcoin on a registered endpoint without Sentry support', async () => {
    wallet.getProtectedSentryOutpoints = (
      MainController.prototype as any
    ).getProtectedSentryOutpoints.bind(wallet);
    selectUtxoNetwork(0, 0, 'btc');
    const quote = await wallet.getEstimateSysTransactionFee({ amount: '1' });
    await expect(
      wallet.signSendAndSaveTransaction({
        psbt: quote.psbt,
        ordinaryWalletSend: true,
        utxoFeeReview: quote.utxoFeeReview,
      })
    ).resolves.toEqual({ txid: defaultTxid });
    expect(keyring.syscoinTransaction.signPSBT).toHaveBeenCalledTimes(1);
    expect(keyring.syscoinTransaction.sendTransaction).toHaveBeenCalledTimes(1);
  });

  it('does not sign after account changes while reading protection records', async () => {
    wallet.getProtectedSentryOutpoints.mockImplementation(async () => {
      state.vault.activeAccount = { id: 1, type: KeyringAccountType.HDAccount };
      return [];
    });
    await expect(wallet.signSyscoinPsbt({ psbt: 'dapp-psbt' })).rejects.toThrow(
      UTXO_SIGNING_CONTEXT_CHANGED
    );
    expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
  });

  it('does not expose a signed PSBT if its collateral becomes protected during signing', async () => {
    keyring.syscoinTransaction.signPSBT.mockImplementation(async () => {
      wallet.getProtectedSentryOutpoints.mockResolvedValue([
        { txid: '01'.repeat(32), vout: 0 },
      ]);
      return signedEnvelope();
    });
    await expect(wallet.signSyscoinPsbt({ psbt: 'dapp-psbt' })).rejects.toThrow(
      'protected Sentry Node collateral'
    );
    expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
  });

  it.each(['account', 'network', 'lock', 'session', 'xpub'])(
    'does not invoke the signer after %s changes during verification',
    async (change) => {
      let finish!: () => void;
      wallet.verifySyscoinPsbt.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          })
      );
      const signing = wallet.signSyscoinPsbt({ psbt: 'public-fixture' });
      if (change === 'account')
        state.vault.activeAccount = {
          id: 1,
          type: KeyringAccountType.HDAccount,
        };
      if (change === 'network')
        state.vault.activeNetwork = {
          ...state.vault.activeNetwork,
          url: 'https://rpc-b.invalid',
        };
      if (change === 'lock') keyring.isUnlocked.mockReturnValue(false);
      if (change === 'session') wallet.walletSessionGeneration += 1;
      if (change === 'xpub')
        state.vault.accounts.HDAccount[0].xpub = 'replacement';
      finish();
      await expect(signing).rejects.toThrow(UTXO_SIGNING_CONTEXT_CHANGED);
      expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
    }
  );

  it('rejects stale popup authorization before prevout I/O', async () => {
    const context = wallet.captureUtxoSigningContext().context;
    state.vault.activeAccount = { id: 1, type: KeyringAccountType.HDAccount };
    await expect(
      wallet.signSyscoinPsbt({ psbt: 'fixture', expectedContext: context })
    ).rejects.toThrow(UTXO_SIGNING_CONTEXT_CHANGED);
    expect(wallet.verifySyscoinPsbt).not.toHaveBeenCalled();
  });

  it('does not broadcast a signature returned after a context switch', async () => {
    keyring.syscoinTransaction.signPSBT.mockImplementation(async () => {
      state.vault.activeAccount = { id: 1, type: KeyringAccountType.HDAccount };
      return signedEnvelope();
    });
    await expect(
      wallet.signSendAndSaveTransaction({ psbt: 'fixture' }, authorize)
    ).rejects.toMatchObject({
      message: UTXO_SIGNING_CONTEXT_CHANGED,
      transactionNotBroadcast: true,
    });
    expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
    expect(wallet.sendAndSaveTransaction).not.toHaveBeenCalled();
  });

  it('aborts the owned hardware transport as soon as the dapp approval closes', async () => {
    const approval = new AbortController();
    let enter!: (signal: AbortSignal) => void;
    let release!: () => void;
    const entered = new Promise<AbortSignal>((resolve) => (enter = resolve));
    const held = new Promise<void>((resolve) => (release = resolve));
    const sign = jest.fn();
    keyring.syscoinTransaction.signPSBT.mockImplementation(
      async (_psbt: unknown, read: { signal: AbortSignal }) => {
        enter(read.signal);
        await held;
        read.signal.throwIfAborted();
        return sign();
      }
    );
    const signing = wallet.signSyscoinPsbt(
      { psbt: 'external-sign-only' },
      { assertCurrent: () => undefined, signal: approval.signal }
    );
    const reached = await Promise.race([
      entered,
      signing.catch((error: unknown) => error),
    ]);
    approval.abort();
    release();
    await expect(signing).rejects.toThrow(UTXO_SIGNING_CONTEXT_CHANGED);
    expect(reached).toMatchObject({ aborted: true });
    expect(sign).not.toHaveBeenCalled();
  });

  it('classifies a signing rejection before the sender as safe to edit', async () => {
    keyring.syscoinTransaction.signPSBT.mockRejectedValueOnce(
      new Error('Device signing cancelled')
    );
    await expect(
      wallet.signSendAndSaveTransaction({ psbt: 'fixture' }, authorize)
    ).rejects.toMatchObject({
      message: 'Device signing cancelled',
      transactionNotBroadcast: true,
    });
    expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
  });

  it('rejects a real excessive-fee finalized PSBT without invoking the sender', async () => {
    const psbt = syntheticPsbt(BigInt(1130000));
    wallet.verifySyscoinPsbt.mockResolvedValue({
      psbt,
      summary: syntheticSummary(psbt),
    });
    expect(() => psbt.extractTransaction()).toThrow(
      '10272 satoshis per virtual byte'
    );
    (PsbtUtils.fromPali as jest.Mock).mockImplementation((value) =>
      value?.psbt === signedEnvelope().psbt ? psbt : syntheticPsbt(BigInt(1000))
    );

    await expect(
      wallet.signSendAndSaveTransaction({ psbt: 'fixture' }, authorize)
    ).rejects.toMatchObject({
      code: 'UTXO_FEE_RATE_EXCEEDED',
      message:
        'Transaction fee exceeds the wallet safety limit. Lower the fee and try again.',
      transactionNotBroadcast: true,
    });
    expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
    expect(wallet.sendAndSaveTransaction).not.toHaveBeenCalled();
  });

  it('rejects a real unfinalized PSBT without invoking the sender', async () => {
    (PsbtUtils.fromPali as jest.Mock).mockImplementation((value) =>
      syntheticPsbt(BigInt(1000), value?.psbt !== signedEnvelope().psbt)
    );
    await expect(
      wallet.signSendAndSaveTransaction({ psbt: 'fixture' }, authorize)
    ).rejects.toMatchObject({
      message: 'Not finalized',
      transactionNotBroadcast: true,
    });
    expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
  });

  it.each(['wallet', 'dapp'])(
    'keeps a %s POST timeout uncertain without clearing draft navigation',
    async (caller) => {
      const quote =
        caller === 'wallet'
          ? await wallet.getEstimateSysTransactionFee({ amount: '1' })
          : undefined;
      const fetch = jest.mocked(globalThis.fetch);
      const backend = fetch.getMockImplementation()!;
      const timeout = Object.assign(new Error('Network request timed out'), {
        transactionNotBroadcast: true,
      });
      fetch.mockImplementation(async (url, init) => {
        if (init?.method === 'POST') throw timeout;
        return backend(url, init);
      });

      await expect(
        quote
          ? wallet.signSendAndSaveTransaction({
              psbt: quote.psbt,
              ordinaryWalletSend: true,
              utxoFeeReview: quote.utxoFeeReview,
            })
          : wallet.signSendAndSaveTransaction({ psbt: 'fixture' }, authorize)
      ).rejects.toMatchObject({
        code: 'UTXO_SUBMISSION_UNKNOWN',
        message: 'Transaction submission could not be verified.',
        transactionNotBroadcast: false,
        txid: defaultTxid,
      });
      expect(
        fetch.mock.calls.filter(([, init]) => init?.method === 'POST')
      ).toHaveLength(1);
      expect(clearTransactionNavigationState).not.toHaveBeenCalled();
    }
  );

  it('extracts an ordinary finalized PSBT with the fee guard before invoking the sender', async () => {
    const psbt = syntheticPsbt(BigInt(1000));
    const extract = jest.spyOn(psbt, 'extractTransaction');
    (PsbtUtils.fromPali as jest.Mock).mockImplementation((value) =>
      value?.psbt === signedEnvelope().psbt ? psbt : syntheticPsbt(BigInt(1000))
    );
    keyring.syscoinTransaction.sendTransaction.mockImplementationOnce(
      async (...args: Parameters<typeof dispatch>) => {
        expect(extract).toHaveBeenCalledWith();
        return dispatch(...args);
      }
    );
    await expect(
      wallet.signSendAndSaveTransaction({ psbt: 'fixture' }, authorize)
    ).resolves.toEqual({ txid: defaultTxid });
    expect(keyring.syscoinTransaction.sendTransaction).toHaveBeenCalledTimes(1);
  });

  it('keeps automatic polling out of the signed transfer until its one authorized broadcast finishes', async () => {
    const quote = await wallet.getEstimateSysTransactionFee({ amount: '1' });
    wallet.latestUpdate = {};
    const previous = wallet.latestUpdate;
    keyring.syscoinTransaction.sendTransaction.mockImplementationOnce(
      async (...args: Parameters<typeof dispatch>) => {
        await wallet.getLatestUpdateForCurrentAccount(true);
        expect(wallet.latestUpdate).toBe(previous);
        return dispatch(...args);
      }
    );
    await expect(
      wallet.signSendAndSaveTransaction({
        psbt: quote.psbt,
        ordinaryWalletSend: true,
        utxoFeeReview: quote.utxoFeeReview,
      })
    ).resolves.toEqual({ txid: defaultTxid });
    expect(
      jest
        .mocked(globalThis.fetch)
        .mock.calls.filter(([, init]) => init?.method === 'POST')
    ).toHaveLength(1);
    expect(wallet.activeUtxoSpends.size).toBe(0);
  });

  it('returns an acknowledged broadcast after context changes without filing it under another account', async () => {
    keyring.syscoinTransaction.sendTransaction.mockImplementation(
      async (...args: Parameters<typeof dispatch>) => {
        const result = await dispatch(...args);
        state.vault.activeAccount = {
          id: 1,
          type: KeyringAccountType.HDAccount,
        };
        return result;
      }
    );
    await expect(
      wallet.signSendAndSaveTransaction({ psbt: 'fixture' }, authorize)
    ).resolves.toEqual({ txid: defaultTxid });
    expect(wallet.sendAndSaveTransaction).not.toHaveBeenCalled();
  });

  it('serializes a concurrent reservation behind the final read and broadcast', async () => {
    const protectedOutput = {
      txid: '01'.repeat(32),
      vout: 0,
      proTxHash: '02'.repeat(32),
    };
    let finishRead!: () => void;
    let finalRead!: () => void;
    const reachedFinalRead = new Promise<void>((resolve) => {
      finalRead = resolve;
    });
    wallet.getProtectedSentryOutpoints
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockImplementationOnce(async () => {
        const staleSnapshot: unknown[] = [];
        finalRead();
        await new Promise<void>((resolve) => {
          finishRead = resolve;
        });
        return staleSnapshot;
      });
    const reservationScope = {
      walletIdentity: 'xpub-0',
      genesisHash: SENTRY_NETWORKS.mainnet.genesisHash,
    };
    const admission = await captureSentryCollateralAdmission(reservationScope);
    const write = jest.spyOn(chromeStorage, 'setItem');
    const sending = wallet.signSendAndSaveTransaction(
      { psbt: 'fixture' },
      authorize
    );
    await reachedFinalRead;
    const reserving = reserveSentryCollateral({
      ...reservationScope,
      admission,
      reservation: protectedOutput,
      assertCurrent: () => undefined,
    });
    const refused = expect(reserving).rejects.toThrow(
      'changed the Sentry approval'
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(write).not.toHaveBeenCalled();
    finishRead();
    await expect(sending).resolves.toEqual({ txid: defaultTxid });
    await refused;
    expect(keyring.syscoinTransaction.sendTransaction).toHaveBeenCalledTimes(1);
    expect(write).not.toHaveBeenCalled();
  });

  it('serializes signed PSBT disclosure with a concurrent collateral reservation', async () => {
    jest.spyOn(chromeStorage, 'getItems').mockResolvedValue({});
    state.vault.accounts.HDAccount[0].xpub = 'signature-release-first';
    const reservationScope = {
      walletIdentity: 'signature-release-first',
      genesisHash: SENTRY_NETWORKS.mainnet.genesisHash,
    };
    const admission = await captureSentryCollateralAdmission(reservationScope);
    let finishRead!: () => void;
    let reachedRead!: () => void;
    const finalRead = new Promise<void>((resolve) => {
      reachedRead = resolve;
    });
    wallet.getProtectedSentryOutpoints
      .mockResolvedValueOnce([])
      .mockImplementationOnce(async () => {
        reachedRead();
        await new Promise<void>((resolve) => {
          finishRead = resolve;
        });
        return [];
      });
    const write = jest
      .spyOn(chromeStorage, 'setItem')
      .mockResolvedValue(undefined);
    const signing = wallet.signSyscoinPsbt({ psbt: 'fixture' });
    await Promise.race([
      finalRead,
      signing.then(() => {
        throw new Error('Signature escaped before the final read');
      }),
    ]);
    const reserving = reserveSentryCollateral({
      ...reservationScope,
      admission,
      reservation: {
        txid: '01'.repeat(32),
        vout: 0,
        proTxHash: '03'.repeat(32),
      },
      assertCurrent: () => undefined,
    });
    const outcome = reserving.then(
      () => 'reserved',
      (error: Error) => error.message
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    const writesBeforeDisclosure = write.mock.calls.length;
    finishRead();
    await expect(signing).resolves.toEqual(signedEnvelope());
    expect(await outcome).toContain('changed the Sentry approval');
    expect(writesBeforeDisclosure).toBe(0);
    expect(write).not.toHaveBeenCalled();
  });

  it('refuses signed PSBT disclosure when collateral was reserved while the signer ran', async () => {
    jest.spyOn(chromeStorage, 'getItems').mockResolvedValue({});
    jest.spyOn(chromeStorage, 'setItem').mockResolvedValue(undefined);
    state.vault.accounts.HDAccount[0].xpub = 'signature-reservation-first';
    const reservationScope = {
      walletIdentity: 'signature-reservation-first',
      genesisHash: SENTRY_NETWORKS.mainnet.genesisHash,
    };
    const admission = await captureSentryCollateralAdmission(reservationScope);
    let finishSigning!: () => void;
    let signerStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      signerStarted = resolve;
    });
    keyring.syscoinTransaction.signPSBT.mockImplementation(async () => {
      signerStarted();
      await new Promise<void>((resolve) => {
        finishSigning = resolve;
      });
      return signedEnvelope();
    });
    const signing = wallet.signSyscoinPsbt({ psbt: 'fixture' });
    const result = expect(signing).rejects.toThrow('protected Sentry');
    await Promise.race([
      started,
      signing.then(() => {
        throw new Error('Signature escaped before the signer barrier');
      }),
    ]);
    const reservation = {
      txid: '01'.repeat(32),
      vout: 0,
      proTxHash: '04'.repeat(32),
    };
    await reserveSentryCollateral({
      ...reservationScope,
      admission,
      reservation,
      assertCurrent: () => undefined,
    });
    wallet.getProtectedSentryOutpoints.mockResolvedValue([reservation]);
    finishSigning();
    await result;
    expect(
      (await captureSentryCollateralAdmission(reservationScope)).generation
    ).toBe(admission.generation);
  });

  it('does not release a signature or invalidate approvals when the final protection read fails', async () => {
    jest.spyOn(chromeStorage, 'getItems').mockResolvedValue({});
    jest.spyOn(chromeStorage, 'setItem').mockResolvedValue(undefined);
    state.vault.accounts.HDAccount[0].xpub = 'signature-protection-read-failed';
    const reservationScope = {
      walletIdentity: 'signature-protection-read-failed',
      genesisHash: SENTRY_NETWORKS.mainnet.genesisHash,
    };
    const admission = await captureSentryCollateralAdmission(reservationScope);
    wallet.getProtectedSentryOutpoints
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('protection storage unavailable'));
    await expect(wallet.signSyscoinPsbt({ psbt: 'fixture' })).rejects.toThrow(
      'protection storage unavailable'
    );
    expect(
      (await captureSentryCollateralAdmission(reservationScope)).generation
    ).toBe(admission.generation);
    await expect(
      reserveSentryCollateral({
        ...reservationScope,
        admission,
        reservation: {
          txid: '01'.repeat(32),
          vout: 0,
          proTxHash: '05'.repeat(32),
        },
        assertCurrent: () => undefined,
      })
    ).resolves.toBeUndefined();
  });

  it('preserves broadcast acknowledgement when local history saving fails', async () => {
    wallet.sendAndSaveTransaction.mockRejectedValueOnce(
      new Error('storage unavailable')
    );
    await expect(
      wallet.signSendAndSaveTransaction({ psbt: 'fixture' }, authorize)
    ).resolves.toEqual({ txid: defaultTxid });
    expect(wallet.sendAndSaveTransaction).toHaveBeenCalledWith(
      { txid: defaultTxid },
      {
        id: 0,
        type: KeyringAccountType.HDAccount,
        address: 'account-0',
        xpub: 'xpub-0',
      },
      {
        clearNavigation: false,
        localAcknowledgedInputs: {
          accountXpub: 'xpub-0',
          acknowledgedAt: expect.any(Number),
          networkUrl: 'https://rpc-a.invalid',
          outpoints: [`${'01'.repeat(32)}:0`],
        },
      }
    );
  });

  const retainAcknowledgedInput = () => {
    state.vault.accountTransactions.HDAccount[0].syscoin[57] = [
      {
        localAcknowledgedInputs: createUtxoAcknowledgedInputs(
          syntheticPsbt(BigInt(1000)).txInputs,
          { accountXpub: 'xpub-0', networkUrl: 'https://rpc-a.invalid' }
        ),
      },
    ];
  };

  it('does not present a stale ordinary estimate as another confirmation', async () => {
    retainAcknowledgedInput();
    await expect(
      wallet.getEstimateSysTransactionFee({ amount: '1' })
    ).rejects.toMatchObject({
      code: UTXO_NETWORK_CATCHING_UP,
      transactionNotBroadcast: true,
      message: expect.stringContaining('network is still updating'),
    });
    expect(
      keyring.syscoinTransaction.getEstimateSysTransactionFee
    ).toHaveBeenCalledTimes(1);
    expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
    expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
  });

  it.each([
    'endpoint',
    'selection round trip',
    'wallet session',
    'fee',
    'unsigned hash',
    'missing proof',
  ])(
    'refuses a stale or substituted ordinary UTXO quote after %s before parse or signer entry',
    async (change) => {
      const quote = await wallet.getEstimateSysTransactionFee({ amount: '1' });
      expect(quote.utxoFeeReview.approvalTag).toMatch(/^[a-f0-9]{64}$/);
      let review = quote.utxoFeeReview;
      if (change === 'endpoint') {
        state.vault.activeNetwork.url = 'https://rpc-b.invalid';
        state.vaultGlobal.networks.syscoin[57].url =
          state.vault.activeNetwork.url;
      }
      if (change === 'selection round trip')
        wallet.networkRequestGeneration += 1;
      if (change === 'wallet session') wallet.walletSessionGeneration += 1;
      if (change === 'fee') review = { ...review, feeSatoshis: '999' };
      if (change === 'unsigned hash')
        review = { ...review, unsignedHash: '12'.repeat(32) };
      if (change === 'missing proof')
        review = createUtxoFeeReview(syntheticPsbt(BigInt(1000)), '1000');
      jest.mocked(PsbtUtils.fromPali).mockClear();
      wallet.verifySyscoinPsbt.mockClear();
      await expect(
        wallet.signSendAndSaveTransaction({
          psbt: quote.psbt,
          ordinaryWalletSend: true,
          utxoFeeReview: review,
        })
      ).rejects.toMatchObject({
        code: UTXO_SIGNING_CONTEXT_CHANGED,
        transactionNotBroadcast: true,
      });
      expect(PsbtUtils.fromPali).not.toHaveBeenCalled();
      expect(wallet.verifySyscoinPsbt).not.toHaveBeenCalled();
      expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
      expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
    }
  );

  it.each([
    [57, 57, 'sys'],
    [5700, 1, 'tsys'],
  ])(
    'sends the exact ordinary v0 quote through the captured endpoint for chain %i',
    async (chainId, slip44, currency) => {
      selectUtxoNetwork(chainId, slip44, currency);
      const quote = await wallet.getEstimateSysTransactionFee({ amount: '1' });
      await expect(
        wallet.signSendAndSaveTransaction({
          psbt: quote.psbt,
          ordinaryWalletSend: true,
          utxoFeeReview: quote.utxoFeeReview,
        })
      ).resolves.toEqual({ txid: defaultTxid });
      expect(keyring.syscoinTransaction.signPSBT).toHaveBeenCalledTimes(1);
      expect(keyring.syscoinTransaction.sendTransaction).toHaveBeenCalledTimes(
        1
      );
    }
  );

  it('rejects a substituted PSBT with a valid tag before its prevout reads', async () => {
    const quote = await wallet.getEstimateSysTransactionFee({ amount: '1' });
    (PsbtUtils.fromPali as jest.Mock).mockReturnValueOnce(
      syntheticPsbt(BigInt(1000), true, true)
    );
    wallet.verifySyscoinPsbt.mockClear();
    await expect(
      wallet.signSendAndSaveTransaction({
        psbt: quoteEnvelope(syntheticPsbt(BigInt(1000), false, true)),
        ordinaryWalletSend: true,
        utxoFeeReview: quote.utxoFeeReview,
      })
    ).rejects.toMatchObject({
      code: UTXO_SIGNING_CONTEXT_CHANGED,
      transactionNotBroadcast: true,
    });
    expect(wallet.verifySyscoinPsbt).not.toHaveBeenCalled();
    expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
    expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
  });

  it('rejects stale ordinary Confirm before invoking any signer', async () => {
    retainAcknowledgedInput();
    await expect(
      wallet.signSendAndSaveTransaction({
        psbt: quoteEnvelope(syntheticPsbt(BigInt(1000))),
        ordinaryWalletSend: true,
        utxoFeeReview: await reviewedFee(syntheticPsbt(BigInt(1000)), '1000'),
      })
    ).rejects.toMatchObject({
      code: UTXO_NETWORK_CATCHING_UP,
      transactionNotBroadcast: true,
    });
    expect(wallet.verifySyscoinPsbt).not.toHaveBeenCalled();
    expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
    expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
  });

  it('also rejects a competing acknowledgement that arrives during signing', async () => {
    const psbt = syntheticPsbt(BigInt(1000));
    wallet.verifySyscoinPsbt.mockResolvedValue({
      psbt,
      summary: syntheticSummary(psbt),
    });
    keyring.syscoinTransaction.signPSBT.mockImplementationOnce(async () => {
      retainAcknowledgedInput();
      return signedEnvelope();
    });
    await expect(
      wallet.signSendAndSaveTransaction({
        psbt: quoteEnvelope(psbt),
        ordinaryWalletSend: true,
        utxoFeeReview: await reviewedFee(psbt, '1000'),
      })
    ).rejects.toMatchObject({
      code: UTXO_NETWORK_CATCHING_UP,
      transactionNotBroadcast: true,
    });
    expect(keyring.syscoinTransaction.signPSBT).toHaveBeenCalledTimes(1);
    expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
  });

  it('rejects a changed signed transaction even when its fee stayed the same', async () => {
    const psbt = syntheticPsbt(BigInt(1000), false);
    wallet.verifySyscoinPsbt.mockResolvedValue({
      psbt,
      summary: syntheticSummary(psbt),
    });
    (PsbtUtils.fromPali as jest.Mock).mockImplementation((value) =>
      value?.psbt === signedEnvelope().psbt
        ? syntheticPsbt(BigInt(1000), true, true)
        : psbt
    );
    await expect(
      wallet.signSendAndSaveTransaction({
        psbt: quoteEnvelope(psbt),
        ordinaryWalletSend: true,
        utxoFeeReview: await reviewedFee(psbt, '1000'),
      })
    ).rejects.toMatchObject({
      code: 'UTXO_QUOTE_FEE_CHANGED',
      transactionNotBroadcast: true,
    });
    expect(keyring.syscoinTransaction.signPSBT).toHaveBeenCalledTimes(1);
    expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
  });

  it('rejects altered final bytes even when the signed PSBT retains the attested hash and fee', async () => {
    const psbt = syntheticPsbt(BigInt(1000), false);
    const signed = syntheticPsbt(BigInt(1000));
    const altered = signed.extractTransaction().clone();
    altered.outs[0]!.value -= BigInt(1);
    jest.spyOn(signed, 'extractTransaction').mockReturnValue(altered);
    wallet.verifySyscoinPsbt.mockResolvedValue({
      psbt,
      summary: syntheticSummary(psbt),
    });
    (PsbtUtils.fromPali as jest.Mock).mockImplementation((value) =>
      value?.psbt === signedEnvelope().psbt ? signed : psbt
    );
    await expect(
      wallet.signSendAndSaveTransaction({
        psbt: quoteEnvelope(psbt),
        ordinaryWalletSend: true,
        utxoFeeReview: await reviewedFee(psbt, '1000'),
      })
    ).rejects.toMatchObject({
      code: 'UTXO_QUOTE_FEE_CHANGED',
      transactionNotBroadcast: true,
    });
    expect(keyring.syscoinTransaction.signPSBT).toHaveBeenCalledTimes(1);
    expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch).toHaveBeenCalledWith(
      'https://rpc-a.invalid/api/v2/utxo/xpub-0',
      expect.objectContaining({ method: 'GET' })
    );
  });

  it('does not apply the ordinary Send fence to externally approved RBF PSBTs', async () => {
    retainAcknowledgedInput();
    const replacement = syntheticPsbt(BigInt(2000), true, true);
    wallet.verifySyscoinPsbt.mockResolvedValue({
      psbt: replacement,
      summary: syntheticSummary(replacement),
    });
    (PsbtUtils.fromPali as jest.Mock).mockImplementation(() => replacement);
    const expectedContext = wallet.captureUtxoSigningContext().context;
    await expect(
      wallet.signSendAndSaveTransaction(
        { psbt: 'replacement', expectedContext },
        authorize
      )
    ).resolves.toEqual({ txid: replacement.extractTransaction().getId() });
    expect(keyring.syscoinTransaction.signPSBT).toHaveBeenCalledTimes(1);
    expect(keyring.syscoinTransaction.sendTransaction).toHaveBeenCalledTimes(1);
  });

  it('does not change the externally approved sign-only PSBT path', async () => {
    retainAcknowledgedInput();
    await expect(
      wallet.signSyscoinPsbt({ psbt: 'external-sign-only' })
    ).resolves.toEqual(signedEnvelope());
    expect(keyring.syscoinTransaction.signPSBT).toHaveBeenCalledTimes(1);
    expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
  });

  it('keeps PoDA sign-only consent and refuses submission before requesting a signer', async () => {
    const psbt = syntheticPsbt(BigInt(1000), false);
    psbt.setVersion(137);
    wallet.verifySyscoinPsbt.mockResolvedValue({
      psbt,
      summary: syntheticSummary(psbt),
    });
    (PsbtUtils.fromPali as jest.Mock).mockReturnValue(psbt);
    await expect(
      wallet.signSendAndSaveTransaction({ psbt: 'poda' }, authorize)
    ).rejects.toMatchObject({
      message: 'This wallet can sign PoDA PSBTs for external submission',
      transactionNotBroadcast: true,
    });
    expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
    await expect(
      wallet.signSyscoinPsbt({ psbt: 'poda' }, authorize)
    ).resolves.toEqual(signedEnvelope());
    expect(keyring.syscoinTransaction.signPSBT).toHaveBeenCalledTimes(1);
    expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
  });

  it('returns an ACK without saving old metadata into a replacement wallet session', async () => {
    keyring.syscoinTransaction.sendTransaction.mockImplementationOnce(
      async (...args: Parameters<typeof dispatch>) => {
        const result = await dispatch(...args);
        wallet.walletSessionGeneration += 1;
        state.vault.accounts.HDAccount[0] = {
          address: 'replacement-wallet',
          xpub: 'replacement-wallet-xpub',
        };
        return result;
      }
    );
    await expect(
      wallet.signSendAndSaveTransaction({ psbt: 'fixture' }, authorize)
    ).resolves.toEqual({ txid: defaultTxid });
    expect(wallet.sendAndSaveTransaction).not.toHaveBeenCalled();
  });
});
