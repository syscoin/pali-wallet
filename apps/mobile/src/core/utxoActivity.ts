import { utils as syscoinUtils } from 'syscoinjs-lib';
import { assertUtxoDetailPayloadBudget, createUtxoTransactionDetailsCache, UTXO_DETAIL_CACHE_BYTES, UTXO_DETAIL_RESPONSE_BYTES, UTXO_DETAIL_RESPONSE_NODES } from '../../../../source/shared/utxoTransactionDetailCache.ts';
import { getSendingAddresses, getReceivingAddresses, mergeAccountSummaryWithFullTransaction, type UtxoDetailTransaction } from '../../../../source/shared/utxoTransactionDetails.ts';
import { bindUtxoDetailObservation } from '../../../../source/shared/utxoDetailFreshness.ts';
import { createBlockbookAccountHistory, readPaymentWindowHistory, readHistoryCount } from '../../../../source/shared/blockbookAccountHistory.ts';
import { mergeFreshBlockbookHistory } from '../../../../source/shared/blockbookHistoryMerge.ts';
import { selectEvmHistoryRepresentatives } from '../../../../source/shared/evmHistory.ts';
import type { UnconfirmedUtxoActivity } from '../../../../source/shared/utxoSubmissionActivity.ts';
import { isPendingZdagActivity } from '../../../../source/shared/utxoActivityStatus.ts';
import { supportsSptUtxoChain } from '../../../../source/shared/sptInventory.ts';
import { getTransactionBlockInfo } from '../../../../source/shared/transactionBlockStatus.ts';
import { readSentryNode, SENTRY_REGISTRATION_TX_VERSION, type SentryNodeObservation } from '../../../../source/shared/sentryNodeLookup.ts';
import { SENTRY_NETWORKS } from '../../../../source/shared/sentryNetworks.ts';
import { getSyscoinAccountChange, getSyscoinNativeTransferAmount, isSyscoinTokenOperation } from '../../../../source/shared/utxoNativeAmounts.ts';
import { parseErc20Text } from '../../../../source/shared/erc20.ts';
import { parseSyscoinAssetGuid } from '../../../../source/shared/syscoinAssetIds.ts';
import { getSyscoinActivityOperationAmount } from '../../../../source/shared/utxoTokenAmounts.ts';
import { normalizeUtxoActivityParticipants } from '../../../../source/shared/utxoActivityParticipants.ts';
import { assertJsonWorkBudget, measureJsonWorkBudget } from '../../../../source/utils/requestPayloadBudget.ts';
import type { UtxoReplacementKind } from '../../../../source/wallet/utxoReplacement.ts';
import { assertPublicWatchOnlyIdentifier } from '../../../../source/utils/watchOnlyIdentifier.ts';
import { isNativeAccountId } from '../custody/accountIdentity.ts';
import { assertBaseUnits } from './amounts.ts';
import { normalizeUtxoAddress } from './utxoAddresses.ts';
import { parsePaymentWindow } from '@sidhujag/sysweb3-sentry/payment-window';
import { hasUtxoEndpointOverride, resolveUtxoNetwork, type UtxoNetwork, type UtxoNetworkId } from './utxoNetworks.ts';
import { openUtxoReadSession, utxoFetchOptions, utxoObject, type UtxoFetch, type UtxoReadSession } from './utxoReadSession.ts';

export const UTXO_ACTIVITY_LIMITS = Object.freeze({ pageSize: 20, nativeIntegerDigits: 78, displayRows: 100, windowPages: 5, bytes: UTXO_DETAIL_RESPONSE_BYTES, nodes: UTXO_DETAIL_RESPONSE_NODES, timeoutMs: 30000 });
const PENDING_REFRESH_MS = 15_000;
export type UtxoActivityContext = Readonly<{ accountId: string; networkId: UtxoNetworkId; address: string; generation: number }>;
export type UtxoActivityAssetAmount = Readonly<NonNullable<ReturnType<typeof getSyscoinActivityOperationAmount>>>;
export type UtxoActivityRow = Readonly<{
  txid: string; block: Readonly<{ height: number; hash: string | null; timestamp: number | null }> | null;
  observedConfirmations: number; receivedUnits: string | null; spentUnits: string | null; netUnits: string | null;
  transactionFeeUnits: string | null; hasAssetData: boolean; zdag: boolean; assetAmount: UtxoActivityAssetAmount | null;
  nativeTransfer: Readonly<NonNullable<ReturnType<typeof getSyscoinNativeTransferAmount>>> | null;
  replacementKind?: UtxoReplacementKind;
}>;
export type UtxoActivityPage = Readonly<{
  context: UtxoActivityContext; page: number; rows: readonly UtxoActivityRow[]; hasMore: boolean; emptyAccount: boolean;
}>;
/** Only the authority passes this private canonical source to its trusted reader. */
export type UtxoActivitySource = Readonly<{ context: UtxoActivityContext; identifier: string; paymentWatchPages?: readonly string[]; readPaymentSuccessorAddresses?: (signal: AbortSignal, check: () => void) => Promise<readonly string[]>; isAccount: boolean; registration?: UtxoNetwork; assertCurrent?: () => void; readSentry?: true; readUnconfirmedActivity?: () => Promise<readonly UnconfirmedUtxoActivity[]>; readReplacementKinds?: (txids: readonly string[]) => Promise<ReadonlyMap<string, UtxoReplacementKind>> }>;
export type UtxoActivityDetail = Readonly<{
  txid: string; row: UtxoActivityRow; from: readonly string[]; to: readonly string[];
  readSentryNode?: (signal: AbortSignal, assertCurrent: () => void) => Promise<SentryNodeObservation>;
}>;
export type UtxoActivityDetailCache = ReturnType<typeof createUtxoTransactionDetailsCache>;
export interface UtxoActivityReader {
  readPage(source: UtxoActivitySource, request: Readonly<{ page: number }>, signal: AbortSignal): Promise<UtxoActivityPage>;
  readDetail(source: UtxoActivitySource, request: Readonly<{ row: UtxoActivityRow; txid: string }>, signal: AbortSignal,
    cache: UtxoActivityDetailCache, guard: () => void): Promise<UtxoActivityDetail>;
  summaryBytes(row: UtxoActivityRow): number | null;
  forgetDetails(rows: readonly UtxoActivityRow[]): void;
}
export class UtxoActivityError extends Error {
  readonly code: 'INVALID' | 'UNAVAILABLE' | 'CHANGED' | 'CANCELLED';
  constructor(code: UtxoActivityError['code']) { super('Account activity is unavailable'); this.name = 'UtxoActivityError'; this.code = code; }
}
const fail = (code: UtxoActivityError['code'] = 'INVALID'): never => { throw new UtxoActivityError(code); };
function checkActivityOwner(assertCurrent?: () => void): void {
  const ownership: unknown = assertCurrent?.();
  if (ownership !== undefined) {
    void Promise.resolve(ownership).catch(() => undefined);
    return fail('CANCELLED');
  }
}
const hash = (value: unknown): string => typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value) ? value.toLowerCase() : fail();
function context(value: UtxoActivityContext, network: UtxoNetwork): UtxoActivityContext {
  assertJsonWorkBudget(value, 2048, 3, 30);
  if (typeof value.accountId !== 'string' ||
      (!/^[A-Za-z0-9_-]{1,64}$/.test(value.accountId) && !isNativeAccountId(value.accountId)) ||
      !Number.isSafeInteger(value.generation) || value.generation < 0) return fail();
  if (network.id !== value.networkId) return fail('CHANGED');
  return Object.freeze({ accountId: value.accountId, networkId: network.id, address: normalizeUtxoAddress(value.address, network), generation: value.generation });
}
function units(value: unknown): string | null {
  // Same bounded native amount domain used by the public balance surface.
  if (typeof value === 'string' && value.length > UTXO_ACTIVITY_LIMITS.nativeIntegerDigits) return null;
  const normalized = getSyscoinAccountChange({ addressValueIn: '0', addressValueOut: value as string });
  if (normalized === null) return null;
  try { assertBaseUnits(normalized); return normalized; } catch { return null; }
}
/** Native work admission only; shared code still decides validity and meaning. */
function assertNativeHistoryWork(value: unknown): void {
  const transactions = value && typeof value === 'object' ? (value as Record<string, unknown>).transactions : undefined;
  if (!Array.isArray(transactions)) return;
  if (transactions.length > UTXO_ACTIVITY_LIMITS.pageSize) return fail();
  const text = (amount: unknown) => {
    if (typeof amount === 'string' && amount.length > UTXO_ACTIVITY_LIMITS.nativeIntegerDigits) return fail();
  };
  for (const transaction of transactions) {
    if (!transaction || typeof transaction !== 'object') continue;
    text(transaction.addressValueIn); text(transaction.addressValueOut); text(transaction.fees);
    for (const entries of [transaction.vin, transaction.vout]) {
      if (Array.isArray(entries)) for (const entry of entries) text(entry?.value);
    }
  }
}
/** Shared token interpretation; this adapter exposes only bounded display metadata.
 * parseErc20Text supplies the existing wallet symbol rendering budget only. No
 * ERC20 address, precision or amount rule is applied to the Syscoin asset.
 */
function projectAssetAmount(tx: Record<string, any>): UtxoActivityAssetAmount | null {
  const amount = getSyscoinActivityOperationAmount(tx);
  if (amount === null) return null;
  let symbol: string | undefined;
  try { symbol = parseErc20Text(amount.symbol, 'symbol'); } catch { /* Neutral asset label for unavailable display text. */ }
  const assetGuid = parseSyscoinAssetGuid(amount.assetGuid);
  return Object.freeze({ amount: amount.amount, scope: amount.scope,
    ...(assetGuid === undefined ? {} : { assetGuid }),
    ...(amount.decimals === undefined ? {} : { decimals: amount.decimals }),
    ...(amount.direction === undefined ? {} : { direction: amount.direction }),
    ...(symbol === undefined ? {} : { symbol }) });
}
function publicSentryRegistration(
  network: UtxoNetwork,
  row: UtxoActivityRow,
  full: UtxoDetailTransaction
): string | undefined {
  const mainnet = SENTRY_NETWORKS.mainnet;
  // The actual Blockbook detail, not an account-page type hint, supplies bytes.
  if (full.version !== SENTRY_REGISTRATION_TX_VERSION || network.id !== 'syscoin' ||
      network.chainId !== mainnet.chainId || network.genesisHash !== mainnet.genesisHash ||
      !row.block?.hash || row.block.height !== full.blockHeight || row.observedConfirmations < 1 ||
      typeof full.blockHash !== 'string' || full.blockHash.toLowerCase() !== row.block.hash ||
      !(readHistoryCount(full.confirmations) ?? 0) || typeof full.hex !== 'string' ||
      full.hex.length > 200_000 || !/^(?:[0-9a-f]{2})+$/i.test(full.hex)) return;
  try {
    const tx = syscoinUtils.bitcoinjs.Transaction.fromHex(full.hex);
    if (tx.version === SENTRY_REGISTRATION_TX_VERSION &&
        tx.getId() === row.txid && tx.toHex() === full.hex.toLowerCase())
      return row.txid;
  } catch { /* An unrecognized body does not grant a public lookup. */ }
}
function projectTransaction(value: unknown, chainId: number): UtxoActivityRow {
  const tx = utxoObject(value), txid = hash(tx.txid);
  const confirmations = tx.confirmations === undefined ? 0 : readHistoryCount(tx.confirmations);
  if (confirmations === null) return fail();
  const height = getTransactionBlockInfo(tx);
  const blockHash = tx.blockHash === undefined || tx.blockHash === null || tx.blockHash === '' ? null : hash(tx.blockHash);
  const timestamp = tx.blockTime === undefined || tx.blockTime === null ? null : readHistoryCount(tx.blockTime);
  if (timestamp !== null && timestamp > 8640000000000) return fail();
  const receivedUnits = units(tx.addressValueOut), spentUnits = units(tx.addressValueIn);
  const netUnits = receivedUnits === null || spentUnits === null ? null : getSyscoinAccountChange({ addressValueIn: spentUnits, addressValueOut: receivedUnits });
  const hasAssetData = isSyscoinTokenOperation(tx);
  // The shared amount helper owns interpretation. Bound its work without
  // interpreting unbounded numeric text or scanning addresses ourselves.
  const boundedValues = [tx.fees, tx.addressValueIn, tx.addressValueOut, ...[tx.vin, tx.vout].flatMap((entries) => Array.isArray(entries) ? entries.map((entry) => entry?.value) : [])]
    .every((amount) => typeof amount !== 'string' || amount.length <= UTXO_ACTIVITY_LIMITS.nativeIntegerDigits);
  let nativeTransfer = boundedValues ? getSyscoinNativeTransferAmount(tx) : null;
  if (nativeTransfer) { try { assertBaseUnits(nativeTransfer.amount); } catch { nativeTransfer = null; } }
  return Object.freeze({ txid, block: height === null ? null : Object.freeze({ height, hash: blockHash, timestamp }),
    observedConfirmations: confirmations, receivedUnits, spentUnits, netUnits, transactionFeeUnits: units(tx.fees),
    hasAssetData, zdag: isPendingZdagActivity({
      asset: supportsSptUtxoChain(chainId) && hasAssetData && tx.isCanceled !== true,
      inputs: tx.vin, inBlock: height !== null,
    }), assetAmount: hasAssetData ? projectAssetAmount(tx) : null, nativeTransfer: nativeTransfer === null ? null : Object.freeze(nativeTransfer) });
}

/** Actual SJS account routing with the existing bounded, genesis-verified transport. */
export function createUtxoActivityReader(options: Readonly<{ fetch: UtxoFetch; timeoutMs?: number }>): UtxoActivityReader {
  const checked = utxoFetchOptions(options, UTXO_ACTIVITY_LIMITS.timeoutMs);
  const sjsAccount = syscoinUtils.fetchBackendAccount, sjsRaw = syscoinUtils.fetchBackendRawTx;
  const history = createBlockbookAccountHistory(async () => fail('INVALID'));
  const summaries = new WeakMap<UtxoActivityRow, { source: UtxoActivitySource; raw: UtxoDetailTransaction; charge: number; observation: number }>();
  let observationSequence = 0;
  return Object.freeze({ async readPage(input: UtxoActivitySource, request: Readonly<{ page: number }>, signal: AbortSignal) {
    const { registration, assertCurrent, readSentry } = input;
    const network = resolveUtxoNetwork(registration ?? input.context.networkId);
    if (hasUtxoEndpointOverride(network) && typeof assertCurrent !== 'function') return fail('CHANGED');
    const owner = context(input.context, network), page = request.page, identifier = input.identifier, isAccount = input.isAccount;
    if (!Number.isSafeInteger(page) || page < 1 || typeof isAccount !== 'boolean') return fail();
    const payment = isAccount && identifier.startsWith('p2mrw1:');
    if (payment) {
      const [initial, ...pages] = [identifier, ...(input.paymentWatchPages ?? [])].map(descriptor =>
        parsePaymentWindow(descriptor, network.genesisHash, network.addressNetwork.bech32));
      if (!initial || initial.receive[0]?.index !== 0 || initial.change[0]?.index !== 0 ||
          ![initial, ...pages].some(page => page.receive.some(child => child.address === owner.address))) return fail('CHANGED');
    } else if (isAccount) assertPublicWatchOnlyIdentifier(identifier);
    else if (normalizeUtxoAddress(identifier, network) !== owner.address) return fail();
    let workFailure: UtxoActivityError | null = null;
    const check = () => {
      checkActivityOwner(assertCurrent);
      if (workFailure) throw workFailure;
      if (signal.aborted) fail('CANCELLED');
    };
    check(); let session: UtxoReadSession | undefined;
    try {
      const addresses = new Set(payment ? await input.readPaymentSuccessorAddresses?.(signal, check) ?? [] : []);
      check();
      const sources = new Set([identifier, ...(input.paymentWatchPages ?? []), ...addresses]);
      session = await openUtxoReadSession(network, checked, signal, false, UTXO_ACTIVITY_LIMITS.bytes, UTXO_ACTIVITY_LIMITS.bytes, check);
      check(); const active = session, prefix = active.network.endpoint.replace(/\/$/, '');
      const fetchAccount = async (url: string, queriedIdentifier: string, query: string, _parseData: boolean) => {
        check();
        if (url !== prefix || !sources.has(queriedIdentifier)) return fail('CHANGED');
        const raw = await sjsAccount(prefix, queriedIdentifier, query, isAccount && !addresses.has(queriedIdentifier), undefined, { signal,
          fetch: async (target: string, init: RequestInit) => {
            check();
            if (init.method !== 'GET' || init.signal !== signal || !target.startsWith(prefix + '/api/v2/')) return fail();
            const body = await active.read(target.slice(prefix.length), true); check();
            try {
              assertJsonWorkBudget(body, UTXO_ACTIVITY_LIMITS.bytes, 16, UTXO_ACTIVITY_LIMITS.nodes);
              assertNativeHistoryWork(body);
            } catch {
              workFailure = new UtxoActivityError('INVALID');
              active.close();
              throw workFailure;
            }
            return { ok: true, json: async () => body };
          },
        }); check(); return raw;
      };
      const fetchHistory = (descriptor: string, cursor: number) => history.fetchAccountHistory(prefix, descriptor,
        history.getHistoryRequestOptions(prefix, descriptor, cursor, UTXO_ACTIVITY_LIMITS.pageSize), cursor > 1, {fetch: fetchAccount, assertCurrent: check});
      const raw = utxoObject(sources.size > 1
        ? await readPaymentWindowHistory([...sources], page, UTXO_ACTIVITY_LIMITS.pageSize, fetchHistory, check)
        : await fetchHistory(identifier, page));
      check();
      if (raw.address !== identifier || raw.page !== undefined && readHistoryCount(raw.page) !== page ||
          raw.itemsOnPage !== undefined && readHistoryCount(raw.itemsOnPage) !== UTXO_ACTIVITY_LIMITS.pageSize ||
          !Array.isArray(raw.transactions) || raw.transactions.length > UTXO_ACTIVITY_LIMITS.pageSize) return fail();
      const totalPages = raw.totalPages === undefined || raw.totalPages === -1 ? null : readHistoryCount(raw.totalPages);
      if (raw.totalPages !== undefined && raw.totalPages !== -1 && totalPages === null) return fail();
      const projected = raw.transactions.map((tx) => projectTransaction(tx, network.chainId));
      let replacementKinds: ReadonlyMap<string, UtxoReplacementKind> | undefined;
      if (input.readReplacementKinds && projected.length) {
        try {
          replacementKinds = await input.readReplacementKinds(projected.filter(row => !row.hasAssetData).map(row => row.txid));
        } catch { /* Optional local labels must not discard indexed rows. */ }
      }
      check();
      const rows = Object.freeze(replacementKinds?.size ? projected.map(row => {
        const replacementKind = replacementKinds.get(row.txid);
        return replacementKind ? Object.freeze({ ...row, replacementKind }) : row;
      }) : projected);
      const result = Object.freeze({ context: owner, page, rows,
        hasMore: totalPages === null ? raw.transactions.length === UTXO_ACTIVITY_LIMITS.pageSize : page < totalPages,
        emptyAccount: rows.length === 0 && readHistoryCount(raw.txs) === 0 && readHistoryCount(raw.unconfirmedTxs) === 0 });
      const captured = Object.freeze({ context: owner, identifier, isAccount, registration, readSentry });
      const observation = ++observationSequence;
      for (let index = 0; index < rows.length; index++) {
        const summary = raw.transactions[index] as UtxoDetailTransaction;
        try {
          const charge = measureJsonWorkBudget(summary, UTXO_DETAIL_CACHE_BYTES, 16, UTXO_ACTIVITY_LIMITS.nodes);
          summaries.set(rows[index]!, { source: captured, raw: summary, charge, observation });
        } catch { /* Optional detail metadata; the compact row remains valid. */ }
      }
      return result;
    } catch (cause) { throw cause instanceof UtxoActivityError ? cause : new UtxoActivityError(signal.aborted ? 'CANCELLED' : 'UNAVAILABLE'); }
    finally { session?.close(); }
  }, async readDetail(input: UtxoActivitySource, request: Readonly<{ row: UtxoActivityRow; txid: string }>, signal: AbortSignal,
    cache: UtxoActivityDetailCache, guard: () => void) {
    const { registration, assertCurrent, readSentry } = input;
    const network = resolveUtxoNetwork(registration ?? input.context.networkId);
    if (hasUtxoEndpointOverride(network) && typeof assertCurrent !== 'function') return fail('CHANGED');
    const owner = context(input.context, network), identifier = input.identifier, isAccount = input.isAccount;
    const txid = hash(request.txid), accepted = summaries.get(request.row);
    const summary = accepted?.raw;
    if (!accepted || !summary || hash(summary.txid) !== txid || request.row.txid !== txid || !sameUtxoActivityContext(accepted.source.context, owner) || accepted.source.identifier !== identifier || accepted.source.isAccount !== isAccount || accepted.source.registration !== registration || accepted.source.readSentry !== readSentry) return fail('CHANGED');
    const check = () => {
      checkActivityOwner(guard);
      if (assertCurrent !== guard) checkActivityOwner(assertCurrent);
      if (signal.aborted) fail('CANCELLED');
    };
    check();
    const read = async (physicalSignal: AbortSignal) => {
      let session: UtxoReadSession | undefined;
      try {
        session = await openUtxoReadSession(network, checked, physicalSignal, false, UTXO_ACTIVITY_LIMITS.bytes, UTXO_ACTIVITY_LIMITS.bytes, assertCurrent);
        const active = session, prefix = active.network.endpoint.replace(/\/$/, '');
        const dispatch = ++observationSequence;
        const result = await sjsRaw(prefix, txid, { signal: physicalSignal, fetch: async (target: string, init: RequestInit) => {
          if (init.method !== 'GET' || init.signal !== physicalSignal || target !== prefix + '/api/v2/tx/' + txid) return fail();
          const value = await active.read('/api/v2/tx/' + txid);
          assertUtxoDetailPayloadBudget(value);
          assertNativeHistoryWork({ transactions: [value] });
          return { ok: true, json: async () => value };
        } });
        if (physicalSignal.aborted) return fail('CANCELLED');
        const value = utxoObject(result);
        if (hash(value.txid) !== txid) return fail('INVALID');
        return bindUtxoDetailObservation(value, { dispatch });
      } finally { session?.close(); }
    };
    let stop: (() => void) | undefined;
    let abort: (() => void) | undefined;
    try {
      const full = await new Promise<UtxoDetailTransaction>((resolve, reject) => {
        abort = () => { stop?.(); reject(new UtxoActivityError('CANCELLED')); };
        signal.addEventListener('abort', abort, { once: true });
        stop = cache.watchUtxoTransactionDetails(txid, txid, read, () => { try { check(); return true; } catch { return false; } }, resolve, reject);
        if (signal.aborted) abort();
      });
      check();
      const merged = mergeAccountSummaryWithFullTransaction(summary, full, accepted.observation);
      const projected = projectTransaction(merged, network.chainId);
      const row = request.row.replacementKind ? Object.freeze({ ...projected, replacementKind: request.row.replacementKind }) : projected;
      const raw = { from: getSendingAddresses(merged), to: getReceivingAddresses(merged) };
      assertJsonWorkBudget(raw, 32768, 4, 2048);
      if (isAccount && (raw.from.includes(identifier) || raw.to.includes(identifier))) return fail('INVALID');
      const normalize = (value: string) => normalizeUtxoAddress(value, network);
      const from = normalizeUtxoActivityParticipants(raw.from, normalize);
      const to = normalizeUtxoActivityParticipants(raw.to, normalize);
      check();
      const proTxHash = readSentry ? publicSentryRegistration(network, row, full) : undefined;
      const readPublicNode: UtxoActivityDetail['readSentryNode'] = proTxHash === undefined ? undefined
        : (signal, assertCurrent) => readSentryNode({
            network: 'mainnet', origin: SENTRY_NETWORKS.mainnet.defaultServiceUrl, proTxHash,
          }, { fetch: checked.fetch, signal, assertCurrent });
      return Object.freeze({
        txid, row, from: Object.freeze(from), to: Object.freeze(to),
        ...(readPublicNode ? { readSentryNode: readPublicNode } : {}),
      });
    } finally { if (abort) signal.removeEventListener('abort', abort); stop?.(); }
  }, summaryBytes(row: UtxoActivityRow) { return summaries.get(row)?.charge ?? null; },
  forgetDetails(rows: readonly UtxoActivityRow[]) { for (const row of rows) summaries.delete(row); } });
}

export type UtxoActivityOwner = {
  getUtxoActivityContext(): UtxoActivityContext | null;
  getUtxoExplorer(id: UtxoNetworkId): string;
  subscribe(listener: () => void): () => void;
  readUnconfirmedUtxoActivity?(signal: AbortSignal): Promise<readonly UnconfirmedUtxoActivity[]>;
  readUtxoActivityPage(request: Readonly<{ page: number }>, signal: AbortSignal): Promise<UtxoActivityPage>;
  readUtxoActivityDetail(request: Readonly<{ txid: string }>, signal: AbortSignal): Promise<UtxoActivityDetail>;
  retainUtxoActivityRows(rows: readonly UtxoActivityRow[]): void; releaseUtxoActivity(): void };
export type UtxoActivityState = Readonly<{
  status: 'idle' | 'loading' | 'ready' | 'unavailable' | 'stale'; context: UtxoActivityContext | null;
  rows: readonly UtxoActivityRow[]; detail: Readonly<UtxoActivityDetail & { status: 'loading' | 'ready' | 'unavailable' }> | null; firstPage: number; page: number; hasMore: boolean; hasNewer: boolean; windowed: boolean;
}>;
/** A generic indication that can be consumed once while its refresh still owns the view. */
export type UtxoActivityConfirmation = Readonly<{ consume(): boolean }>;
export const sameUtxoActivityContext = (a: UtxoActivityContext | null, b: UtxoActivityContext | null) => a !== null && b !== null &&
  a.accountId === b.accountId && a.networkId === b.networkId && a.address === b.address && a.generation === b.generation;
const wrap = (row: UtxoActivityRow) => ({ txid: row.txid, confirmations: row.observedConfirmations,
  blockHeight: row.block?.height, blockHash: row.block?.hash, blockTime: row.block?.timestamp, row });
/** Foreground screen paging; authority owns the canonical source and transport. */
export class UtxoActivity {
  private state: UtxoActivityState;
  private listeners = new Set<() => void>();
  private stop: (() => void) | null = null;
  private epoch = 0;
  private pending: { request: AbortController; polling: boolean } | null = null;
  private pendingRefresh?: ReturnType<typeof setTimeout>;
  private detailRequest: AbortController | null = null;
  private active = false;
  private focused = true;
  /** Retained display pages are not fresh offset coverage after a new prefix. */
  private olderContinuation: number | null = null;
  private localRows: readonly UtxoActivityRow[] = [];
  private withLocalRows(indexed: readonly UtxoActivityRow[], local: readonly UtxoActivityRow[]): readonly UtxoActivityRow[] {
    if (!local.length) return indexed;
    const seen = new Set(indexed.map(row => row.txid));
    return Object.freeze([...local.filter(row => !seen.has(row.txid)), ...indexed].slice(0, UTXO_ACTIVITY_LIMITS.displayRows));
  }
  private pages = new Map<number, { rows: readonly UtxoActivityRow[]; hasMore: boolean; freshPending?: WeakSet<UtxoActivityRow>; refreshed: boolean }>();
  private readonly authority: UtxoActivityOwner;
  private readonly foreground: () => boolean;
  constructor(authority: UtxoActivityOwner, foreground: () => boolean) { this.authority = authority; this.foreground = foreground; this.state = this.empty(); }
  private capture(): UtxoActivityContext | null { return this.authority.getUtxoActivityContext(); }
  private empty(): UtxoActivityState { return Object.freeze({ status: 'idle', context: this.capture(), rows: Object.freeze([]), detail: null, firstPage: 0, page: 0, hasMore: false, hasNewer: false, windowed: false }); }
  private publish(value: UtxoActivityState) { this.state = Object.freeze(value); for (const listener of [...this.listeners]) { if (this.state !== value) break; if (this.listeners.has(listener)) { try { listener(); } catch { /* Observers cannot block revocation. */ } } } }
  getSnapshot = (): UtxoActivityState => this.state;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  activate(): void {
    if (this.active) return; this.active = true;
    this.stop = this.authority.subscribe(() => { if (!sameUtxoActivityContext(this.state.context, this.capture())) { this.revoke(); void this.load(); } });
    this.revoke(); void this.load();
  }
  revoke(): void {
    clearTimeout(this.pendingRefresh);
    this.detailRequest?.abort(); this.detailRequest = null;
    this.authority.releaseUtxoActivity();
    this.epoch++; this.pending?.request.abort(); this.pending = null;
    this.localRows = []; this.olderContinuation = null; this.pages.clear(); this.publish(this.empty());
  }
  dispose(): void { this.active = false; this.stop?.(); this.stop = null; this.revoke(); }
  setFocused(value: boolean): void { this.focused = value; if (!value) this.revoke(); else void this.load(); }
  isCurrent(expected = this.state.context): boolean { return this.active && this.focused && this.foreground() && sameUtxoActivityContext(expected, this.capture()); }
  clearDetail(): void {
    if (!this.state.detail && !this.detailRequest) return;
    this.detailRequest?.abort(); this.detailRequest = null;
    this.publish({ ...this.state, detail: null });
  }
  selectDetail = async (value: string): Promise<void> => {
    const txid = hash(value), owner = this.state.context, row = this.state.rows.find(item => item.txid === txid);
    if (!row || !owner || !this.isCurrent(owner)) return;
    if (this.pending?.polling) this.pending.request.abort();
    this.detailRequest?.abort(); const request = new AbortController(); this.detailRequest = request;
    const current = () => this.detailRequest === request && !request.signal.aborted && this.isCurrent(owner) && this.state.detail?.txid === txid;
    this.publish({ ...this.state, detail: Object.freeze({ txid, status: 'loading', row, from: Object.freeze([]), to: Object.freeze([]) }) });
    try {
      if (this.localRows.includes(row)) {
        if (current()) this.publish({ ...this.state, detail: Object.freeze({ txid, row, status: 'ready', from: Object.freeze([]), to: Object.freeze([]) }) });
        return;
      }
      const result = await this.authority.readUtxoActivityDetail({ txid }, request.signal);
      if (!current()) return;
      this.publish({ ...this.state, detail: Object.freeze({ ...result, status: 'ready' }) });
    } catch {
      if (current()) this.publish({ ...this.state, detail: Object.freeze({ txid, status: 'unavailable', row, from: Object.freeze([]), to: Object.freeze([]) }) });
    } finally { if (this.detailRequest === request) this.detailRequest = null; request.abort(); }
  };
  retryDetail = (): Promise<void> => this.state.detail ? this.selectDetail(this.state.detail.txid) : Promise.resolve();
  load = async (): Promise<void> => { await this.run('refresh'); };
  refresh = (): Promise<UtxoActivityConfirmation | undefined> => this.run('refresh', true);
  loadMore = async (): Promise<void> => { if (this.state.status === 'ready' && this.state.hasMore) await this.run('older', false, this.olderContinuation !== null); };
  loadNewer = async (): Promise<void> => { if (this.state.status === 'ready' && this.state.hasNewer) await this.run('newer'); };
  private schedulePendingRefresh(): void {
    clearTimeout(this.pendingRefresh);
    const first = this.pages.get(1);
    if (this.state.status !== 'ready' || this.state.firstPage !== 1 || !this.isCurrent() ||
        !(first?.rows.some(row => first.freshPending?.has(row)) || this.state.rows.some(row => this.localRows.includes(row)))) return;
    this.pendingRefresh = setTimeout(() => {
      if (this.state.detail) this.schedulePendingRefresh();
      else void this.run('poll');
    }, PENDING_REFRESH_MS);
  }
  private async run(mode: 'refresh' | 'older' | 'newer' | 'poll', indicate = false, fillOlder = false): Promise<UtxoActivityConfirmation | undefined> {
    const polling = mode === 'poll', refresh = polling || mode === 'refresh';
    if (!this.isCurrent() || this.pending && (polling || !this.pending.polling)) return;
    this.pending?.request.abort();
    clearTimeout(this.pendingRefresh);
    let before = this.state, localRows = this.localRows;
    const owner = before.context!, epoch = ++this.epoch, pending = new AbortController();
    let page = mode === 'older' ? this.olderContinuation ?? before.page + 1 : mode === 'newer' ? before.firstPage - 1 : 1;
    this.pending = { request: pending, polling };
    const seen = new Set(before.rows.map(row => row.txid));
    const deadline = fillOlder ? Date.now() + UTXO_ACTIVITY_LIMITS.timeoutMs : undefined;
    const timer = fillOlder ? setTimeout(() => pending.abort(), UTXO_ACTIVITY_LIMITS.timeoutMs) : undefined;
    const owned = () => this.pending?.request === pending && epoch === this.epoch && this.isCurrent(owner);
    const current = () => !pending.signal.aborted && owned();
    try {
      if (!polling) {
        this.clearDetail();
        if (!current()) return;
        this.publish({ ...this.state, status: 'loading' });
      }
      if (refresh && this.authority.readUnconfirmedUtxoActivity) {
        const oldLocal = new Set(this.localRows);
        let records: readonly UnconfirmedUtxoActivity[] = [];
        try { records = await this.authority.readUnconfirmedUtxoActivity(pending.signal); }
        catch { /* Public history remains available when local records cannot be read. */ }
        if (!current()) return;
        localRows = records.slice(0, UTXO_ACTIVITY_LIMITS.displayRows).map(record => Object.freeze({
          txid: record.txid, block: null, observedConfirmations: 0, receivedUnits: null, spentUnits: null,
          netUnits: null, transactionFeeUnits: record.feeSatoshis, hasAssetData: false, zdag: false, assetAmount: null,
          nativeTransfer: null, ...(record.replacement ? { replacementKind: record.replacement.kind } : {}),
        }));
        before = { ...before, rows: this.withLocalRows(before.rows.filter(row => !oldLocal.has(row)), localRows) };
      }
      // Repair revisited offsets within one owner, signal and total deadline.
      for (let read = 0; read < (fillOlder ? UTXO_ACTIVITY_LIMITS.windowPages : 1); read++) {
        if (!current()) return;
        if (deadline !== undefined && Date.now() >= deadline) { pending.abort(); return fail('CANCELLED'); }
        const value = await this.authority.readUtxoActivityPage({ page }, pending.signal);
        if (pending.signal.aborted) return fail('CANCELLED');
        if (!current()) return;
        if (!sameUtxoActivityContext(value.context, owner) || value.page !== page) return fail('CHANGED');
        const previous = this.pages.get(page);
        const prefixChanged = refresh && previous &&
          (value.rows.length !== Math.min(previous.rows.length, UTXO_ACTIVITY_LIMITS.pageSize) ||
          value.rows.some((row, index) => row.txid !== previous.rows[index]?.txid));
        const previousPending = indicate && before.status === 'ready' && previous?.refreshed
          ? previous.rows.filter((row) => previous.freshPending?.has(row))
          : undefined;
        if (refresh && before.firstPage > 1 || value.emptyAccount && !before.rows.some((row) => row.block === null)) {
          this.pages.clear(); this.olderContinuation = null;
        }
        for (const [number, saved] of this.pages) {
          const retained = mergeFreshBlockbookHistory(value.rows, saved.rows).slice(value.rows.length);
          this.pages.set(number, { ...saved, rows: retained });
        }
        const prior = this.pages.get(page)?.rows ?? [];
        // Mark only observations in this response. The page can retain older rows
        // for display, but weak membership gives those rows no fresh evidence.
        const freshPending = page === 1
          ? new WeakSet(value.rows.filter((row) => row.block === null && row.observedConfirmations === 0))
          : undefined;
        this.pages.set(page, { rows: mergeFreshBlockbookHistory(value.rows, prior), hasMore: value.hasMore, freshPending, refreshed: refresh });
        while (this.pages.size > UTXO_ACTIVITY_LIMITS.windowPages) {
          const indices = [...this.pages.keys()]; this.pages.delete(mode === 'newer' ? Math.max(...indices) : Math.min(...indices));
        }
        const indices = [...this.pages.keys()].sort((a, b) => a - b), firstPage = indices[0]!, lastPage = indices.at(-1)!;
        if (mode === 'older' && this.olderContinuation !== null)
          this.olderContinuation = value.hasMore && page < lastPage ? page + 1 : null;
        const flattened = indices.flatMap((number) => this.pages.get(number)!.rows);
        if (prefixChanged && (this.olderContinuation !== null || flattened.length > UTXO_ACTIVITY_LIMITS.displayRows ||
            !value.rows.some(row => previous!.rows.some(retained => retained.txid === row.txid)))) {
          // Restart at the first shifted offset if rows were pruned or the new
          // prefix does not join retained history. Small complete lists need no repair.
          this.olderContinuation = value.hasMore ? 2 : null;
        }
        const rows = Object.freeze(selectEvmHistoryRepresentatives(flattened.map(wrap), UTXO_ACTIVITY_LIMITS.displayRows).map((entry) => entry.row));
        const retainedRows = new Set(rows);
        for (const [number, saved] of this.pages) this.pages.set(number, { ...saved, rows: saved.rows.filter((row) => retainedRows.has(row)) });
        this.authority.retainUtxoActivityRows(rows);
        if (!current()) return;
        this.localRows = localRows;
        const next: UtxoActivityState = { status: 'ready', context: owner,
          rows: firstPage === 1 ? this.withLocalRows(rows, localRows) : rows, detail: null, firstPage, page: lastPage,
          hasMore: mode === 'older' && !value.hasMore ? false : this.olderContinuation !== null || this.pages.get(lastPage)!.hasMore, hasNewer: firstPage > 1,
          windowed: firstPage > 1 || flattened.length > UTXO_ACTIVITY_LIMITS.displayRows };
        const continueOlder = fillOlder && read + 1 < UTXO_ACTIVITY_LIMITS.windowPages && next.hasMore && !rows.some(row => !seen.has(row.txid));
        this.publish(continueOlder ? { ...next, status: 'loading' } : next);
        if (continueOlder) { before = next; page = this.olderContinuation ?? lastPage + 1; continue; }
        const confirmed = previousPending?.some((priorRow) => rows.some((row) =>
          row.txid === priorRow.txid && row.block !== null && row.observedConfirmations > 0 && value.rows.includes(row)));
        if (confirmed && current()) {
          let consumed = false;
          return Object.freeze({ consume: () => {
            if (consumed) return false;
            consumed = true;
            return this.isCurrent(owner) && this.epoch === epoch;
          } });
        }
        return;
      }
    } catch {
      if (!polling && owned()) {
        this.localRows = localRows;
        this.publish({ ...before, detail: null, status: before.rows.length ? 'stale' : 'unavailable', hasMore: false });
      }
    } finally {
      clearTimeout(timer); pending.abort();
      if (this.pending?.request === pending) {
        this.pending = null;
        this.schedulePendingRefresh();
      }
    }
  }
}
