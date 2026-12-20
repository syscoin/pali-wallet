import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import {
  ZeroHash,
  formatEther,
  getAddress,
  hexlify,
  keccak256,
  toUtf8Bytes,
  toUtf8String,
} from 'ethers';

import { NEVM_HISTORY_PREFIX } from '../shared/nevmHistoryKey.ts';
import { parseNevmPayment } from '../shared/nevmPayment.ts';

import {
  decodeFrameTransaction,
  frameTransactionId,
  maxFrameGas,
} from './eip8141Frame.mjs';
import { frameJournalCipher } from './frameJournalCipher.ts';
import { matchesFrameReceiptFee } from './frameReceiptFee.mjs';
import { loadNevmProfile, quantity, word } from './nevmFrameProfile.mjs';
import type { PaymentLock } from './privateReceiptJournal';

export type NevmHistoryJournal = {
  crypto: Crypto;
  lock: PaymentLock;
  read(key: string): Promise<string | null>;
  write(key: string, value: string): Promise<void>;
};

type Payment = {
  amount: string;
  createdAt: number;
  id: string;
  recipient: string;
  sender: string;
};
type Saved = Payment & {
  feeCap: string;
  frameCount: number;
  gasCap: string;
  tip?: string;
};
export type NevmHistoryItem = Readonly<
  Payment & {
    fee?: string;
    status: 'unknown' | 'pending' | 'included' | 'reverted';
    symbol: 'SYS' | 'tSYS';
  }
>;

type Pins = { chainId: 57 | 5700; enabled: true; genesisHash: string };
type Request = (name: string, args: unknown[]) => Promise<any>;
const limit = 30;
const domain = 'Pali/NEVM/Frame/history/v1';

// Extract display data from the exact, locally signed payment. Keep neither
// broadcastable bytes nor an RPC's account or recipient labels on disk.
export function paymentAttempt(
  signed: { id: string; raw: string },
  pins: Pins,
  payment: { recipient: string; value: bigint },
  sender: string
): Saved {
  const tx = decodeFrameTransaction(signed.raw);
  const action = tx.frames.at(-1);
  if (
    tx.chainId !== BigInt(pins.chainId) ||
    getAddress(tx.sender) !== sender ||
    frameTransactionId(tx) !== signed.id ||
    !action ||
    action.mode !== 2 ||
    action.data !== '0x' ||
    action.value !== payment.value ||
    !action.target ||
    getAddress(action.target) !== payment.recipient
  )
    throw Error('Frame payment changed.');
  return {
    id: signed.id,
    sender,
    recipient: payment.recipient,
    amount: formatEther(payment.value),
    feeCap: tx.maxFee.toString(),
    gasCap: maxFrameGas(tx).toString(),
    tip: tx.tip.toString(),
    frameCount: tx.frames.length,
    createdAt: Date.now(),
  };
}

function valid(row: Saved) {
  const cap = (s: string) =>
    typeof s === 'string' && /^[1-9][0-9]{0,77}$/.test(s);
  return (
    word(row.id) === row.id &&
    row.id !== ZeroHash &&
    getAddress(row.sender) === row.sender &&
    typeof row.recipient === 'string' &&
    parseNevmPayment({ recipient: row.recipient, amount: row.amount })
      ?.recipient === row.recipient &&
    cap(row.feeCap) &&
    cap(row.gasCap) &&
    (row.tip === undefined || row.tip === '0' || cap(row.tip)) &&
    [4, 5].includes(row.frameCount) &&
    Number.isSafeInteger(row.createdAt) &&
    row.createdAt > 0
  );
}

// The owner root is already separated by HD index, chain and genesis. A
// separate opaque key and scoped lock serialize app windows across restarts.
export async function paymentJournal(
  host: NevmHistoryJournal,
  root: Uint8Array,
  current: () => void,
  attempt?: Saved
): Promise<Saved[]> {
  current();
  const slot =
    NEVM_HISTORY_PREFIX + keccak256(hkdf(sha256, root, domain, 'index', 32));
  const cipher = await frameJournalCipher(
    { crypto: host.crypto, current },
    domain,
    hkdf(sha256, root, domain, 'records', 32)
  );
  try {
    current();
    return await host.lock(slot, async () => {
      current();
      const stored = await host.read(slot);
      current();
      let entries: Saved[] = [];
      if (stored !== null) {
        if (typeof stored !== 'string' || stored.length > 65536)
          throw Error('Invalid payment journal.');
        entries = JSON.parse(
          toUtf8String(await cipher.openFrame(slot, stored))
        );
        if (
          !Array.isArray(entries) ||
          entries.length > limit ||
          !entries.every(valid)
        )
          throw Error('Invalid payment journal.');
      }
      if (!attempt) return entries;
      if (!valid(attempt)) throw Error('Invalid payment attempt.');
      entries = [attempt, ...entries.filter((r) => r.id !== attempt.id)].slice(
        0,
        limit
      );
      const plain = hexlify(toUtf8Bytes(JSON.stringify(entries)));
      const encrypted = await cipher.sealFrame(slot, plain);
      current();
      await host.write(slot, encrypted);
      current();
      const saved = await host.read(slot);
      current();
      if (
        saved !== encrypted ||
        (await cipher.openFrame(slot, saved)) !== plain
      )
        throw Error('NEVM payment history could not be saved.');
      return entries;
    });
  } finally {
    cipher.close();
  }
}

type Observation = Pick<NevmHistoryItem, 'status' | 'fee'>;
const unknown: Observation = { status: 'unknown' };

// A receipt only describes inclusion at the observed canonical height.
// Never persist that verdict. Re-read on each authenticated history view.
async function observe(
  row: Saved,
  chainId: bigint,
  request: Request,
  blockAt: (height: string) => Promise<any>
): Promise<Observation> {
  const receipt = await request('eth_getTransactionReceipt', [row.id]);
  if (receipt === null) {
    const tx = await request('eth_getTransactionByHash', [row.id]);
    return tx?.type === '0x6' &&
      tx.blockHash === null &&
      tx.blockNumber === null &&
      tx.transactionIndex === null &&
      word(tx.hash) === row.id &&
      quantity(tx.chainId) === chainId &&
      getAddress(tx.from) === row.sender &&
      getAddress(tx.sender) === row.sender &&
      frameTransactionId(decodeFrameTransaction(tx.raw)) === row.id
      ? { status: 'pending' }
      : unknown;
  }
  const frames = receipt.frameReceipts;
  if (
    receipt.type !== '0x6' ||
    receipt.to !== null ||
    word(receipt.transactionHash) !== row.id ||
    getAddress(receipt.from) !== row.sender ||
    getAddress(receipt.payer) !== row.sender ||
    receipt.frameFeeAsset?.kind !== 'nativeSys' ||
    Object.keys(receipt.frameFeeAsset).length !== 1 ||
    !Array.isArray(frames) ||
    frames.length !== row.frameCount ||
    !frames
      .slice(0, -1)
      .every((f: { status: string }) => f?.status === '0x1') ||
    !['0x0', '0x1'].includes(receipt.status) ||
    frames.at(-1)?.status !== receipt.status
  )
    return unknown;
  const gas = quantity(receipt.gasUsed),
    fee = quantity(receipt.frameFeePaid);
  if (!gas || !fee || gas > BigInt(row.gasCap) || fee > BigInt(row.feeCap))
    return unknown;
  const index = quantity(receipt.transactionIndex);
  const hash = word(receipt.blockHash);
  if (hash === ZeroHash || !quantity(receipt.blockNumber)) return unknown;
  const block = await blockAt(receipt.blockNumber);
  if (
    block?.number !== receipt.blockNumber ||
    word(block.hash) !== hash ||
    !Array.isArray(block.transactions) ||
    index >= BigInt(block.transactions.length) ||
    word(block.transactions[Number(index)]) !== row.id ||
    !matchesFrameReceiptFee({
      paid: fee,
      gas,
      price: quantity(receipt.effectiveGasPrice),
      maxFee: BigInt(row.feeCap),
      maxGas: BigInt(row.gasCap),
      tip: row.tip === undefined ? undefined : BigInt(row.tip),
      baseFee:
        block.baseFeePerGas === undefined
          ? undefined
          : quantity(block.baseFeePerGas),
    })
  )
    return unknown;
  return {
    status: receipt.status === '0x1' ? 'included' : 'reverted',
    fee: formatEther(fee),
  };
}

export async function paymentHistory(
  entries: Saved[],
  pins: Pins,
  request: Request
): Promise<readonly NevmHistoryItem[]> {
  if (!entries.length) return [];
  const profile = await loadNevmProfile(request, pins).catch(() => null);
  const blocks = new Map<string, Promise<any>>();
  const blockAt = (height: string) => {
    let block = blocks.get(height);
    if (!block) {
      block = request('eth_getBlockByNumber', [height, false]);
      blocks.set(height, block);
    }
    return block;
  };
  return Promise.all(
    entries.map(async (row) => {
      const { id, sender, recipient, amount, createdAt } = row;
      const observation = profile
        ? await observe(row, profile.chainId, request, blockAt).catch(
            () => unknown
          )
        : unknown;
      return {
        id,
        sender,
        recipient,
        amount,
        createdAt,
        symbol: pins.chainId === 57 ? ('SYS' as const) : ('tSYS' as const),
        ...observation,
      };
    })
  );
}
