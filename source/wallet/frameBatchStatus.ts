import {
  ZeroHash,
  encodeBase64,
  getAddress,
  getBytes,
  hexlify,
  id as digest,
  isHexString,
  toQuantity,
} from 'ethers';

import { isDappCallsId } from '../shared/dappCalls.ts';
import { frameSiteNetwork, frameSiteOrigin } from '../shared/frameSite.ts';
import { NEVM_HISTORY_PREFIX } from '../shared/nevmHistoryKey.ts';

import type { CallsBundleStatus } from './dappCallsBundles.ts';
import {
  decodeFrameTransaction,
  frameTransactionId,
  maxFrameGas,
} from './eip8141Frame.mjs';
import {
  NATIVE_ACCOUNT_FACTORY,
  PRIVATE_SHRINCS_VERIFIER,
} from './eip8141NativeAccount.mjs';
import { frameNetworkTransport } from './guardianNetwork.ts';
import {
  MAX_FRAME_BATCH_CALLS,
  decodeBatchCalls,
} from './nativeFrameCallRequest.mjs';
import { batchFrameStatus } from './nativeFrameIntent.mjs';
import { quantity, word } from './nevmFrameProfile.mjs';
import type { NevmHistoryJournal } from './nevmPaymentHistory.ts';
import type { NevmFrameNetwork } from '../shared/nevmFrameNetwork.ts';

type Scope = {
  journal: NevmHistoryJournal;
  network: NevmFrameNetwork;
  origin: string;
  sender: string;
};
type Submission = Scope & { id?: string; lockHeld?: boolean };
type Batch = {
  appCount: number;
  created: number;
  deployed: boolean;
  genesis: string;
  hash: string;
  key: string;
};

// Index by a digest to avoid storing origin and client ID in plaintext.
// Only the encrypted signing journal needs the full broadcastable bytes.
const slot = NEVM_HISTORY_PREFIX + digest('Pali/Frame/batches/v1');
const limit = 256;
const day = 24 * 60 * 60 * 1000;
function validBatch(entry: Batch) {
  return (
    isHexString(entry?.key, 32) &&
    isHexString(entry.genesis, 32) &&
    isHexString(entry.hash, 32) &&
    entry.hash !== ZeroHash &&
    typeof entry.deployed === 'boolean' &&
    Number.isSafeInteger(entry.appCount) &&
    entry.appCount > 0 &&
    entry.appCount <= MAX_FRAME_BATCH_CALLS &&
    Number.isSafeInteger(entry.created) &&
    entry.created >= 0
  );
}

async function entries(journal: NevmHistoryJournal): Promise<Batch[]> {
  const stored = await journal.read(slot);
  if (stored === null) return [];
  if (typeof stored !== 'string' || stored.length > 100000)
    throw Error('Invalid Frame batch history.');
  const rows = JSON.parse(stored);
  if (
    !Array.isArray(rows) ||
    rows.length > limit ||
    !rows.every(validBatch) ||
    new Set(rows.map((r) => r.key)).size !== rows.length
  )
    throw Error('Invalid Frame batch history.');
  return rows;
}

// Active rows prevent reuse directly. On eviction retain just the digest
// in a bucket selected by its first byte. Each base64 digest is exactly 44
// characters including a trailing "=" so membership matches a whole record.
// Bound both the keys scanned on wallet reset and each storage operation.
const bucketCapacity = 2048;
const digestWidth = 44;
const checksumWidth = 66;

async function usedIds(journal: NevmHistoryJournal, key: string) {
  const prefix = key.slice(2, 4).toLowerCase();
  const bucket =
    NEVM_HISTORY_PREFIX + digest('Pali/Frame/used-batch-ids/v1/' + prefix);
  const stored = await journal.read(bucket);
  const maxLength = bucketCapacity * digestWidth;
  if (
    stored !== null &&
    (typeof stored !== 'string' || stored.length > checksumWidth + maxLength)
  )
    throw Error('Invalid Frame batch ID history.');
  const ids = stored === null ? '' : stored.slice(checksumWidth);
  if (
    stored !== null &&
    (!/^(?:[A-Za-z0-9+/]{43}=)+$/.test(ids) ||
      stored.slice(0, checksumWidth) !== digest(bucket + ids))
  )
    throw Error('Invalid Frame batch ID history.');
  const contains = (digestKey: string) =>
    ids.includes(encodeBase64(getBytes(digestKey)));
  const used = contains(key);
  const room = bucketCapacity - ids.length / digestWidth;
  return {
    used,
    full: !used && room === 0,
    // Account for live IDs at admission. Otherwise a full bucket could
    // eventually prevent unrelated IDs from advancing the history.
    canAdmit(rows: Batch[]) {
      if (room > rows.length) return true;
      const waiting = rows.filter(
        (row) =>
          row.key.slice(2, 4).toLowerCase() === prefix && !contains(row.key)
      );
      return waiting.length < room;
    },
    async retain() {
      if (used) return;
      const next = ids + encodeBase64(getBytes(key));
      const value = digest(bucket + next) + next;
      await journal.write(bucket, value);
      if ((await journal.read(bucket)) !== value)
        throw Error('Could not save Frame batch ID history.');
    },
  };
}

function identity(scope: Scope, id: string) {
  if (!frameSiteOrigin(scope.network, scope.origin) || !isDappCallsId(id))
    throw Error('Invalid Frame batch request.');
  const sender = getAddress(scope.sender);
  const target = frameSiteNetwork(scope.network)!;
  // EIP-5792 scopes duplicate IDs per app and sender, even across networks.
  const key = digest(JSON.stringify([scope.origin, sender, id.toLowerCase()]));
  return { key, sender, target, genesis: word(target.genesis) };
}

function update(
  options: Submission,
  attempt?: Pick<Batch, 'hash' | 'appCount' | 'deployed'>
) {
  const { journal } = options;
  const id =
    options.id === undefined
      ? hexlify(journal.crypto.getRandomValues(new Uint8Array(64)))
      : options.id;
  const { key, genesis } = identity(options, id);
  const run = async () => {
    const rows = await entries(journal);
    const index = await usedIds(journal, key);
    if (rows.some((entry) => entry.key === key) || index.used)
      throw Object.assign(Error('Duplicate Frame batch ID.'), { code: 5720 });
    const created = Date.now();
    const oldest = rows[limit - 1];
    if (oldest && oldest.created > created - day)
      throw Error('Frame batch history is full. Try again later.');
    const retiring = oldest && (await usedIds(journal, oldest.key));
    if (!index.canAdmit(rows) || retiring?.full)
      throw Error('Frame batch ID history is full.');
    if (attempt) {
      const row = { key, genesis, created, ...attempt };
      if (!validBatch(row)) throw Error('Invalid Frame batch metadata.');
      const value = JSON.stringify([row, ...rows.slice(0, limit - 1)]);
      if (value.length > 100000) throw Error('Invalid Frame batch history.');
      // Persist the outgoing ID first. A failed write or pre-send cancellation
      // can leave it in both places, which is safe. The incoming ID is still
      // only in the reversible row until it, too, is eventually evicted.
      await retiring?.retain();
      // Only undo our own write under the journal lock, and only before
      // the raw transaction can have reached the network.
      const cancel = async () => {
        if ((await journal.read(slot)) !== value) return;
        const previous = JSON.stringify(rows);
        await journal.write(slot, previous);
        if ((await journal.read(slot)) !== previous)
          throw Error('Could not restore Frame batch metadata.');
      };
      try {
        await journal.write(slot, value);
        if ((await journal.read(slot)) !== value)
          throw Error('Could not save Frame batch metadata.');
      } catch (error) {
        await cancel();
        throw error;
      }
      return { id, cancel };
    }
    return undefined;
  };
  // Both the mobile and extension signing journals serialize all accounts.
  // Acquiring their non-reentrant persistence lock twice would block signing.
  return options.lockHeld ? run() : journal.lock(slot, run);
}

export async function assertFrameBatchIdAvailable(options: Submission) {
  await update(options);
}

type BatchRecord = Submission & Pick<Batch, 'hash' | 'deployed' | 'appCount'>;

async function reserve(options: BatchRecord) {
  const reservation = await update(options, {
    hash: word(options.hash),
    deployed: options.deployed,
    appCount: options.appCount,
  });
  if (!reservation) throw Error('Missing Frame batch reservation.');
  return reservation;
}

export async function recordFrameBatch(options: BatchRecord) {
  return (await reserve(options)).id;
}

export function reserveFrameBatch(options: BatchRecord & { lockHeld: true }) {
  return reserve(options);
}

function verify(ok: unknown): asserts ok {
  if (!ok) throw Error('Could not verify the Frame batch receipt.');
}

function rpcObject(value: unknown): asserts value is Record<string, unknown> {
  verify(value !== null && typeof value === 'object' && !Array.isArray(value));
}

type Log = {
  address: string;
  data: string;
  removed?: boolean;
  topics: string[];
};
function readLog(log: Log) {
  verify(
    log?.removed !== true &&
      isHexString(log?.data, true) &&
      Array.isArray(log.topics) &&
      log.topics.length <= 4
  );
  return {
    address: getAddress(log.address),
    data: log.data.toLowerCase(),
    topics: log.topics.map((topic) => word(topic)),
  };
}

export async function getFrameBatchStatus(
  options: Scope & {
    fetch?: (url: string, init: RequestInit) => Promise<Response>;
    id: string;
  }
): Promise<CallsBundleStatus | undefined> {
  const { journal, id } = options;
  const { key, sender, target, genesis } = identity(options, id);
  const saved = await journal.lock(slot, async () =>
    (await entries(journal)).find((row) => row.key === key)
  );
  if (!saved || saved.genesis !== genesis) return;
  const { request } = frameNetworkTransport(genesis, target.url, options.fetch);
  const chainId = toQuantity(target.chainId);
  const [chain, first] = await Promise.all([
    request('eth_chainId', []),
    request('eth_getBlockByNumber', ['0x0', false]),
  ]);
  rpcObject(first);
  verify(
    chain === chainId && first?.number === '0x0' && word(first.hash) === genesis
  );
  const common = { id, version: '2.0.0' as const, atomic: true, chainId };
  const { hash, deployed, appCount } = saved;
  const receipt = await request('eth_getTransactionReceipt', [hash]);
  if (receipt === null) return { ...common, status: 100 };
  rpcObject(receipt);
  verify(
    receipt.type === '0x6' &&
      typeof receipt.from === 'string' &&
      typeof receipt.payer === 'string' &&
      typeof receipt.blockNumber === 'string' &&
      typeof receipt.gasUsed === 'string' &&
      receipt.to === null &&
      getAddress(receipt.from) === sender &&
      getAddress(receipt.payer) === sender &&
      word(receipt.transactionHash) === hash &&
      quantity(receipt.blockNumber) > BigInt(0) &&
      word(receipt.blockHash) !== ZeroHash &&
      Array.isArray(receipt.frameReceipts) &&
      Array.isArray(receipt.logs)
  );
  const index = quantity(receipt.transactionIndex);
  const [raw, block] = await Promise.all([
    request('eth_getRawTransactionByHash', [hash]),
    request('eth_getBlockByNumber', [receipt.blockNumber, false]),
  ]);
  rpcObject(block);
  verify(
    typeof raw === 'string' &&
      raw.length <= 2 + 128 * 1024 * 2 &&
      block?.number === receipt.blockNumber &&
      word(block.hash) === word(receipt.blockHash) &&
      Array.isArray(block.transactions) &&
      index < BigInt(block.transactions.length) &&
      word(block.transactions[Number(index)]) === hash
  );
  const tx = decodeFrameTransaction(raw);
  const { frames } = tx;
  const start = deployed ? 3 : 4;
  const proof = frames[0];
  const deployment = frames[1];
  const approval = frames[start - 2];
  const rotation = frames[start - 1];
  verify(
    frameTransactionId(tx) === hash &&
      tx.chainId === BigInt(target.chainId) &&
      getAddress(tx.sender) === sender &&
      frames.length === start + appCount &&
      frames.length === receipt.frameReceipts.length &&
      proof?.mode === 3 &&
      getAddress(proof.target) === getAddress(PRIVATE_SHRINCS_VERIFIER) &&
      (deployed ||
        (deployment?.mode === 0 &&
          deployment.flags === 0 &&
          getAddress(deployment.target) ===
            getAddress(NATIVE_ACCOUNT_FACTORY))) &&
      approval?.mode === 1 &&
      approval.flags === 3 &&
      approval.target === null &&
      rotation?.mode === 2 &&
      rotation.target === null &&
      rotation.flags === 0 &&
      rotation.data ===
        digest('rotateCommitment(bytes32)').slice(0, 10) +
          approval.data.slice(-64) &&
      quantity(receipt.gasUsed) > BigInt(0) &&
      quantity(receipt.gasUsed) <= maxFrameGas(tx)
  );
  decodeBatchCalls(frames.slice(start), sender);
  // Only application logs belong to the caller. An atomic group failure
  // discards even logs from the completed portion and skips all later calls.
  const logs: ReturnType<typeof readLog>[] = [];
  const status = batchFrameStatus(
    receipt.frameReceipts.slice(start).map((f) => f?.status)
  );
  verify(status === '0x1' || status === '0x0');
  const failed = status === '0x0';
  let logIndex = 0;
  for (const i of frames.keys()) {
    const result = receipt.frameReceipts[i];
    const app = i >= start;
    if (!app) verify(result?.status === '0x1');
    verify(Array.isArray(result.logs));
    for (const item of result.logs) {
      const log = readLog(item);
      verify(
        JSON.stringify(readLog(receipt.logs[logIndex++])) ===
          JSON.stringify(log)
      );
      if (app) logs.push(log);
    }
  }
  verify(logIndex === receipt.logs.length && (!failed || !logs.length));
  // Both RPCs derive the summary from frame results, including on zkSYS
  // where the outer VM invocation succeeds even if the application failed.
  verify(receipt.status === status);
  return {
    ...common,
    status: failed ? 500 : 200,
    receipts: [
      {
        blockHash: word(receipt.blockHash),
        blockNumber: receipt.blockNumber,
        gasUsed: receipt.gasUsed,
        logs,
        status,
        transactionHash: hash,
      },
    ],
  };
}
