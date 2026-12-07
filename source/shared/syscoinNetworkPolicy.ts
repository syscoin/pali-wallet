import {
  CHAIN_IDS,
  EVM_NETWORK_DEFINITIONS,
  OPTIONAL_EVM_NETWORK_DEFINITIONS,
} from './evmNetworks.ts';

const supportedEvm = new Set<number>([
  CHAIN_IDS.SYSCOIN_MAINNET,
  CHAIN_IDS.SYSCOIN_TESTNET,
  CHAIN_IDS.ZKSYS_MAINNET,
  CHAIN_IDS.ZKSYS_TANENBAUM_TESTNET,
  CHAIN_IDS.SYSCOIN_GATEWAY_MAINNET,
  CHAIN_IDS.ROLLUX_MAINNET,
  CHAIN_IDS.ROLLUX_TESTNET,
]);

export function isSupportedSyscoinNetwork(network: {
  backendChain?: string;
  chainId: string | number;
  kind?: string;
  rpcUrl?: string;
  slip44?: number;
  url?: string;
  utxoBackendChain?: string;
}): boolean {
  const id = Number(network.chainId);
  if (network.kind === 'syscoin' || network.kind === 'utxo') {
    const chain = network.utxoBackendChain ?? network.backendChain;
    return (
      (id === 57 && network.slip44 === 57 && chain === 'main') ||
      (id === 5700 && network.slip44 === 1 && chain === 'test') ||
      (process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST === '1' &&
        id === 31337 &&
        network.slip44 === 1 &&
        chain === 'regtest')
    );
  }
  if (
    !['ethereum', 'evm'].includes(network.kind ?? '') ||
    !supportedEvm.has(id)
  )
    return false;
  const official = [
    ...EVM_NETWORK_DEFINITIONS,
    ...OPTIONAL_EVM_NETWORK_DEFINITIONS,
  ].find(({ network }) => network.chainId === id);
  try {
    return (
      !!official &&
      new URL(network.url ?? network.rpcUrl ?? '').href ===
        new URL(official.network.url).href
    );
  } catch {
    return false;
  }
}

export function assertSupportedSyscoinNetwork(
  network: Parameters<typeof isSupportedSyscoinNetwork>[0]
): void {
  if (!isSupportedSyscoinNetwork(network))
    throw new Error('This network is unavailable for wallet activity.');
}
