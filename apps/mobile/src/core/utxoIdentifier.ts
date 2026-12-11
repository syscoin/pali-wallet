import { isP2MRPaymentRegistration } from '../../../../source/shared/p2mrPaymentAddress.ts';
import { parsePaymentWindow } from '@sidhujag/sysweb3-sentry/payment-window';
import { deriveDescriptorAddress } from '@sidhujag/sysweb3-keyring/cjs/utils/watch-descriptor.js';
import { convertExtendedKeyVersion } from '@sidhujag/sysweb3-keyring/cjs/utils/derivation-paths.js';
import { assertPublicWatchOnlyIdentifier } from '../../../../source/utils/watchOnlyIdentifier.ts';
import { resolveUtxoNetwork, type UtxoNetwork, type UtxoNetworkId } from './utxoNetworks.ts';
import { normalizeUtxoAddress } from './utxoAddresses.ts';

export type UtxoPublicIdentifier = Readonly<{ kind: 'address' | 'account'; identifier: string; address: string }>;
/** Existing extension public-input validation and SDK derivation, without a keyring session. */
export function parseUtxoPublicIdentifier(value: unknown, scope: UtxoNetworkId | UtxoNetwork): UtxoPublicIdentifier {
  const network = resolveUtxoNetwork(scope);
  if (typeof value === 'string' && value.startsWith('p2mrw1:')) {
    if (!isP2MRPaymentRegistration(network)) throw new Error('Invalid P2MR network');
    const window = parsePaymentWindow(value, network.genesisHash, network.addressNetwork.bech32);
    if (window.receive[0]?.index !== 0 || window.change[0]?.index !== 0)
      throw new Error('Expected the initial P2MR account window');
    return Object.freeze({ kind: 'account', identifier: value, address: window.receive[0].address });
  }
  assertPublicWatchOnlyIdentifier(value);
  const input = value as string;
  try {
    const address = normalizeUtxoAddress(input, network);
    return Object.freeze({ kind: 'address', identifier: address, address });
  } catch { /* A public account key or descriptor is handled by the existing SDK below. */ }
  const sdkNetwork = { kind: 'syscoin', slip44: network.slip44, currency: network.symbol } as Parameters<typeof deriveDescriptorAddress>[1];
  let identifier = input;
  if (!input.includes('(')) {
    if (!/^(xpub|tpub|zpub|vpub)/i.test(input)) throw new Error('Unsupported public account key');
    identifier = convertExtendedKeyVersion(input, network.publicKeyVersion);
  }
  const address = normalizeUtxoAddress(deriveDescriptorAddress(input.includes('(') ? identifier : `wpkh(${identifier}/0/*)`, sdkNetwork), network);
  return Object.freeze({ kind: 'account', identifier, address });
}

/** An HD wallet can rotate the receive address into any saved payment window. */
export function matchesUtxoHistoryAccount(
  identifier: string, network: UtxoNetwork, address: string, extraWindows: readonly string[] = [],
): boolean {
  if (!identifier.startsWith('p2mrw1:')) {
    assertPublicWatchOnlyIdentifier(identifier);
    return !extraWindows.length;
  }
  if (!isP2MRPaymentRegistration(network)) return false;
  const windows = [identifier, ...extraWindows].map(descriptor =>
    parsePaymentWindow(descriptor, network.genesisHash, network.addressNetwork.bech32));
  return windows[0]?.receive[0]?.index === 0 && windows[0]?.change[0]?.index === 0 &&
    windows.some(page => page.receive.some(child => child.address === address));
}
