import { normalizeDappTransaction } from './dappTransaction.ts';
import { guardianNetworkConfig } from './guardianNetworkConfig.ts';
import {
  hasNevmWalletNetwork,
  nevmFrameNetwork,
  isRegisteredBridgeTarget,
  nevmWalletNetwork,
  type NevmFrameNetwork,
} from './nevmFrameNetwork.ts';
import { getPqFrameLaunchNetworkMode } from './syscoinNetworkPolicy.ts';

export const hasFrameSiteNetworks =
  hasNevmWalletNetwork || !!guardianNetworkConfig();
export function isSiteConnection(method: string) {
  return (
    method === 'eth_requestAccounts' || method === 'wallet_requestPermissions'
  );
}
export function isSiteRequest(method: string) {
  return (
    method === 'eth_sendTransaction' ||
    method === 'wallet_sendCalls' ||
    isSiteConnection(method)
  );
}

// Both site hosts must use exactly the owner profile of the selected wallet.
// A dapp cannot supply a genesis, RPC endpoint or account implementation.
export function frameSiteNetwork(network: NevmFrameNetwork | undefined) {
  if (network?.slip44 !== 60) return;
  const mode = getPqFrameLaunchNetworkMode(network);
  const chainId = Number(network.chainId);
  if (mode === 'zkSYS-frames' && chainId === 5757) {
    const pins = guardianNetworkConfig();
    if (pins) return { ...pins, chainId: 5757 } as const;
  }
  if (mode === 'nevm-frames' && (chainId === 57 || chainId === 5700)) {
    const matched = nevmWalletNetwork(network);
    if (matched?.pins.chainId === chainId)
      return {
        chainId,
        ...matched,
        genesis: matched.pins.genesisHash,
      } as const;
  }
}

export function frameSiteOrigin(
  network: NevmFrameNetwork | undefined,
  origin: string
) {
  try {
    return (
      origin.startsWith('https://') &&
      new URL(origin).origin === origin &&
      !!frameSiteNetwork(network)
    );
  } catch {
    return false;
  }
}

export type FrameSiteNetwork = NonNullable<ReturnType<typeof frameSiteNetwork>>;

const fields = new Set(['chainId', 'from', 'to', 'data', 'value', 'gasPrice']);

// The site describes one ordinary call. The wallet constructs all the other
// frames. Never silently reinterpret a legacy envelope or a delegated action.
export function frameSiteCall(
  params: readonly unknown[],
  chainId: number,
  sender: string,
  site?: { network: NevmFrameNetwork; origin: string }
) {
  if (!Array.isArray(params) || params.length !== 1)
    throw Error('Expected one Frame call.');
  const tx = normalizeDappTransaction(params[0]);
  if (
    Object.keys(tx).some((key) => !fields.has(key)) ||
    typeof tx.from !== 'string' ||
    tx.from.toLowerCase() !== sender.toLowerCase() ||
    typeof tx.to !== 'string' ||
    !/^0x[\da-f]{40}$/i.test(tx.to) ||
    /^0x0{40}$/i.test(tx.to) ||
    tx.to.toLowerCase() === sender.toLowerCase() ||
    (tx.chainId !== undefined && BigInt(tx.chainId) !== BigInt(chainId))
  )
    throw Error(
      'The call must use the selected Frame account and network with wallet-managed gas.'
    );
  // The registered bridge gets the stricter intent decoder and proof budget.
  // Ordinary dapps cannot opt into that path by adding an action or a flag.
  const registered =
    site && chainId !== 5757
      ? nevmFrameNetwork(site.network, site.origin)
      : undefined;
  const selector = tx.data.slice(0, 10).toLowerCase();
  const bridge =
    registered &&
    (registered.pins.vault.toLowerCase() === tx.to.toLowerCase() ||
      registered.pins.relay.toLowerCase() === tx.to.toLowerCase())
      ? registered
      : undefined;
  if (bridge) {
    const target = tx.to.toLowerCase();
    const deposit =
      target === bridge.pins.vault.toLowerCase() && selector === '0xbb456cb8';
    const relay =
      target === bridge.pins.relay.toLowerCase() && selector === '0x9fa3c328';
    if (
      bridge.pins.chainId !== chainId ||
      (!deposit && !relay) ||
      tx.gasPrice !== undefined ||
      tx.data.length > (deposit ? 266 : 262146)
    )
      throw Error('Invalid NEVM bridge transaction.');
  } else if (
    tx.data.length > 49154 ||
    (chainId !== 5757 &&
      (selector === '0xbb456cb8' ||
        selector === '0x9fa3c328' ||
        isRegisteredBridgeTarget(chainId, tx.to)))
  ) {
    throw Error('Use the registered bridge for this NEVM transaction.');
  }
  const gasPrice = tx.gasPrice === undefined ? undefined : BigInt(tx.gasPrice);
  if (
    gasPrice !== undefined &&
    (chainId === 5757 ||
      gasPrice <= BigInt(0) ||
      gasPrice >= BigInt(1) << BigInt(128))
  )
    throw Error('Unsupported Frame gas price.');
  const request = Object.freeze({
    from: tx.from as string,
    to: tx.to as string,
    data: tx.data as string,
    value: (tx.value ?? '0x0') as string,
  });
  return Object.freeze({ request, gasPrice, bridge });
}
