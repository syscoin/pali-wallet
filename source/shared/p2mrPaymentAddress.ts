import { parsePaymentWindow } from '@sidhujag/sysweb3-sentry/payment-window';
import { bech32m } from 'bech32';

import { usesRegtestPaymentFixture } from './p2mrPublication.ts';
import { SENTRY_NETWORKS } from './sentryNetworks.ts';

export const REGTEST_SHRINCS_GENESIS =
  '28a2c2d251f46fac05ade79085cbcb2ae4ec67ea24f1f1c7b40a348c00521194';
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
      usesRegtestPaymentFixture()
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

export type PaymentNetwork = keyof typeof paymentNetworks;

type PaymentStatusScope = Readonly<{
  chainId: number;
  kind?: string;
  slip44: number;
  url: string;
}>;

/** The keyring can request release rules, but cannot choose a different endpoint. */
export function scopedPublicShrincsGenesis(
  requested: PaymentStatusScope,
  selected: PaymentStatusScope
): string {
  const chain = p2mrPaymentNetwork(selected);
  if (
    (chain !== 'mainnet' && chain !== 'testnet') ||
    selected.kind !== 'syscoin' ||
    requested.kind !== selected.kind ||
    requested.chainId !== selected.chainId ||
    requested.slip44 !== selected.slip44 ||
    requested.url !== selected.url
  )
    throw new Error('SHRINCS payment network changed');
  return p2mrPaymentParameters(chain).genesisHash;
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
  script: Uint8Array,
  network: PaymentNetwork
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
      const { genesisHash, encoding } = p2mrPaymentParameters(network);
      const page = parsePaymentWindow(
        descriptor,
        genesisHash,
        encoding.bech32Hrp
      );
      return [...page.receive, ...page.change].some(
        (child) => child.root === root
      );
    }
  );
}

export const PAYMENT_WINDOW_SUMMARY_QUERY =
  'details=txids&tokens=used&page=1&pageSize=100';

type PaymentTip = { hash: string; height: number };

// Owned by one balance refresh. Never share discovery or pending totals with
// another account, a fee quote, a signing request, or a later poll.
export function paymentWindowSnapshot({
  compact = false,
  load,
  anchor,
}: {
  compact?: boolean;
  load?: (path: string) => Promise<unknown>;
  anchor?: PaymentTip;
} = {}) {
  const pages = new Map<string, unknown>();
  let verified = !compact;
  return {
    compact,
    load,
    pin(tip: PaymentTip) {
      anchor = tip;
    },
    remember(descriptor: string, summary: unknown) {
      pages.set(descriptor, summary);
    },
    checkTip(current: PaymentTip) {
      // The compact sweep can resume past the first window or skip all of
      // them. Invalidate every page before either path can consume a total.
      verified =
        anchor?.hash === current.hash && anchor.height === current.height;
      if (!verified) pages.clear();
    },
    take(descriptor: string) {
      if (!verified) return undefined;
      const saved = pages.get(descriptor);
      pages.delete(descriptor);
      return saved;
    },
  };
}

export type PaymentWindowSnapshot = ReturnType<typeof paymentWindowSnapshot>;
export type ReadPaymentBalanceWindow = (
  descriptor: string,
  load?: () => Promise<unknown>
) => Promise<unknown>;

export type ReadCompactBalance = (window: ReadPaymentBalanceWindow) => Promise<{
  confirmedUnits: string;
  pendingDeltaUnits: string;
}>;

/** The native balance is the sum over disjoint receive and change scripts under the selected account. */
export async function readPaymentWindowBalance(
  descriptors: readonly string[],
  read: (descriptor: string) => Promise<unknown>,
  check: () => void,
  network: PaymentNetwork,
  readCompact?: ReadCompactBalance,
  snapshot?: PaymentWindowSnapshot
) {
  const remaining = new Set(descriptors);
  const pending = new Set<string>(),
    roots = new Set<string>();
  let confirmedUnits = BigInt(0),
    pendingDeltaUnits = BigInt(0);
  const { genesisHash, encoding } = p2mrPaymentParameters(network);
  for (const descriptor of remaining) {
    check();
    const window = parsePaymentWindow(
      descriptor,
      genesisHash,
      encoding.bech32Hrp
    );
    for (const child of [...window.receive, ...window.change]) {
      if (roots.has(child.root))
        throw new Error('Overlapping HD payment windows');
      roots.add(child.root);
    }
  }
  // Discovery reads the same page after checking the indexed tip. Count it once
  // and fetch only windows skipped by a resumed scan or the scan's page limit.
  const visit: ReadPaymentBalanceWindow = async (descriptor, load) => {
    check();
    if (!remaining.delete(descriptor))
      throw new Error('Unexpected HD payment window');
    const value =
      snapshot?.take(descriptor) ?? (await (load ? load() : read(descriptor)));
    check();
    const summary = value as {
      address?: string;
      balance?: string;
      txids?: string[];
      unconfirmedBalance?: string;
      unconfirmedTxs?: number;
    };
    if (
      !summary ||
      summary.address !== descriptor ||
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
    return value;
  };
  if (readCompact) {
    check();
    const extra = await readCompact(visit);
    check();
    confirmedUnits += BigInt(extra.confirmedUnits);
    pendingDeltaUnits += BigInt(extra.pendingDeltaUnits);
  }
  for (const descriptor of remaining) await visit(descriptor);
  return {
    confirmedUnits: confirmedUnits.toString(),
    pendingDeltaUnits: pendingDeltaUnits.toString(),
    unconfirmedTransactions: pending.size,
  };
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
