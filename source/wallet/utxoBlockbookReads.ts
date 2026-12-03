import {
  boundedResponseText,
  cancelResponseBody,
  checkAborted,
  ResponseSizeLimitError,
} from '../shared/boundedHttp.ts';
import {
  UTXO_FUNDING_UNAVAILABLE,
  UTXO_REVIEW_FUNDING_CHANGED,
} from '../shared/utxoSendErrors.ts';
import { UTXO_DETAIL_RESPONSE_BYTES } from '../shared/utxoTransactionDetailCache.ts';

import { fetchUtxoRawTxPage, fetchUtxoRead } from './utxoReadRetry.ts';

export type UtxoBlockbookReadScope =
  | Readonly<{ kind: 'fee'; url: string }>
  | Readonly<{ kind: 'detail'; txid: string; url: string }>
  | Readonly<{ assetGuid: string; kind: 'asset'; url: string }>
  | Readonly<{
      address: string;
      kind: 'wallet';
      rawTxBatch?: boolean;
      reuseAddressDiscovery?: true;
      url: string;
      xpub: string;
    }>;

const RESPONSE_BYTES = 1024 * 1024;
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

function parseFundingOutpoints(body: string): Map<string, string | undefined> {
  const payload = JSON.parse(body);
  const rows: unknown = Array.isArray(payload) ? payload : payload?.utxos;
  if (!Array.isArray(rows)) throw new Error('Invalid funding response');
  const outpoints = new Map<string, string | undefined>();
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
    const outpoint = `${hash.toLowerCase()}:${vout}`;
    const value =
      typeof row.value === 'string' && /^(0|[1-9]\d{0,19})$/.test(row.value)
        ? row.value
        : undefined;
    if (outpoints.has(outpoint) && outpoints.get(outpoint) !== value)
      throw new Error('Conflicting funding response');
    outpoints.set(outpoint, value);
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
  } else {
    allowed.add(FEE);
  }
  let addressDiscovery: string | undefined;
  let walletFunding: string | undefined;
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
  let fundingSnapshot: ReturnType<typeof parseFundingOutpoints> | undefined;
  let consumed = 0;
  const check = () => {
    assertCurrent();
    checkAborted(signal);
  };
  check();

  const infoUrl = base + '/api/v2/';
  async function read(
    url: string,
    funding = false,
    txids?: readonly string[],
    fetcher = transport
  ) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    const timeout = setTimeout(cancel, READ_TIMEOUT_MS);
    const deadline = Date.now() + READ_TIMEOUT_MS;
    try {
      check();
      const init = {
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      } as const;
      const response = txids
        ? await fetchUtxoRawTxPage(
            transport,
            base,
            txids,
            init,
            check,
            deadline
          )
        : await fetchUtxoRead(
            fetcher,
            url,
            init,
            check,
            deadline,
            true,
            funding,
            wallet
          );
      check();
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
        txids
          ? OPERATION_BYTES
          : scope.kind === 'detail'
          ? UTXO_DETAIL_RESPONSE_BYTES
          : scope.kind === 'asset' || url === infoUrl
          ? 64 * 1024
          : RESPONSE_BYTES,
        (bytes) => {
          consumed += bytes;
          if (consumed > OPERATION_BYTES) throw new ResponseSizeLimitError();
        }
      );
      check();
      return { body, status: response.status };
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
      controller.abort();
    }
  }

  async function readFunding(url: string) {
    try {
      const { body, status } = await read(url, true);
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

  let rawTxBatch = scope.kind === 'wallet' ? scope.rawTxBatch : false;

  async function fetchPreviousTransactions(txids: readonly string[]) {
    check();
    if (rawTxBatch === undefined) {
      // An older or restricted endpoint can serve individual transactions even
      // when its optional capability document is absent or fails to load.
      let throttled = false;
      try {
        const info = await read(
          infoUrl,
          false,
          undefined,
          async (url, init) => {
            const response = await transport(url, init);
            if (response.status === 429 || response.status === 503)
              throttled = true;
            return response;
          }
        );
        rawTxBatch =
          info.status === 200 &&
          info.body !== null &&
          JSON.parse(info.body)?.blockbook?.rawTxBatch === true;
      } catch (error) {
        check();
        if (error instanceof ResponseSizeLimitError || throttled) throw error;
        rawTxBatch = false;
      }
    }
    if (!rawTxBatch) return undefined;
    const { body, status } = await read(base + '/api/v2/rawtxs', false, txids);
    if (status === 413) return undefined;
    if (status !== 200 || body === null)
      throw new Error('Blockbook parent transactions unavailable');
    const rows = JSON.parse(body)?.transactions;
    if (!Array.isArray(rows) || rows.length !== txids.length)
      throw new Error('Incomplete Blockbook parent transaction batch');
    const hexes = rows.map((row, index) => {
      if (
        row?.txid !== txids[index] ||
        typeof row.hex !== 'string' ||
        row.hex.length > RESPONSE_BYTES ||
        !row.hex.length ||
        row.hex.length % 2 ||
        !/^[a-fA-F0-9]+$/.test(row.hex)
      )
        throw new Error('Invalid Blockbook parent transaction batch');
      return row.hex as string;
    });
    // Only wallet-scoped reads reach this port. Ledger enrichment can reuse
    // the same bytes after PSBT validation; Activity details use a separate read.
    rows.forEach((row) =>
      reads.set(
        '/api/v2/tx/' + row.txid,
        Promise.resolve({
          body: JSON.stringify({ txid: row.txid, hex: row.hex }),
          status,
        })
      )
    );
    return hexes;
  }

  return Object.freeze({
    signal,
    fetchPreviousTransactions,
    assertCurrent: check,
    getFundingValue(outpoint: string) {
      check();
      return fundingSnapshot?.get(outpoint);
    },
    async assertReviewedInputsAvailable(
      outpoints: readonly string[],
      singleInputValue?: string
    ) {
      check();
      if (!walletFunding || !outpoints.length)
        throw fundingError(UTXO_FUNDING_UNAVAILABLE);
      // One fresh snapshot for the reviewed account, with bounded GET retries.
      const { outpoints: available } = await readFunding(base + walletFunding);
      check();
      if (
        outpoints.some((point) => !available.has(point)) ||
        (singleInputValue !== undefined &&
          (outpoints.length !== 1 ||
            available.get(outpoints[0]!) !== singleInputValue))
      )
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
        const { body, outpoints } = await readFunding(url);
        check();
        if (path === walletFunding) fundingSnapshot = outpoints;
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
