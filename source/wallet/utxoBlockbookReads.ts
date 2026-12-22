import { parsePaymentWindow } from '@sidhujag/sysweb3-sentry/payment-window';

import {
  boundedResponseText,
  cancelResponseBody,
  checkAborted,
  ResponseSizeLimitError,
} from '../shared/boundedHttp.ts';
import { REGTEST_SHRINCS_GENESIS } from '../shared/p2mrPaymentAddress.ts';
import {
  SENTRY_NETWORKS,
  type SentryNetwork,
} from '../shared/sentryNetworks.ts';
import {
  UTXO_FUNDING_UNAVAILABLE,
  UTXO_REVIEW_FUNDING_CHANGED,
} from '../shared/utxoSendErrors.ts';
import { UTXO_DETAIL_RESPONSE_BYTES } from '../shared/utxoTransactionDetailCache.ts';

import {
  readIndexedShrincsStatus,
  readSentryOwnerActivation,
} from './shrincsActivation.ts';
import {
  createCompactDiscovery,
  type createCompactHistoryCache,
  type VerifiedCompactOutput,
  type CompactHistoryCheckpointStore,
} from './utxoCompactDiscovery.ts';
import {
  fetchUtxoRawTxPage,
  fetchUtxoRead,
  isUtxoOriginPaced,
} from './utxoReadRetry.ts';

export type UtxoBlockbookReadScope =
  | Readonly<{ kind: 'fee' | 'status'; url: string }>
  | Readonly<{ kind: 'detail'; txid: string; url: string }>
  | Readonly<{ assetGuid: string; kind: 'asset'; url: string }>
  | Readonly<{
      address: string;
      compactHistoryCache?: ReturnType<typeof createCompactHistoryCache>;
      compactHistoryCheckpoint?: CompactHistoryCheckpointStore;
      kind: 'wallet';
      paymentNetwork?: SentryNetwork;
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
  let consumed = 0;
  let discoveryConsumed = 0;
  const check = () => {
    assertCurrent();
    checkAborted(signal);
  };
  check();

  const infoUrl = base + '/api/v2/';
  let rawTxBatch = scope.kind === 'wallet' ? scope.rawTxBatch : false;
  async function read(
    url: string,
    {
      funding = false,
      discovery = false,
      txids,
      fetcher = transport,
    }: {
      discovery?: boolean;
      fetcher?: typeof transport;
      funding?: boolean;
      txids?: readonly string[];
    } = {}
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
          if (discovery) {
            discoveryConsumed += bytes;
            if (discoveryConsumed > RESPONSE_BYTES * 16)
              throw new ResponseSizeLimitError();
          } else {
            consumed += bytes;
            if (consumed > OPERATION_BYTES) throw new ResponseSizeLimitError();
          }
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
      const { body, status } = await read(url, { funding: true });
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

  async function readStatusJson(path: string) {
    const { status, body } = await read(base + path);
    const data = status === 200 && body ? JSON.parse(body) : undefined;
    if (rawTxBatch === undefined && path === '/api/v2/' && data)
      rawTxBatch = data.blockbook?.rawTxBatch === true;
    return data;
  }

  function getPublicShrincsPaymentStatus(genesisHash: string) {
    const network = [SENTRY_NETWORKS.mainnet, SENTRY_NETWORKS.testnet].find(
      (candidate) => candidate.genesisHash === genesisHash
    );
    if (network)
      return readIndexedShrincsStatus(network.chainId, readStatusJson, check);
    return Promise.resolve(undefined);
  }

  async function getP2MRPaymentActive(genesisHash: string): Promise<boolean> {
    if (genesisHash !== REGTEST_SHRINCS_GENESIS)
      return (await getPublicShrincsPaymentStatus(genesisHash)) !== undefined;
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
    return (
      backend.chain === 'regtest' &&
      rules.preparationActive === true &&
      rules.shrincsPaymentActive === true
    );
  }

  const quotedPages = new Map<string, Map<string, unknown>>();
  function authorizeP2MRWatchPage(descriptor: string) {
    check();
    if (scope.kind !== 'wallet' || !scope.xpub.startsWith('p2mrw1:'))
      throw new Error('Select a P2MR HD wallet');
    if (paymentPages.has(descriptor)) return;
    // Select the captured wallet network, not the descriptor being read.
    const selected = SENTRY_NETWORKS[scope.paymentNetwork ?? 'regtest'];
    const page = parsePaymentWindow(
      descriptor,
      selected.genesisHash,
      selected.encoding.bech32Hrp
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
  if (wallet && scope.xpub.startsWith('p2mrw1:'))
    authorizeP2MRWatchPage(scope.xpub);
  const network =
    wallet && scope.paymentNetwork && scope.paymentNetwork !== 'regtest'
      ? SENTRY_NETWORKS[scope.paymentNetwork]
      : undefined;
  const compact =
    wallet && network && paymentPages.size
      ? createCompactDiscovery(
          network.genesisHash,
          network.encoding.bech32Hrp,
          () => Array.from(paymentPages),
          async (path) => {
            const { status, body } = await read(base + path, {
              discovery: true,
            });
            return status === 200 && body ? JSON.parse(body) : undefined;
          },
          check,
          async () => {
            const status = await getPublicShrincsPaymentStatus(
              network.genesisHash
            );
            return (
              status && { height: status.blocks, hash: status.bestBlockHash }
            );
          },
          JSON.stringify([base, network.genesisHash, scope.xpub]),
          scope.compactHistoryCheckpoint,
          scope.compactHistoryCache,
          () => isUtxoOriginPaced(endpoint.origin)
        )
      : undefined;
  let quotedFunding: ReadonlyMap<string, unknown> | undefined;

  async function fetchPreviousTransactions(txids: readonly string[]) {
    check();
    if (rawTxBatch === undefined) {
      // An older or restricted endpoint can serve individual transactions even
      // when its optional capability document is absent or fails to load.
      let throttled = false;
      try {
        const info = await read(infoUrl, {
          async fetcher(url, init) {
            const response = await transport(url, init);
            if (response.status === 429 || response.status === 503)
              throttled = true;
            return response;
          },
        });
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
    const { body, status } = await read(base + '/api/v2/rawtxs', { txids });
    // A proxy may expose the capability but not the optional POST route.
    if (status === 404 || status === 405 || status === 501) rawTxBatch = false;
    if (!rawTxBatch || status === 413) return undefined;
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
    authorizeP2MRWatchPage,
    discoverCompactOutputs: async (
      ...args: Parameters<
        ReturnType<typeof createCompactDiscovery>['discoverCompactOutputs']
      >
    ) => (compact ? compact.discoverCompactOutputs(...args) : []),
    observeCompactOutput: async (
      output: Parameters<
        ReturnType<typeof createCompactDiscovery>['observeCompactOutput']
      >[0]
    ) => {
      try {
        return (await compact?.observeCompactOutput(output)) ?? 'unknown';
      } catch {
        check();
        return 'unknown' as const;
      }
    },
    paymentSuccessorAddresses: (options?: { allowPartial?: boolean }) =>
      compact?.paymentSuccessorAddresses(options) ?? [],
    paymentSuccessors: () => compact?.paymentSuccessors() ?? [],
    compactDiscoveryPending: () => compact?.compactDiscoveryPending() ?? false,
    canContinueCompactSweep: () => compact?.canContinueCompactSweep() ?? false,
    successorBalance: () =>
      compact?.successorBalance() ?? {
        confirmedUnits: '0',
        pendingDeltaUnits: '0',
      },
    getPaymentSuccessorOrigin: async (txid: string, vout: number) =>
      compact?.getPaymentSuccessorOrigin(txid, vout),
    authorizeReviewedPaymentSuccessors(
      outputs: readonly VerifiedCompactOutput[]
    ) {
      if (outputs.length && !compact)
        throw Error('Select a canonical SHRINCS payment wallet');
      compact?.authorizeReviewedPaymentSuccessors(outputs);
    },
    paymentWatchPages: () => Array.from(paymentPages),
    paymentOriginForScript: async (script: string) =>
      compact?.paymentOriginForScript(script),
    ownsPaymentWindowScript(script: Uint8Array) {
      return (
        script.length === 34 &&
        script[0] === 0x52 &&
        script[1] === 0x20 &&
        paymentRoots.has(Buffer.from(script.subarray(2)).toString('hex'))
      );
    },
    ownsPaymentScript(script: Uint8Array, change = false) {
      if (script.length !== 34 || script[0] !== 0x52 || script[1] !== 0x20)
        return false;
      const root = Array.from(script.subarray(2), (byte) =>
        byte.toString(16).padStart(2, '0')
      ).join('');
      return (
        (change ? changeRoots : paymentRoots).has(root) ||
        compact?.ownsScript('5220' + root) === true
      );
    },
    quotedNativeValue(point: string): bigint {
      const recovered = compact
        ?.paymentSuccessors()
        .find((o) => o.txid + ':' + o.vout === point);
      const value = quotedFunding?.has(point)
        ? quotedFunding.get(point)
        : recovered?.value;
      if (typeof value === 'number')
        return Number.isSafeInteger(value) && value > 0
          ? BigInt(value)
          : BigInt(0);
      if (typeof value !== 'string' || !/^[0-9]{1,20}$/.test(value))
        return BigInt(0);
      const sats = BigInt(value);
      return sats <= BigInt('0xffffffffffffffff') ? sats : BigInt(0);
    },
    fetchPreviousTransactions,
    assertCurrent: check,
    getP2MRPaymentActive,
    getPublicShrincsPaymentStatus,
    async getShrincsOwnerAndPaymentActive(chainId: number) {
      const profile = await readSentryOwnerActivation(
        chainId,
        readStatusJson,
        check
      );
      return !!profile;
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
      for (const point of (await compact?.freshReviewedPoints(outpoints)) ?? [])
        available.add(point);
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
