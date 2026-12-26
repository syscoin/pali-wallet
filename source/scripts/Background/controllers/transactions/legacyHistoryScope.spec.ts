/** @jest-environment node */
jest.mock('scripts/Background', () => ({
  getController: jest.fn(),
  notificationManager: {},
}));
jest.mock('../providers/patchFetchWithPaliHeaders', () => ({
  patchFetchWithPaliHeaders: jest.fn(),
}));
jest.mock('@sidhujag/sysweb3-keyring', () => ({
  KeyringManager: jest.fn(),
  CustomJsonRpcProvider: jest.fn(),
  PsbtUtils: {},
  wrapTransactionResponse: jest.requireActual(
    '@sidhujag/sysweb3-keyring/cjs/providers'
  ).wrapTransactionResponse,
}));
jest.mock('state/store', () => ({
  __esModule: true,
  default: { getState: () => mockState },
}));
import { CustomJsonRpcProvider } from '@sidhujag/sysweb3-keyring/cjs/providers';

import MainController from '../MainController';
import { getEvmSettlementStatus } from 'utils/evmReplacement';

import {
  findUserTxsInProviderByBlocksRange,
  getHistoryTransaction,
} from './utils';

const HASH = `0x${'aa'.repeat(32)}`;
const BLOCK = `0x${'bb'.repeat(32)}`;
const FROM = `0x${'11'.repeat(20)}`;
const TO = `0x${'22'.repeat(20)}`;
let mockState: any;
function fixture(
  chainId: string | null | undefined,
  v: string,
  typeFour?: 'owner' | 'unrelated',
  network = 1,
  url = 'https://legacy.invalid'
) {
  const methods: string[] = [];
  const transport: string[][] = [];
  const hashes: string[] = [];
  const raw: any = {
    hash: HASH,
    from: FROM,
    to: TO,
    nonce: '0x0',
    gas: '0x5208',
    gasPrice: '0x1',
    value: '0x1',
    input: '0x',
    blockNumber: '0x2a',
    blockHash: BLOCK,
    transactionIndex: '0x0',
    type: '0x0',
    v,
    r: `0x${'01'.padStart(64, '0')}`,
    s: `0x${'02'.padStart(64, '0')}`,
  };
  if (chainId !== undefined) raw.chainId = chainId;
  if (typeFour)
    Object.assign(raw, {
      type: '0x4',
      accessList: [],
      maxFeePerGas: '0x2',
      maxPriorityFeePerGas: '0x1',
      authorizationList: [
        {
          chainId: '0x1',
          address: TO,
          nonce: '0x0',
          yParity: '0x2',
          r: raw.r,
          s: raw.s,
        },
      ],
      ...(typeFour === 'unrelated' ? { from: '0x' + '44'.repeat(20) } : {}),
    });
  let remoteChain = '0x' + network.toString(16);
  let receiptFields: Record<string, unknown> = {};
  const header = {
    number: '0x2a',
    hash: BLOCK,
    parentHash: `0x${'cc'.repeat(32)}`,
    timestamp: '0x65000000',
    nonce: '0x0000000000000000',
    difficulty: '0x0',
    gasLimit: '0x1c9c380',
    gasUsed: '0x5208',
    miner: FROM,
    extraData: '0x',
    baseFeePerGas: null as string | null,
  };
  const provider = new CustomJsonRpcProvider(
    new AbortController().signal,
    url,
    network,
    {
      fetch: async (_url, init) => {
        const payload = JSON.parse(String(init.body));
        transport.push([payload].flat().map((r) => r.method));
        const reply = (row: any) => {
          methods.push(row.method);
          let result: unknown;
          if (row.method === 'eth_chainId') result = remoteChain;
          else if (row.method === 'eth_blockNumber') result = '0x2a';
          else if (row.method === 'eth_getBlockByNumber')
            result = {
              ...header,
              transactions: row.params[1] ? [raw] : hashes,
            };
          else if (row.method === 'eth_getTransactionByHash') result = raw;
          else if (row.method === 'eth_getTransactionReceipt')
            result = {
              transactionHash: HASH,
              blockHash: BLOCK,
              blockNumber: '0x2a',
              transactionIndex: '0x0',
              from: FROM,
              to: TO,
              type: raw.type,
              status: '0x1',
              cumulativeGasUsed: '0x5208',
              gasUsed: '0x5208',
              effectiveGasPrice: '0x1',
              logs: [],
              logsBloom: `0x${'00'.repeat(256)}`,
              ...receiptFields,
            };
          else throw new Error(`Unexpected ${row.method}`);
          return { jsonrpc: '2.0', id: row.id, result };
        };
        return Response.json(
          Array.isArray(payload) ? payload.map(reply) : reply(payload)
        );
      },
    }
  );
  mockState = {
    vault: {
      isBitcoinBased: false,
      activeNetwork: { chainId: network, url },
      activeAccount: { type: 'HDAccount', id: 0 },
      accounts: { HDAccount: { 0: { address: FROM } } },
    },
  };
  const wallet: any = Object.create(MainController.prototype);
  Object.defineProperty(wallet, 'ethereumTransaction', {
    value: { web3Provider: provider },
  });
  wallet.walletSessionGeneration = 1;
  wallet.walletStateGeneration = 1;
  return {
    provider,
    raw,
    wallet,
    methods,
    hashes,
    header,
    transport,
    setReceipt: (fields: Record<string, unknown>) => {
      receiptFields = fields;
    },
    setChain: (value: string) => {
      remoteChain = value;
    },
  };
}

test.each([
  [undefined, '0x1b'],
  [null, '0x1c'],
  ['0x0', '0x1b'],
  [undefined, '0x25'],
] as const)(
  'scopes canonical legacy history to observed chain for field %s and v %s',
  async (chainId, v) => {
    const f = fixture(chainId, v);
    try {
      const rows = await findUserTxsInProviderByBlocksRange(f.provider, 0);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ chainId: 1, nonce: 0, v });
      expect(
        f.methods.filter((method) => method === 'eth_chainId')
      ).toHaveLength(2);
      expect(f.methods).toHaveLength(5);
      expect(getEvmSettlementStatus(rows[0], 1)).toBe('confirmed');
      const details = await f.wallet.getEvmTransactionFromProvider(HASH);
      expect(details).toMatchObject({
        chainId: 1,
        status: 'success',
        blockNumber: 42,
      });
      expect(getEvmSettlementStatus(details, 1)).toBe('confirmed');
    } finally {
      f.provider.destroy();
    }
  }
);

test('RPC details retain historical placement and fee while tracking still requires a binary receipt status', async () => {
  const f = fixture(undefined, '0x1b');
  f.setReceipt({ status: undefined, root: `0x${'dd'.repeat(32)}` });
  try {
    const detail = await f.wallet.getEvmTransactionFromProvider(HASH, true);
    expect(detail).toMatchObject({
      blockNumber: 42,
      blockHash: BLOCK,
      transactionIndex: 0,
      status: 'unknown',
      success: null,
      isError: null,
      gasUsed: '21000',
      effectiveGasPrice: '1',
    });
    expect(detail).toHaveProperty('txreceipt_status', null);
    expect(await f.wallet.getEvmTransactionFromProvider(HASH)).toBeNull();
  } finally {
    f.provider.destroy();
  }
});

test('refuses a wrong endpoint before details disclose a hash and rejects protected signature mismatch', async () => {
  const wrong = fixture(undefined, '0x1b');
  wrong.setChain('0x2');
  try {
    expect(await wrong.wallet.getEvmTransactionFromProvider(HASH)).toBeNull();
    expect(wrong.methods).toEqual(['eth_chainId']);
  } finally {
    wrong.provider.destroy();
  }
  const protectedWrong = fixture(undefined, '0x27');
  try {
    await expect(
      findUserTxsInProviderByBlocksRange(protectedWrong.provider, 0)
    ).rejects.toThrow('History transaction network changed');
    expect(
      await protectedWrong.wallet.getEvmTransactionFromProvider(HASH)
    ).toBeNull();
  } finally {
    protectedWrong.provider.destroy();
  }
});

test.each(['owner', 'unrelated'] as const)(
  'canonical history isolates skipped authorization entries for %s transactions',
  async (mode) => {
    const f = fixture('0x1', '0x1', mode);
    try {
      await expect(f.provider.getTransaction(HASH)).rejects.toThrow(
        'value.authorizationList'
      );
      const rows = await findUserTxsInProviderByBlocksRange(f.provider, 0);
      expect(rows).toHaveLength(mode === 'owner' ? 1 : 0);
      if (mode === 'owner') {
        expect(rows[0]).toMatchObject({
          type: 4,
          hash: HASH,
          authorizationList: [{ yParity: '0x2' }],
        });
        await expect(
          f.wallet.getEvmTransactionFromProvider(HASH)
        ).resolves.toMatchObject({
          type: 4,
          status: 'success',
          blockNumber: 42,
        });
      }
    } finally {
      f.provider.destroy();
    }
  }
);

function frameFixture(
  chain = 5757,
  url?: string,
  receipt: Record<string, unknown> = {}
) {
  const f = fixture(undefined, '0x1b', undefined, chain, url);
  for (const field of ['r', 's', 'v']) delete f.raw[field];
  Object.assign(f.raw, {
    type: '0x6',
    frameProfile: 'eip8141',
    raw: '0x06c0',
    frames: [{ mode: '0x3', data: '0x' }],
    chainId: '0x' + chain.toString(16),
    to: null,
    input: '0x',
    maxFeePerGas: '0x2',
    maxPriorityFeePerGas: '0x0',
    maxTotalFee: '0xa410',
  });
  if (chain === 57 || chain === 5700)
    Object.assign(f.raw, { sender: FROM, r: '0x0', s: '0x0', v: '0x0' });
  f.setReceipt({
    to: null,
    logs: [
      {
        address: '0xfffffffffffffffffffffffffffffffffffffffe',
        topics: [],
        data: '0x',
        logIndex: '0xd',
        transactionIndex: '0x0',
        transactionHash: HASH,
        blockHash: BLOCK,
        blockNumber: '0x2a',
        removed: false,
      },
    ],
    ...receipt,
  });
  return f;
}

test.each([
  [5757, 'https://rpc-zk.syscoin.org', true],
  [5757, 'https://rpc-zk.syscoin.org', false],
  [57, 'https://rpc.syscoin.org', true],
  [5700, 'https://rpc.tanenbaum.io', true],
  [57, 'https://rpc.syscoin.org', false],
  [5700, 'https://rpc.tanenbaum.io', false],
] as const)(
  'a partial Frame requires a matching canonical slot on %i (%s, %s)',
  async (chain, url, included) => {
    const log = {
      address: FROM,
      topics: [],
      data: '0x',
      logIndex: '0x0',
      transactionIndex: '0x0',
      transactionHash: HASH,
      blockHash: BLOCK,
      blockNumber: '0x2a',
      removed: false,
    };
    const f = frameFixture(chain, url, {
      status: '0x0',
      logs: [log],
      frameReceipts: [
        { status: '0x1', logs: [log] },
        { status: '0x0', logs: [] },
      ],
    });
    try {
      f.raw.frames.push({ mode: '0x3', data: '0x' });
      f.hashes.push(included ? HASH : BLOCK);
      const result = await f.wallet.getEvmTransactionFromProvider(HASH, true);
      expect(result.status).toBe('failed');
      expect(!!result.partialFrame).toBe(included);
      expect(
        f.methods.filter((m) => m === 'eth_getTransactionReceipt')
      ).toHaveLength(1);
    } finally {
      f.provider.destroy();
    }
  }
);

test.each([
  ['https://rpc-zk.syscoin.org', HASH, true],
  ['https://rpc-zk.syscoin.org', BLOCK, false],
  ['https://legacy.invalid', HASH, false],
] as const)(
  'reports a Frame fee only for the registered endpoint and canonical index (%s, %s)',
  async (url, canonicalHash, expected) => {
    const f = frameFixture(5757, url, {
      gasUsed: '0x4',
      effectiveGasPrice: '0x2',
      payer: FROM,
      frameFeePaid: '0x9',
      frameFeeAsset: {
        kind: 'prepaidZkSys',
        tank: '0xb49943ea232624dd4aa63e18186076c6c99a68ef',
      },
    });
    try {
      f.hashes.push(canonicalHash);
      const result = await f.wallet.getEvmTransactionFromProvider(HASH, true);
      expect(result.reportedFrameFee).toEqual(
        expected ? { units: '9', asset: 'zkSYS', payer: FROM } : undefined
      );
      expect(result.logs[0].index).toBe(13);
      expect(f.methods).toEqual([
        'eth_chainId',
        'eth_getTransactionByHash',
        'eth_getTransactionReceipt',
        'eth_blockNumber',
        'eth_getBlockByNumber',
      ]);
    } finally {
      f.provider.destroy();
    }
  }
);

test('Frame Activity uses the inclusion base fee without a second receipt request', async () => {
  const f = frameFixture(5757, 'https://rpc-zk.syscoin.org', {
    gasUsed: '0x3',
    effectiveGasPrice: '0x2',
    payer: FROM,
    frameFeePaid: '0xb',
    frameFeeAsset: { kind: 'nativeSys' },
  });
  try {
    f.hashes.push(HASH);
    f.header.baseFeePerGas = '0x1';
    Object.assign(f.raw, {
      gas: '0x5',
      maxTotalFee: '0xb',
      maxPriorityFeePerGas: '0x4',
    });
    const result = await f.wallet.getEvmTransactionFromProvider(HASH, true);
    expect(result.reportedFrameFee).toEqual({
      units: '11',
      asset: 'SYS',
      payer: FROM,
    });
    expect(f.methods).toEqual([
      'eth_chainId',
      'eth_getTransactionByHash',
      'eth_getTransactionReceipt',
      'eth_blockNumber',
      'eth_getBlockByNumber',
    ]);
  } finally {
    f.provider.destroy();
  }
});

test.each([57, 5700, 5757, 57057])(
  'Frame detail and block history on %i do not construct an ECDSA signature',
  async (chain) => {
    const f = frameFixture(chain);
    try {
      const result = await f.wallet.getEvmTransactionFromProvider(HASH, true);
      expect(f.transport).toEqual([
        ['eth_chainId'],
        ['eth_getTransactionByHash'],
        ['eth_getTransactionReceipt'],
        ['eth_blockNumber', 'eth_getBlockByNumber'],
      ]);
      expect(result).toMatchObject({
        hash: HASH,
        from: FROM,
        to: null,
        chainId: chain,
        type: 6,
        blockHash: BLOCK,
        blockNumber: 42,
        status: 'success',
        logs: [{ index: 13, transactionHash: HASH }],
        gas: '21000',
        gasPrice: '1',
        maxFeePerGas: '2',
        maxPriorityFeePerGas: '0',
      });
      expect(result).toHaveProperty('txreceipt_status', '1');
      expect(f.methods).toEqual([
        'eth_chainId',
        'eth_getTransactionByHash',
        'eth_getTransactionReceipt',
        'eth_blockNumber',
        'eth_getBlockByNumber',
      ]);
      const scan = await findUserTxsInProviderByBlocksRange(f.provider, 0);
      expect(scan).toHaveLength(1);
      expect(scan[0]).toMatchObject({
        type: 6,
        nonce: 0,
        to: null,
        hash: HASH,
        chainId: chain,
      });
      expect(scan[0]).not.toHaveProperty('signature');
      expect(f.methods.slice(5)).toEqual([
        'eth_chainId',
        'eth_getBlockByNumber',
        'eth_getBlockByNumber',
        'eth_getBlockByNumber',
        'eth_chainId',
      ]);
    } finally {
      f.provider.destroy();
    }
  }
);
test('pending Frame keeps its null placement without a forged signature', async () => {
  const f = frameFixture();
  try {
    Object.assign(f.raw, {
      blockNumber: null,
      blockHash: null,
      transactionIndex: null,
      gasPrice: undefined,
    });
    const result = await getHistoryTransaction(
      f.provider,
      HASH,
      BigInt(5757),
      jest.fn()
    );
    expect(result).toMatchObject({
      type: 6,
      blockNumber: null,
      blockHash: null,
      to: null,
    });
    expect(result.signature).toBeUndefined();
    expect(result.maxTotalFee).toBe('42000');
    expect(f.methods).toEqual(['eth_getTransactionByHash']);
  } finally {
    f.provider.destroy();
  }
});
test('other network lookups leave unsigned transactions to ethers', async () => {
  const f = frameFixture(1);
  try {
    await expect(
      getHistoryTransaction(f.provider, HASH, BigInt(1), jest.fn())
    ).rejects.toThrow('missing r');
  } finally {
    f.provider.destroy();
  }
});
test('Frame display rejects a wrong domain, stale identity or malformed placement before requesting a receipt', async () => {
  const f = frameFixture();
  const base = { ...f.raw };
  try {
    for (const fields of [
      { chainId: '0x1' },
      { hash: BLOCK },
      { type: '0x2' },
      { frameProfile: 'other' },
      { frames: [] },
      { raw: '0x02c0' },
      { to: TO },
      { input: '0x11' },
      { blockHash: null },
      { blockNumber: '0x01' },
      { nonce: '0x20000000000000' },
      { gas: '0xg' },
      { r: '0x1', s: '0x2', v: '0x1' },
    ]) {
      Object.assign(f.raw, base, fields);
      await expect(
        f.wallet.getEvmTransactionFromProvider(HASH, true)
      ).rejects.toThrow('EVM_TRANSACTION_LOOKUP_UNAVAILABLE');
    }
    expect(f.methods).not.toContain('eth_getTransactionReceipt');
  } finally {
    f.provider.destroy();
  }
});
test('a Frame cannot move to a different block during a raw scan', async () => {
  const f = frameFixture();
  try {
    f.raw.blockHash = HASH;
    await expect(
      findUserTxsInProviderByBlocksRange(f.provider, 0)
    ).rejects.toThrow('Frame transaction placement changed');
  } finally {
    f.provider.destroy();
  }
});
test.each([5757, 57, 5700])(
  'ordinary transactions on %i keep ethers signatures and the optional type-four fallback in one read each',
  async (chainId) => {
    const f = fixture('0x' + chainId.toString(16), '0x1b', 'owner', chainId);
    const read = () =>
      getHistoryTransaction(f.provider, HASH, BigInt(chainId), jest.fn());
    try {
      expect((await read()).signature.r).toBe(f.raw.r);
      Object.assign(f.raw, { type: '0x2', authorizationList: undefined });
      const standard = await read();
      expect(standard.signature.r).toBe(f.raw.r);
      expect(standard.gasLimit.toString()).toBe('21000');
      delete f.raw.r;
      await expect(read()).rejects.toThrow('missing r');
      expect(f.methods).toEqual(Array(3).fill('eth_getTransactionByHash'));
    } finally {
      f.provider.destroy();
    }
  }
);

test.each([
  [57, 'https://rpc.syscoin.org', 'SYS'],
  [5700, 'https://rpc.tanenbaum.io', 'TSYS'],
] as const)(
  'NEVM %i binds the actual payer and capped native fee to the typed receipt',
  async (chain, url, asset) => {
    const f = frameFixture(chain, url, {
      gasUsed: '0x3',
      effectiveGasPrice: '0x2',
      payer: TO,
      frameFeePaid: '0xb',
      frameFeeAsset: { kind: 'nativeSys' },
    });
    try {
      f.hashes.push(HASH);
      f.header.baseFeePerGas = '0x1';
      Object.assign(f.raw, {
        gas: '0x5',
        maxTotalFee: '0xb',
        maxPriorityFeePerGas: '0x4',
      });
      const result = await f.wallet.getEvmTransactionFromProvider(HASH, true);
      expect(result.reportedFrameFee).toEqual({
        units: '11',
        asset,
        payer: TO,
      });
      expect(result.from).toBe(FROM);
      expect(
        f.methods.filter((m) => m === 'eth_getTransactionReceipt')
      ).toHaveLength(1);
      for (const type of ['0x2', undefined]) {
        f.setReceipt({ to: null, type });
        await expect(
          f.wallet.getEvmTransactionFromProvider(HASH, true)
        ).rejects.toThrow('EVM_TRANSACTION_LOOKUP_UNAVAILABLE');
      }
    } finally {
      f.provider.destroy();
    }
  }
);

test('NEVM requires the Sysgeth sender and unsigned placeholders before requesting a receipt', async () => {
  const f = frameFixture(57, 'https://rpc.syscoin.org');
  try {
    for (const fields of [
      { sender: TO },
      { sender: undefined },
      { chainId: '0x1' },
      { frameProfile: 'other' },
      { r: '0x1' },
      { s: '0x1' },
      { v: '0x1' },
      { r: undefined },
      { yParity: '0x0' },
    ]) {
      const original = { ...f.raw };
      Object.assign(f.raw, fields);
      await expect(
        f.wallet.getEvmTransactionFromProvider(HASH, true)
      ).rejects.toThrow('EVM_TRANSACTION_LOOKUP_UNAVAILABLE');
      Object.assign(f.raw, original);
    }
    expect(f.methods).not.toContain('eth_getTransactionReceipt');
  } finally {
    f.provider.destroy();
  }
});
