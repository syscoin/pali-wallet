import { bech32m } from 'bech32';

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
      process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST === '1'
    ? 'regtest'
    : undefined;

export function usesP2MRPaymentSigner(
  type: string,
  account:
    | { address: string; paymentSuite?: string; xpub?: string }
    | undefined,
  network: { chainId: number; kind?: string; slip44: number }
): boolean {
  const chain = p2mrPaymentNetwork(network);
  if (
    network.kind !== 'syscoin' ||
    !chain ||
    type !== 'Imported' ||
    !account?.address ||
    (chain === 'regtest' && account.paymentSuite !== 'regtest-shrincs') ||
    account.xpub !== account.address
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
