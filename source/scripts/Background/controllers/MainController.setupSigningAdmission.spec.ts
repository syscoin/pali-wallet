jest.unmock('syscoinjs-lib');
jest.mock('..', () => ({
  getController: jest.fn(),
  notificationManager: { cleanup: jest.fn() },
}));
jest.mock('./providers/walletHttpIdentity', () => ({
  withWalletBackend: (_endpoint: string, read: () => Promise<unknown>) =>
    read(),
}));
jest.mock('./providers/patchFetchWithPaliHeaders', () => ({
  patchFetchWithPaliHeaders: jest.fn(),
}));
jest.mock('@sidhujag/sysweb3-keyring', () => ({
  KeyringManager: jest.fn(),
  CustomJsonRpcProvider: jest.fn(),
  PsbtUtils: {
    toPali: jest.fn((psbt) =>
      jest
        .requireActual('@sidhujag/sysweb3-keyring/cjs/utils/psbt.js')
        .PsbtUtils.toPali(psbt)
    ),
  },
  readPublicSyscoinFee: jest.fn(async () => 0.000001),
}));
jest.mock('./walletRecovery', () => ({
  runWalletSetup: jest.fn(),
}));
jest.mock('utils/slhDsa', () => ({
  cancelSLHDSAWorkerInOffscreen: jest.fn(async () => undefined),
  clearRuntimeSLHDSAStates: jest.fn(),
  clearSLHDSAPublicPrecomputeCache: jest.fn(async () => undefined),
  clearSLHDSAXmssTreeCache: jest.fn(async () => undefined),
}));
jest.mock('utils/navigationState', () => ({
  clearNavigationState: jest.fn(async () => undefined),
  clearTransactionNavigationState: jest.fn(async () => undefined),
}));
jest.mock('utils/evmCallBlacklist', () => ({
  getBlacklistTargetsForEvmCallWithContractType: jest.fn(async () => []),
}));
jest.mock('state/store', () => ({
  __esModule: true,
  default: { getState: () => mockState, dispatch: jest.fn() },
}));

import { webcrypto } from 'crypto';
import { utils as syscoinUtils } from 'syscoinjs-lib';

import { createExtensionEvmNetworks } from '../../../shared/evmNetworks';
import { AsyncMutex } from 'utils/asyncMutex';
import { chromeStorage } from 'utils/storageAPI';

import MainController from './MainController';
import { runWalletSetup } from './walletRecovery';

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
let mockState: any;

describe('wallet setup signing capability admission', () => {
  let wallet: any;
  let keyring: any;

  beforeEach(() => {
    jest.clearAllMocks();
    Object.defineProperty(global, 'crypto', {
      value: webcrypto,
      configurable: true,
    });
    mockState = {
      vault: {
        isBitcoinBased: true,
        activeAccount: { id: 0, type: 'HDAccount' },
        accounts: {
          HDAccount: {
            0: { id: 0, address: 'public-address', xpub: 'public-xpub' },
          },
        },
        activeNetwork: {
          kind: 'syscoin',
          chainId: 57,
          slip44: 57,
          utxoBackendChain: 'main',
          currency: 'sys',
          url: 'https://example.invalid',
        },
      },
      vaultGlobal: { activeSlip44: 57 },
    };
    mockState.vaultGlobal.networks = {
      syscoin: { 57: { ...mockState.vault.activeNetwork } },
    };
    keyring = {
      isUnlocked: jest.fn(() => true),
      encryptPrivateRecord: jest.fn(),
      decryptPrivateRecord: jest.fn(),
      getSeed: jest.fn(async () => 'synthetic seed fixture'),
      getPrivateKeyByAccountId: jest.fn(
        async () => 'synthetic private-key fixture'
      ),
      syscoinTransaction: {
        signPSBT: jest.fn(async () => 'signed fixture'),
        sendTransaction: jest.fn(),
      },
      ethereumTransaction: {
        web3Provider: { getBlockNumber: jest.fn() },
        ethSign: jest.fn(),
      },
    };
    wallet = Object.create(MainController.prototype);
    wallet.walletSessionGeneration = 0;
    wallet.walletStateGeneration = 0;
    wallet.isCreatingWallet = false;
    wallet.isResettingWallet = false;
    wallet.recoveryJournalPending = false;
    wallet.authenticationMutex = new AsyncMutex();
    wallet.getActiveKeyring = jest.fn(() => keyring);
    wallet.walletRecoveryContext = jest.fn(() => ({}));
    wallet.verifySyscoinPsbt = jest.fn(async () => ({
      psbt: { txOutputs: [] },
      summary: { inputScripts: [] },
    }));
    wallet.getProtectedSentryOutpoints = jest.fn().mockResolvedValue([]);
    wallet.checkRateLimit = jest.fn(async () => 0);
    wallet.resetRateLimit = jest.fn(async () => undefined);
  });

  it('refuses a retired UserOperation submission before reading custody', async () => {
    const assertCurrent = jest.fn();
    const submit = jest.fn();
    wallet.smartAccount = { submitSmartAccountExecution: submit };
    await expect(
      wallet.submitSmartAccountExecution(
        {},
        {
          kind: 'document',
          signal: new AbortController().signal,
          assertCurrent,
        }
      )
    ).rejects.toMatchObject({ transactionNotBroadcast: true });
    expect(assertCurrent).not.toHaveBeenCalled();
    expect(wallet.getActiveKeyring).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([async () => undefined, () => true, false])(
    'rejects non-synchronous owner-signing approval guards',
    async (guard) => {
      await expect(
        wallet.signSmartAccountOperationOwnerInternal(
          'required-prepared-context',
          { id: 0, type: 'HDAccount' },
          guard
        )
      ).rejects.toThrow(/guard (must be synchronous|is not a function)/);
      expect(keyring.ethereumTransaction.ethSign).not.toHaveBeenCalled();
    }
  );

  it('rejects an old approval while initialization exposes an unlocked keyring before commit', async () => {
    // Public bytes only: the custody signer remains mocked, while SDK envelope
    // conversion and the shared pre/post-signing review guards run normally.
    const psbt = new syscoinUtils.bitcoinjs.Psbt();
    const script = Buffer.from('0014' + '11'.repeat(20), 'hex');
    psbt.addInput({
      hash: Buffer.alloc(32, 1),
      index: 0,
      witnessUtxo: { script, value: BigInt(10000) },
    });
    psbt.addOutput({ script, value: BigInt(9000) });
    const envelope = jest
      .requireActual('@sidhujag/sysweb3-keyring/cjs/utils/psbt.js')
      .PsbtUtils.toPali(psbt);
    wallet.verifySyscoinPsbt.mockResolvedValue({
      psbt,
      summary: { inputScripts: [script], feeSatoshis: '1000' },
    });
    keyring.syscoinTransaction.signPSBT.mockImplementation(
      async (
        _params: unknown,
        read: { assertCurrent(): void; signal: AbortSignal }
      ) => {
        expect(read.signal.aborted).toBe(false);
        read.assertCurrent();
        return envelope;
      }
    );
    const initialized = deferred();
    const commit = deferred();
    jest.mocked(runWalletSetup).mockImplementation(async () => {
      wallet.walletSessionGeneration += 1;
      wallet.walletStateGeneration += 1;
      initialized.resolve();
      await commit.promise;
    });
    const recovery = wallet.recoverWalletFromSeed(
      'password fixture',
      'seed fixture',
      'ticket fixture'
    );
    await initialized.promise;
    expect(wallet.isUnlocked()).toBe(true);
    expect(wallet.getWalletSetupStatus()).toBe('busy');
    try {
      await expect(wallet.signSyscoinPsbt({ psbt: envelope })).rejects.toThrow(
        'Wallet setup'
      );
      expect(wallet.verifySyscoinPsbt).not.toHaveBeenCalled();
      expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
    } finally {
      commit.resolve();
      await recovery;
    }
    await expect(wallet.signSyscoinPsbt({ psbt: envelope })).resolves.toEqual(
      envelope
    );
    expect(wallet.verifySyscoinPsbt).toHaveBeenCalledTimes(1);
    const read = wallet.verifySyscoinPsbt.mock.calls[0][1];
    expect(wallet.verifySyscoinPsbt).toHaveBeenCalledWith(envelope, read);
    expect(keyring.syscoinTransaction.signPSBT).toHaveBeenCalledTimes(1);
    expect(keyring.syscoinTransaction.signPSBT).toHaveBeenCalledWith(
      { psbt: envelope },
      read
    );
    expect(read.signal.aborted).toBe(true);
    expect(keyring.syscoinTransaction.sendTransaction).not.toHaveBeenCalled();
  });

  it.each(['isCreatingWallet', 'isResettingWallet', 'recoveryJournalPending'])(
    'blocks SDK signing delegates and secret exports while %s is set',
    async (flag) => {
      wallet[flag] = true;
      expect(() => wallet.ethereumTransaction).toThrow('Wallet setup');
      expect(wallet.syscoinTransaction).toBeUndefined();
      await expect(wallet.getSeed('password fixture')).rejects.toThrow(
        'Wallet setup'
      );
      await expect(
        wallet.getPrivateKeyByAccountId(0, 'HDAccount', 'password fixture')
      ).rejects.toThrow('Wallet setup');
      expect(keyring.getSeed).not.toHaveBeenCalled();
      expect(keyring.getPrivateKeyByAccountId).not.toHaveBeenCalled();
      expect(wallet.isUnlocked()).toBe(true);
    }
  );

  it('keeps ordinary locked public SDK reads and committed signing available', async () => {
    keyring.isUnlocked.mockReturnValue(false);
    expect(wallet.ethereumTransaction.web3Provider).toBe(
      keyring.ethereumTransaction.web3Provider
    );
    expect(wallet.syscoinTransaction).toBeUndefined();
    await expect(wallet.getRecommendedFee()).resolves.toBe(0.000001);
    keyring.isUnlocked.mockReturnValue(true);
    await expect(wallet.getSeed('password fixture')).resolves.toBe(
      'synthetic seed fixture'
    );
  });

  it('reports unavailable fee reads without guessing a rate on either family', async () => {
    const readFee = jest.requireMock(
      '@sidhujag/sysweb3-keyring'
    ).readPublicSyscoinFee;
    readFee.mockRejectedValueOnce(Error('offline'));
    await expect(wallet.getRecommendedFee()).rejects.toMatchObject({
      code: -32603,
      message: 'Fee estimate unavailable',
    });
    mockState.vault.isBitcoinBased = false;
    mockState.vault.activeNetwork = {
      kind: 'ethereum',
      chainId: 1,
      slip44: 60,
      url: 'https://evm.example',
    };
    keyring.ethereumTransaction.getRecommendedGasPrice = jest
      .fn()
      .mockRejectedValueOnce(Error('offline'));
    await expect(wallet.getRecommendedFee()).rejects.toMatchObject({
      code: -32603,
      message: 'Fee estimate unavailable',
    });
  });

  it('preserves a changed-context error through the shared fee error policy', async () => {
    jest
      .requireMock('@sidhujag/sysweb3-keyring')
      .readPublicSyscoinFee.mockImplementationOnce(async () => {
        mockState.vault.activeNetwork.url = 'https://replacement.example';
        throw Error('offline');
      });
    await expect(wallet.getRecommendedFee()).rejects.toThrow(/context/i);
  });

  it.each([false, true])(
    'keeps retired EVM routes closed before SDK access (recovery pending=%s)',
    async (pending) => {
      wallet.recoveryJournalPending = pending;
      mockState.vault.activeNetwork = createExtensionEvmNetworks()[1];
      expect(wallet.registerSmartAccountOnChain).toBeUndefined();
      for (const attempt of [
        () => wallet.deploySmartAccountInfrastructure(),
        () => wallet.submitSmartAccountExecution({}),
        () =>
          wallet.sendAndSaveEthTransaction({}, false, undefined, undefined, {
            assertCurrentContext: () => undefined,
          }),
      ]) {
        await expect(Promise.resolve().then(attempt)).rejects.toMatchObject({
          transactionNotBroadcast: true,
        });
      }
      expect(wallet.getActiveKeyring).not.toHaveBeenCalled();
    }
  );

  it('rejects a setup transition after PSBT verification before calling any signer', async () => {
    let verified!: (value: any) => void;
    wallet.verifySyscoinPsbt.mockImplementation(
      () =>
        new Promise((resolve) => {
          verified = resolve;
        })
    );
    const signing = wallet.signSyscoinPsbt({ psbt: 'approval fixture' });
    const rejection = expect(signing).rejects.toThrow(
      'PALI_PSBT_SIGNING_CONTEXT_CHANGED'
    );
    wallet.recoveryJournalPending = true;
    verified({ psbt: 'verified fixture' });
    await rejection;
    expect(keyring.syscoinTransaction.signPSBT).not.toHaveBeenCalled();
  });

  it.each([
    ['speedUpEvmTransaction', ['hash', false, 1]],
    ['cancelEvmTransaction', ['hash']],
    ['sendAndSaveTokenTransaction', ['ERC20', {}]],
    ['signSendAndSaveTransaction', [{ psbt: 'fixture' }]],
    [
      'signSmartAccountPreparedOwner',
      ['required-prepared-context', { id: 0, type: 'HDAccount' }],
    ],
    ['startSLHDSASmartAccountValidatorSetup', [{ accountId: 0 }]],
    ['provisionSLHDSASmartAccountValidator', [{ accountId: 0 }]],
    ['deriveSLHDSASetupSecretForAccount', [{ accountIndex: 0 }]],
    ['signSLHDSAActionHash', [{}]],
    ['signSLHDSARecoveryTargetActionHash', [{}]],
    ['submitSmartAccountGuardianPolicyTransaction', [{}]],
    ['submitSmartAccountGuardianStartRecovery', [{}]],
    ['submitPreparedSmartAccountGuardianStartRecovery', [{}]],
    ['finalizeSmartAccountGuardianRecovery', [{}]],
  ])(
    'rejects %s before privileged delegates while a failed recovery journal remains',
    async (method, args) => {
      wallet.recoveryJournalPending = true;
      const errors = jest.spyOn(console, 'error').mockImplementation();
      try {
        await expect(
          Promise.resolve().then(() =>
            wallet[method as string](...(args as any[]))
          )
        ).rejects.toThrow('Wallet setup');
        expect(wallet.getActiveKeyring).not.toHaveBeenCalled();
      } finally {
        errors.mockRestore();
      }
    }
  );

  it('blocks later use of captured SLH session crypto and network mutation before setup state changes', async () => {
    const crypto = wallet.getSLHDSASessionStateCrypto();
    wallet.getActiveKeyring.mockClear();
    wallet.networkRequestGeneration = 7;
    wallet.recoveryJournalPending = true;
    await expect(
      crypto.decrypt('encrypted fixture', 'fixture')
    ).rejects.toThrow('Wallet setup');
    await expect(
      crypto.encrypt('plaintext fixture', 'fixture')
    ).rejects.toThrow('Wallet setup');
    await expect(
      wallet.setActiveNetwork(createExtensionEvmNetworks()[1])
    ).rejects.toThrow('Wallet setup');
    expect(wallet.networkRequestGeneration).toBe(7);
    expect(wallet.getActiveKeyring).not.toHaveBeenCalled();
  });
  it('waits for every dispatched reset deletion before permitting rollback writes', async () => {
    const original = { saved: 'original public wallet state' };
    const records: any = { state: original, 'state-vault-60': { saved: true } };
    const batchStarted = deferred();
    let finishDeletion!: () => void;
    const get = jest
      .spyOn(chrome.storage.local, 'get')
      .mockImplementation((_keys: any, callback: any) =>
        callback({ ...records })
      );
    const remove = jest
      .spyOn(chrome.storage.local, 'remove')
      .mockImplementation((keys: any, callback: any) => {
        const key = keys[0];
        if (key === 'state')
          finishDeletion = () => {
            delete records.state;
            callback();
          };
        else if (key === 'state-vault-60') {
          (chrome.runtime as any).lastError = {
            message: 'native deletion failed',
          };
          callback();
          delete (chrome.runtime as any).lastError;
          batchStarted.resolve();
        } else {
          delete records[key];
          callback();
        }
      });
    const write = jest
      .spyOn(chrome.storage.local, 'set')
      .mockImplementation((items: any, callback: any) => {
        Object.assign(records, items);
        callback();
      });
    const log = jest.spyOn(console, 'error').mockImplementation();
    Object.assign(wallet, {
      keyrings: new Map(),
      cancellablePromises: {},
      assetUpdateRequestId: 0,
      clearAllTimers: jest.fn(),
      stopAllRapidPolling: jest.fn(),
      disposeAllKeyrings: jest.fn(),
      cleanupPersistentProviders: jest.fn(),
      cancelActiveBalanceUpdate: jest.fn(),
      stopAutoLockTimer: jest.fn(async () => undefined),
    });
    let returned = false;
    const reset = wallet.resetWalletState();
    const rollback = reset.then(
      () => {
        throw new Error('Failed reset deletion must reject before rollback');
      },
      async (error: unknown) => {
        expect(error).toEqual(
          expect.objectContaining({ message: 'native deletion failed' })
        );
        returned = true;
        await chromeStorage.setItem('state', original);
      }
    );
    try {
      await batchStarted.promise;
      for (let step = 0; step < 10; step += 1) await Promise.resolve();
      expect(returned).toBe(false);
      expect(wallet.isResettingWallet).toBe(true);
      finishDeletion();
      await rollback;
      expect(returned).toBe(true);
      expect(records.state).toEqual(original);
      expect(wallet.isResettingWallet).toBe(false);
      expect(log).toHaveBeenCalledWith(
        '[MainController] Error clearing slip44 vault states during reset:',
        expect.objectContaining({ message: 'native deletion failed' })
      );
    } finally {
      finishDeletion?.();
      await rollback;
      get.mockRestore();
      remove.mockRestore();
      write.mockRestore();
      log.mockRestore();
    }
  });
});
