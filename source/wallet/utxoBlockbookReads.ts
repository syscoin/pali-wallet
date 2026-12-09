import { parsePaymentWindow } from '@sidhujag/sysweb3-sentry/payment-window';

import {
  boundedResponseText,
  cancelResponseBody,
  checkAborted,
  ResponseSizeLimitError,
} from '../shared/boundedHttp.ts';
import {
  PAYMENT_WINDOW_SUMMARY_QUERY,
  p2mrPaymentParameters,
  REGTEST_SHRINCS_GENESIS,
} from '../shared/p2mrPaymentAddress.ts';
import {
  UTXO_FUNDING_UNAVAILABLE,
  UTXO_REVIEW_FUNDING_CHANGED,
} from '../shared/utxoSendErrors.ts';
import { UTXO_DETAIL_RESPONSE_BYTES } from '../shared/utxoTransactionDetailCache.ts';

import { fetchUtxoRead } from './utxoReadRetry.ts';

export type UtxoBlockbookReadScope =
  | Readonly<{ kind: 'fee' | 'status'; url: string }>
  | Readonly<{ kind: 'detail'; txid: string; url: string }>
  | Readonly<{ assetGuid: string; kind: 'asset'; url: string }>
  | Readonly<{
      address: string;
      kind: 'wallet';
      reuseAddressDiscovery?: true;
      shrincsPaymentNetwork?: 'mainnet' | 'testnet';
      url: string;
      xpub: string;
    }>;

const RESPONSE_BYTES = 1024 * 1024;
// Match the mobile watch-session cap for a single summary response.
const PAYMENT_SUMMARY_RESPONSE_BYTES = 128 * 1024;
const OPERATION_BYTES = RESPONSE_BYTES * 2;
const READ_TIMEOUT_MS = 12_000;
const FEE = '/api/v2/estimatefee/1';

function fundingError(
  code: typeof UTXO_FUNDING_UNAVAILABLE | typeof UTXO_REVIEW_FUNDING_CHANGED
) {
  return Object.assign(new Error(code), {
    code,
    error: true,
    transactionNotBroadcast: true,
  });
}

function parseFundingOutpoints(body: string): Map<string, unknown> {
  const payload = JSON.parse(body);
  const rows: unknown = Array.isArray(payload) ? payload : payload?.utxos;
  if (!Array.isArray(rows)) throw new Error('Invalid funding response');
  const outpoints = new Map<string, unknown>();
  for (const row of rows) {
    const { txid, txId, vout } = row ?? {};
    const hash = txid ?? txId;
    if (
      typeof hash !== 'string' ||
      !/^[0-9a-fA-F]{64}$/.test(hash) ||
      (txid !== undefined &&
        txId !== undefined &&
        (typeof txid !== 'string' ||
          typeof txId !== 'string' ||
          txid.toLowerCase() !== txId.toLowerCase())) ||
      !Number.isSafeInteger(vout) ||
      vout < 0 ||
      vout > 0xffffffff
    )
      throw new Error('Invalid funding response');
    const point = `${hash.toLowerCase()}:${vout}`;
    // A duplicate or asset carrier cannot explain native funds on a retry.
    outpoints.set(
      point,
      !outpoints.has(point) &&
        (row.assetInfo === undefined || row.assetInfo === null)
        ? row.value
        : undefined
    );
  }
  return outpoints;
}

/** A background-owned Blockbook GET port for one captured wallet read. */
export function createOwnedUtxoBlockbookRead(
  scope: UtxoBlockbookReadScope,
  signal: AbortSignal,
  assertCurrent: () => void,
  transport: typeof globalThis.fetch
) {
  const endpoint = new URL(scope.url);
  if (
    (endpoint.protocol !== 'https:' && endpoint.protocol !== 'http:') ||
    endpoint.username ||
    endpoint.password ||
    /[?#]/.test(endpoint.href)
  )
    throw new Error('Invalid owned Blockbook endpoint');
  const base = endpoint.href.replace(/\/$/, '');
  const allowed = new Set<string>();
  if (scope.kind === 'asset') {
    if (
      !/^[1-9][0-9]{0,19}$/.test(scope.assetGuid) ||
      BigInt(scope.assetGuid) > BigInt('18446744073709551615')
    )
      throw new Error('Invalid owned Blockbook asset');
    allowed.add(`/api/v2/asset/${scope.assetGuid}?details=basic`);
  } else if (scope.kind === 'detail') {
    if (!/^[a-f0-9]{64}$/.test(scope.txid))
      throw new Error('Invalid owned Blockbook transaction');
    allowed.add(`/api/v2/tx/${scope.txid}`);
  } else if (scope.kind !== 'status') {
    allowed.add(FEE);
  }
  let addressDiscovery: string | undefined;
  let walletFunding: string | undefined;
  const paymentFunding = new Set<string>();
  const paymentPages = new Set<string>();
  const paymentRoots = new Set<string>();
  const changeRoots = new Set<string>();
  if (scope.kind === 'wallet') {
    if (scope.address)
      allowed.add(`/api/v2/utxo/${encodeURIComponent(scope.address)}`);
    if (scope.xpub) {
      const xpub = encodeURIComponent(scope.xpub);
      walletFunding = `/api/v2/utxo/${xpub}`;
      allowed.add(walletFunding);
      const path = `/api/v2/xpub/${xpub}?tokens=used&details=tokens`;
      allowed.add(path);
      if (scope.reuseAddressDiscovery) addressDiscovery = path;
    }
  }
  const wallet = scope.kind === 'wallet';
  const shrincsPaymentNetwork = wallet
    ? scope.shrincsPaymentNetwork
    : undefined;
  let consumed = 0;
  const charge = (bytes: number) => {
    consumed += bytes;
    if (consumed > OPERATION_BYTES) throw new ResponseSizeLimitError();
  };
  const check = () => {
    assertCurrent();
    checkAborted(signal);
  };
  check();

  // Share the network-work budget across windows, as mobile does. Local key
  // derivation between sequential requests does not consume that budget.
  let paymentSummaryRemaining = READ_TIMEOUT_MS;
  let paymentSummaryInFlight = false;
  async function read(url: string, purpose?: 'funding' | 'payment-summary') {
    check();
    const summary = purpose === 'payment-summary';
    const remaining = summary ? paymentSummaryRemaining : READ_TIMEOUT_MS;
    if (remaining <= 0) throw new Error('Blockbook payment summary timed out');
    if (summary && paymentSummaryInFlight)
      throw new Error('Blockbook payment summary already in flight');
    const started = Date.now();
    const deadline = started + remaining;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    const timeout = setTimeout(cancel, remaining);
    const checkRead = () => {
      check();
      checkAborted(controller.signal);
      if (purpose === 'payment-summary' && Date.now() >= deadline)
        throw new Error('Blockbook payment summary timed out');
    };
    if (summary) paymentSummaryInFlight = true;
    try {
      checkRead();
      const response = await fetchUtxoRead(
        transport,
        url,
        {
          method: 'GET',
          cache: 'no-store',
          credentials: 'omit',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          signal: controller.signal,
        },
        checkRead,
        deadline,
        true,
        purpose === 'funding',
        wallet
      );
      try {
        checkRead();
      } catch (error) {
        cancelResponseBody(response);
        throw error;
      }
      if (response.redirected || response.url !== url) {
        cancelResponseBody(response);
        throw new Error('Blockbook response does not match the owned endpoint');
      }
      if (!response.ok) {
        cancelResponseBody(response);
        return { body: null, status: response.status };
      }
      if (
        scope.kind === 'detail' &&
        (!response.body?.getReader || typeof TextDecoder === 'undefined')
      ) {
        cancelResponseBody(response);
        throw new Error('Blockbook transaction requires a readable stream');
      }
      const body = await boundedResponseText(
        response,
        controller.signal,
        purpose === 'payment-summary'
          ? PAYMENT_SUMMARY_RESPONSE_BYTES
          : scope.kind === 'detail'
          ? UTXO_DETAIL_RESPONSE_BYTES
          : scope.kind === 'asset'
          ? 64 * 1024
          : RESPONSE_BYTES,
        charge
      );
      checkRead();
      return { body, status: response.status };
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
      controller.abort();
      if (summary) {
        paymentSummaryRemaining -= Math.max(0, Date.now() - started);
        paymentSummaryInFlight = false;
      }
    }
  }

  async function readFunding(url: string) {
    try {
      const { body, status } = await read(url, 'funding');
      if (status === 200 && body !== null)
        return { body, outpoints: parseFundingOutpoints(body) };
    } catch {
      check();
    }
    throw fundingError(UTXO_FUNDING_UNAVAILABLE);
  }

  // Prevout verification and signing enrichment can reuse one exact body.
  // An SPT quote also shares discovery between the builder and consent check.
  const reads = new Map<string, ReturnType<typeof read>>();
  signal.addEventListener('abort', () => reads.clear(), { once: true });

  async function getP2MRPaymentActive(genesisHash: string): Promise<boolean> {
    const { body, status } = await read(base + '/api/v2/');
    check();
    const backend =
      status === 200 && body ? JSON.parse(body)?.backend : undefined;
    const rules = backend?.p2mr;
    if (
      !rules ||
      backend.error ||
      !Number.isSafeInteger(backend.blocks) ||
      backend.blocks < 0 ||
      rules.genesisHash !== genesisHash ||
      rules.nextBlockHeight !== backend.blocks + 1 ||
      typeof rules.preparationActive !== 'boolean'
    )
      throw new Error(
        'P2MR payment requires active PQ preparation on the selected network.'
      );
    if (genesisHash === REGTEST_SHRINCS_GENESIS) {
      return (
        backend.chain === 'regtest' &&
        rules.preparationActive === true &&
        rules.shrincsPaymentActive === true
      );
    }
    return rules.preparationActive;
  }

  const readShrincsPaymentStatus =
    shrincsPaymentNetwork === 'mainnet' || shrincsPaymentNetwork === 'testnet'
      ? async () => {
          const expected = p2mrPaymentParameters(shrincsPaymentNetwork);
          const chain = shrincsPaymentNetwork === 'mainnet' ? 'main' : 'test';
          const { body, status } = await read(base + '/api/v2/');
          check();
          const payload = status === 200 && body ? JSON.parse(body) : undefined;
          const backend = payload?.backend;
          const rules = backend?.p2mr;
          const blocks = backend?.blocks;
          if (
            payload?.blockbook?.error ||
            backend?.error ||
            backend?.chain !== chain ||
            typeof blocks !== 'number' ||
            !Number.isSafeInteger(blocks) ||
            blocks < 0 ||
            blocks >= Number.MAX_SAFE_INTEGER ||
            rules?.genesisHash !== expected.genesisHash ||
            rules?.nextBlockHeight !== blocks + 1 ||
            rules?.preparationActive !== true ||
            rules?.shrincsPaymentActive !== true ||
            rules?.paymentSignatureSuite !== 'shrincs-sha256-v1'
          )
            throw new Error('Invalid wallet-owned SHRINCS payment status');
          // Do not pass through untrusted extra fields or any user fee hints.
          // This projection identifies the fee template, not a qualified signer.
          return Object.freeze({
            backend: Object.freeze({
              chain,
              blocks,
              p2mr: Object.freeze({
                genesisHash: expected.genesisHash,
                nextBlockHeight: blocks + 1,
                preparationActive: true,
                shrincsPaymentActive: true,
                paymentSignatureSuite: 'shrincs-sha256-v1',
              }),
            }),
          });
        }
      : undefined;

  const quotedPages = new Map<string, Map<string, unknown>>();
  function authorizeP2MRWatchPage(descriptor: string) {
    check();
    if (scope.kind !== 'wallet' || !scope.xpub.startsWith('p2mrw1:'))
      throw new Error('Select a P2MR HD wallet');
    if (paymentPages.has(descriptor)) return;
    const page = parsePaymentWindow(
      descriptor,
      REGTEST_SHRINCS_GENESIS,
      'bcrt'
    );
    paymentPages.add(descriptor);
    for (const child of [...page.receive, ...page.change])
      paymentRoots.add(child.root);
    for (const child of page.change) changeRoots.add(child.root);
    const encoded = encodeURIComponent(descriptor);
    const funding = '/api/v2/utxo/' + encoded;
    paymentFunding.add(funding);
    allowed.add(funding);
    allowed.add('/api/v2/xpub/' + encoded + '?tokens=used&details=tokens');
  }
  if (scope.kind === 'wallet' && scope.xpub.startsWith('p2mrw1:'))
    authorizeP2MRWatchPage(scope.xpub);
  let quotedFunding: ReadonlyMap<string, unknown> | undefined;
  return Object.freeze({
    signal,
    authorizeP2MRWatchPage,
    async readPaymentWindowSummary(descriptor: string): Promise<unknown> {
      authorizeP2MRWatchPage(descriptor);
      const { body, status } = await read(
        base +
          '/api/v2/xpub/' +
          encodeURIComponent(descriptor) +
          '?' +
          PAYMENT_WINDOW_SUMMARY_QUERY,
        'payment-summary'
      );
      check();
      if (status !== 200 || body === null)
        throw new Error('Blockbook payment window unavailable');
      return JSON.parse(body);
    },
    paymentWatchPages: () => Array.from(paymentPages),
    ownsPaymentScript(script: Uint8Array, change = false) {
      if (script.length !== 34 || script[0] !== 0x52 || script[1] !== 0x20)
        return false;
      const root = Array.from(script.subarray(2), (byte) =>
        byte.toString(16).padStart(2, '0')
      ).join('');
      return (change ? changeRoots : paymentRoots).has(root);
    },
    quotedNativeValue(point: string): bigint {
      const value = quotedFunding?.get(point);
      if (typeof value === 'number')
        return Number.isSafeInteger(value) && value > 0
          ? BigInt(value)
          : BigInt(0);
      if (typeof value !== 'string' || !/^[0-9]{1,20}$/.test(value))
        return BigInt(0);
      const sats = BigInt(value);
      return sats <= BigInt('0xffffffffffffffff') ? sats : BigInt(0);
    },
    assertCurrent: check,
    getP2MRPaymentActive,
    ...(readShrincsPaymentStatus && { readShrincsPaymentStatus }),
    async getShrincsOwnerAndPaymentActive() {
      if (process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST !== '1') return false;
      const [status, genesis] = await Promise.all([
        read(base + '/api/v2/'),
        read(base + '/api/v2/block-index/0'),
      ]);
      check();
      if (
        status.status !== 200 ||
        genesis.status !== 200 ||
        !status.body ||
        !genesis.body
      )
        return false;
      const { backend, blockbook } = JSON.parse(status.body);
      const rules = backend?.p2mr;
      return (
        JSON.parse(genesis.body)?.blockHash === REGTEST_SHRINCS_GENESIS &&
        blockbook?.coin === 'Syscoin Regtest' &&
        blockbook.network === 'regtest' &&
        !blockbook.error &&
        backend?.chain === 'regtest' &&
        !backend.error &&
        Number.isSafeInteger(backend.blocks) &&
        backend.blocks >= 0 &&
        rules?.genesisHash === REGTEST_SHRINCS_GENESIS &&
        rules.nextBlockHeight === backend.blocks + 1 &&
        rules.preparationActive === true &&
        rules.shrincsOwnerActive === true &&
        rules.shrincsPaymentActive === true
      );
    },
    async assertP2MRPaymentActive(genesisHash: string) {
      if (!(await getP2MRPaymentActive(genesisHash)))
        throw new Error(
          genesisHash === REGTEST_SHRINCS_GENESIS
            ? 'Regtest SHRINCS payments are inactive on the selected endpoint.'
            : 'P2MR payment requires active PQ preparation on the selected network.'
        );
    },
    async assertReviewedInputsAvailable(outpoints: readonly string[]) {
      check();
      if (!walletFunding || !outpoints.length)
        throw fundingError(UTXO_FUNDING_UNAVAILABLE);
      // One fresh snapshot for the reviewed account, with bounded GET retries.
      const available = new Set<string>();
      const repeated = new Set<string>();
      for (const path of paymentFunding.size
        ? paymentFunding
        : [walletFunding]) {
        const { outpoints: page } = await readFunding(base + path);
        for (const [key, value] of page) {
          if (
            available.has(key) ||
            (paymentFunding.size && value === undefined)
          )
            repeated.add(key);
          available.add(key);
        }
      }
      for (const key of repeated) available.delete(key);
      check();
      if (outpoints.some((point) => !available.has(point)))
        throw fundingError(UTXO_REVIEW_FUNDING_CHANGED);
    },
    async fetch(
      input: RequestInfo | URL,
      init?: RequestInit
    ): Promise<Response> {
      check();
      if (
        typeof input !== 'string' ||
        init?.method !== 'GET' ||
        init.signal !== signal
      )
        throw new Error('Invalid owned Blockbook request');
      const url = new URL(input).href;
      if (!url.startsWith(base + '/'))
        throw new Error('Invalid owned Blockbook endpoint');
      const path = url.slice(base.length);
      const txid = /^\/api\/v2\/tx\/([0-9a-f]{64})$/.exec(path)?.[1];
      if (!allowed.has(path) && !(wallet && txid))
        throw new Error('Invalid owned Blockbook route');

      if (wallet && path.startsWith('/api/v2/utxo/')) {
        quotedFunding = undefined;
        const { body, outpoints } = await readFunding(url);
        check();
        if (paymentFunding.has(path)) {
          quotedPages.set(path, outpoints);
          const combined = new Map<string, unknown>();
          for (const page of quotedPages.values()) {
            for (const [point, value] of page)
              combined.set(point, combined.has(point) ? undefined : value);
          }
          quotedFunding = combined;
        } else quotedFunding = outpoints;
        return new Response(body);
      }

      const reusable = !!txid || path === addressDiscovery;
      let pending = reusable ? reads.get(path) : undefined;
      if (!pending) {
        pending = reusable
          ? Promise.resolve().then(() => read(url))
          : read(url);
        if (reusable) {
          reads.set(path, pending);
          const forget = () => reads.delete(path);
          void pending.then(({ body }) => {
            if (!body) forget();
          }, forget);
        }
      }
      const { body, status } = await pending;
      check();
      return new Response(body, { status });
    },
  });
}
