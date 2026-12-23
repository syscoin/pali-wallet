import { Transaction, opcodes, script } from 'bitcoinjs-lib';
import { webcrypto } from 'crypto';
import {
  HDNodeWallet,
  Interface,
  ZeroAddress,
  ZeroHash,
  formatEther,
  getAddress,
  id,
  keccak256,
  toBeHex,
  toQuantity,
} from 'ethers';
import { readFileSync } from 'fs';
import { resolve } from 'path';

import { getMethodConfig } from '../scripts/Background/controllers/message-handler/method-registry';
import { transferFields } from '../shared/frameWeb3';
import * as networkPolicy from '../shared/nevmFrameNetwork';

import { decodeFrameTransaction, frameTransactionId } from './eip8141Frame.mjs';
import { openWeb3FrameMessage } from './frameMessageService';
import { openFrameSite } from './frameSiteService';
import { guardianDeployment } from './guardianDeployment.mjs';
import {
  frameOwnerSlots,
  rememberGuardianCreation,
  takeGuardianCreation,
} from './guardianOrigin';
import { parseBridgeRequest } from './nevmFrameBridge.mjs';
import {
  openNevmWalletReview,
  readNevmWalletHistory,
  type NevmHistoryJournal,
} from './nevmFrameService';
import {
  paymentAttempt,
  paymentHistory,
  paymentJournal,
} from './nevmPaymentHistory';
import { localPaymentLock } from './privateReceiptJournal';
import { runShrincsPaymentJob } from './regtestShrincsPayment';
import type { RunSentryCrypto } from './sentryCryptoJobs';
import type { UtxoCompactStore } from './utxoCompactSuccessor';

const origin = 'https://bridge.invalid';
const phrase = 'test test test test test test test test test test test junk';
const address = HDNodeWallet.fromPhrase(phrase).address;
const network = {
  kind: 'ethereum',
  chainId: 57,
  slip44: 60,
  url: 'https://rpc.syscoin.org',
};
const genesisHash =
  '0x2112327cad6deec6ada8bd7e5d33d263b57742a8495f3b641faa326b55b1c666';
const vault = '0x' + '12'.repeat(20);
const relay = '0x' + '34'.repeat(20);
const blockHash = '0x' + '45'.repeat(32);
const implementation = readFileSync(
  resolve(
    __dirname,
    '../../scripts/shrincs-dev/eip8141-guardian-implementation.hex'
  ),
  'utf8'
).trim();
const factory =
  '0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3';
const word = (n: string | number) => toBeHex(n, 32);
const commitment = word(111);
const pins = {
  enabled: true as const,
  origin,
  chainId: 57 as const,
  vault,
  relay,
  genesisHash,
  vaultImplementationHash: keccak256('0x6101'),
  relayImplementationHash: keccak256('0x6102'),
  vaultCodeHash: keccak256('0x6001'),
  relayCodeHash: keccak256('0x6002'),
};

function setup(
  balance = BigInt('100000000000000000000'),
  pending = '0x0',
  chain = { chainId: network.chainId, genesisHash }
) {
  const store = new Map<string, string>();
  const journal: NevmHistoryJournal = {
    crypto: webcrypto as unknown as Crypto,
    lock: localPaymentLock(),
    read: async (key) => store.get(key) ?? null,
    write: async (key, data) => {
      store.set(key, data);
    },
  };
  const sent: string[] = [];
  let active = true;
  const view = Object.entries({
    'frameDepositsOnly()': word(1),
    'paused()': ZeroHash,
    'SYSAssetGuid()': word(123456),
    'trustedRelayerContract()': word(relay),
    'syscoinVaultManager()': word(vault),
  });
  function rpc(method: string, params: any[]) {
    switch (method) {
      case 'eth_chainId':
        return toQuantity(chain.chainId);
      case 'eth_getFrameStatus':
        return {
          active: true,
          chainId: toQuantity(chain.chainId),
          genesisHash: chain.genesisHash,
          blockHash,
          blockNumber: '0x1',
          frameFeeAsset: { kind: 'nativeSys' },
          type: '0x6',
          frameProfile: 'eip8141',
        };
      case 'eth_getBlockByNumber':
        return params[0] === '0x0'
          ? { number: '0x0', hash: chain.genesisHash }
          : { number: '0x1', hash: blockHash, baseFeePerGas: '0x3b9aca00' };
      case 'eth_getStorageAt':
        return word(params[0] === vault ? 1 : 2);
      case 'eth_getCode':
        if (BigInt(params[0]) === BigInt(1)) return '0x6101';
        if (BigInt(params[0]) === BigInt(2)) return '0x6102';
        if (
          params[0].toLowerCase() ===
          guardianDeployment.implementation.toLowerCase()
        )
          return implementation;
        if (
          params[0].toLowerCase() ===
          '0x4e59b44847b379578588920ca78fbf26c0b4956c'
        )
          return factory;
        return params[0] === vault
          ? '0x6001'
          : params[0] === relay
          ? '0x6002'
          : '0x';
      case 'eth_call':
        return view.find(
          ([signature]) => id(signature).slice(0, 10) === params[0].data
        )?.[1];
      case 'eth_getBalance':
        return toQuantity(balance);
      case 'eth_getTransactionCount':
        return params[1] === 'pending' ? pending : '0x0';
      case 'eth_sendRawTransaction':
        sent.push(params[0]);
        return frameTransactionId(decodeFrameTransaction(params[0]));
      default:
        throw Error('Unrecognized RPC method');
    }
  }
  const fetch = jest.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    const answer = (wire: any) => ({
      jsonrpc: '2.0',
      id: wire.id,
      result: rpc(wire.method, wire.params),
    });
    return new Response(
      JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)),
      { headers: { 'Content-Type': 'application/json' } }
    );
  });
  const checkDocument = jest.fn(async () => {
    if (!active) throw Error('Site changed');
  });
  const onBroadcast = jest.fn();
  const options = {
    journal,
    origin,
    phrase,
    address,
    index: 0,
    network,
    params: [],
    current: jest.fn(),
    checkDocument,
    onBroadcast,
    fetch,
    run: runShrincsPaymentJob,
  };
  return {
    options,
    store,
    rpc,
    sent,
    retire() {
      active = false;
    },
  };
}

function deposit(from: string) {
  const value = toQuantity(BigInt('1000000000000000000'));
  return {
    from,
    to: vault,
    value,
    data: new Interface([
      'function freezeBurnP2MR(uint256,address,uint256,bytes32)',
    ]).encodeFunctionData('freezeBurnP2MR', [
      value,
      ZeroAddress,
      0,
      commitment,
    ]),
  };
}

afterEach(() => jest.restoreAllMocks());

function walletFixture() {
  const grant = jest
    .spyOn(networkPolicy, 'nevmWalletNetwork')
    .mockReturnValue({ pins, url: network.url });
  const fixture = setup();
  const payment = { recipient: address, amount: '0.500000000000000001' };
  return { ...fixture, grant, payment };
}

it('recovers an encrypted attempt after a lost reply without sending, signing or trusting previously observed status', async () => {
  const { options, store, grant, sent, payment, rpc } = walletFixture();
  const read = async (key: string) => store.get(key) ?? null;
  const reopen = {
    ...options,
    journal: { ...options.journal, read, lock: localPaymentLock() },
  };
  const fetch = options.fetch.getMockImplementation()!;
  options.fetch.mockImplementation(async (url, init) => {
    const body = JSON.parse(init.body as string);
    if (body.method === 'eth_sendRawTransaction') {
      expect(store.size).toBe(2);
      sent.push(body.params[0]);
      throw Error('lost reply');
    }
    return fetch(url, init);
  });
  const session = await openNevmWalletReview({ ...options, payment });
  await expect(session.confirm()).rejects.toThrow();
  expect(sent).toHaveLength(1);
  const tx = decodeFrameTransaction(sent[0]);
  const hash = frameTransactionId(tx);
  const sender = getAddress(tx.sender);
  const [[, sealedFrame], [key, ciphertext]] = [...store.entries()];
  expect(sealedFrame).not.toContain(sent[0].slice(2));
  expect(key).toMatch(/^pali\.nevm\.v1\.0x[0-9a-f]{64}$/);
  expect(ciphertext).toMatch(/^0x[0-9a-f]+$/);
  for (const secret of [
    hash.slice(2),
    sender.slice(2),
    address.slice(2),
    sent[0].slice(2),
  ])
    expect(key + ciphertext).not.toContain(secret);
  const offline = jest.fn(async () => {
    throw Error('offline');
  });
  const history = await readNevmWalletHistory({ ...reopen, fetch: offline });
  expect(history).toEqual([
    {
      id: hash,
      sender,
      ...payment,
      createdAt: expect.any(Number),
      symbol: 'SYS',
      status: 'unknown',
    },
  ]);
  expect(options.onBroadcast).toHaveBeenCalledTimes(1);
  const request = jest.fn(async (name: string, params: unknown[]) =>
    rpc(name, params)
  );
  const entry = paymentAttempt(
    { id: hash, raw: sent[0] },
    pins,
    { recipient: address, value: BigInt('500000000000000001') },
    sender
  );
  const frames = tx.frames.map(() => ({ status: '0x1' }));
  const receipt = {
    type: '0x6',
    status: '0x1',
    payer: sender,
    from: sender,
    to: null,
    transactionHash: hash,
    blockHash,
    blockNumber: '0x1',
    transactionIndex: '0x0',
    frameReceipts: frames,
    frameFeeAsset: { kind: 'nativeSys' },
    gasUsed: '0x3e8',
    effectiveGasPrice: toQuantity(BigInt(1) + tx.tip),
    frameFeePaid: toQuantity((BigInt(1) + tx.tip) * BigInt(1000)),
  };
  let headHash = blockHash;
  let includedBase = BigInt(1);
  const observe = async (
    record: unknown,
    pending: unknown = null,
    saved = entry
  ) => {
    const [item] = await paymentHistory(
      [saved],
      pins,
      async (method, params) => {
        if (method === 'eth_getTransactionReceipt') return record;
        if (method === 'eth_getTransactionByHash') return pending;
        if (method === 'eth_getBlockByNumber' && params[0] === '0x1')
          return {
            number: '0x1',
            hash: headHash,
            baseFeePerGas: toQuantity(includedBase),
            transactions: [hash],
          };
        return request(method, params);
      }
    );
    return item;
  };
  expect((await observe(null)).status).toBe('unknown');
  const pending = {
    type: '0x6',
    hash,
    raw: sent[0],
    chainId: '0x39',
    from: sender,
    sender,
    blockNumber: null,
    blockHash: null,
    transactionIndex: null,
  };
  expect((await observe(null, pending)).status).toBe('pending');
  expect((await observe(null, { ...pending, raw: '0x' })).status).toBe(
    'unknown'
  );
  expect(await observe(receipt)).toMatchObject({
    status: 'included',
    fee: formatEther(receipt.frameFeePaid),
  });
  // The base fee can move after broadcast. GASPRICE is fixed by the full
  // budget, even if the final charge uses fewer gas units.
  const maxGas = BigInt(entry.gasCap);
  const price = tx.maxFee / maxGas;
  includedBase = price;
  const capped = {
    ...receipt,
    gasUsed: toQuantity(maxGas - BigInt(1)),
    effectiveGasPrice: toQuantity(price),
    frameFeePaid: toQuantity(tx.maxFee),
  };
  expect(tx.maxFee / (maxGas - BigInt(1))).toBeGreaterThan(price);
  expect(await observe(capped)).toMatchObject({
    status: 'included',
    fee: formatEther(tx.maxFee),
  });
  const archived = { ...entry };
  delete archived.tip;
  expect(await observe(capped, null, archived)).toMatchObject({
    status: 'included',
    fee: formatEther(tx.maxFee),
  });
  expect(
    (
      await observe({
        ...capped,
        frameFeePaid: toQuantity(tx.maxFee - BigInt(1)),
      })
    ).status
  ).toBe('unknown');
  includedBase = BigInt(1);
  headHash = word(101);
  expect((await observe(receipt)).status).toBe('unknown');
  headHash = blockHash;
  expect(
    await observe({
      ...receipt,
      status: '0x0',
      frameReceipts: [...frames.slice(0, -1), { status: '0x0' }],
    })
  ).toMatchObject({
    status: 'reverted',
    fee: formatEther(receipt.frameFeePaid),
  });
  for (const change of [
    { payer: address },
    { transactionHash: ZeroHash },
    { transactionIndex: '0x1' },
    { type: '0x2' },
    { status: '0x0' },
    { frameReceipts: frames.slice(1) },
    { frameReceipts: [{ status: '0x0' }, ...frames.slice(1)] },
    {
      status: '0x0',
      frameReceipts: [...frames.slice(0, -1), { status: '0x2' }],
    },
    { frameFeeAsset: { kind: 'tank' } },
    { frameFeePaid: '0x2' },
    { frameFeePaid: toQuantity(tx.maxFee + BigInt(1)) },
  ]) {
    expect(await observe({ ...receipt, ...change })).toMatchObject({
      status: 'unknown',
    });
  }
  expect(
    request.mock.calls.every(([name]) => name !== 'eth_sendRawTransaction')
  ).toBe(true);
  const index1 = HDNodeWallet.fromPhrase(
    phrase,
    undefined,
    "m/44'/60'/0'/0/1"
  ).address;
  await expect(
    readNevmWalletHistory({ ...reopen, index: 1, address: index1 })
  ).resolves.toEqual([]);
  grant.mockReturnValueOnce({
    pins: { ...pins, chainId: 5700 },
    url: network.url,
  });
  await expect(readNevmWalletHistory(reopen)).resolves.toEqual([]);
  grant.mockReturnValueOnce({
    pins: { ...pins, genesisHash: word(5) },
    url: network.url,
  });
  await expect(readNevmWalletHistory(reopen)).resolves.toEqual([]);
  expect(store.size).toEqual(2);
  store.set(
    key,
    ciphertext.slice(0, -2) + (ciphertext.endsWith('00') ? '01' : '00')
  );
  await expect(readNevmWalletHistory(reopen)).rejects.toThrow();
  expect(sent).toHaveLength(1);
});

it('does not dispatch if encrypted history cannot be read back or the document retires during storage', async () => {
  const { options, sent, payment, retire } = walletFixture();
  let writes = 0;
  const journal = {
    ...options.journal,
    write: async (k: string, v: string) => {
      if (++writes === 1) await options.journal.write(k, v);
    },
  };
  const failed = await openNevmWalletReview({ ...options, payment, journal });
  await expect(failed.confirm()).rejects.toThrow(/history/);
  const next = await openNevmWalletReview({
    ...options,
    payment,
    journal: {
      ...options.journal,
      async write(k, v) {
        await options.journal.write(k, v);
        retire();
      },
    },
  });
  await expect(next.confirm()).rejects.toThrow(/Site changed/);
  expect(sent).toEqual([]);
  expect(options.onBroadcast).not.toHaveBeenCalled();
});

it('opens saved IDs within one shared read deadline even when a transport ignores cancellation', async () => {
  const { options, payment, sent } = walletFixture();
  const session = await openNevmWalletReview({ ...options, payment });
  const hash = await session.confirm();
  let started!: () => void;
  const opening = new Promise<void>((ready) => {
    started = ready;
  });
  const signals: AbortSignal[] = [];
  jest.useFakeTimers({
    doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
  });
  try {
    const viewing = readNevmWalletHistory({
      ...options,
      async fetch(_url, init) {
        signals.push(init.signal!);
        started();
        return new Promise<Response>(() => undefined);
      },
    });
    await opening;
    await jest.advanceTimersByTimeAsync(8000);
    await expect(viewing).resolves.toMatchObject([
      { id: hash, status: 'unknown' },
    ]);
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((s) => s.aborted)).toBe(true);
    expect(sent).toHaveLength(1);
  } finally {
    jest.useRealTimers();
  }
});

it('serializes simultaneous updates, deduplicates exact IDs and retains only the latest 30 in one slot', async () => {
  const { options, store } = setup();
  const root = new Uint8Array(48);
  const entry = (n: number) => ({
    id: word(n),
    recipient: address,
    sender: relay,
    amount: '1.0',
    createdAt: n,
    gasCap: '100',
    feeCap: '10',
    frameCount: 4,
  });
  const append = (n: number) =>
    paymentJournal(options.journal, root, options.current, entry(n));
  await Promise.all([append(1), append(2)]);
  expect(
    await paymentJournal(options.journal, root, options.current)
  ).toHaveLength(2);
  for (let n = 3; n <= 31; n++) await append(n);
  await append(31);
  const saved = await paymentJournal(options.journal, root, options.current);
  expect(saved).toEqual(Array.from({ length: 30 }, (_, i) => entry(31 - i)));
  expect(store.size).toBe(1);
});

it.each(['0x0', '0x1'])(
  'only shows funding or pending details with no sign capability (pool nonce %s)',
  async (pending) => {
    const { options, sent } = setup(BigInt(0), pending);
    jest.spyOn(networkPolicy, 'nevmWalletNetwork').mockReturnValue({
      pins: { chainId: 57, enabled: true, genesisHash },
      url: network.url,
    });
    const session = await openNevmWalletReview({
      ...options,
      payment: { recipient: address, amount: '1' },
    });
    expect(session.view.infoOnly).toBe(true);
    expect(session.view.rows).toContainEqual({
      label: 'Frame balance',
      value: '0.0 SYS',
    });
    expect(session.view.rows).toContainEqual({
      label: 'Frame account',
      value: expect.stringMatching(/^0x[0-9a-fA-F]{40}$/),
    });
    expect(
      session.view.rows.some(({ label }) => label === 'Additional SYS needed')
    ).toBe(pending === '0x0');
    await expect(session.confirm()).rejects.toThrow('No payment to sign');
    expect(options.onBroadcast).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  }
);

it('keeps public registration empty and neither method falls back to an EVM signer', async () => {
  const { options } = setup();
  expect(networkPolicy.hasNevmFrameNetwork).toBe(false);
  expect(networkPolicy.nevmWalletNetwork(network)).toBeUndefined();
  await expect(
    openNevmWalletReview({
      ...options,
      payment: { recipient: address, amount: '1' },
    })
  ).rejects.toThrow(/unavailable/);
  for (const method of ['pali_getFrameAccount', 'pali_sendFrameTransaction'])
    expect(getMethodConfig(method)).toBeUndefined();
  await expect(openFrameSite(options)).rejects.toThrow(/unavailable/);
  expect(options.fetch).not.toHaveBeenCalled();
});

it('signs the reviewed SYS amount from the Bridge Frame without any site or vault dependency', async () => {
  const { options, sent, retire } = setup();
  jest.spyOn(networkPolicy, 'nevmWalletNetwork').mockReturnValue({
    pins: { chainId: 57, enabled: true, genesisHash },
    url: network.url,
  });
  const payment = { recipient: address, amount: '0.500000000000000001' };
  const review = await openNevmWalletReview({ ...options, payment });
  expect(review.view.rows).toEqual(
    expect.arrayContaining([
      { label: 'Amount', value: '0.500000000000000001 SYS' },
      { label: 'Recipient', value: address },
      { label: 'Network', value: 'Syscoin NEVM · 57' },
      { label: 'Maximum network fee', value: expect.stringContaining(' SYS') },
    ])
  );
  expect(review.view.rows.map(({ label }) => label)).not.toContain(
    'Requesting site'
  );
  expect(sent).toHaveLength(0);
  payment.recipient = relay;
  payment.amount = '20';
  const hash = await review.confirm();
  expect(sent).toHaveLength(1);
  const tx = decodeFrameTransaction(sent[0]);
  expect(tx.frames.at(-1)).toMatchObject({
    target: address.toLowerCase(),
    data: '0x',
    value: BigInt('500000000000000001'),
  });
  expect(tx.tip).toEqual(BigInt(1000000000));
  expect(frameTransactionId(tx)).toBe(hash);
  expect(options.onBroadcast).toHaveBeenCalledWith(hash);
  expect(JSON.stringify(options.fetch.mock.calls)).not.toMatch(
    /eth_getStorageAt|eth_call/
  );
  await expect(review.confirm()).rejects.toThrow(/handled/);

  jest
    .spyOn(networkPolicy, 'nevmFrameNetwork')
    .mockReturnValue({ pins, url: network.url });
  expect(await (await openFrameSite(options)).confirm()).toBe(
    getAddress(tx.sender)
  );
  await expect(
    openFrameSite({
      ...options,
      transaction: {
        ...options,
        sender: tx.sender,
        params: [
          { ...deposit(tx.sender), action: 'payment', data: '0x', to: address },
        ],
      },
    })
  ).rejects.toThrow();
  const stale = await openNevmWalletReview({ ...options, payment });
  retire();
  await expect(stale.confirm()).rejects.toThrow(/Site changed/);
  expect(sent).toHaveLength(1);
});

it('rejects a malformed payment or a contract request before opening a wallet session', async () => {
  const { options } = setup();
  jest.spyOn(networkPolicy, 'nevmWalletNetwork').mockReturnValue({
    pins: { chainId: 57, enabled: true, genesisHash },
    url: network.url,
  });
  for (const payment of [
    { recipient: ZeroAddress, amount: '1' },
    ...[4, 0x11, 0x63, 0x67, 0x68, 0x102, 0x81a1, 0x81a3].map((n) => ({
      recipient: toBeHex(n, 20),
      amount: '1',
    })),
    { recipient: '0xabc', amount: '1' },
    { recipient: address, amount: '1', data: '0x1234' },
    ...['0', '-1', '1.0000000000000000001', '1e3', '9'.repeat(60)].map(
      (amount) => ({ recipient: address, amount })
    ),
  ])
    await expect(
      openNevmWalletReview({ ...options, payment })
    ).rejects.toThrow();
  expect(options.fetch).not.toHaveBeenCalled();
});

function registerBridge() {
  jest
    .spyOn(networkPolicy, 'nevmFrameNetwork')
    .mockReturnValue({ pins, url: network.url });
  jest
    .spyOn(networkPolicy, 'nevmWalletNetwork')
    .mockReturnValue({ pins, url: network.url });
}

it('labels the deposit and all native fees in tSYS on Tanenbaum', async () => {
  const testnet = {
    ...pins,
    chainId: 5700 as const,
    genesisHash:
      '0x5fb22cd4425cea75d2ddaf5fbafb247bb682f407575c599d954b811214c3617c',
  };
  const url = 'https://rpc.tanenbaum.io';
  const registration = { pins: testnet, url };
  jest.spyOn(networkPolicy, 'nevmFrameNetwork').mockReturnValue(registration);
  jest.spyOn(networkPolicy, 'nevmWalletNetwork').mockReturnValue(registration);
  const { options, sent } = setup(undefined, undefined, testnet);
  options.network = { ...network, chainId: testnet.chainId, url };
  const share = await openFrameSite(options);
  const sender = await share.confirm();
  const review = await openFrameSite({
    ...options,
    transaction: { ...options, sender, params: [deposit(sender)] },
  });
  const rows = Object.fromEntries(
    review.view.rows.map(({ label, value }) => [label, value])
  );
  expect(rows.Network).toBe('Tanenbaum NEVM · 5700');
  expect(rows['P2MR recipient']).toMatch(/^tsys1z/);
  expect(rows['Call value']).toBe('1.0 tSYS');
  expect(rows['Maximum network fee']).toMatch(/ tSYS$/);
  expect(rows['Maximum total']).toMatch(/ tSYS$/);
  expect(rows['Priority fee per gas']).toBe('0.000000001 tSYS');
  expect(review.view.title).toBe('Deposit tSYS to the Bridge');
  expect(review.view.button).toBe('Sign and deposit tSYS');
  expect(review.view.description).toContain('locks this tSYS');
  review.close();
  const unfunded = setup(BigInt(0), undefined, testnet);
  await expect(
    openFrameSite({
      ...unfunded.options,
      network: options.network,
      transaction: { ...unfunded.options, sender, params: [deposit(sender)] },
    })
  ).rejects.toThrow('Not enough tSYS for this amount and maximum fee.');
  expect(unfunded.sent).toHaveLength(0);
  expect(sent).toHaveLength(0);
});

it('uses the connected Frame address and a live standard transaction approval for a deposit', async () => {
  registerBridge();
  const { options, sent, retire } = setup();
  await expect(openFrameSite({ ...options, index: 1 })).rejects.toThrow(
    /account changed/
  );
  const share = await openFrameSite(options);
  expect(share.view.button).toBe('Connect');
  const sender = await share.confirm();
  expect(sender.toLowerCase()).not.toEqual(address.toLowerCase());
  const params = [{ ...deposit(sender), chainId: '0x39' }];
  const prepare = () =>
    openFrameSite({ ...options, transaction: { ...options, sender, params } });
  const calls = () =>
    options.fetch.mock.calls.flatMap(([, init]) =>
      JSON.parse(init.body as string)
    );
  options.fetch.mockClear();
  const review = await prepare();
  // Deriving the owner must not repeat the complete proxy and vault check.
  expect(options.fetch.mock.calls.length).toBeLessThanOrEqual(10);
  expect(calls()).toHaveLength(28);
  expect(calls().filter((r) => r.method === 'eth_getStorageAt')).toHaveLength(
    2
  );
  options.fetch.mockClear();
  expect(review.view.rows).toEqual(
    expect.arrayContaining([
      { label: 'Call value', value: '1.0 SYS' },
      { label: 'Payment commitment', value: commitment.slice(2) },
      {
        label: 'P2MR recipient',
        value:
          'sys1zj3laaeuk6q0wh34kk7c5tkm06fhx528zf393m60a6lsk4yr5wajq58zr63',
      },
      { label: 'Maximum network fee', value: expect.stringContaining(' SYS') },
    ])
  );
  expect(sent).toHaveLength(0);
  const hash = await review.confirm();
  // Signing and submitting each recheck both proxy slots.
  expect(calls().filter((r) => r.method === 'eth_getStorageAt')).toHaveLength(
    4
  );
  expect(options.onBroadcast).toHaveBeenCalledWith(hash);
  expect(sent).toHaveLength(1);
  const tx = decodeFrameTransaction(sent[0]);
  expect(frameTransactionId(tx)).toBe(hash);
  expect(tx.frames.filter((f) => f.target === vault)).toHaveLength(1);
  expect(tx.frames[0].data.length).toBe(2 + (64 + 48 + 5777) * 2);
  await expect(review.confirm()).rejects.toThrow(/handled/);
  const stale = await prepare();
  retire();
  await expect(stale.confirm()).rejects.toThrow(/Site changed/);
  expect(sent).toHaveLength(1);
});

const account = {
  chainId: '0x39',
  genesisHash,
  vault,
  relay,
  sender: '0x' + 'ac'.repeat(20),
};
it('derives the P2MR destination from the native deposit and rejects ambiguous calldata or metadata', () => {
  const input = deposit(account.sender);
  const parsed = parseBridgeRequest(input, account);
  expect(parsed).toMatchObject({
    kind: 'deposit',
    address: 'sys1zj3laaeuk6q0wh34kk7c5tkm06fhx528zf393m60a6lsk4yr5wajq58zr63',
  });
  for (const delta of [
    { data: input.data + '00' },
    { value: '0x0' },
    { to: relay },
    { chainId: '0x1644' },
    { genesisHash: ZeroHash },
    { from: relay },
    { owner: address },
    { action: 'execute' },
    { data: input.data.slice(0, -64) + ZeroHash.slice(2) },
  ])
    expect(() => parseBridgeRequest({ ...input, ...delta }, account)).toThrow();
});

function transferRequest(sender: string) {
  const tx = parseBridgeRequest(deposit(sender), { ...account, sender });
  if (tx.kind !== 'deposit') throw Error();
  return {
    domain: { name: 'Syscoin Bridge', version: '1', chainId: 57 },
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' },
      ],
      BridgeTransfer: transferFields,
    },
    primaryType: 'BridgeTransfer',
    message: {
      origin,
      genesisHash,
      vault,
      relay,
      transferId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      direction: 'nevm-to-sys',
      sender: sender.toLowerCase(),
      utxoAddress: tx.address,
      paymentCommitment: commitment,
      amountBaseUnits: '100000000',
      sourceAsset: 'SYS',
      initialStep: 'freeze-burn-sys',
      credentialCommitment: word(7),
      nonce: word(8),
      expiresAtMs: String(Date.now() + 240000),
    },
  };
}

it('registers a transfer with a stateless typed signature and no funds, slot or broadcast', async () => {
  registerBridge();
  const { options, sent, store } = setup(BigInt(0));
  const sender = await (await openFrameSite(options)).confirm();
  const typed = transferRequest(sender);
  const open = (update: Record<string, unknown> = {}) =>
    openWeb3FrameMessage({
      ...options,
      sender,
      method: 'eth_signTypedData_v4',
      params: [
        sender,
        JSON.stringify({ ...typed, message: { ...typed.message, ...update } }),
      ],
    });
  for (const delta of [
    { origin: 'https://other.invalid' },
    { vault: relay },
    { relay: vault },
    { genesisHash: ZeroHash },
    { paymentCommitment: ZeroHash },
    { sender: address },
    { amountBaseUnits: '0' },
    { amountBaseUnits: '1.2' },
    { utxoAddress: 'sys1zfake' },
    { initialStep: 'burn-sysx' },
    { sourceAsset: 'SYSX' },
    { direction: 'sys-to-nevm' },
    { nonce: 'bad' },
    { credentialCommitment: 'bad' },
    { expiresAtMs: '0' },
    { transferId: 'other' },
    { unexpected: '1' },
  ])
    await expect(open(delta)).rejects.toThrow();
  const review = await open();
  expect(review.view.button).toBe('Sign request');
  expect(review.view.rows).toEqual(
    expect.arrayContaining([
      { label: 'Amount', value: '1.0 SYS' },
      { label: 'To', value: typed.message.utxoAddress },
    ])
  );
  const signature = await review.confirm();
  expect(signature.endsWith('6492'.repeat(16))).toBe(true);
  const other = await open({
    direction: 'sys-to-nevm',
    initialStep: 'burn-sysx',
    paymentCommitment: ZeroHash,
    sourceAsset: 'SYSX',
  });
  expect(other.view.rows).toContainEqual({ label: 'To', value: sender });
  expect(await other.confirm()).not.toBe(signature);
  const expired = await open();
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 250000);
  await expect(expired.confirm()).rejects.toThrow(/expired/);
  expect(sent).toHaveLength(0);
  expect(store.size).toBe(0);
}, 20000);

function relayRequest(sender: string, recipient = sender, version = 141) {
  const tx = new Transaction();
  tx.version = version;
  tx.addInput(new Uint8Array(32).fill(1), 1);
  // One allocation of 10^8 units of 123456 at output zero, then the 20-byte recipient.
  const burn = Buffer.from('0186c34001000914' + recipient.slice(2), 'hex');
  tx.addOutput(script.compile([opcodes.OP_RETURN, burn]), BigInt(0));
  const data = new Interface([
    'function relayTx(uint64,bytes,uint256,uint256[],bytes,bytes,uint256[])',
  ]).encodeFunctionData('relayTx', [
    123,
    '0x' + tx.toHex(),
    1,
    [0],
    '0x' + '01'.repeat(80),
    '0x0100000001' + '00'.repeat(32) + 'ffffffff00000000000000000000',
    [1],
  ]);
  return {
    from: sender,
    to: relay,
    value: '0x0',
    data,
  };
}

it('reviews one stripped SYSX burn payable to this Frame only', async () => {
  registerBridge();
  const { options, sent } = setup();
  const share = await openFrameSite(options);
  const granted = { ...account, sender: await share.confirm() };
  const request = relayRequest(granted.sender);
  expect(() =>
    parseBridgeRequest(relayRequest(granted.sender, address), granted)
  ).toThrow();
  expect(() =>
    parseBridgeRequest(
      relayRequest(granted.sender, granted.sender, 138),
      granted
    )
  ).toThrow();
  for (const delta of [
    { value: '0x1' },
    { to: vault },
    { data: request.data + '00' },
  ])
    expect(() =>
      parseBridgeRequest({ ...request, ...delta }, granted)
    ).toThrow();
  const review = await openFrameSite({
    ...options,
    transaction: { ...options, sender: granted.sender, params: [request] },
  });
  expect(review.view.rows).toContainEqual({
    label: 'Burn amount',
    value: '1.0 SYSX',
  });
  expect(sent).toHaveLength(0);
  await review.confirm();
  expect(decodeFrameTransaction(sent[0]).frames.at(-1)).toMatchObject({
    target: relay,
    data: request.data,
  });
});

const noNewSignature: RunSentryCrypto = (job, check) => {
  if (
    job.type === 'signGuardianFrame' ||
    job.type === 'signRegtestShrincsPayment'
  )
    throw Error('Must reuse the exact signed bytes.');
  return runShrincsPaymentJob(job, check);
};

function loseSubmissionReply(
  fetch: ReturnType<typeof setup>['options']['fetch']
) {
  const submit = fetch.getMockImplementation()!;
  let lose = true;
  fetch.mockImplementation(async (url, init) => {
    const reply = await submit(url, init);
    if (
      lose &&
      JSON.parse(init.body as string).method === 'eth_sendRawTransaction'
    ) {
      lose = false;
      throw Error('lost reply');
    }
    return reply;
  });
}

async function compactWallet() {
  const { options, payment, rpc, sent } = walletFixture();
  const entries = new Map<string, string>();
  const generator = {};
  const instance = '09'.repeat(16);
  const store: UtxoCompactStore = {
    async update(key, decide) {
      const value = decide(entries.get(key));
      if (value === undefined) return false;
      entries.set(key, value);
      return true;
    },
  };
  rememberGuardianCreation(generator, phrase);
  await takeGuardianCreation(generator, phrase, true)!(
    store,
    instance,
    options.current
  );
  const fresh = (wallet = instance) =>
    frameOwnerSlots(store, wallet, phrase, options.current);
  const send = (slotsFor = fresh(), run: RunSentryCrypto = options.run) =>
    openNevmWalletReview({ ...options, payment, slotsFor, run });
  const compact = (session: { view: { rows: readonly { label: string }[] } }) =>
    session.view.rows.some((r) => r.label === 'SHRINCS signature');
  const first = await send();
  expect(compact(first)).toBe(false);
  await first.confirm();
  const initial = decodeFrameTransaction(sent[0]);
  expect(initial.frames[0].data).toHaveLength(2 + 2 * (112 + 5777));
  const rotation = new Interface([
    'function rotateCommitment(bytes32 successor)',
  ]);
  const [successor] = rotation.decodeFunctionData(
    'rotateCommitment',
    initial.frames.at(-2).data
  );
  const sender = getAddress(initial.sender);
  const state = {
    latest: { number: '0x2', hash: word(89), baseFeePerGas: '0x3b9aca00' },
    finalized: blockHash as string | null,
    canonical: blockHash,
    confirmed: successor as string,
    pending: '0x2',
    count: '0x2',
    rotation: word(1),
  };
  const methods = {
    'ownerRotation()': word(1),
    'ownerCommitment()': successor,
    'validator()': ZeroHash,
    'recoveryModule()': ZeroHash,
    'approvalCommitment()': ZeroHash,
  };
  function active(method: string, params: any[]) {
    if (method === 'eth_getFrameStatus')
      return {
        ...(rpc(method, params) as object),
        blockNumber: state.latest.number,
        blockHash: state.latest.hash,
      };
    if (method === 'eth_getBlockByNumber' && params[0] !== '0x0') {
      if (params[0] === 'finalized' && !state.finalized) return null;
      if (params[0] === state.latest.number) return state.latest;
      return {
        number: '0x1',
        hash: params[0] === 'finalized' ? state.finalized : state.canonical,
        baseFeePerGas: '0x3b9aca00',
      };
    }
    if ((params[0]?.to ?? params[0]) === sender) {
      const stable = params[1]?.blockHash === state.finalized;
      if (method === 'eth_getTransactionCount')
        return params[1] === 'pending'
          ? state.pending
          : stable
          ? state.count
          : '0x2';
      if (method === 'eth_getCode')
        return (
          '0x363d3d373d3d3d363d73' +
          guardianDeployment.implementation.slice(2) +
          '5af43d82803e903d91602b57fd5bf3'
        );
      if (method === 'eth_call') {
        const values = stable
          ? {
              ...methods,
              'ownerCommitment()': state.confirmed,
              'ownerRotation()': state.rotation,
            }
          : methods;
        return Object.entries(values).find(
          ([sig]) => id(sig).slice(0, 10) === params[0].data
        )?.[1];
      }
    }
    return rpc(method, params);
  }
  options.fetch.mockImplementation(async (_url, init) => {
    const wire = JSON.parse(init.body as string);
    const answer = ({ id: rpcId, method, params }: any) => ({
      id: rpcId,
      jsonrpc: '2.0',
      result: active(method, params),
    });
    return Response.json(Array.isArray(wire) ? wire.map(answer) : answer(wire));
  });
  return { send, compact, state, sent, fresh, entries, sender, options };
}

it('uses a locally signed, finalized successor once, across wallet reopens and concurrent approvals', async () => {
  const { send, compact, sent, fresh } = await compactWallet();
  const restored = await send(fresh('a5'.repeat(16)));
  expect(compact(restored)).toBe(false);
  restored.close();
  const a = await send(),
    b = await send();
  expect(compact(a)).toBe(true);
  expect(compact(b)).toBe(true);
  const attempts = await Promise.allSettled([a.confirm(), b.confirm()]);
  expect(attempts.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(attempts.filter((r) => r.status === 'rejected')[0]).toMatchObject({
    reason: expect.objectContaining({
      message: expect.stringMatching(/slot changed|Another submission/),
    }),
  });
  expect(sent).toHaveLength(2);
  const tx = decodeFrameTransaction(sent[1]);
  expect(tx.frames[0].executionGas).toBe(BigInt(10100));
  expect(tx.frames[0].data).toHaveLength(2 + 2 * (112 + 548));
  const retry = await send(fresh(), noNewSignature);
  expect(retry.view.title).toMatch(/Resubmit/);
  await expect(retry.confirm()).resolves.toBe(frameTransactionId(tx));
  expect(sent[2]).toBe(sent[1]);
}, 20000);

it.each([true, false])(
  'resubmits the original Send after a lost reply and a base fee change (compact %s)',
  async (useCompact) => {
    const { options, send, fresh, sent, state, compact, entries } =
      await compactWallet();
    loseSubmissionReply(options.fetch);
    const first = await send(useCompact ? fresh() : fresh('a5'.repeat(16)));
    expect(compact(first)).toBe(useCompact);
    await expect(first.confirm()).rejects.toThrow();
    expect(sent).toHaveLength(2);
    const original = decodeFrameTransaction(sent[1]);
    const reservations = [...entries];
    const hash = frameTransactionId(original);
    state.latest = {
      number: '0x3',
      hash: word(90),
      baseFeePerGas: toQuantity(1_100_000_000),
    };
    const retry = await send(fresh(), noNewSignature);
    expect(retry.view.button).toBe('Resubmit');
    expect(compact(retry)).toBe(useCompact);
    expect(retry.view.rows).toContainEqual({
      label: 'Earlier transaction',
      value: hash,
    });
    for (const label of [
      'Maximum network fee',
      'Maximum total',
      'Signing hash',
    ])
      expect(retry.view.rows).toContainEqual(
        first.view.rows.find((r) => r.label === label)
      );
    await expect(retry.confirm()).resolves.toBe(hash);
    expect(sent[2]).toBe(sent[1]);
    expect([...entries]).toEqual(reservations);

    const stale = await send(fresh(), noNewSignature);
    state.latest = {
      number: '0x20',
      hash: word(91),
      baseFeePerGas: toQuantity(4_000_000_000),
    };
    await expect(stale.confirm()).rejects.toThrow(/fee cap/);
    const replacement = await send(fresh(), noNewSignature);
    expect(replacement.view.button).toBe('Replace');
    expect(replacement.view.rows).toContainEqual({
      label: 'Earlier maximum fee',
      value: first.view.rows.find((r) => r.label === 'Maximum network fee')
        ?.value,
    });
    expect(compact(replacement)).toBe(false);
    replacement.close();
    expect(sent).toHaveLength(3);
    expect([...entries]).toEqual(reservations);
  },
  20000
);

it('falls back before review and never changes an approved compact fee or signature length', async () => {
  const { send, compact, state, sent, entries } = await compactWallet();
  const good = { ...state };
  for (const uncertain of [
    { finalized: null },
    { canonical: word(55) },
    { confirmed: word(7) },
    { rotation: word(0) },
    { count: '0x3' },
  ]) {
    Object.assign(state, good, uncertain);
    const review = await send();
    expect(compact(review)).toBe(false);
    review.close();
  }
  Object.assign(state, good);
  const prepared = await send();
  expect(compact(prepared)).toBe(true);
  state.confirmed = word(7);
  await expect(prepared.confirm()).rejects.toThrow(/finality changed/);
  expect(sent).toHaveLength(1);
  Object.assign(state, good);
  const again = await send();
  expect(compact(again)).toBe(true);
  entries.clear();
  await expect(again.confirm()).rejects.toThrow(/slot changed/);
  expect(sent).toHaveLength(1);
  const disabled = await send();
  expect(compact(disabled)).toBe(false);
  await disabled.confirm();
  const fallback = decodeFrameTransaction(sent[1]);
  expect(fallback.frames[0].executionGas).toBe(BigInt(80100));
  expect(fallback.frames[0].data).toHaveLength(2 + 2 * (112 + 5777));
  expect(entries.size).toBe(0);
}, 20000);

it('commits the slot before the signer, including when the worker loses its reply', async () => {
  const { send, compact, fresh, sent, entries } = await compactWallet();
  let called = 0;
  const run: RunSentryCrypto = async (job, check) => {
    if (job.type === 'signGuardianFrame') {
      called++;
      expect(job.reservedSlot).toBe(0);
      expect([...entries.values()][0]).toMatch(/1$/);
      throw Error('worker stopped');
    }
    return runShrincsPaymentJob(job, check);
  };
  const review = await send(fresh(), run);
  await expect(review.confirm()).rejects.toThrow(/worker stopped/);
  expect(called).toBe(1);
  expect(sent).toHaveLength(1);
  const retry = await send();
  expect(compact(retry)).toBe(false);
  retry.close();
}, 15000);

it('shares a key between Send and Bridge and only retries the exact approved deposit after a lost reply', async () => {
  const { options, send, compact, fresh, sent, sender, state } =
    await compactWallet();
  jest
    .spyOn(networkPolicy, 'nevmFrameNetwork')
    .mockReturnValue({ pins, url: network.url });
  const bridge = (run = options.run) =>
    openFrameSite({
      ...options,
      run,
      transaction: {
        journal: { ...options.journal, lock: localPaymentLock() },
        sender,
        slotsFor: fresh(),
        params: [deposit(sender)],
      },
    });
  loseSubmissionReply(options.fetch);
  const payment = await send();
  const depositReview = await bridge();
  expect(compact(payment)).toBe(true);
  expect(compact(depositReview)).toBe(true);
  await expect(depositReview.confirm()).rejects.toThrow();
  await expect(payment.confirm()).rejects.toThrow(
    /Another submission|slot changed/
  );
  expect(sent).toHaveLength(2);
  const tx = decodeFrameTransaction(sent[1]);
  expect(tx.frames[0].executionGas).toBe(BigInt(10100));
  expect(tx.frames[0].data).toHaveLength(2 + 2 * (112 + 548));
  expect(tx.frames.at(-1)).toMatchObject({
    target: vault,
    data: deposit(sender).data,
  });
  const hash = frameTransactionId(tx);
  state.latest = {
    number: '0x3',
    hash: word(90),
    baseFeePerGas: toQuantity(900_000_000),
  };
  const beforeRecheck = await bridge(noNewSignature);
  expect(beforeRecheck.view.button).toBe('Resubmit');
  state.finalized = null;
  await expect(beforeRecheck.confirm()).rejects.toThrow(/finality changed/);
  expect(sent).toHaveLength(2);
  state.finalized = blockHash;
  const previous = await bridge(noNewSignature);
  expect(previous.view.button).toBe('Resubmit');
  expect(previous.view.rows).toContainEqual(
    depositReview.view.rows.find((r) => r.label === 'Maximum network fee')
  );
  await expect(previous.confirm()).resolves.toBe(hash);
  expect(sent[1]).toEqual(sent[2]);
  const replacement = await send();
  expect(replacement.view.button).toBe('Replace');
  expect(replacement.view.rows).toContainEqual({
    label: 'Earlier transaction',
    value: hash,
  });
  expect(compact(replacement)).toBe(false);
  await replacement.confirm();
  const replaced = decodeFrameTransaction(sent[3]);
  expect(replaced.nonce).toBe(tx.nonce);
  expect(replaced.frames[0].executionGas).toBe(BigInt(80100));
  expect(replaced.frames[0].data).toHaveLength(2 + 2 * (112 + 5777));
}, 20000);

it('rechecks the earlier signed transaction and does not nest mobile storage locks', async () => {
  const { options, sent, payment } = walletFixture();
  let locked = false;
  const journal: NevmHistoryJournal = {
    ...options.journal,
    async lock(_key, task) {
      if (locked) throw Error('nested lock');
      locked = true;
      try {
        return await task();
      } finally {
        locked = false;
      }
    },
  };
  const first = await openNevmWalletReview({ ...options, payment, journal });
  const hash = await first.confirm();
  const again = await openNevmWalletReview({
    ...options,
    payment,
    journal,
    run: noNewSignature,
  });
  expect(again.view.button).toBe('Resubmit');
  expect(await again.confirm()).toBe(hash);
  expect(sent[1]).toBe(sent[0]);
  const changed = await openNevmWalletReview({
    ...options,
    journal,
    payment: { ...payment, amount: '0.4' },
  });
  expect(changed.view.button).toBe('Replace');
  expect(changed.view.rows).toContainEqual({
    label: 'Earlier transaction',
    value: hash,
  });
  changed.close();
  expect(sent).toHaveLength(2);
});

it('quotes a compact relay for the same finalized wallet key and reuses its exact bytes', async () => {
  const { options, compact, fresh, sent, sender } = await compactWallet();
  jest
    .spyOn(networkPolicy, 'nevmFrameNetwork')
    .mockReturnValue({ pins, url: network.url });
  const input = relayRequest(sender);
  const open = (run = options.run) =>
    openFrameSite({
      ...options,
      run,
      transaction: {
        journal: options.journal,
        sender,
        slotsFor: fresh(),
        params: [input],
      },
    });
  const view = await open();
  expect(compact(view)).toBe(true);
  const hash = await view.confirm();
  const tx = decodeFrameTransaction(sent[1]);
  expect(tx.frames[0].executionGas).toBe(BigInt(10100));
  expect(tx.frames[0].data).toHaveLength(2 + 2 * (112 + 548));
  expect(tx.frames.at(-1)?.data).toBe(input.data);
  expect(frameTransactionId(tx)).toBe(hash);
  const retry = await open(noNewSignature);
  expect(retry.view.button).toBe('Resubmit');
  await expect(retry.confirm()).resolves.toBe(hash);
  expect(sent[1]).toEqual(sent[2]);
}, 20000);
