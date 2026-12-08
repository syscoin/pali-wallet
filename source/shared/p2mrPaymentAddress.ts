import {
  parsePaymentWindow,
  validatePaymentRange,
  type PaymentWindow,
  type PaymentWindowRequest,
} from '@sidhujag/sysweb3-sentry/payment-window';
import { bech32m } from 'bech32';

import { SENTRY_NETWORKS } from './sentryNetworks.ts';

export const REGTEST_SHRINCS_GENESIS =
  '28a2c2d251f46fac05ade79085cbcb2ae4ec67ea24f1f1c7b40a348c00521194';
export const PAYMENT_WINDOW_SUMMARY_QUERY =
  'details=txids&tokens=used&page=1&pageSize=100';
const paymentNetworks = {
  mainnet: SENTRY_NETWORKS.mainnet,
  testnet: SENTRY_NETWORKS.testnet,
  regtest: {
    genesisHash: REGTEST_SHRINCS_GENESIS,
    encoding: { bech32Hrp: 'bcrt' },
  },
} as const;
export const p2mrPaymentParameters = (chain: keyof typeof paymentNetworks) =>
  paymentNetworks[chain];

export const p2mrPaymentNetwork = (network?: {
  chainId: number;
  slip44: number;
}) =>
  network?.chainId === 57 && network.slip44 === 57
    ? 'mainnet'
    : network?.chainId === 5700 && network.slip44 === 1
    ? 'testnet'
    : network?.chainId === 31337 &&
      network.slip44 === 1 &&
      process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST === '1'
    ? 'regtest'
    : undefined;

/** Only native Syscoin registrations may supply P2MR accounts or payment signatures. */
export function isP2MRPaymentRegistration(network: {
  backendChain?: string;
  chainId: number;
  genesisHash?: string;
  kind?: string;
  slip44: number;
  utxoBackendChain?: string;
}): boolean {
  if (network.kind !== 'utxo' && network.kind !== 'syscoin') return false;
  const chain = p2mrPaymentNetwork(network);
  if (!chain) return false;
  const pin =
    chain === 'mainnet' ? 'main' : chain === 'testnet' ? 'test' : 'regtest';
  return (
    (network.utxoBackendChain ?? network.backendChain) === pin &&
    (network.backendChain === undefined || network.backendChain === pin) &&
    (network.genesisHash === undefined ||
      network.genesisHash === p2mrPaymentParameters(chain).genesisHash)
  );
}

export function usesP2MRPaymentSigner(
  type: string,
  account:
    | {
        address: string;
        paymentProfile?: string;
        paymentSuite?: string;
        xpub?: string;
      }
    | undefined,
  network: { chainId: number; kind?: string; slip44: number }
): boolean {
  const chain = p2mrPaymentNetwork(network);
  if (
    network.kind !== 'syscoin' ||
    !chain ||
    (type !== 'Imported' &&
      !(type === 'HDAccount' && account?.paymentProfile === 'p2mr-hd-v1')) ||
    !account?.address ||
    (chain === 'regtest' && account.paymentSuite !== 'regtest-shrincs') ||
    (account.xpub !== account.address &&
      !(
        account.paymentProfile === 'p2mr-hd-v1' &&
        account.xpub?.startsWith('p2mrw1:')
      ))
  )
    return false;
  try {
    const { prefix, words } = bech32m.decode(account.address);
    return (
      prefix === p2mrPaymentParameters(chain).encoding.bech32Hrp &&
      words[0] === 2 &&
      bech32m.fromWords(words.slice(1)).length === 32
    );
  } catch {
    return false;
  }
}

export function ownsCachedPaymentScript(
  account: { paymentWatchPages?: string[]; xpub: string },
  script: Uint8Array
) {
  if (
    !account.xpub.startsWith('p2mrw1:') ||
    script.length !== 34 ||
    script[0] !== 0x52 ||
    script[1] !== 0x20
  )
    return false;
  const root = Array.from(script.subarray(2), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
  return [account.xpub, ...(account.paymentWatchPages ?? [])].some(
    (descriptor) => {
      const page = parsePaymentWindow(
        descriptor,
        REGTEST_SHRINCS_GENESIS,
        'bcrt'
      );
      return [...page.receive, ...page.change].some(
        (child) => child.root === root
      );
    }
  );
}

function paymentBalanceReader(
  read: (descriptor: string) => Promise<unknown>,
  check: () => void
) {
  const pending = new Set<string>(),
    roots = new Set<string>();
  let confirmedUnits = BigInt(0),
    pendingDeltaUnits = BigInt(0);
  async function readWindow(window: PaymentWindow) {
    check();
    for (const child of [...window.receive, ...window.change]) {
      if (roots.has(child.root))
        throw new Error('Overlapping HD payment windows');
      roots.add(child.root);
    }
    const value = await read(window.descriptor);
    check();
    const summary = value as {
      address?: string;
      balance?: string;
      tokens?: unknown;
      txids?: string[];
      unconfirmedBalance?: string;
      unconfirmedTxs?: number;
    };
    if (
      !summary ||
      summary.address !== window.descriptor ||
      typeof summary.balance !== 'string' ||
      !/^(?:0|[1-9][0-9]{0,77})$/.test(summary.balance) ||
      typeof summary.unconfirmedBalance !== 'string' ||
      !/^(?:0|-?[1-9][0-9]{0,77})$/.test(summary.unconfirmedBalance) ||
      !Number.isSafeInteger(summary.unconfirmedTxs) ||
      summary.unconfirmedTxs! < 0 ||
      summary.unconfirmedTxs! > 100 ||
      (summary.unconfirmedTxs! > 0 &&
        (!Array.isArray(summary.txids) ||
          summary.txids.length < summary.unconfirmedTxs!))
    )
      throw new Error('Invalid HD payment balance response');
    // Blockbook puts mempool transactions first. A transfer between windows can appear in both.
    for (const id of summary.txids?.slice(0, summary.unconfirmedTxs!) ?? []) {
      if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id))
        throw new Error('Invalid HD payment transaction ID');
      pending.add(id);
    }
    confirmedUnits += BigInt(summary.balance);
    pendingDeltaUnits += BigInt(summary.unconfirmedBalance);
    return summary.tokens ?? [];
  }
  return {
    readWindow,
    balance: () => ({
      confirmedUnits: confirmedUnits.toString(),
      pendingDeltaUnits: pendingDeltaUnits.toString(),
      unconfirmedTransactions: pending.size,
    }),
  };
}

function parseWalletWindow(descriptor: string) {
  return parsePaymentWindow(descriptor, REGTEST_SHRINCS_GENESIS, 'bcrt');
}

function hasUsedPaymentChild(page: PaymentWindow, tokens: unknown): boolean {
  if (
    !Array.isArray(tokens) ||
    tokens.length > page.receive.length + page.change.length
  )
    throw new Error('Invalid P2MR history tokens');
  const expected = new Map<string, string>();
  for (const [branch, children] of [page.receive, page.change].entries())
    for (const child of children)
      expected.set(`p2mr/${branch}/${child.index}`, child.address);
  let used = false;
  for (const token of tokens) {
    if (
      !token ||
      !expected.has(token.path) ||
      expected.get(token.path) !== token.name ||
      (typeof token.transfers !== 'string' &&
        !Number.isSafeInteger(token.transfers)) ||
      !/^(0|[1-9][0-9]{0,19})$/.test(String(token.transfers))
    )
      throw new Error('Invalid P2MR discovery record');
    expected.delete(token.path);
    if (String(token.transfers) !== '0') used = true;
  }
  return used;
}

export async function readPaymentWindowBalance(
  descriptors: readonly string[],
  read: (descriptor: string) => Promise<unknown>,
  check: () => void
) {
  const reader = paymentBalanceReader(read, check);
  for (const descriptor of new Set(descriptors)) {
    await reader.readWindow(parseWalletWindow(descriptor));
  }
  return reader.balance();
}

/** Consume the used children and balance from the same Blockbook observation. */
export async function readDiscoveredPaymentBalance(
  account: { paymentWatchPages?: readonly string[]; xpub: string },
  issued: { change: number; receive: number },
  derive: (range: PaymentWindowRequest) => Promise<PaymentWindow>,
  read: (descriptor: string) => Promise<unknown>,
  check: () => void
) {
  const reader = paymentBalanceReader(read, check);
  const childLimit = 0x80000000;
  for (const cursor of [issued.receive, issued.change])
    if (cursor !== childLimit) validatePaymentRange(cursor, 1);
  const saved = new Map<number, PaymentWindow>();
  for (const descriptor of new Set([
    account.xpub,
    ...(account.paymentWatchPages ?? []),
  ])) {
    const page = parseWalletWindow(descriptor);
    const start = page.receive[0]!.index;
    if (
      (descriptor === account.xpub && start !== 0) ||
      saved.has(start) ||
      start % 20 !== 0 ||
      page.change[0]!.index !== start
    )
      throw new Error('Conflicting HD payment windows');
    saved.set(start, page);
  }

  const savedStarts = [...saved.keys()].sort((a, b) => b - a);
  const issuedThrough = Math.max(issued.receive, issued.change);
  const descriptors: string[] = [];
  let extraPages = 0;
  for (let start = 0; start < childLimit; ) {
    check();
    const count = Math.min(20, childLimit - start);
    const cached = saved.get(start);
    if (cached) savedStarts.pop();
    // Bound indexer-driven lookahead past local issuance, including previously
    // discovered pages. Retained pages can always be read on their own.
    if (start > issuedThrough && ++extraPages > 128 && !cached)
      throw new Error('P2MR discovery range exceeded');
    const page =
      cached ??
      (await derive({ receiveStart: start, changeStart: start, count }));
    if (
      page.receive[0]?.index !== start ||
      page.change[0]?.index !== start ||
      page.receive.length !== count ||
      page.change.length !== count
    )
      throw new Error('Unexpected HD payment window');
    const used = hasUsedPaymentChild(page, await reader.readWindow(page));
    descriptors.push(page.descriptor);
    const next = start + count;
    // Each page covers the full 20-child gap on both branches. After an empty
    // page we can jump directly to the next saved group.
    start =
      used || next <= issuedThrough ? next : savedStarts.at(-1) ?? childLimit;
  }
  check();
  return { balance: reader.balance(), descriptors };
}

export function requiredPaymentWatchRange(error: unknown) {
  const missing = error as {
    code?: string;
    range?: { changeStart: number; count: number; receiveStart: number };
  };
  const range = missing?.range;
  if (
    missing?.code !== 'PAYMENTS_WATCH_PAGE_REQUIRED' ||
    !range ||
    !Number.isSafeInteger(range.receiveStart) ||
    range.receiveStart < 0 ||
    range.receiveStart !== range.changeStart ||
    range.receiveStart % 20 !== 0 ||
    range.count !== Math.min(20, 0x80000000 - range.receiveStart) ||
    range.count < 1
  )
    return undefined;
  return {
    receiveStart: range.receiveStart,
    changeStart: range.changeStart,
    count: range.count,
  };
}
