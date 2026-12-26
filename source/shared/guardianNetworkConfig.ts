import { CHAIN_IDS, EVM_NETWORK_DEFINITIONS } from './evmNetworks.ts';

// Add the independent L2 block-zero hash only after the release deployment
// has been matched to the signed guest, tank and account manifest.
const genesisByChain: Readonly<Partial<Record<number, string>>> = {};

export function guardianNetworkConfig() {
  const chain = CHAIN_IDS.ZKSYS_MAINNET;
  const genesis = genesisByChain[chain];
  if (!genesis) return;
  const url = EVM_NETWORK_DEFINITIONS.find(
    ({ network }) => network.chainId === chain
  )?.network.url;
  if (url) return { genesis, url };
}
