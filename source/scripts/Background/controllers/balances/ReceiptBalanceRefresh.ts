import { formatErc20Balance } from '../../../../shared/erc20';
import {
  EVM_TRANSFER_TOPIC,
  NATIVE_TRANSFER_EMITTER,
  isEvmHistoryFrame,
} from '../../../../shared/evmHistory';
import { ITokenEthProps } from 'types/tokens';
import { Contract, id } from 'utils/ethersV6Compat';

type RefreshJob = {
  attempt: number;
  block: number;
  controller?: AbortController;
  due: number;
  run: (isCurrent: () => boolean, signal: AbortSignal) => Promise<void>;
};

// SYSCOIN: Receipt-driven reads are bounded, coalesced per account/chain/asset,
// and silent when idle. A successful unchanged balance is still success.
export class ReceiptBalanceRefresh {
  private jobs = new Map<string, RefreshJob>();
  private completed = new Map<string, number>();
  private running = new Set<RefreshJob>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private generation = 0;

  schedule(key: string, block: number, run: RefreshJob['run']) {
    if (!Number.isSafeInteger(block) || block <= 0) return;
    if ((this.completed.get(key) || 0) >= block) return;
    const previous = this.jobs.get(key);
    if (previous && previous.block >= block) return;
    if (!previous && this.jobs.size >= 256) return;
    previous?.controller?.abort();
    this.jobs.set(key, { attempt: 0, block, due: Date.now() + 100, run });
    this.pump();
  }

  cancel() {
    this.generation += 1;
    this.jobs.forEach((job) => job.controller?.abort());
    this.jobs.clear();
    this.completed.clear();
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private pump() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const generation = this.generation;
    for (const [key, job] of this.jobs) {
      if (this.running.size >= 3) break;
      if (this.running.has(job) || job.due > Date.now()) continue;
      this.running.add(job);
      const controller = new AbortController();
      job.controller = controller;
      const ownsAttempt = () =>
        generation === this.generation &&
        this.jobs.get(key) === job &&
        job.controller === controller;
      const isCurrent = () => ownsAttempt() && !controller.signal.aborted;
      // SYSCOIN: Abort reaches the job-local transport, not the wallet provider.
      // The wrapper also releases capacity if a broken transport ignores abort;
      // its eventual result cannot commit through the attempt/signal guard.
      const deadline = setTimeout(() => controller.abort(), 30_000);
      let removeAbort: (() => void) | undefined;
      void new Promise<void>((resolve, reject) => {
        const aborted = () => reject(new Error('Receipt balance read aborted'));
        controller.signal.addEventListener('abort', aborted, { once: true });
        removeAbort = () =>
          controller.signal.removeEventListener('abort', aborted);
        Promise.resolve()
          .then(() =>
            isCurrent() ? job.run(isCurrent, controller.signal) : undefined
          )
          .then(resolve, reject);
      })
        .then(() => {
          if (!isCurrent()) return;
          this.jobs.delete(key);
          this.completed.delete(key);
          this.completed.set(key, job.block);
          if (this.completed.size > 512) {
            this.completed.delete(this.completed.keys().next().value!);
          }
        })
        .catch(() => {
          if (!ownsAttempt()) return;
          // Only RPC errors (including a node behind the receipt block) retry.
          const retryDelay = [250, 1000, 3000][job.attempt++];
          if (retryDelay === undefined) this.jobs.delete(key);
          else job.due = Date.now() + retryDelay;
        })
        .finally(() => {
          clearTimeout(deadline);
          removeAbort?.();
          controller.abort();
          if (job.controller === controller) job.controller = undefined;
          this.running.delete(job);
          this.pump();
        });
    }
    const waiting = [...this.jobs.values()].filter(
      (job) => !this.running.has(job)
    );
    if (waiting.length && this.running.size < 3) {
      const nextDue = Math.min(...waiting.map((job) => job.due));
      this.timer = setTimeout(
        () => this.pump(),
        Math.max(0, nextDue - Date.now())
      );
    }
  }
}

export const tokenBalanceKey = (token: ITokenEthProps) =>
  `${token.contractAddress.toLowerCase()}:${token.tokenStandard || 'ERC-20'}:${
    token.tokenId || ''
  }`;

// No name/symbol/decimals metadata requests on the receipt hot path.
export const readTrackedTokenBalance = async (
  provider: any,
  address: string,
  token: ITokenEthProps,
  blockTag: number | 'latest' = 'latest'
): Promise<Pick<ITokenEthProps, 'balance' | 'rawBalance'>> => {
  const is1155 = token.tokenStandard === 'ERC-1155';
  const contract = new Contract(
    token.contractAddress,
    [
      is1155
        ? 'function balanceOf(address,uint256) view returns (uint256)'
        : 'function balanceOf(address) view returns (uint256)',
    ],
    provider
  );
  const raw = is1155
    ? await contract.balanceOf(address, token.tokenId, { blockTag })
    : await contract.balanceOf(address, { blockTag });
  return formatErc20Balance(raw, token.isNft ? 0 : token.decimals);
};

const address = (value: unknown): string =>
  typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value)
    ? value.toLowerCase()
    : '';
const TRANSFER_SINGLE = id(
  'TransferSingle(address,address,address,uint256,uint256)'
);
const TRANSFER_BATCH = id(
  'TransferBatch(address,address,address,uint256[],uint256[])'
);

// API token-history rows and direct EOA/AA receipts both reach this planner.
// Only known local accounts and already-tracked contracts are refreshed.
export const receiptBalanceTargets = (
  tx: any,
  chainId = Number(tx.chainId)
) => {
  const frame = isEvmHistoryFrame({
    chainId,
    type: tx.receipt?.type || tx.type,
  });
  const tokens = new Set<string>();
  const owners = new Set<string>();
  const native = new Set<string>();
  const add = (set: Set<string>, value: unknown) => {
    const parsed = address(value);
    if (parsed) set.add(parsed);
  };
  const list = (value: unknown): any[] =>
    Array.isArray(value) ? value.slice(0, 2048) : [];
  if (!tx.smartAccountExecutionFrom) {
    add(owners, tx.from);
    add(owners, tx.to);
  }
  add(owners, tx.smartAccountExecutionFrom);
  add(owners, tx.tokenRecipient);
  add(native, tx.from); // refresh the sender even on a failed receipt
  if (frame) add(native, tx.reportedFrameFee?.payer);
  add(native, tx.smartAccountExecutionFrom); // inner value and account-paid fees
  try {
    if (BigInt(tx.value || 0) > BigInt(0) && !tx.contractAddress)
      add(native, tx.to);
  } catch {
    // Malformed explorer amounts do not invalidate other receipt evidence.
  }
  for (const value of list(tx.balanceRefreshNativeAddresses)) {
    add(native, value);
  }
  for (const value of list(tx.balanceRefreshTokenAddresses)) add(tokens, value);
  add(tokens, tx.contractAddress);
  if (!tx.smartAccountExecutionFrom) add(tokens, tx.to);
  // Explorer hints can also contain the system address.
  if (frame) tokens.delete(NATIVE_TRANSFER_EMITTER);
  for (const log of list(tx.logs || tx.receipt?.logs)) {
    if (!log || typeof log !== 'object') continue;
    const emitter = address(log.address);
    const system = frame && emitter === NATIVE_TRANSFER_EMITTER;
    if (emitter && !system) tokens.add(emitter);
    const topics = list(log.topics);
    const signature =
      typeof topics[0] === 'string' ? topics[0].toLowerCase() : '';
    if (system && (signature !== EVM_TRANSFER_TOPIC || topics.length !== 3))
      continue;
    if (
      [EVM_TRANSFER_TOPIC, TRANSFER_SINGLE, TRANSFER_BATCH].includes(signature)
    ) {
      const offset = signature === EVM_TRANSFER_TOPIC ? 1 : 2;
      for (const topic of topics.slice(offset, offset + 2)) {
        if (typeof topic === 'string' && /^0x0{24}[0-9a-f]{40}$/i.test(topic))
          add(system ? native : owners, `0x${topic.slice(-40)}`);
      }
    }
  }
  return { native, owners, tokens };
};
