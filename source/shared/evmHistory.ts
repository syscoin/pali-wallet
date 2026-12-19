import { CHAIN_IDS } from './evmNetworks.ts';
import { isTransactionInBlock as isHistoryTransactionInBlock } from './transactionBlockStatus.ts';

// EIP-7708 native transfers use the same event signature as ERC-20 transfers.
export const NATIVE_TRANSFER_EMITTER =
  '0xfffffffffffffffffffffffffffffffffffffffe';

/** A Frame can have no unique external call target without deploying a contract. */
export const isZkSysHistoryFrame = (tx?: {
  chainId?: unknown;
  type?: unknown;
}) =>
  (tx?.chainId === CHAIN_IDS.ZKSYS_MAINNET ||
    tx?.chainId === CHAIN_IDS.ZKSYS_TANENBAUM_TESTNET) &&
  (tx.type === 6 || tx.type === '6' || tx.type === '0x6');

export const EVM_ACTIVITY_CURSOR_STALE = 'EVM_ACTIVITY_CURSOR_STALE';

/** Visible RPC-only Activity follows pending rows and short-lived mined placements. */
export function needsVisibleEvmPlacementCheck(
  tx: {
    hash?: string;
    isReplaced?: boolean;
    status?: unknown;
    timestamp?: unknown;
  },
  now = Date.now()
) {
  if (!tx?.hash || tx.isReplaced || tx.status === 'replaced') return false;
  if (!isHistoryTransactionInBlock(tx)) return true;
  const timestampMs = Number(tx.timestamp) * 1000;
  return timestampMs > now - 5 * 60_000 && timestampMs <= now + 60_000;
}

const orphanedPlacement = Symbol('orphanedPlacement');
const incompleteHistory = Symbol('incompleteHistory');
const explorerPage = Symbol('explorerPage');
export type EvmExplorerPage = {
  displaced?: readonly string[];
  hasMore: boolean;
};

export const markEvmExplorerHasMore = <T>(
  transactions: T[],
  hasMore: boolean,
  displaced?: readonly string[]
): T[] =>
  Object.defineProperty(transactions, explorerPage, {
    value: { hasMore, displaced },
  });

export const getEvmExplorerPage = (
  transactions: unknown
): EvmExplorerPage | undefined =>
  Array.isArray(transactions)
    ? (transactions as unknown[] & { [explorerPage]?: EvmExplorerPage })[
        explorerPage
      ]
    : undefined;

export const getEvmExplorerHasMore = (
  transactions: unknown
): boolean | undefined => getEvmExplorerPage(transactions)?.hasMore;

export const markEvmHistoryIncomplete = <T>(transactions: T[]): T[] =>
  Object.defineProperty(transactions, incompleteHistory, { value: true });

export const isEvmHistoryIncomplete = (transactions: unknown): boolean =>
  Array.isArray(transactions) &&
  (transactions as unknown[] & { [incompleteHistory]?: true })[
    incompleteHistory
  ] === true;

/** A verified inner outcome applies only to this exact mined placement. */
export function markEvmSmartOutcome<
  T extends { blockHash?: string; blockNumber?: number }
>(transaction: T, success: boolean, smartAccount: string) {
  return {
    ...transaction,
    smartAccountOutcome: {
      blockHash: transaction.blockHash,
      blockNumber: transaction.blockNumber,
      success,
      smartAccount: smartAccount.toLowerCase(),
    },
  };
}
const smartOutcome = (tx: any) => {
  const outcome = tx?.smartAccountOutcome;
  return outcome &&
    typeof outcome.success === 'boolean' &&
    Number.isSafeInteger(outcome.blockNumber) &&
    outcome.blockNumber >= 0 &&
    typeof outcome.blockHash === 'string' &&
    /^0x[0-9a-f]{64}$/i.test(outcome.blockHash) &&
    typeof outcome.smartAccount === 'string' &&
    /^0x[0-9a-f]{40}$/i.test(outcome.smartAccount) &&
    outcome.smartAccount.toLowerCase() ===
      tx.smartAccountExecutionFrom?.toLowerCase() &&
    outcome.blockNumber === Number(tx.blockNumber) &&
    outcome.blockHash.toLowerCase() === tx.blockHash?.toLowerCase()
    ? outcome
    : undefined;
};

/** Carry a checked old placement only through this in-memory history merge. */
export const markEvmHistoryOrphaned = <
  T extends { blockHash?: string; blockNumber?: number }
>(
  transaction: T
) => ({
  ...transaction,
  nativeTransfers: undefined,
  frameCandidateFor: undefined,
  blockNumber: null,
  blockHash: null,
  confirmations: 0,
  status: 'pending',
  success: null,
  isError: null,
  // eslint-disable-next-line camelcase
  txreceipt_status: null,
  [orphanedPlacement]: {
    blockHash: transaction.blockHash,
    blockNumber: Number(transaction.blockNumber),
  },
});

export const EVM_TRANSACTION_HISTORY_SOURCE = {
  ExplorerPending: 'explorer-pendingtxlist',
  ExplorerTokenTransfer: 'explorer-tokentx',
  ExplorerTransaction: 'explorer-txlist',
  LocalSigned: 'local-signed',
} as const;

export type EvmTransactionHistorySource =
  (typeof EVM_TRANSACTION_HISTORY_SOURCE)[keyof typeof EVM_TRANSACTION_HISTORY_SOURCE];

export const parseEvmInteger = (value: unknown): number | undefined => {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }

  const parsed =
    typeof value === 'string' && value.toLowerCase().startsWith('0x')
      ? parseInt(value, 16)
      : Number(value);

  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
};

/** Explorer normalization and representative selection used by both wallet hosts.
 * Transport bounds, persistence and UI rendering remain platform adapters. */
export const mapExplorerReceiptStatus = (item: any) => {
  const binaryStatus = (value: unknown): '0' | '1' | null => {
    if (
      value === 0 ||
      value === '0' ||
      (typeof value === 'string' && /^0x0+$/i.test(value))
    )
      return '0';
    if (
      value === 1 ||
      value === '1' ||
      (typeof value === 'string' && /^0x0*1$/i.test(value))
    )
      return '1';
    return null;
  };
  const error = binaryStatus(
    typeof item.isError === 'boolean' ? Number(item.isError) : item.isError
  );
  const status =
    binaryStatus(item.txreceipt_status) ??
    (error === null ? null : error === '0' ? '1' : '0');
  return {
    // A receipt status describes success; isError describes the opposite.
    // Keep both coherent when explicit receipt status overrides explorer flags.
    // eslint-disable-next-line camelcase
    txreceipt_status: status,
    isError: status === null ? null : status === '0' ? '1' : '0',
  };
};

// Initial and paginated explorer reads use exactly the same normalization.
export const mapEvmExplorerTransaction = (
  item: any,
  chainIdForMap: number,
  overrideTo?: string,
  historySource: EvmTransactionHistorySource = EVM_TRANSACTION_HISTORY_SOURCE.ExplorerTransaction
) => {
  let timestamp = parseInt(item.timeStamp, 10);
  const now = Math.floor(Date.now() / 1000);
  const oneYearFromNow = now + 365 * 24 * 60 * 60;
  if (
    !timestamp ||
    isNaN(timestamp) ||
    timestamp < 0 ||
    timestamp > oneYearFromNow
  ) {
    timestamp = now;
  }
  const blockNumberParsed =
    item.blockNumber !== undefined && item.blockNumber !== null
      ? parseInt(item.blockNumber)
      : undefined;
  const confirmationsParsed =
    item.confirmations !== undefined && item.confirmations !== null
      ? parseInt(item.confirmations)
      : 0;
  const nonceParsed =
    item.nonce !== undefined && item.nonce !== null
      ? parseInt(item.nonce)
      : undefined;
  return {
    hash: item.hash,
    from: item.from,
    to: overrideTo ?? item.to,
    value: item.value,
    blockNumber: blockNumberParsed,
    blockHash: item.blockHash,
    timestamp,
    confirmations: confirmationsParsed,
    chainId: chainIdForMap,
    input: item.input,
    gasPrice: item.gasPrice,
    gas: item.gas || item.gasLimit,
    nonce: nonceParsed,
    type: parseEvmInteger(item.type),
    r: item.r,
    s: item.s,
    v: parseEvmInteger(item.v),
    historySource,
    ...mapExplorerReceiptStatus(item),
  } as any;
};

export const EVM_TRANSFER_TOPIC =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

export type EvmNativeTransfer = Readonly<{
  from: string;
  logIndex: number;
  to: string;
  value: string;
}>;

const word = /^0x[0-9a-f]{64}$/i;
const addressWord = /^0x0{24}[0-9a-f]{40}$/i;
const evmAddress = /^0x[0-9a-f]{40}$/i;

type NativePlacement = {
  blockHash?: unknown;
  blockNumber?: unknown;
  chainId?: unknown;
  hash?: unknown;
  isError?: unknown;
  // eslint-disable-next-line camelcase
  txreceipt_status?: unknown;
  type?: unknown;
};

function isMinedPlacement<T extends NativePlacement>(
  tx: T
): tx is T & { blockHash: string; hash: string } {
  return (
    typeof tx.hash === 'string' &&
    word.test(tx.hash) &&
    typeof tx.blockHash === 'string' &&
    word.test(tx.blockHash) &&
    Number.isSafeInteger(Number(tx.blockNumber)) &&
    Number(tx.blockNumber) > 0
  );
}

export function isSuccessfulFramePayment<T extends NativePlacement>(
  tx: T
): tx is T & { blockHash: string; hash: string } {
  return (
    isZkSysHistoryFrame(tx) &&
    isMinedPlacement(tx) &&
    mapExplorerReceiptStatus(tx).isError === '0'
  );
}

/** Only a contradictory placement can retire a payment. Absence from a
 * page, omitted hints and temporary read failures are inconclusive. */
export function displacedNativePayment(
  previous: any,
  fresh: any,
  owner: string
) {
  if (
    (!previous.nativeTransfers?.length && !previous.frameCandidateFor) ||
    previous.historySource !==
      EVM_TRANSACTION_HISTORY_SOURCE.ExplorerTransaction ||
    !isSuccessfulFramePayment(previous) ||
    previous.chainId !== fresh.chainId ||
    previous.hash.toLowerCase() !== fresh.hash?.toLowerCase?.() ||
    belongsToEvmHistoryAccount(
      {
        from: previous.from,
        to: previous.to,
        smartAccountExecutionFrom: previous.smartAccountExecutionFrom,
      },
      owner
    )
  )
    return false;
  // An independently mined token transfer can be the only observation of
  // a new inclusion. Never borrow this identity from a pending token hint.
  if (
    fresh.historySource === EVM_TRANSACTION_HISTORY_SOURCE.ExplorerTokenTransfer
  ) {
    return (
      isMinedPlacement(fresh) &&
      belongsToEvmHistoryAccount(fresh, owner) &&
      previous.blockHash.toLowerCase() !== fresh.blockHash.toLowerCase()
    );
  }
  if (belongsToEvmHistoryAccount(fresh, owner)) return false;
  const old = fresh[orphanedPlacement];
  if (old)
    return (
      old.blockHash === previous.blockHash &&
      old.blockNumber === previous.blockNumber
    );
  if (
    !isZkSysHistoryFrame(fresh) ||
    !isMinedPlacement(fresh) ||
    fresh.historySource !== EVM_TRANSACTION_HISTORY_SOURCE.ExplorerTransaction
  )
    return false;
  const status = mapExplorerReceiptStatus(fresh).isError;
  return (
    status === '1' ||
    (status === '0' &&
      (fresh.blockHash.toLowerCase() !== previous.blockHash.toLowerCase() ||
        (Array.isArray(fresh.nativeTransfers) &&
          fresh.nativeTransfers.length === 0)))
  );
}

// Indexed hints can be saved for every transaction on a page. A single
// transient receipt may contain many more logs, including unrelated events.
const MAX_INDEXED_FRAME_TRANSFERS = 512;
export const MAX_FRAME_RECEIPT_LOGS = 1024;

export type EvmReceiptTokenTransfer = EvmNativeTransfer &
  Readonly<{ contractAddress: string }>;
export type FrameTransfer = EvmNativeTransfer &
  Readonly<{ contractAddress?: string }>;

/** An empty provider receipt supersedes all indexed hints. Distinct positions
 * can represent equal payments. The outer fee payer may not be a participant. */
function readFrameTransfers(
  tx: NativePlacement & { nativeTransfers?: unknown },
  owner: string,
  logs?: readonly unknown[],
  partial: boolean | 'candidate' = false
): readonly FrameTransfer[] | null {
  if (logs && logs.length > MAX_FRAME_RECEIPT_LOGS) return null;
  const input = logs === undefined ? tx.nativeTransfers : logs;
  if (
    !Array.isArray(input) ||
    !input.length ||
    !isZkSysHistoryFrame(tx) ||
    !isMinedPlacement(tx) ||
    mapExplorerReceiptStatus(tx).isError !== (partial ? '1' : '0') ||
    (partial === true && !logs) ||
    !evmAddress.test(owner)
  )
    return [];
  const target = owner.toLowerCase();
  const kept = new Map<number, FrameTransfer>();
  for (const row of input) {
    if (!row || typeof row !== 'object') continue;
    let { from, to, value, logIndex } = row;
    let contractAddress: string | undefined;
    if (logs !== undefined) {
      const { topics, data } = row;
      if (
        typeof row.address !== 'string' ||
        !evmAddress.test(row.address) ||
        !Array.isArray(topics) ||
        topics.length !== 3 ||
        typeof topics[0] !== 'string' ||
        topics[0].toLowerCase() !== EVM_TRANSFER_TOPIC ||
        typeof topics[1] !== 'string' ||
        typeof topics[2] !== 'string' ||
        !addressWord.test(topics[1]) ||
        !addressWord.test(topics[2]) ||
        typeof data !== 'string' ||
        !word.test(data)
      )
        continue;
      if (
        row.removed ||
        typeof row.transactionHash !== 'string' ||
        row.transactionHash.toLowerCase() !== tx.hash.toLowerCase() ||
        typeof row.blockHash !== 'string' ||
        row.blockHash.toLowerCase() !== tx.blockHash.toLowerCase() ||
        Number(row.blockNumber) !== Number(tx.blockNumber)
      )
        return [];
      const emitter = row.address.toLowerCase();
      if (emitter !== NATIVE_TRANSFER_EMITTER) contractAddress = emitter;
      from = '0x' + topics[1].slice(-40);
      to = '0x' + topics[2].slice(-40);
      value = BigInt(data).toString();
      logIndex = row.index ?? logIndex;
    }
    if (
      typeof from !== 'string' ||
      typeof to !== 'string' ||
      !evmAddress.test(from) ||
      !evmAddress.test(to) ||
      typeof value !== 'string' ||
      !/^(?:0|[1-9][0-9]{0,77})$/.test(value) ||
      BigInt(value) >= BigInt(1) << BigInt(256) ||
      !(
        typeof logIndex === 'number' ||
        (typeof logIndex === 'string' &&
          /^(0|[1-9][0-9]{0,15}|0x[0-9a-f]{1,14})$/i.test(logIndex))
      )
    )
      continue;
    logIndex = Number(logIndex);
    from = from.toLowerCase();
    to = to.toLowerCase();
    if (
      !Number.isSafeInteger(logIndex) ||
      logIndex < 0 ||
      (!contractAddress && (from === to || value === '0')) ||
      (from !== target && to !== target)
    )
      continue;
    // An oversized, byte-bounded explorer page still identifies a lookup to try.
    // Stop at the first matching hint without saving or crediting a prefix.
    if (!logs && input.length > MAX_INDEXED_FRAME_TRANSFERS) return null;
    const previous = kept.get(logIndex);
    if (
      previous &&
      (previous.contractAddress !== contractAddress ||
        previous.from !== from ||
        previous.to !== to ||
        previous.value !== value)
    )
      return [];
    const movement = { from, to, value, logIndex };
    kept.set(
      logIndex,
      Object.freeze(
        contractAddress ? { ...movement, contractAddress } : movement
      )
    );
  }
  return Object.freeze(
    [...kept.values()].sort((a, b) => a.logIndex - b.logIndex)
  );
}

export function getEvmFrameTransfers(
  tx: NativePlacement & { nativeTransfers?: unknown },
  owner: string,
  logs?: readonly unknown[],
  partial = false
) {
  const nativeTransfers: EvmNativeTransfer[] = [];
  const tokenTransfers: EvmReceiptTokenTransfer[] = [];
  const transfers = readFrameTransfers(tx, owner, logs, partial);
  for (const row of transfers ?? []) {
    if ('contractAddress' in row && row.contractAddress) {
      tokenTransfers.push({ ...row, contractAddress: row.contractAddress });
    } else nativeTransfers.push(row);
  }
  return {
    incomplete: transfers === null,
    nativeTransfers: Object.freeze(nativeTransfers),
    tokenTransfers: Object.freeze(tokenTransfers),
  };
}

/** Only confirmed account history may contribute address-scoped explorer hints. */
export function mapEvmAccountTransaction(
  item: any,
  chainId: number,
  owner: string
) {
  const tx = mapEvmExplorerTransaction(item, chainId);
  if (item.nativeTransfers && isZkSysHistoryFrame(tx)) {
    const nativeTransfers = readFrameTransfers(
      { ...tx, nativeTransfers: item.nativeTransfers },
      owner
    );
    if (nativeTransfers === null) tx.frameCandidateFor = owner.toLowerCase();
    else if (
      nativeTransfers.length ||
      (Array.isArray(item.nativeTransfers) && item.nativeTransfers.length === 0)
    )
      tx.nativeTransfers = nativeTransfers;
  }
  // A failed Frame can contain completed transfers. Keep only the lookup
  // scope until the provider confirms the individual execution results.
  if (chainId === CHAIN_IDS.ZKSYS_MAINNET && item.nativeTransferCandidates) {
    const candidates = readFrameTransfers(
      { ...tx, nativeTransfers: item.nativeTransferCandidates },
      owner,
      undefined,
      'candidate'
    );
    if (candidates === null || candidates.length)
      tx.frameCandidateFor = owner.toLowerCase();
  }
  return tx;
}

const explorerTokenFields = (event: any, chainId: number) => ({
  chainId,
  contractAddress: event.contractAddress,
  recipient: event.to,
  value: event.tokenValue ?? event.value,
  decimals: event.tokenDecimal,
  symbol: event.tokenSymbol,
  tokenId: event.tokenID ?? event.tokenId,
  tokenStandard: event.tokenType ?? event.tokenStandard,
});

export const mapEvmExplorerTokenTransfer = (event: any, chainId: number) => ({
  ...mapEvmExplorerTransaction(
    event,
    chainId,
    event.contractAddress,
    EVM_TRANSACTION_HISTORY_SOURCE.ExplorerTokenTransfer
  ),
  tokenRecipient: event.to,
  tokenTransfer: explorerTokenFields(event, chainId),
});

/** Recognize explicit empty account-history envelopes without hiding API errors. */
export function isEmptyEvmHistoryResponse(
  value: unknown,
  feed: 'txlist' | 'tokentx'
): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const reply = value as Record<string, unknown>;
  return (
    reply.status === '0' &&
    Array.isArray(reply.result) &&
    reply.result.length === 0 &&
    (reply.message === 'No transactions found' ||
      (feed === 'tokentx' && reply.message === 'No token transfers found'))
  );
}

export function explorerApiError(
  reply: any,
  status: number,
  feed: 'txlist' | 'tokentx'
): string | undefined {
  if (!reply) return `Explorer API status ${status}`;
  if (isEmptyEvmHistoryResponse(reply, feed)) return undefined;
  if (reply.status === '0' || reply.message === 'NOTOK')
    return typeof reply.result === 'string' && reply.result
      ? reply.result
      : String(reply.message || 'Explorer API error');
  return reply.status === '1' && Array.isArray(reply.result)
    ? undefined
    : 'Invalid explorer history response';
}

const evmHistorySourcePriority = (tx: any): number => {
  const source = (tx as any).historySource;
  if (source === EVM_TRANSACTION_HISTORY_SOURCE.LocalSigned) return 1;
  if (
    source === EVM_TRANSACTION_HISTORY_SOURCE.ExplorerTokenTransfer ||
    (source !== EVM_TRANSACTION_HISTORY_SOURCE.ExplorerTransaction &&
      source !== EVM_TRANSACTION_HISTORY_SOURCE.ExplorerPending &&
      (tx as any).tokenRecipient !== undefined)
  )
    return 0;
  return 2;
};

// A Frame may pay SYS and move a token in opposite directions. Preserve
// the outer fee payer and attach only events from the same inclusion.
function withFrameToken<T extends NativePlacement>(
  frame: T,
  event: NativePlacement & { from?: string },
  transfer: ReturnType<typeof explorerTokenFields> | undefined,
  chainId: number,
  sender = event.from
): T {
  if (
    !isSuccessfulFramePayment(frame) ||
    frame.chainId !== chainId ||
    transfer?.chainId !== chainId ||
    Number(event.blockNumber) !== Number(frame.blockNumber) ||
    (event.blockHash &&
      String(event.blockHash).toLowerCase() !==
        frame.blockHash.toLowerCase()) ||
    !evmAddress.test(sender || '') ||
    !evmAddress.test(transfer.recipient) ||
    !evmAddress.test(transfer.contractAddress) ||
    transfer.contractAddress.toLowerCase() === NATIVE_TRANSFER_EMITTER
  )
    return frame;
  return {
    ...frame,
    tokenRecipient: transfer.recipient,
    tokenSender: sender,
    tokenTransfer: transfer,
  };
}

/** Merge normalized display rows; never use source priority for signing authority. */
function mergeNormalizedEvmHistory<
  T extends NativePlacement & {
    from?: string;
    hash: string;
    historySource?: unknown;
    tokenSender?: string;
    tokenTransfer?: ReturnType<typeof explorerTokenFields>;
    txid?: string;
  }
>(base: readonly T[], additional: readonly T[], chainId: number): T[] {
  const byHash = new Map<string, T>();
  const key = (tx: T) => String(tx.hash || tx.txid || '').toLowerCase();

  for (const tx of base) {
    const hash = key(tx);
    if (hash) byHash.set(hash, tx);
  }
  for (const tx of additional) {
    const hash = key(tx);
    if (!hash) continue;
    const existing = byHash.get(hash);
    // Real explorer bodies replace local summaries and token placeholders.
    // Equal-priority rows retain the established initial-page precedence.
    if (!existing) {
      byHash.set(hash, tx);
      continue;
    }
    const replace =
      evmHistorySourcePriority(tx) > evmHistorySourcePriority(existing);
    const body = replace ? tx : existing;
    const token = replace ? existing : tx;
    // A re-read can already carry a joined event. Its outer payer isn't
    // necessarily the token sender, so never infer one from the other.
    const sender =
      token.historySource ===
      EVM_TRANSACTION_HISTORY_SOURCE.ExplorerTokenTransfer
        ? token.from
        : token.historySource ===
            EVM_TRANSACTION_HISTORY_SOURCE.ExplorerTransaction &&
          token.tokenSender &&
          isSuccessfulFramePayment(token)
        ? token.tokenSender
        : undefined;
    if (
      sender &&
      token.chainId === chainId &&
      body.historySource ===
        EVM_TRANSACTION_HISTORY_SOURCE.ExplorerTransaction &&
      !body.tokenTransfer
    )
      byHash.set(
        hash,
        withFrameToken(body, token, token.tokenTransfer, chainId, sender)
      );
    else if (replace) byHash.set(hash, tx);
  }
  return Array.from(byHash.values());
}

/** Prefer the real transaction body over token-event placeholders. */
export function mergeEvmExplorerTransactions<
  T extends { hash: string; timestamp?: number }
>(
  base: readonly T[],
  tokenEvents: readonly any[],
  chainId: number,
  annotateBase = false,
  additionalBase?: readonly T[]
): T[] {
  const baseRows = additionalBase
    ? mergeNormalizedEvmHistory(base, additionalBase, chainId)
    : base;
  const byHash = new Map<string, any>();
  for (const event of tokenEvents) {
    const hash = String(
      annotateBase ? event.hash || '' : event.hash
    ).toLowerCase();
    if (hash && !byHash.has(hash)) byHash.set(hash, event);
  }
  const merged = baseRows.map((tx) => {
    const event = byHash.get(String(tx.hash || '').toLowerCase());
    if (!event) return tx;
    if (isZkSysHistoryFrame(tx as NativePlacement))
      return withFrameToken(
        tx,
        event,
        explorerTokenFields(event, chainId),
        chainId
      );
    return annotateBase ? { ...tx, tokenRecipient: event.to } : tx;
  });
  const seen = new Set(baseRows.map((tx) => String(tx.hash).toLowerCase()));
  for (const [hash, event] of byHash) {
    if (seen.has(hash)) continue;
    merged.push(mapEvmExplorerTokenTransfer(event, chainId));
    seen.add(hash);
  }
  return merged.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
}

export type EvmHistoryDirection = 'sent' | 'received' | 'self' | 'unknown';
export function getEvmHistoryDirection(
  tx: NativePlacement & {
    from?: string | null;
    historySource?: unknown;
    nativeTransfers?: readonly EvmNativeTransfer[];
    to?: string | null;
    tokenRecipient?: string | null;
    tokenSender?: string;
    tokenTransfer?: unknown;
    value?: unknown;
  },
  owner: string,
  transfers: readonly { from: string; to: string }[] = []
): EvmHistoryDirection {
  const address = owner.toLowerCase();
  const native = tx.nativeTransfers;
  if (native?.length && isSuccessfulFramePayment(tx)) {
    const out = native.some((e) => e.from === address);
    const into = native.some((e) => e.to === address);
    if (out || into) return out && into ? 'self' : out ? 'sent' : 'received';
  }
  if (tx.tokenSender && tx.tokenTransfer && isSuccessfulFramePayment(tx)) {
    const sent = tx.tokenSender.toLowerCase() === address;
    const received = tx.tokenRecipient?.toLowerCase() === address;
    if (sent || received)
      return sent && received ? 'self' : sent ? 'sent' : 'received';
  }
  // A return in another asset cannot turn the rendered native debit into self.
  // Token-event placeholders carry token units in value, not a native payment.
  const value = String(tx.value ?? '0');
  const nativePayment =
    tx.historySource !== EVM_TRANSACTION_HISTORY_SOURCE.ExplorerTokenTransfer &&
    !tx.tokenTransfer &&
    /^(?:0x[0-9a-f]+|\d+)$/i.test(value) &&
    !/^(?:0x)?0+$/i.test(value);
  const outgoing =
    tx.from?.toLowerCase() === address ||
    (!nativePayment &&
      transfers.some((event) => event.from.toLowerCase() === address));
  const incoming =
    (nativePayment ? tx.to : tx.tokenRecipient || tx.to)?.toLowerCase() ===
      address ||
    (!nativePayment &&
      transfers.some((event) => event.to.toLowerCase() === address));
  return outgoing && incoming
    ? 'self'
    : outgoing
    ? 'sent'
    : incoming
    ? 'received'
    : 'unknown';
}
export function belongsToEvmHistoryAccount(
  tx: NativePlacement & {
    frameCandidateFor?: string;
    from?: string | null;
    nativeTransfers?: readonly EvmNativeTransfer[];
    smartAccountExecutionFrom?: string;
    to?: string | null;
    tokenRecipient?: string | null;
  },
  owner: string
): boolean {
  return (
    getEvmHistoryDirection(tx, owner) !== 'unknown' ||
    (tx.frameCandidateFor === owner.toLowerCase() &&
      (isSuccessfulFramePayment(tx) ||
        (tx.chainId === CHAIN_IDS.ZKSYS_MAINNET &&
          isZkSysHistoryFrame(tx) &&
          isMinedPlacement(tx) &&
          mapExplorerReceiptStatus(tx).isError === '1'))) ||
    tx.tokenRecipient?.toLowerCase() === owner.toLowerCase() ||
    tx.smartAccountExecutionFrom?.toLowerCase?.() === owner.toLowerCase()
  );
}
export const selectEvmHistoryRepresentatives = <
  T extends { confirmations: number }
>(
  transactions: readonly T[],
  limit = 30
): T[] => {
  // Group transactions by their ID and keep the best version
  const txMap = new Map<string, any>();
  const verifiedOutcomes = new Map<string, any>();
  const outcomeKey = (tx: any) =>
    `${tx.hash?.toLowerCase()}:${tx.blockHash?.toLowerCase()}:${Number(
      tx.blockNumber
    )}:${tx.smartAccountExecutionFrom?.toLowerCase()}`;
  // A token event's sender and outer nonce do not identify an EOA transaction.
  // Once its real body is present, keep that body's existing nonce grouping.
  const outerHashes = new Set<string>();
  for (const input of transactions) {
    const tx = input as any;
    const hash = 'hash' in tx ? tx.hash : tx.txid;
    if (evmHistorySourcePriority(tx) > 0 && typeof hash === 'string' && hash)
      outerHashes.add(hash.toLowerCase());
    const outcome = smartOutcome(tx);
    if (outcome) verifiedOutcomes.set(outcomeKey(tx), outcome);
  }

  for (const input of transactions) {
    const tx = input as any;
    const tokenPlaceholder = evmHistorySourcePriority(tx) === 0;
    if (
      tokenPlaceholder &&
      outerHashes.has(('hash' in tx ? tx.hash : tx.txid).toLowerCase())
    )
      continue;
    // For EVM transactions, nonce is only unique per sender. Include `from`
    // so inbound and outbound txs with the same nonce do not collapse together.
    // For UTXO or transactions without a sender nonce, use hash/txid.
    let id: string;
    if (
      !tokenPlaceholder &&
      'nonce' in tx &&
      typeof tx.nonce === 'number' &&
      'from' in tx &&
      tx.from
    ) {
      id = `${tx.from.toLowerCase()}:${tx.nonce}`;
    } else {
      id = ('hash' in tx ? tx.hash : tx.txid).toLowerCase();
    }

    // Normal deduplication by hash
    const existing = txMap.get(id);
    const sameTransaction =
      existing &&
      ('hash' in existing ? existing.hash : existing.txid).toLowerCase() ===
        ('hash' in tx ? tx.hash : tx.txid).toLowerCase();

    // Two mined rows under the same id with different block hashes mean a
    // reorg moved the transaction; the later-observed row (provider rows are
    // merged after vault rows) carries the canonical placement and must win
    // even though a later block height yields fewer confirmations.
    const isReorgReplacement = Boolean(
      existing &&
        isHistoryTransactionInBlock(existing) &&
        isHistoryTransactionInBlock(tx) &&
        (existing as any).blockHash &&
        (tx as any).blockHash &&
        String((existing as any).blockHash).toLowerCase() !==
          String((tx as any).blockHash).toLowerCase()
    );
    const orphan = tx[orphanedPlacement];
    const isOrphanedPlacement = Boolean(
      sameTransaction &&
        orphan &&
        Number(existing.blockNumber) === orphan.blockNumber &&
        String(existing.blockHash).toLowerCase() ===
          String(orphan.blockHash).toLowerCase()
    );

    // Update if: no existing tx, more confirmations, reorg replacement, or
    // transaction just got into a block
    const shouldUpdate =
      !existing ||
      tx.confirmations > existing.confirmations ||
      isReorgReplacement ||
      isOrphanedPlacement ||
      (existing &&
        !isHistoryTransactionInBlock(existing) &&
        isHistoryTransactionInBlock(tx));

    if (shouldUpdate) {
      // If this is a new tx or has better status, it becomes our candidate
      const mergedTx = existing ? { ...tx } : tx;

      // Timestamps belong to a hash, not the nonce shared by its replacements.
      if (existing && sameTransaction) {
        if (
          (existing.nativeTransfers?.length || existing.frameCandidateFor) &&
          !tx.frameCandidateFor &&
          tx.nativeTransfers === undefined &&
          existing.blockHash === tx.blockHash &&
          isSuccessfulFramePayment(existing) &&
          isSuccessfulFramePayment(tx)
        ) {
          mergedTx.nativeTransfers = existing.nativeTransfers;
          mergedTx.frameCandidateFor = existing.frameCandidateFor;
        }
        const TSTAMP_PROP = 'timestamp' as string;
        const BLOCKTIME_PROP = 'blockTime' as string;

        if (
          existing[TSTAMP_PROP] &&
          (!mergedTx[TSTAMP_PROP] ||
            existing[TSTAMP_PROP] < mergedTx[TSTAMP_PROP])
        ) {
          (mergedTx as any)[TSTAMP_PROP] = existing[TSTAMP_PROP];
        }

        if (
          existing[BLOCKTIME_PROP] &&
          (!mergedTx[BLOCKTIME_PROP] ||
            existing[BLOCKTIME_PROP] < mergedTx[BLOCKTIME_PROP])
        ) {
          (mergedTx as any)[BLOCKTIME_PROP] = existing[BLOCKTIME_PROP];
        }
      }

      txMap.set(id, mergedTx);
    } else if (existing) {
      // The existing tx has same or more confirmations, but enrich it with
      // authoritative explorer metadata and earlier timestamps. Older vault
      // rows may predate the source/type fields used for EOA nonce filtering.
      const TSTAMP_PROP = 'timestamp' as string;
      const BLOCKTIME_PROP = 'blockTime' as string;

      let updated = false;
      const mergedTx = { ...existing };

      // A corrected receipt may arrive with unchanged confirmation depth.
      // Never keep payment effects from a failed inclusion.
      if (
        sameTransaction &&
        isZkSysHistoryFrame(tx) &&
        isMinedPlacement(tx) &&
        existing.blockHash === tx.blockHash &&
        Number(existing.blockNumber) === Number(tx.blockNumber)
      ) {
        const result = mapExplorerReceiptStatus(tx);
        if (result.isError !== null) {
          const failed = result.isError === '1';
          Object.assign(mergedTx, result);
          if (mergedTx.success !== undefined) mergedTx.success = !failed;
          if (mergedTx.status !== undefined)
            mergedTx.status = failed ? 'failed' : 'success';
          if (
            failed ||
            tx.frameCandidateFor ||
            tx.nativeTransfers !== undefined
          ) {
            mergedTx.nativeTransfers = failed ? undefined : tx.nativeTransfers;
            mergedTx.frameCandidateFor = tx.frameCandidateFor;
          }
          if (failed || tx.tokenTransfer) {
            mergedTx.tokenSender = failed ? undefined : tx.tokenSender;
            mergedTx.tokenRecipient = failed ? undefined : tx.tokenRecipient;
            mergedTx.tokenTransfer = failed ? undefined : tx.tokenTransfer;
          }
          updated = true;
        }
      }

      for (const metadataProperty of ['historySource', 'type', 'r', 's', 'v']) {
        if (
          (tx as any)[metadataProperty] !== undefined &&
          (tx as any)[metadataProperty] !== (existing as any)[metadataProperty]
        ) {
          (mergedTx as any)[metadataProperty] = (tx as any)[metadataProperty];
          updated = true;
        }
      }

      if (
        sameTransaction &&
        tx[TSTAMP_PROP] &&
        (!existing[TSTAMP_PROP] || tx[TSTAMP_PROP] < existing[TSTAMP_PROP])
      ) {
        (mergedTx as any)[TSTAMP_PROP] = tx[TSTAMP_PROP];
        updated = true;
      }

      if (
        sameTransaction &&
        tx[BLOCKTIME_PROP] &&
        (!existing[BLOCKTIME_PROP] ||
          tx[BLOCKTIME_PROP] < existing[BLOCKTIME_PROP])
      ) {
        (mergedTx as any)[BLOCKTIME_PROP] = tx[BLOCKTIME_PROP];
        updated = true;
      }

      if (updated) {
        txMap.set(id, mergedTx);
      }
    }
  }

  // Convert to array and sort
  const deduplicatedTxs = Array.from(txMap.values()).map((tx) => {
    const outcome = verifiedOutcomes.get(outcomeKey(tx));
    return outcome
      ? {
          ...tx,
          smartAccountOutcome: outcome,
          smartAccountExecution: true,
          isError: outcome.success ? '0' : '1',
          // eslint-disable-next-line camelcase
          txreceipt_status: outcome.success ? '1' : '0',
          ...(tx.success === undefined ? {} : { success: outcome.success }),
          ...(tx.status === undefined
            ? {}
            : { status: outcome.success ? 'success' : 'failed' }),
        }
      : tx;
  });

  // Sort by confirmations ascending (pending first), then by timestamp descending
  deduplicatedTxs.sort((a, b) => {
    if (a.confirmations !== b.confirmations) {
      return a.confirmations - b.confirmations; // pending (0) first
    }
    // If confirmations are equal, sort by timestamp descending
    const aTime = (a as any).timestamp || (a as any).blockTime || 0;
    const bTime = (b as any).timestamp || (b as any).blockTime || 0;
    return bTime - aTime;
  });

  // Return limited array
  return deduplicatedTxs.slice(0, limit);
};
