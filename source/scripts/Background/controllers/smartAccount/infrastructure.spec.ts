jest.mock('state/store', () => ({
  __esModule: true,
  default: { getState: jest.fn(), dispatch: jest.fn() },
}));
jest.mock('utils/security/blacklistService', () => ({ blacklistService: {} }));
jest.mock('utils/storageAPI', () => ({
  chromeStorage: { getItem: jest.fn(), setItem: jest.fn() },
}));
jest.mock('utils/smartAccount/deployment', () => {
  throw Error('Reading prior deployments must not load contract bytecode');
});
jest.mock('utils/smartAccount/deploymentMetadata', () => ({
  ...jest.requireActual('utils/smartAccount/deploymentMetadata'),
  PALI_INFRASTRUCTURE_METADATA: [
    {
      id: 'accountImplementation',
      address: '0x0000000000000000000000000000000000000001',
      displayName: 'Implementation',
    },
    {
      id: 'factory',
      address: '0x0000000000000000000000000000000000000002',
      displayName: 'Factory',
    },
  ],
}));

import store from 'state/store';
import { INetworkType, KeyringAccountType } from 'types/network';
import { PALI_CREATE2_DEPLOYER_ADDRESS } from 'utils/smartAccount';
import { chromeStorage } from 'utils/storageAPI';

import SmartAccountController from './index';
import { infrastructureJournalStorageKey } from './infrastructureJournal';

const networkContext = { chainId: 1, url: 'https://chain-a.example' };
const journalKey = infrastructureJournalStorageKey(networkContext);
const networkKey = networkContext.chainId;

const implementation = '0x0000000000000000000000000000000000000001';
const factory = '0x0000000000000000000000000000000000000002';
const hash = (number: number) => `0x${number.toString(16).padStart(64, '0')}`;

describe('smart-account infrastructure history', () => {
  let state: any;
  let controller: any;
  let provider: any;
  let transaction: any;
  let deps: any;
  let codes: Record<string, string>;
  let receipts: Record<string, any>;
  let journalStorage: Record<string, any>;
  let head: { hash: string; number: string };

  const retain = (
    knownHash = true,
    payerAddress = state.vault.accounts.HDAccount[0].address,
    nonce = 0
  ) => {
    const pending = {
      contractId: 'accountImplementation',
      rpcUrl: networkContext.url,
      attemptId: hash(99),
      ...(knownHash ? { transactionHash: hash(1) } : {}),
      payerAddress,
      nonce,
    };
    journalStorage[journalKey] = pending;
    return pending;
  };

  beforeEach(() => {
    jest.useFakeTimers();
    head = { number: '0x1', hash: hash(100) };
    journalStorage = {};
    (chromeStorage.getItem as jest.Mock).mockImplementation(
      async (key) => journalStorage[key] ?? null
    );
    (chromeStorage.setItem as jest.Mock).mockImplementation(
      async (key, value) => {
        journalStorage[key] = value;
      }
    );
    codes = {
      [PALI_CREATE2_DEPLOYER_ADDRESS]: '0x11',
      [implementation]: '0x',
      [factory]: '0x',
    };
    receipts = {};
    state = {
      vaultGlobal: { activeSlip44: 60 },
      vault: {
        isBitcoinBased: false,
        activeNetwork: {
          chainId: 1,
          url: 'https://chain-a.example',
          kind: INetworkType.Ethereum,
        },
        activeAccount: { id: 0, type: KeyringAccountType.HDAccount },
        accounts: {
          HDAccount: {
            0: { id: 0, address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
          },
        },
        accountTransactions: { HDAccount: { 0: { ethereum: { 1: [] } } } },
      },
    };
    (store.getState as jest.Mock).mockImplementation(() => state);
    provider = {
      verifyConfiguredChainId: jest.fn().mockResolvedValue(undefined),
      sendFresh: jest.fn(async () => ({ ...head })),
      sendBatch: jest.fn(async (_method, addresses) =>
        addresses.map(([address]: [string]) => codes[address])
      ),
      getCode: jest.fn(async (address) => codes[address]),
      send: jest.fn(async (method, params) =>
        method === 'eth_getBlockByNumber'
          ? { number: '0x1', hash: hash(100) }
          : method === 'eth_getTransactionCount'
          ? '0x0'
          : codes[params[0]]
      ),
      getTransactionReceipt: jest.fn(
        async (txHash) => receipts[txHash] || null
      ),
    };
    transaction = { web3Provider: provider };
    deps = {
      getEthereumTransaction: () => transaction,
      getWalletSessionGeneration: () => 0,
      sendAndSaveEthTransaction: jest.fn(),
    };
    controller = new SmartAccountController(deps);
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it.each([false, true])(
    'blocks another RPC alias after an ambiguous broadcast across restart (known hash: %s)',
    async (knownHash) => {
      state.vault.activeNetwork.url = 'https://alias-b.example';
      await controller.getSmartAccountInfrastructureStatus();
      state.vault.activeNetwork.url = networkContext.url;
      const original = retain(knownHash);
      // Alias B sees the SAME chain's pending nonce and absent runtime code.
      state.vault.activeNetwork.url = 'https://alias-b.example';
      provider.send.mockImplementation(async (method, params) =>
        method === 'eth_getTransactionCount'
          ? params[1] === 'pending'
            ? '0x1'
            : '0x0'
          : codes[params[0]]
      );
      provider.getTransactionReceipt.mockClear();
      provider.send.mockClear();
      await expect(
        controller.getSmartAccountInfrastructureStatus()
      ).resolves.toMatchObject({ pending: original });
      const restarted = new SmartAccountController(deps);
      await expect(
        restarted.getSmartAccountInfrastructureStatus(true)
      ).resolves.toMatchObject({ pending: original });
      expect(provider.getTransactionReceipt).not.toHaveBeenCalled();
      expect(provider.send).not.toHaveBeenCalled();
      expect(deps.sendAndSaveEthTransaction).not.toHaveBeenCalled();
      expect(journalStorage[journalKey]).toEqual(original);

      state.vault.activeNetwork.url = networkContext.url;
      if (knownHash) receipts[hash(1)] = { hash: hash(1), status: 0 };
      else provider.send.mockResolvedValue('0x1');
      await expect(
        restarted.getSmartAccountInfrastructureStatus(true)
      ).resolves.not.toHaveProperty('pending');
      expect(journalStorage[journalKey]).toBeNull();
    }
  );

  it('refreshes cached code on a new canonical block and separates RPC endpoints', async () => {
    expect(
      (await controller.getSmartAccountInfrastructureStatus()).missing
    ).toHaveLength(2);
    codes[implementation] = '0x11';
    expect(
      (await controller.getSmartAccountInfrastructureStatus()).missing
    ).toHaveLength(2);
    await jest.advanceTimersByTimeAsync(5001);
    head = { number: '0x2', hash: hash(101) };
    expect(
      (await controller.getSmartAccountInfrastructureStatus()).missing
    ).toEqual(['factory']);
    codes[factory] = '0x11';
    state.vault.activeNetwork.url = 'https://other-rpc.example';
    expect((await controller.getSmartAccountInfrastructureStatus()).ready).toBe(
      true
    );
  });

  it.each(['code', 'receipt', 'nonce'])(
    'does not settle another RPC fork pending deployment using its %s evidence',
    async (evidence) => {
      const originalPending = retain();
      state.vault.activeNetwork.url = 'https://fork-b.example';
      if (evidence === 'code') codes[implementation] = '0x11';
      if (evidence === 'receipt')
        receipts[hash(1)] = { status: 0, hash: hash(1) };
      if (evidence === 'nonce') provider.send.mockResolvedValue('0x9');
      await controller.getSmartAccountInfrastructureStatus(true);
      expect(journalStorage[journalKey]).toEqual(originalPending);

      state.vault.activeNetwork.url = 'https://chain-a.example';
      codes[implementation] = '0x';
      receipts[hash(1)] = null;
      provider.send.mockImplementation(async (method, params) =>
        method === 'eth_getTransactionCount' ? '0x0' : codes[params[0]]
      );
      const restarted = new SmartAccountController(deps);
      await expect(
        restarted.getSmartAccountInfrastructureStatus(true)
      ).resolves.toMatchObject({
        pending: { transactionHash: hash(1) },
      });
      expect(deps.sendAndSaveEthTransaction).not.toHaveBeenCalled();
    }
  );

  it('retains an unscoped legacy journal without probing or settling it on the selected RPC', async () => {
    const legacy = {
      contractId: 'accountImplementation',
      transactionHash: hash(1),
      nonce: 0,
      payerAddress: state.vault.accounts.HDAccount[0].address,
    };
    journalStorage['pali.infrastructure.pending.v1.1'] = legacy;
    codes[implementation] = '0x11';
    receipts[hash(1)] = { status: 1, hash: hash(1) };
    provider.send.mockResolvedValue('0x9');
    await expect(
      controller.getSmartAccountInfrastructureStatus(true)
    ).resolves.toMatchObject({
      pending: legacy,
    });
    expect(journalStorage['pali.infrastructure.pending.v1.1']).toEqual(legacy);
    expect(provider.getTransactionReceipt).not.toHaveBeenCalled();
    expect(provider.send).not.toHaveBeenCalled();
    expect(deps.sendAndSaveEthTransaction).not.toHaveBeenCalled();
  });

  it.each([undefined, null, '', 3])(
    'retains unscoped historical attempts without using current-fork evidence (RPC: %s)',
    async (rpcUrl) => {
      state.vault.accountTransactions.HDAccount[0].ethereum[1] = [
        {
          smartAccountInfrastructureDeployment: true,
          smartAccountInfrastructureId: 'accountImplementation',
          smartAccountInfrastructureRpcUrl: rpcUrl,
          hash: hash(1),
        },
      ];
      codes[implementation] = '0x11';
      receipts[hash(1)] = { status: 1, hash: hash(1) };
      await expect(
        controller.getSmartAccountInfrastructureStatus(true)
      ).resolves.toMatchObject({
        pending: { transactionHash: hash(1) },
      });
      expect(provider.getTransactionReceipt).not.toHaveBeenCalled();
      expect(deps.sendAndSaveEthTransaction).not.toHaveBeenCalled();
    }
  );

  it('blocks but does not probe another RPC historical deployment on the same chain', async () => {
    state.vault.accountTransactions.HDAccount[0].ethereum[1] = [
      {
        smartAccountInfrastructureDeployment: true,
        smartAccountInfrastructureId: 'accountImplementation',
        smartAccountInfrastructureRpcUrl: 'https://fork-b.example',
        hash: hash(1),
      },
    ];
    await expect(
      controller.getSmartAccountInfrastructureStatus(true)
    ).resolves.toMatchObject({
      pending: { transactionHash: hash(1), rpcUrl: 'https://fork-b.example' },
    });
    expect(provider.getTransactionReceipt).not.toHaveBeenCalled();
    expect(deps.sendAndSaveEthTransaction).not.toHaveBeenCalled();
  });

  it('keeps unknown unscoped history pending before catalogue filtering without probing it', async () => {
    state.vault.accountTransactions.HDAccount[0].ethereum[1] = [
      {
        smartAccountInfrastructureDeployment: true,
        smartAccountInfrastructureId: 'future-contract',
        hash: hash(1),
      },
    ];
    codes[implementation] = codes[factory] = '0x11';
    await expect(
      controller.getSmartAccountInfrastructureStatus(true)
    ).resolves.toMatchObject({
      pending: { contractId: 'future-contract', transactionHash: hash(1) },
    });
    expect(provider.getTransactionReceipt).not.toHaveBeenCalled();
    expect(provider.send).not.toHaveBeenCalled();
    expect(deps.sendAndSaveEthTransaction).not.toHaveBeenCalled();
  });

  it('rejects malformed code probes instead of treating them as missing deployments', async () => {
    provider.sendBatch.mockResolvedValue([null]);
    provider.getCode.mockResolvedValue(undefined);
    await expect(
      controller.getSmartAccountInfrastructureStatus(true)
    ).rejects.toThrow('Invalid infrastructure code response');
    expect(deps.sendAndSaveEthTransaction).not.toHaveBeenCalled();
  });

  it('recovers a pending hash on a different selected account after restart', async () => {
    retain();
    state.vault.activeAccount = { id: 7, type: KeyringAccountType.Imported };
    state.vault.accounts.Imported = {
      7: { id: 7, address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' },
    };
    const restarted = new SmartAccountController(deps);
    await expect(
      restarted.getSmartAccountInfrastructureStatus(true)
    ).resolves.toMatchObject({
      pending: { transactionHash: hash(1) },
    });
    expect(deps.sendAndSaveEthTransaction).not.toHaveBeenCalled();
  });

  it('recovers a journaled broadcast after restart even when no current-vault history was saved', async () => {
    journalStorage[journalKey] = {
      contractId: 'accountImplementation',
      rpcUrl: networkContext.url,
      transactionHash: hash(9),
    };
    await expect(
      controller.getSmartAccountInfrastructureStatus(true)
    ).resolves.toMatchObject({
      pending: {
        contractId: 'accountImplementation',
        rpcUrl: networkContext.url,
        transactionHash: hash(9),
      },
    });
    expect(deps.sendAndSaveEthTransaction).not.toHaveBeenCalled();
  });

  it('reconciles an unknown reservation after restart when code appears', async () => {
    retain(false);
    const restarted = new SmartAccountController(deps);
    await expect(
      restarted.getSmartAccountInfrastructureStatus(true)
    ).resolves.toMatchObject({
      pending: { contractId: 'accountImplementation' },
    });
    expect(deps.sendAndSaveEthTransaction).not.toHaveBeenCalled();
    codes[implementation] = '0x11';
    head = { number: '0x2', hash: hash(101) };
    await expect(
      restarted.getSmartAccountInfrastructureStatus(true)
    ).resolves.not.toHaveProperty('pending');
    expect(journalStorage[journalKey]).toBeNull();
    expect(deps.sendAndSaveEthTransaction).not.toHaveBeenCalled();
  });

  it.each([KeyringAccountType.Trezor, KeyringAccountType.Ledger])(
    'recognizes a reverted %s transaction after restart',
    async (type) => {
      state.vault.activeAccount = { id: 3, type };
      state.vault.accounts[type] = {
        3: { id: 3, address: '0xcccccccccccccccccccccccccccccccccccccccc' },
      };
      retain(true, state.vault.accounts[type][3].address, 7);
      const restarted = new SmartAccountController(deps);
      await expect(
        restarted.getSmartAccountInfrastructureStatus(true)
      ).resolves.toMatchObject({
        pending: { transactionHash: hash(1), nonce: 7 },
      });
      expect(deps.sendAndSaveEthTransaction).not.toHaveBeenCalled();
      receipts[hash(1)] = { status: 0, hash: hash(1) };
      expect(
        (await restarted.getSmartAccountInfrastructureStatus(true)).pending
      ).toBeUndefined();
      expect(journalStorage[journalKey]).toBeNull();
    }
  );

  it('continues past an old settled history record to find another account pending deployment', async () => {
    state.vault.accountTransactions.HDAccount[0].ethereum[1] = [
      {
        smartAccountInfrastructureDeployment: true,
        smartAccountInfrastructureId: 'accountImplementation',
        smartAccountInfrastructureRpcUrl: networkContext.url,
        hash: hash(1),
      },
    ];
    state.vault.accountTransactions.Imported = {
      7: {
        ethereum: {
          1: [
            {
              smartAccountInfrastructureDeployment: true,
              smartAccountInfrastructureId: 'factory',
              smartAccountInfrastructureRpcUrl: networkContext.url,
              hash: hash(2),
            },
          ],
        },
      },
    };
    receipts[hash(1)] = { status: 0, hash: hash(1) };
    await expect(
      controller.getSmartAccountInfrastructureStatus(true)
    ).resolves.toMatchObject({
      pending: {
        contractId: 'factory',
        rpcUrl: networkContext.url,
        transactionHash: hash(2),
      },
    });
    expect(deps.sendAndSaveEthTransaction).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'releases a nonce-consumed reservation (known hash: %s) after cancellation/replacement',
    async (knownHash) => {
      journalStorage[journalKey] = {
        contractId: 'accountImplementation',
        rpcUrl: networkContext.url,
        attemptId: hash(99),
        transactionHash: knownHash ? hash(1) : undefined,
        payerAddress: state.vault.accounts.HDAccount[0].address,
        nonce: 3,
      };
      provider.send.mockImplementation(async (method, params) =>
        method === 'eth_getTransactionCount' ? '0x4' : codes[params[0]]
      );
      expect(
        (await controller.getSmartAccountInfrastructureStatus(true)).pending
      ).toBeUndefined();
      expect(journalStorage[journalKey]).toBeNull();
      expect(deps.sendAndSaveEthTransaction).not.toHaveBeenCalled();
    }
  );

  it('keeps the acknowledged hardware nonce in memory for cancellation recovery', async () => {
    state.vault.activeAccount = { id: 3, type: KeyringAccountType.Ledger };
    state.vault.accounts.Ledger = {
      3: { id: 3, address: '0xcccccccccccccccccccccccccccccccccccccccc' },
    };
    const pending = retain(true, state.vault.accounts.Ledger[3].address, 7);
    controller.pendingInfrastructure.set(networkKey, pending);
    provider.send.mockImplementation(async (method, params) =>
      method === 'eth_getTransactionCount' ? '0x8' : codes[params[0]]
    );
    expect(
      (await controller.getSmartAccountInfrastructureStatus(true)).pending
    ).toBeUndefined();
    expect(journalStorage[journalKey]).toBeNull();
  });

  it('does not let a delayed old receipt clear a newer attempt or its status', async () => {
    const oldPending = {
      contractId: 'accountImplementation',
      rpcUrl: networkContext.url,
      attemptId: hash(90),
      transactionHash: hash(1),
    };
    const newPending = {
      contractId: 'factory',
      rpcUrl: networkContext.url,
      attemptId: hash(91),
      transactionHash: hash(2),
    };
    journalStorage[journalKey] = oldPending;
    controller.pendingInfrastructure.set(networkKey, oldPending);
    let finish!: (receipt: any) => void;
    let started!: () => void;
    const readingReceipt = new Promise<void>((resolve) => {
      started = resolve;
    });
    provider.getTransactionReceipt.mockImplementationOnce(() => {
      started();
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const reading = controller.getSmartAccountInfrastructureStatus(true);
    await readingReceipt;
    journalStorage[journalKey] = newPending;
    controller.pendingInfrastructure.set(networkKey, newPending);
    finish({ status: 1, hash: hash(1) });
    await expect(reading).resolves.toMatchObject({ pending: newPending });
    expect(journalStorage[journalKey]).toEqual(newPending);
  });

  it('rejects a receipt for the wrong transaction without clearing the pending journal', async () => {
    const pending = {
      contractId: 'accountImplementation',
      rpcUrl: networkContext.url,
      transactionHash: hash(1),
    };
    journalStorage[journalKey] = pending;
    receipts[hash(1)] = { status: 1, hash: hash(2) };
    await expect(
      controller.getSmartAccountInfrastructureStatus(true)
    ).rejects.toThrow('Invalid deployment receipt');
    expect(journalStorage[journalKey]).toEqual(pending);
    expect(deps.sendAndSaveEthTransaction).not.toHaveBeenCalled();
  });
});
