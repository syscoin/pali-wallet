import { readPaymentSuccessor } from '@sidhujag/sysweb3-keyring/cjs/payment-successor.js';
import { sentryP2MRAddress } from '@sidhujag/sysweb3-sentry/p2mr';
import { Transaction } from 'bitcoinjs-lib';
import { Buffer } from 'buffer';

import {
  checkpointHash,
  parseHistoryCheckpoint,
  serializeHistoryCheckpoint,
  type CompactHistoryCheckpointStore,
} from './utxoCompactCheckpoint.ts';
export type { CompactHistoryCheckpointStore } from './utxoCompactCheckpoint.ts';

import type { UtxoCompactOutput } from './utxoCompactSuccessor.ts';
import type { ReadPaymentBalanceWindow } from '../shared/p2mrPaymentAddress.ts';

export type VerifiedCompactOutput = UtxoCompactOutput &
  Readonly<{ address: string; origin?: Point; value: string }>;
type Parent = { hex: string; tx: Transaction };
type Proof = Readonly<{ hex: string; vout: number }>;
type Funding = Proof &
  Readonly<{ confirmations: number; origin?: Proof; txid: string }>;
// Undefined means a verified non-match. Null defers a public watch lookup until the wallet can derive it.
type Derive = (
  hex: string,
  vout: number
) => Promise<VerifiedCompactOutput | undefined | null>;
type JsonRead = (path: string) => Promise<any>;
type Point = Readonly<{ txid: string; vout: number }>;
const id = /^[a-f0-9]{64}$/;
const amount = /^(0|[1-9][0-9]{0,19})$/;
const point = (o: Point) => o.txid + ':' + o.vout;
const pageSize = 100;

// Progress contains only authenticated public transaction IDs and output descriptors.
// Every borrow rechecks spendability; a scan checkpoint never creates a signing grant.
type HistoryIndex = {
  checked: Set<string>;
  cursors: Map<
    string,
    { head: string; next: number; pair?: readonly string[] }
  >;
  deferred: Set<string>;
  found: Map<string, VerifiedCompactOutput>;
  lastSaved?: string;
  pendingOrigins: Map<string, number>;
  restored?: boolean;
  resumed?: boolean;
  savedCursors: Map<string, { head: string; next: number }>;
  savedVisits: Set<string>;
  scan?: Promise<void>;
  seen: Set<string>;
  settled: Set<string>;
  tip?: { hash: string; height: number };
};
export function createCompactHistoryCache(limit: number) {
  const indexes = new Map<string, HistoryIndex>();
  return (key: string) => historyIndex(indexes, limit, key);
}
const walletHistory = createCompactHistoryCache(8);
class HistoryUnavailable extends Error {}
const recoveryPending = () =>
  Object.assign(Error('Checking SYS change history. Refresh to continue.'), {
    code: 'PAYMENT_HISTORY_PENDING',
  });

function remember(ids: Set<string>, txid: string) {
  ids.add(txid);
  if (ids.size > 16384) ids.delete(ids.values().next().value!);
}

function historyIndex(
  indexes: Map<string, HistoryIndex>,
  limit: number,
  key: string
) {
  const index = indexes.get(key) ?? {
    seen: new Set<string>(),
    deferred: new Set<string>(),
    found: new Map(),
    pendingOrigins: new Map<string, number>(),
    savedCursors: new Map(),
    savedVisits: new Set<string>(),
    cursors: new Map(),
    checked: new Set<string>(),
    settled: new Set<string>(),
  };
  indexes.delete(key);
  indexes.set(key, index);
  if (indexes.size > limit) indexes.delete(indexes.keys().next().value!);
  return index as HistoryIndex;
}

function rawTransaction(detail: any, txid: string) {
  if (
    !detail ||
    detail.txid !== txid ||
    typeof detail.hex !== 'string' ||
    !/^(?:[a-fA-F0-9]{2})+$/.test(detail.hex)
  )
    throw new HistoryUnavailable('Invalid SYS transaction detail');
  let tx: Transaction;
  try {
    tx = Transaction.fromHex(detail.hex);
  } catch {
    throw new HistoryUnavailable('Invalid SYS transaction detail');
  }
  if (tx.getId() !== txid)
    throw new HistoryUnavailable('SYS transaction ID mismatch');
  return tx;
}

function markerVout(tx: Transaction, genesis: string): number | undefined {
  const script = Buffer.from(tx.outs.at(-1)?.script ?? []);
  if (
    tx.version !== 2 ||
    script.length !== 26 ||
    script.readUInt16BE(0) !== 0x6a18 ||
    script.toString('ascii', 2, 6) !== 'PSR1'
  )
    return;
  const vout = script.readUInt32LE(6);
  return readPaymentSuccessor(tx, { txid: tx.getId(), vout }, genesis)
    ?.changeVout;
}

function matchingRow(rows: unknown, output: VerifiedCompactOutput) {
  if (!Array.isArray(rows))
    throw new HistoryUnavailable('Invalid SYS successor funding response');
  const matches = rows.filter(
    (row) => row?.txid === output.txid && row.vout === output.vout
  );
  if (matches.length > 1)
    throw new HistoryUnavailable('Duplicate SYS successor funding');
  const row = matches[0];
  if (!row || row.assetInfo != null) return;
  if (
    row.value !== output.value ||
    !Number.isSafeInteger(row.confirmations) ||
    row.confirmations < 0 ||
    (row.address !== undefined && row.address !== output.address)
  )
    throw new HistoryUnavailable('SYS successor funding mismatch');
  return row;
}

export function createCompactDiscovery(
  genesis: string,
  hrp: string,
  descriptors: () => string[],
  fetchJson: JsonRead,
  assertCurrent: () => void,
  checkedTip: () => Promise<{ hash: string; height: number } | undefined>,
  scopeKey: string,
  checkpoint?: CompactHistoryCheckpointStore,
  history = walletHistory,
  isPaced = () => false
) {
  const generation = checkpoint?.notificationGeneration;
  const domain = generation
    ? 'sys-alert-history-v1:' + generation
    : 'sys-payment-history-v1';
  const scope = checkpointHash(
    JSON.stringify([domain, genesis, hrp, scopeKey])
  );
  // An ephemeral reader must not advance the durable reader before it loads its wallet's checkpoint.
  const index = history(
    JSON.stringify([
      scope,
      checkpoint ? checkpoint.walletInstance ?? 'durable' : null,
    ])
  );
  let complete = false;
  let continueSweep = false;
  let started = false;
  let available = new Map<string, VerifiedCompactOutput>();
  let balance = { confirmedUnits: '0', pendingDeltaUnits: '0' };

  async function read(path: string) {
    try {
      return await fetchJson(path);
    } catch {
      assertCurrent();
      throw new HistoryUnavailable('SYS change history is unavailable');
    }
  }

  function addressFor(output: UtxoCompactOutput) {
    if (
      output.genesisHash !== genesis ||
      !id.test(output.txid) ||
      !Number.isSafeInteger(output.vout) ||
      output.vout < 0 ||
      output.vout >= 0xffffffff ||
      !/^[0-9a-f]{96}$/.test(output.publicKey) ||
      !/^5220[0-9a-f]{64}$/.test(output.script)
    )
      throw Error('Invalid SYS successor identity');
    return sentryP2MRAddress(output.script.slice(4), hrp);
  }

  function validate(output: VerifiedCompactOutput) {
    if (
      output.address !== addressFor(output) ||
      (output.origin &&
        (!id.test(output.origin.txid) ||
          !Number.isSafeInteger(output.origin.vout) ||
          output.origin.vout < 0 ||
          output.origin.vout >= 0xffffffff ||
          point(output.origin) === point(output))) ||
      typeof output.value !== 'string' ||
      !amount.test(output.value) ||
      BigInt(output.value) <= BigInt(0) ||
      BigInt(output.value) > BigInt('18446744073709551615')
    )
      throw Error('Invalid SYS successor');
  }

  async function proof(
    output: VerifiedCompactOutput,
    origin: Point,
    check: () => void,
    parents?: Map<string, Parent>
  ): Promise<Proof> {
    // Only discovery can share its txid-checked parent with a refund.
    const parent = parents?.get(origin.txid);
    const detail = parent ?? (await read('/api/v2/tx/' + origin.txid));
    check();
    const tx = parent?.tx ?? rawTransaction(detail, origin.txid);
    if (
      markerVout(tx, genesis) !== origin.vout ||
      Buffer.from(tx.outs[origin.vout]!.script).toString('hex') !==
        output.script
    )
      throw new HistoryUnavailable('Invalid SYS change origin');
    // The refund may precede the marker in either UTXO list.
    if (!parent) parents?.set(origin.txid, { tx, hex: detail.hex });
    return { hex: detail.hex, vout: origin.vout };
  }

  async function settle(output: VerifiedCompactOutput, check: () => void) {
    // Two transactions can prove an address was emptied. A larger history can
    // contain later deposits, so continue checking the UTXO sets for it.
    const pair = index.cursors.get('/api/v2/address/' + output.address)?.pair;
    if (!pair?.includes(output.txid)) return;
    const detail = await read('/api/v2/tx/' + output.txid + '?spending=true');
    check();
    const spendingId = detail?.vout?.[output.vout]?.spentTxId;
    if (
      detail?.txid === output.txid &&
      typeof spendingId === 'string' &&
      pair.includes(spendingId) &&
      index.seen.has(spendingId) &&
      typeof detail.hex === 'string' &&
      rawTransaction(detail, output.txid).outs.filter(
        (o) => Buffer.from(o.script).toString('hex') === output.script
      ).length === 1
    ) {
      const spender = await read('/api/v2/tx/' + spendingId);
      check();
      const spendingTx = spender && rawTransaction(spender, spendingId);
      if (
        spender &&
        Number.isSafeInteger(spender.confirmations) &&
        spender.confirmations > 0 &&
        id.test(spender.blockHash) &&
        Number.isSafeInteger(spender.blockHeight) &&
        spender.blockHeight > 0 &&
        spender.blockHeight <= index.tip!.height &&
        !spendingTx.outs.some(
          (o: Transaction['outs'][number]) =>
            Buffer.from(o.script).toString('hex') === output.script
        ) &&
        spendingTx.ins.some(
          (input: Transaction['ins'][number]) =>
            input.index === output.vout &&
            Buffer.from(input.hash).reverse().toString('hex') === output.txid
        ) &&
        (await read('/api/v2/block-index/' + spender.blockHeight))
          ?.blockHash === spender.blockHash
      ) {
        check();
        index.settled.add(output.address);
      }
    }
  }

  async function refreshOutputs(
    check: () => void,
    parents: Map<string, Parent>
  ) {
    const owned = new Map<string, VerifiedCompactOutput>();
    const outputs: Funding[] = [];
    const addresses = new Map(
      Array.from(index.found.values(), (o) => [o.address, o])
    );
    // All amounts are taken from the actual funding transaction. The original
    // marker provides the key derivation for a later refund to this address.
    const confirmed = new Map<string, bigint>();
    let spendable = BigInt(0);
    for (const [address, source] of addresses) {
      if (index.settled.has(address)) continue;
      const path = '/api/v2/utxo/' + address;
      const confirmedPath = path + '?confirmed=true';
      // On a throttled origin, waiting for two slots can exceed one read deadline.
      const [current, onChain] = isPaced()
        ? [await read(path), await read(confirmedPath)]
        : await Promise.all([read(path), read(confirmedPath)]);
      check();
      if (!Array.isArray(current) || !Array.isArray(onChain))
        throw new HistoryUnavailable('Invalid SYS successor funding response');
      if (!current.length && !onChain.length) {
        await settle(source, check);
        continue;
      }
      let originProof: Proof | undefined;
      for (const [rows, confirmedOnly] of [
        [current, false],
        [onChain, true],
      ] as const) {
        const seen = new Set<string>();
        for (const row of rows) {
          if (row?.assetInfo != null || row?.value === '0') continue;
          if (
            !row ||
            !id.test(row.txid) ||
            !Number.isSafeInteger(row.vout) ||
            row.vout < 0 ||
            !Number.isSafeInteger(row.confirmations) ||
            row.confirmations < (confirmedOnly ? 1 : 0) ||
            (row.address !== undefined && row.address !== address)
          )
            throw new HistoryUnavailable('Invalid SYS successor funding');
          const key = point(row);
          if (seen.has(key))
            throw new HistoryUnavailable('Duplicate SYS successor funding');
          seen.add(key);
          let parent = parents.get(row.txid);
          if (!parent) {
            const detail = await read('/api/v2/tx/' + row.txid);
            check();
            parent = { tx: rawTransaction(detail, row.txid), hex: detail.hex };
            parents.set(row.txid, parent);
          }
          const actual = parent.tx.outs[row.vout];
          if (
            !actual ||
            actual.value <= BigInt(0) ||
            String(actual.value) !== row.value ||
            Buffer.from(actual.script).toString('hex') !== source.script
          )
            throw new HistoryUnavailable('SYS successor output mismatch');
          if (confirmedOnly) {
            confirmed.set(key, actual.value);
            continue;
          }
          const exact = index.found.get(key);
          const origin = exact
            ? undefined
            : Object.freeze({ txid: source.txid, vout: source.vout });
          const output = Object.freeze({
            ...source,
            txid: row.txid,
            vout: row.vout,
            value: row.value,
            ...(origin && { origin }),
          });
          if (owned.has(key))
            throw new HistoryUnavailable('Duplicate SYS successor funding');
          owned.set(key, output);
          if (origin && !originProof)
            originProof = await proof(output, origin, check, parents);
          outputs.push({
            txid: row.txid,
            vout: row.vout,
            hex: parent.hex,
            confirmations: row.confirmations,
            ...(origin && { origin: originProof! }),
          });
          spendable += actual.value;
        }
      }
    }
    check();
    available = owned;
    const confirmedUnits = [...confirmed.values()].reduce(
      (a, b) => a + b,
      BigInt(0)
    );
    balance = {
      confirmedUnits: String(confirmedUnits),
      pendingDeltaUnits: String(spendable - confirmedUnits),
    };
    return outputs;
  }

  function resetProgress() {
    index.seen.clear();
    index.deferred.clear();
    index.found.clear();
    index.checked.clear();
    index.cursors.clear();
    index.settled.clear();
    index.lastSaved = undefined;
    index.resumed = false;
    index.pendingOrigins.clear();
    index.savedCursors.clear();
    index.savedVisits.clear();
  }

  async function restoreProgress(
    tip: { hash: string; height: number },
    check: () => void
  ) {
    if (!checkpoint || index.restored) return;
    if (index.tip) {
      index.restored = true;
      return;
    }
    let raw: string | undefined;
    try {
      raw = await checkpoint.load(scope);
    } catch {
      check();
      return;
    }
    check();
    const stored = parseHistoryCheckpoint(raw, scope);
    if (
      stored &&
      stored.tip.height <= tip.height &&
      (stored.tip.height === tip.height
        ? stored.tip.hash === tip.hash
        : (await read('/api/v2/block-index/' + stored.tip.height))
            ?.blockHash === stored.tip.hash)
    ) {
      check();
      index.resumed = true;
      index.seen = new Set(stored.negatives);
      if (generation) index.deferred = new Set(stored.deferred);
      index.pendingOrigins = new Map(stored.origins);
      // The public candidates still need the actual parent and wallet derivation.
      for (const txid of index.pendingOrigins.keys()) index.seen.delete(txid);
      index.savedCursors = new Map(
        stored.cursors.map(([path, head, next]) => [path, { head, next }])
      );
      index.savedVisits = new Set(
        generation || stored.tip.hash === tip.hash ? stored.visited : []
      );
      index.lastSaved = raw!.slice(0, 64);
    }
    check();
    index.restored = true;
  }

  async function saveProgress(check: () => void) {
    if (!checkpoint || !index.tip || (index.deferred.size && !generation))
      return;
    const origins = new Map(index.pendingOrigins);
    for (const o of index.found.values()) origins.set(o.txid, o.vout);
    const cursors = new Map(index.savedCursors);
    for (const [path, cursor] of index.cursors)
      cursors.set(checkpointHash(path), cursor);
    const visited = new Set<string>(generation ? index.savedVisits : undefined);
    for (const path of index.checked) visited.add(checkpointHash(path));
    const raw = serializeHistoryCheckpoint({
      version: 1,
      scope,
      tip: index.tip,
      // A cold alert task can resume a partial pass. Uncached markers remain
      // retryable when the pass ends and never become verified negatives.
      ...(generation && { deferred: [...index.deferred] }),
      negatives: [...index.seen].filter((txid) => !origins.has(txid)),
      origins: [...origins],
      cursors: [...cursors].map(([path, cursor]) => [
        path,
        cursor.head,
        cursor.next,
      ]),
      visited: [...visited],
    });
    if (raw.slice(0, 64) === index.lastSaved) return;
    check();
    try {
      await checkpoint.save(scope, raw);
    } catch {
      check();
      return;
    }
    check();
    index.lastSaved = raw.slice(0, 64);
  }

  async function verifyMarker(
    hex: string,
    tx: Transaction,
    txid: string,
    vout: number,
    derive: Derive,
    check: () => void
  ) {
    const found = await derive(hex, vout);
    check();
    if (!found) return found;
    validate(found);
    if (
      found.origin ||
      found.txid !== txid ||
      found.vout !== vout ||
      found.value !== String(tx.outs[vout]!.value) ||
      found.script !== Buffer.from(tx.outs[vout]!.script).toString('hex')
    )
      throw Error('SYS successor output mismatch');
    index.found.set(point(found), Object.freeze({ ...found }));
    index.pendingOrigins.delete(txid);
    return found;
  }

  return {
    paymentSuccessorAddresses({ allowPartial = false } = {}) {
      if (!complete && !allowPartial) throw recoveryPending();
      return [
        ...new Set(
          Array.from(index.found.values(), (output) => output.address)
        ),
      ];
    },
    paymentSuccessors: () => Array.from(available.values()),
    compactDiscoveryPending: () => started && !complete,
    canContinueCompactSweep: () => continueSweep,
    successorBalance() {
      if (!complete) throw recoveryPending();
      return { ...balance };
    },
    async paymentOriginForScript(script: string) {
      assertCurrent();
      const source = [...index.found.values()].find(
        (output) => output.script === script
      );
      return source && proof(source, source, assertCurrent);
    },
    async getPaymentSuccessorOrigin(txid: string, vout: number) {
      assertCurrent();
      const output = available.get(point({ txid, vout }));
      return output?.origin && proof(output, output.origin, assertCurrent);
    },
    ownsScript: (script: string) =>
      Array.from(available.values()).some((output) => output.script === script),
    authorizeReviewedPaymentSuccessors(
      outputs: readonly VerifiedCompactOutput[]
    ) {
      assertCurrent();
      if (outputs.length > 252) throw Error('Too many reviewed SYS successors');
      for (const output of outputs) {
        validate(output);
        available.set(
          point(output),
          Object.freeze({
            ...output,
            ...(output.origin && {
              origin: Object.freeze({ ...output.origin }),
            }),
          })
        );
      }
    },
    async freshReviewedPoints(requested: readonly string[]) {
      const points: string[] = [];
      for (const key of new Set(requested)) {
        const output = available.get(key);
        if (!output) continue;
        const rows = await read('/api/v2/utxo/' + output.address);
        assertCurrent();
        if (matchingRow(rows, output)) points.push(key);
      }
      return points;
    },
    async observeCompactOutput(
      output: UtxoCompactOutput
    ): Promise<'confirmed' | 'orphaned' | 'unknown'> {
      const address = addressFor(output);
      const tip = await checkedTip();
      assertCurrent();
      if (!tip) return 'unknown';
      const detail = await read('/api/v2/tx/' + output.txid);
      assertCurrent();
      if (!detail) return 'unknown';
      const tx = rawTransaction(detail, output.txid);
      const vout = tx.outs[output.vout];
      if (
        !vout ||
        Buffer.from(vout.script).toString('hex') !== output.script ||
        markerVout(tx, genesis) !== output.vout
      )
        return 'orphaned';
      if (
        !Number.isSafeInteger(detail.confirmations) ||
        detail.confirmations <= 0 ||
        !id.test(detail.blockHash) ||
        !Number.isSafeInteger(detail.blockHeight) ||
        detail.blockHeight <= 0 ||
        detail.blockHeight > tip.height
      )
        return 'unknown';
      const rows = await read('/api/v2/utxo/' + address);
      const current = await read('/api/v2/block-index/' + detail.blockHeight);
      assertCurrent();
      if (!current || !id.test(current.blockHash)) return 'unknown';
      if (current.blockHash !== detail.blockHash) return 'orphaned';
      if (!Array.isArray(rows)) return 'unknown';
      const row = matchingRow(rows, {
        ...output,
        address,
        value: String(vout.value),
      });
      return row && row.confirmations > 0 && row.height === detail.blockHeight
        ? 'confirmed'
        : 'unknown';
    },
    async discoverCompactOutputs(
      derive: Derive,
      guard: () => void = assertCurrent,
      readBalanceWindow?: ReadPaymentBalanceWindow
    ) {
      const check = () => {
        assertCurrent();
        guard();
      };
      check();
      started = true;
      continueSweep = false;
      // A balance poll and a quote can open together. Each keeps its own guard
      // and never publishes or advances another borrower's unfinished scan.
      const previous = index.scan;
      let release!: () => void;
      index.scan = new Promise<void>((resolve) => {
        release = resolve;
      });
      try {
        await previous;
        check();
        const tip = await checkedTip();
        check();
        if (!tip)
          throw Error('Public SYS change requires the active indexed network');
        await restoreProgress(tip, check);
        check();
        if (index.tip && index.tip.hash !== tip.hash) {
          const previous = await read(
            '/api/v2/block-index/' + index.tip.height
          );
          check();
          if (previous?.blockHash !== index.tip.hash) {
            resetProgress();
          } else if (index.checked.size) {
            // Verified transactions survive a tip advance, but a completed
            // window may now contain new change. Keep visits for ordering only.
            for (const path of index.checked)
              index.savedVisits.add(checkpointHash(path));
            index.checked.clear();
            index.resumed = true;
          }
        }
        index.tip = tip;
        // The txid commits to the funding outputs. Reuse verified parents only
        // within this pass and always fetch both live UTXO sets.
        const parents = new Map<string, Parent>();
        // Saved positive outpoints get no ownership or signing privileges from
        // storage. Recheck the raw transaction and derive under this wallet.
        let replayed = 0;
        for (const [txid, expected] of index.pendingOrigins) {
          if (replayed === 32) break;
          ++replayed;
          const detail = await read('/api/v2/tx/' + txid);
          check();
          if (!detail) {
            resetProgress();
            break;
          }
          const tx = rawTransaction(detail, txid);
          if (
            markerVout(tx, genesis) !== expected ||
            !(await verifyMarker(detail.hex, tx, txid, expected, derive, check))
          ) {
            resetProgress();
            break;
          }
          parents.set(txid, { tx, hex: detail.hex });
          remember(index.seen, txid);
        }
        let detailBudget = 32,
          pageBudget = 64,
          refundHexBudget = 128 * 1024;
        complete = false;
        const windows = new Map(
          descriptors().map((d) => ['/api/v2/xpub/' + encodeURIComponent(d), d])
        );
        const addresses = new Map(
          Array.from(index.found.values(), (o) => [
            '/api/v2/address/' + o.address,
            o.address,
          ])
        );
        // Recheck saved heads after restart or tip advance. Rotate through
        // unfinished paths first so repeated advances cannot starve later pages.
        const unfinished: string[] = [],
          earlier: string[] = [];
        for (const path of [...windows.keys(), ...addresses.keys()]) {
          (index.savedVisits.has(checkpointHash(path))
            ? earlier
            : unfinished
          ).push(path);
        }
        if (!unfinished.length) index.savedVisits.clear();
        const previouslyChecked = index.checked.size;
        const ordered = new Set([...unfinished, ...earlier]);
        const visited = (txid: string) =>
          index.seen.has(txid) ||
          index.deferred.has(txid) ||
          // Replaying these consumes its own rotating budget on each wake.
          // Only verifyMarker can publish addresses from those origins.
          (generation && index.pendingOrigins.has(txid));
        for (const path of ordered) {
          if (index.checked.has(path)) continue;
          const pathHash = checkpointHash(path);
          const saved = index.savedCursors.get(pathHash);
          let page = 1,
            cursor = index.cursors.get(path) ?? saved;
          while (pageBudget > 0) {
            --pageBudget;
            const url =
              path + '?details=txids&page=' + page + '&pageSize=' + pageSize;
            const window = page === 1 && windows.get(path);
            const summary =
              window && readBalanceWindow
                ? await readBalanceWindow(window, () => read(url))
                : await read(url);
            check();
            if (
              summary &&
              !summary.error &&
              summary.txs === 0 &&
              summary.unconfirmedTxs === 0 &&
              (summary.txids === undefined ||
                (Array.isArray(summary.txids) && !summary.txids.length))
            ) {
              index.cursors.set(path, { head: checkpointHash(''), next: 0 });
              index.checked.add(path);
              break;
            }
            if (
              !summary ||
              summary.error ||
              !Number.isSafeInteger(summary.totalPages) ||
              summary.totalPages < -1 ||
              summary.page !== page ||
              !Array.isArray(summary.txids) ||
              summary.txids.length > pageSize ||
              !summary.txids.every(
                (value: unknown) => typeof value === 'string' && id.test(value)
              )
            )
              throw new HistoryUnavailable('Invalid SYS successor history');
            if (page === 1) {
              const head = checkpointHash(
                summary.txids.join(',') +
                  ':' +
                  summary.totalPages +
                  ':' +
                  summary.txs +
                  ':' +
                  summary.unconfirmedTxs
              );
              if (cursor?.head === head && cursor === saved) {
                cursor = {
                  ...cursor,
                  ...(summary.totalPages === 1 &&
                    summary.txids.length === 2 && { pair: [...summary.txids] }),
                };
                if (summary.totalPages >= 0 && cursor.next > summary.totalPages)
                  cursor.next = 1;
                index.cursors.set(path, cursor);
              }
              if (cursor?.head === head && !cursor.next) {
                index.checked.add(path);
                break;
              }
              if (cursor?.head !== head) {
                const address = addresses.get(path);
                if (address) index.settled.delete(address);
                cursor = {
                  head,
                  next: 1,
                  ...(summary.totalPages === 1 &&
                    summary.txids.length === 2 && { pair: [...summary.txids] }),
                };
                index.cursors.set(path, cursor);
              }
              if (cursor.next > 1) {
                page = cursor.next;
                continue;
              }
            }
            for (const txid of summary.txids) {
              if (visited(txid)) continue;
              if (detailBudget === 0) break;
              --detailBudget;
              const detail = await read('/api/v2/tx/' + txid);
              check();
              const tx = rawTransaction(detail, txid);
              const vout = markerVout(tx, genesis);
              if (vout !== undefined) {
                const found = await verifyMarker(
                  detail.hex,
                  tx,
                  txid,
                  vout,
                  derive,
                  check
                );
                // Skip cache misses only for this pass, even when new payments change the page head.
                if (found === null) {
                  remember(index.deferred, txid);
                  continue;
                }
                if (found) {
                  parents.set(txid, { tx, hex: detail.hex });
                  const path = '/api/v2/address/' + found.address;
                  ordered.add(path);
                  addresses.set(path, found.address);
                }
              } else if (
                addresses.has(path) &&
                detail.hex.length <= refundHexBudget
              ) {
                // Bound speculative reuse until the live UTXO reads identify refunds.
                refundHexBudget -= detail.hex.length;
                parents.set(txid, { tx, hex: detail.hex });
              }
              remember(index.seen, txid);
            }
            if (!summary.txids.every(visited)) break;
            if (
              summary.totalPages === -1
                ? summary.txids.length < pageSize
                : page >= summary.totalPages
            ) {
              // An unchanged head must still revisit deferred markers on the next pass.
              cursor!.next = index.deferred.size ? 1 : 0;
              index.checked.add(path);
              break;
            }
            if (!summary.txids.length)
              throw new HistoryUnavailable(
                'Incomplete SYS successor history page'
              );
            cursor!.next = ++page;
          }
          if (!pageBudget) break;
        }
        const checkedPaths = Array.from(ordered);
        const passFinished =
          !index.pendingOrigins.size &&
          checkedPaths.every((path) => index.checked.has(path));
        complete = passFinished && !index.deferred.size;
        // A cold alert rotation can span several wakes. Saved visits affect
        // retry order only, never ownership or completion of a wallet sweep.
        const alertRotation =
          generation &&
          checkedPaths.every(
            (path) =>
              index.checked.has(path) ||
              index.savedVisits.has(checkpointHash(path))
          );
        if (passFinished || alertRotation) {
          index.deferred.clear();
          index.checked.clear();
          index.savedVisits.clear();
        }
        const outputs = await refreshOutputs(check, parents);
        // A resumed scan can recheck parents and page heads in further
        // slices within the caller's MAX time budget.
        continueSweep =
          !passFinished &&
          index.resumed === true &&
          (replayed > 0 ||
            index.checked.size > previouslyChecked ||
            detailBudget < 32);
        await saveProgress(check);
        return outputs;
      } catch (error) {
        check();
        if (!(error instanceof HistoryUnavailable)) throw error;
        // Independent HD funding remains usable while the indexer is unavailable.
        // The balance and a quote that needs these coins ask the caller to refresh.
        complete = false;
        available.clear();
        return [];
      } finally {
        release();
      }
    },
  };
}

/** A sweep must wait for every known change source before computing its recipient amount. */
export function completePaymentHistoryForSweep<
  T extends Pick<
    ReturnType<typeof createCompactDiscovery>,
    'discoverCompactOutputs' | 'compactDiscoveryPending'
  > & { canContinueCompactSweep?: () => boolean }
>(read: T) {
  return {
    ...read,
    async discoverCompactOutputs(derive: Derive, guard?: () => void) {
      // Do not truncate a restored wallet at a fixed number of positive
      // origins. Each slice has its own work limits and shares the read's byte budget.
      const deadline = Date.now() + 12000;
      do {
        const outputs = await read.discoverCompactOutputs(derive, guard);
        if (!read.compactDiscoveryPending()) return outputs;
        if (!read.canContinueCompactSweep?.()) break;
        guard?.();
      } while (Date.now() < deadline);
      throw recoveryPending();
    },
  };
}
