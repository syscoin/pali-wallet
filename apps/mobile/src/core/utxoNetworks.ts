import { findUtxoCoinByRegistration } from '@sidhujag/sysweb3-network/cjs/coin-utils.js';
import { getNetworkConfigFromCoin } from '@sidhujag/sysweb3-network/cjs/networks.js';
import { isNonBlankNetworkText } from '../../../../source/shared/networkText.ts';
import { createUtxoRegistrationPin } from '../../../../source/shared/utxoRegistration.ts';
import { getDefaultUTXONetworks } from '../../../../source/utils/defaultNetworks.ts';
import type { INetwork, INetworkType } from '../../../../source/types/network.ts';

export type CustomUtxoNetworkId = `utxo:custom:${string}`;
export type UtxoNetworkId = 'syscoin' | 'bitcoin' | `utxo:${number}` | CustomUtxoNetworkId;
type AddressNetwork = ReturnType<typeof getNetworkConfigFromCoin>['networks']['mainnet'];
const sdkDefaults = getDefaultUTXONetworks();

export type UtxoRegistration = Readonly<{
  id: UtxoNetworkId;
  chainId: number;
  slip44: number;
  backendChain: string;
  endpoint: string;
  name: string;
  explorer: string;
}>;

export type UtxoNetwork = UtxoRegistration & Readonly<{
  kind: 'utxo';
  symbol: string;
  decimals: number;
  testnet: boolean;
  addressNetwork: AddressNetwork;
  publicKeyVersion: string;
  blockbookCoin: string;
  genesisHash: string;
}>;

const admitted = new WeakSet<UtxoNetwork>();
const fields = ['id', 'chainId', 'slip44', 'backendChain', 'endpoint', 'name', 'explorer'] as const;
const invalid = (): never => { throw new Error('Invalid UTXO registration'); };

export function isCustomUtxoNetworkId(id: unknown): id is CustomUtxoNetworkId {
  return typeof id === 'string' && /^utxo:custom:[0-9a-f]{32}$/.test(id);
}

export function newCustomUtxoNetworkId(): CustomUtxoNetworkId {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return `utxo:custom:${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

function presetId(chainId: number): UtxoNetworkId {
  if (chainId === 57) return 'syscoin';
  if (chainId === 0) return 'bitcoin';
  return `utxo:${chainId}`;
}

export function canonicalUtxoEndpoint(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048 || !/^https?:\/\//i.test(value) || /[\s\\?#]/.test(value)) return invalid();
  const url = new URL(value);
  if (url.username || url.password ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname))))
    return invalid();
  return url.href.replace(/\/$/, '');
}

export function projectUtxoRegistration(input: unknown): UtxoNetwork {
  if (!input || typeof input !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
      Reflect.ownKeys(input).length !== fields.length) return invalid();
  const record: Record<string, unknown> = Object.create(null);
  for (const field of fields) {
    const descriptor = Object.getOwnPropertyDescriptor(input, field);
    if (!descriptor?.enumerable || !('value' in descriptor)) return invalid();
    record[field] = descriptor.value;
  }
  const { id, endpoint, name, explorer } = record;
  const { registration, backendChain } = createUtxoRegistrationPin({
    chainId: record.chainId, slip44: record.slip44, backendChain: record.backendChain,
  });
  const { chainId, slip44 } = registration;
  if ((!isCustomUtxoNetworkId(id) && (!sdkDefaults[chainId] || id !== presetId(chainId))) ||
      typeof endpoint !== 'string' || canonicalUtxoEndpoint(endpoint) !== endpoint ||
      !isNonBlankNetworkText(name) || !name.isWellFormed() || name.length > 128 || typeof explorer !== 'string')
    return invalid();
  const explorerUrl = canonicalUtxoEndpoint(explorer);
  // Shipped IDs retain their trusted chain and display identity. Only their
  // verified endpoint may be overridden by the normal network editor.
  if (!isCustomUtxoNetworkId(id)) {
    const original = sdkDefaults[chainId]!;
    // Saved Bitcoin endpoint overrides contain the formerly shipped explorer.
    const previousBitcoinExplorer = id === 'bitcoin' && explorerUrl === 'https://btc1.trezor.io';
    if (slip44 !== original.slip44 || backendChain !== original.utxoBackendChain ||
        name !== original.label || (!previousBitcoinExplorer && explorerUrl !== canonicalUtxoEndpoint(original.explorer)))
      return invalid();
  }
  const coin = findUtxoCoinByRegistration(registration);
  if (!coin || !/^[0-9a-f]{64}$/.test(coin.hashGenesisBlock)) return invalid();
  const testnet = coin.slip44 === 1;
  const { networks, types } = getNetworkConfigFromCoin(coin);
  const addressNetwork = testnet ? networks.testnet : networks.mainnet;
  const publicVersions = types.zPubType as (typeof types.zPubType & { testnet?: { vpub: string } }) | undefined;
  const publicKeyVersion = testnet ? publicVersions?.testnet?.vpub : publicVersions?.mainnet.zpub;
  if (!publicKeyVersion) return invalid();
  const network = Object.freeze({
    id: id as UtxoNetworkId, kind: 'utxo' as const, name, symbol: coin.coinShortcut,
    decimals: coin.decimals, chainId, slip44, testnet,
    addressNetwork: Object.freeze({ ...addressNetwork, bip32: Object.freeze({ ...addressNetwork.bip32 }) }),
    publicKeyVersion, blockbookCoin: testnet ? coin.coinLabel : coin.coinName,
    backendChain, genesisHash: coin.hashGenesisBlock, endpoint,
    explorer: !isCustomUtxoNetworkId(id) ? sdkDefaults[chainId]!.explorer! : explorer,
  });
  admitted.add(network);
  return network;
}

export function utxoRegistrationData(network: UtxoNetwork): UtxoRegistration {
  const { id, chainId, slip44, backendChain, endpoint, name, explorer } = resolveUtxoNetwork(network);
  return Object.freeze({ id, chainId, slip44, backendChain, endpoint, name, explorer });
}

/** Public-read registrations derived from the same default list as the extension. */
export const UTXO_NETWORKS: readonly UtxoNetwork[] = Object.freeze(
  Object.values(sdkDefaults)
    .sort((a, b) => Number(!!b.default) - Number(!!a.default))
    .map((network) => projectUtxoRegistration({
      id: presetId(network.chainId), chainId: network.chainId, slip44: network.slip44, backendChain: network.utxoBackendChain,
      endpoint: canonicalUtxoEndpoint(network.url), name: network.label,
      explorer: network.explorer,
    }))
);

/** Overlay saved endpoint registrations without duplicating a shipped identity. */
export function mergeUtxoNetworks(overrides: readonly UtxoNetwork[]): readonly UtxoNetwork[] {
  const saved = new Map<string, UtxoNetwork>();
  for (const network of overrides) {
    const owned = resolveUtxoNetwork(network);
    if (saved.has(owned.id)) return invalid();
    saved.set(owned.id, owned);
  }
  return Object.freeze([
    ...UTXO_NETWORKS.map(network => saved.get(network.id) ?? network),
    ...overrides.filter(network => isCustomUtxoNetworkId(network.id)),
  ]);
}

/** Custom registrations and changed preset endpoints require their saved owner. */
export function hasUtxoEndpointOverride(network: UtxoNetwork): boolean {
  const selected = resolveUtxoNetwork(network);
  return isCustomUtxoNetworkId(selected.id) ||
    selected.endpoint !== canonicalUtxoEndpoint(sdkDefaults[selected.chainId]!.url);
}

export function findUtxoNetwork(id: unknown, registrations = UTXO_NETWORKS): UtxoNetwork | undefined {
  return registrations.find((entry) => entry.id === id);
}

export function getUtxoNetwork(id: unknown, registrations = UTXO_NETWORKS): UtxoNetwork {
  const network = findUtxoNetwork(id, registrations);
  if (!network || !admitted.has(network)) throw new Error('Unsupported UTXO network');
  return network;
}

/** A saved registration is a distinct, immutable authority from a shipped ID. */
export function resolveUtxoNetwork(scope: UtxoNetwork | UtxoNetworkId): UtxoNetwork {
  if (typeof scope === 'string') return getUtxoNetwork(scope);
  if (!admitted.has(scope)) throw new Error('Unverified UTXO registration');
  return scope;
}

export { supportsUtxoSoftwareCustody } from '../../../../source/shared/utxoSoftwareCustody.ts';

export function getUtxoSdkNetwork(scope: UtxoNetwork): INetwork & {
  kind: INetworkType.Syscoin;
  utxoBackendChain: string;
} {
  if (typeof scope !== 'object' || scope === null) throw new Error('An admitted UTXO registration is required');
  const network = resolveUtxoNetwork(scope);
  if (!isCustomUtxoNetworkId(network.id)) return {
    ...sdkDefaults[network.chainId]!,
    url: network.endpoint === canonicalUtxoEndpoint(sdkDefaults[network.chainId]!.url)
      ? sdkDefaults[network.chainId]!.url : network.endpoint,
  };
  return {
    kind: 'syscoin' as INetworkType.Syscoin,
    chainId: network.chainId,
    slip44: network.slip44,
    utxoBackendChain: network.backendChain,
    currency: network.symbol.toLowerCase(),
    url: network.endpoint,
    explorer: network.explorer,
    label: network.name,
    default: false,
  };
}
