import { retryableFetch } from '@sidhujag/sysweb3-network';

import { fetchRoutescan } from 'utils/tokenDiscovery';

import EvmTransactionsController from './evm';

const originalFetch = global.fetch;
beforeEach(() => {
  global.fetch = jest.mocked(retryableFetch) as unknown as typeof fetch;
});
afterAll(() => {
  global.fetch = originalFetch;
});

jest.mock('state/store', () => ({
  __esModule: true,
  default: { getState: () => ({ vault: {} }), dispatch: jest.fn() },
}));
jest.mock('@sidhujag/sysweb3-network', () => ({
  retryableFetch: jest.fn(),
  INetworkType: { Ethereum: 'ethereum' },
}));
jest.mock('@sidhujag/sysweb3-keyring', () => ({}));
jest.mock('./smartAccountHistory', () => ({}));
jest.mock('./utils', () => ({}));
jest.mock('utils/tokenDiscovery', () => ({
  isRoutescanApiUrl: () => false,
  fetchRoutescan: jest.fn(),
}));

const ADDRESS = `0x${'11'.repeat(20)}`;
const API = 'https://explorer.example/api';
const ROUTESCAN_API =
  'https://api.routescan.io/v2/network/mainnet/evm/1/etherscan/api';
const envelope = (rows: unknown[]) =>
  new Response(JSON.stringify({ status: '1', message: 'OK', result: rows }), {
    headers: { 'content-type': 'application/json' },
  });
const action = (endpoint: string) =>
  new URL(endpoint).searchParams.get('action');
const page = (apiUrl = API) =>
  EvmTransactionsController().fetchTransactionsPageFromAPI(
    ADDRESS,
    1,
    apiUrl,
    2
  );
const first = (apiUrl = API) =>
  EvmTransactionsController().fetchTransactionsFromAPI(ADDRESS, 1, apiUrl);

const oversizedChunked = (cancel: jest.Mock) => {
  let chunks = 0;
  const megabyte = new Uint8Array(1024 * 1024);
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(megabyte);
        if (++chunks === 18) controller.close();
      },
      cancel,
    })
  );
};

afterEach(() => {
  jest.useRealTimers();
  jest.mocked(retryableFetch).mockReset();
  jest.mocked(fetchRoutescan).mockReset();
});

it('uses browser fetch for Activity while leaving the SDK retry helper unused', async () => {
  const rawFetch = jest.fn(async () => envelope([]));
  global.fetch = rawFetch as typeof fetch;
  jest.mocked(retryableFetch).mockImplementation(async () => {
    throw new Error('SDK retry helper must not read Activity bodies');
  });
  await expect(page()).resolves.toEqual({ transactions: [], hasMore: false });
  expect(rawFetch).toHaveBeenCalledTimes(2);
  expect(retryableFetch).not.toHaveBeenCalled();
  expect(fetchRoutescan).not.toHaveBeenCalled();
});

it('keeps normal first and later 30-row pages with real streamed responses', async () => {
  const row = (n: number) => ({
    hash: `0x${n.toString(16).padStart(64, '0')}`,
    from: ADDRESS,
    to: `0x${'22'.repeat(20)}`,
    value: '1',
    nonce: String(n),
    blockNumber: '100',
    timeStamp: '1700000000',
  });
  jest
    .mocked(retryableFetch)
    .mockImplementation(async (endpoint) =>
      envelope(
        action(String(endpoint)) === 'txlist'
          ? Array.from({ length: 30 }, (_, n) => row(n))
          : []
      )
    );
  const initial = await first();
  const later = await page();
  expect(initial.transactions).toHaveLength(30);
  expect(later.transactions).toHaveLength(30);
  expect(initial.hasMore).toBe(true);
  expect(later.hasMore).toBe(true);
  expect(
    jest
      .mocked(retryableFetch)
      .mock.calls.map(([url]) =>
        new URL(String(url)).searchParams.get('offset')
      )
  ).toEqual(['30', '30', '30', '30']);
});

it('stops a chunked first-page body before JSON parsing exceeds 16 MiB', async () => {
  const cancel = jest.fn();
  jest
    .mocked(retryableFetch)
    .mockImplementation(async (endpoint) =>
      action(String(endpoint)) === 'txlist'
        ? oversizedChunked(cancel)
        : envelope([])
    );
  await expect(first()).rejects.toHaveProperty(
    'name',
    'ResponseSizeLimitError'
  );
  expect(cancel).toHaveBeenCalled();
});

it('bounds a chunked Routescan first page before JSON parsing', async () => {
  const cancel = jest.fn();
  jest
    .mocked(fetchRoutescan)
    .mockImplementation(async (endpoint) =>
      action(String(endpoint)) === 'txlist'
        ? oversizedChunked(cancel)
        : envelope([])
    );
  await expect(first(ROUTESCAN_API)).rejects.toHaveProperty(
    'name',
    'ResponseSizeLimitError'
  );
  expect(cancel).toHaveBeenCalled();
  expect(fetchRoutescan).toHaveBeenCalledTimes(2);
  expect(retryableFetch).not.toHaveBeenCalled();
});

it('rejects an oversized declared first page before reading it', async () => {
  const cancel = jest.fn();
  jest.mocked(retryableFetch).mockImplementation(async (endpoint) =>
    action(String(endpoint)) === 'txlist'
      ? new Response(new ReadableStream({ cancel }), {
          headers: { 'content-length': String(16 * 1024 * 1024 + 1) },
        })
      : envelope([])
  );
  await expect(first()).rejects.toHaveProperty(
    'name',
    'ResponseSizeLimitError'
  );
  expect(cancel).toHaveBeenCalled();
});

it('returns a retryable Load More error for a chunked oversized body', async () => {
  const cancel = jest.fn();
  jest
    .mocked(retryableFetch)
    .mockImplementation(async (endpoint) =>
      action(String(endpoint)) === 'tokentx'
        ? oversizedChunked(cancel)
        : envelope([])
    );
  const result = await page();
  expect(result.transactions).toBeNull();
  expect(result.error).toMatch(/size limit/);
  expect(cancel).toHaveBeenCalled();
});

it('stops a stalled Load More body at the 30-second owner deadline', async () => {
  jest.useFakeTimers();
  const cancel = jest.fn();
  jest
    .mocked(retryableFetch)
    .mockImplementation(async (endpoint) =>
      action(String(endpoint)) === 'txlist'
        ? new Response(new ReadableStream({ cancel }))
        : envelope([])
    );
  const pending = page();
  await jest.advanceTimersByTimeAsync(30_000);
  const result = await pending;
  expect(result.transactions).toBeNull();
  expect(result.error).toMatch(/cancelled or timed out/);
  expect(cancel).toHaveBeenCalled();
});

it('stops a stalled Routescan Load More body at the same deadline', async () => {
  jest.useFakeTimers();
  const cancel = jest.fn();
  jest
    .mocked(fetchRoutescan)
    .mockImplementation(async (endpoint) =>
      action(String(endpoint)) === 'txlist'
        ? new Response(new ReadableStream({ cancel }))
        : envelope([])
    );
  const pending = page(ROUTESCAN_API);
  await jest.advanceTimersByTimeAsync(30_000);
  const result = await pending;
  expect(result.transactions).toBeNull();
  expect(result.error).toMatch(/cancelled or timed out/);
  expect(cancel).toHaveBeenCalled();
  expect(fetchRoutescan).toHaveBeenCalledTimes(2);
  expect(retryableFetch).not.toHaveBeenCalled();
});

it('stops a stalled automatic first-page body at the same deadline', async () => {
  jest.useFakeTimers();
  const cancel = jest.fn();
  jest
    .mocked(retryableFetch)
    .mockImplementation(async (endpoint) =>
      action(String(endpoint)) === 'txlist'
        ? new Response(new ReadableStream({ cancel }))
        : envelope([])
    );
  const pending = first();
  const rejected = expect(pending).rejects.toHaveProperty('name', 'AbortError');
  await jest.advanceTimersByTimeAsync(30_000);
  await rejected;
  expect(cancel).toHaveBeenCalled();
});

it('does not read a non-retryable HTTP error body', async () => {
  const cancel = jest.fn();
  const pull = jest.fn((controller: ReadableStreamDefaultController) => {
    controller.enqueue(new Uint8Array(1024 * 1024));
  });
  jest
    .mocked(retryableFetch)
    .mockImplementation(async (endpoint) =>
      action(String(endpoint)) === 'txlist'
        ? new Response(new ReadableStream({ pull, cancel }), { status: 400 })
        : envelope([])
    );
  const result = await page();
  expect(result.transactions).toBeNull();
  expect(result.error).toMatch(/400/);
  expect(cancel).toHaveBeenCalled();
  expect(pull.mock.calls.length).toBeLessThan(3);
});

it('retries a rate-limited feed once without reading its body', async () => {
  jest.useFakeTimers();
  let firstBase = true;
  const cancel = jest.fn();
  jest.mocked(retryableFetch).mockImplementation(async (endpoint) => {
    if (action(String(endpoint)) !== 'txlist') return envelope([]);
    if (!firstBase) return envelope([]);
    firstBase = false;
    return new Response(new ReadableStream({ cancel }), { status: 503 });
  });
  const pending = page();
  await jest.advanceTimersByTimeAsync(1000);
  const result = await pending;
  expect(result.error).toBeUndefined();
  expect(result.transactions).toEqual([]);
  expect(jest.mocked(retryableFetch)).toHaveBeenCalledTimes(3);
  expect(cancel).toHaveBeenCalled();
});
