import { CHAIN_IDS, EVM_NETWORK_DEFINITIONS } from './evmNetworks.ts';

const supportedEvm = new Set<number>([
  CHAIN_IDS.ETHEREUM_MAINNET,
  CHAIN_IDS.SYSCOIN_MAINNET,
  CHAIN_IDS.SYSCOIN_TESTNET,
  CHAIN_IDS.ZKSYS_MAINNET,
  CHAIN_IDS.ZKSYS_TANENBAUM_TESTNET,
]);

type WalletNetworkPolicyInput = {
  backendChain?: string;
  chainId: string | number;
  kind?: string;
  rpcUrl?: string;
  slip44?: number;
  url?: string;
  utxoBackendChain?: string;
};

export type PqFrameLaunchNetworkMode =
  | 'zkSYS-frames'
  | 'nevm-frames'
  | 'ethereum-frames'
  | 'unsupported';

/** Network policy is not custody authority or proof that a Frame signer is ready. */
export function getPqFrameLaunchNetworkMode(
  network: WalletNetworkPolicyInput
): PqFrameLaunchNetworkMode {
  if (!['ethereum', 'evm'].includes(network.kind ?? '')) return 'unsupported';
  if (
    typeof network.chainId === 'string' &&
    !/^[1-9][0-9]*$/.test(network.chainId)
  )
    return 'unsupported';
  const id = Number(network.chainId);
  if (!supportedEvm.has(id)) return 'unsupported';
  const official = EVM_NETWORK_DEFINITIONS.find(
    ({ network }) => network.chainId === id
  );
  try {
    if (
      !official ||
      new URL(network.url ?? network.rpcUrl ?? '').href !==
        new URL(official.network.url).href
    )
      return 'unsupported';
  } catch {
    return 'unsupported';
  }
  if (id === CHAIN_IDS.ETHEREUM_MAINNET) return 'ethereum-frames';
  if (id === CHAIN_IDS.SYSCOIN_MAINNET || id === CHAIN_IDS.SYSCOIN_TESTNET)
    return 'nevm-frames';
  return 'zkSYS-frames';
}

/** Legacy wallet custody is separate from Frames and never grants dapp authority. */
export function supportsLegacyEvmWalletAccount(
  network: WalletNetworkPolicyInput
) {
  return (
    network.slip44 === 60 &&
    getPqFrameLaunchNetworkMode(network) !== 'unsupported'
  );
}

export function isLegacyEvmWalletAccountType(
  type: unknown
): type is 'HDAccount' | 'Imported' {
  return type === 'HDAccount' || type === 'Imported';
}

/** Old EVM send/sign routes must not be a fallback for a missing Frame signer. */
export function legacyEvmSigningDisabledReason(
  network: WalletNetworkPolicyInput
): string {
  switch (getPqFrameLaunchNetworkMode(network)) {
    case 'zkSYS-frames':
      return 'Use a post-quantum Frame account to sign on zkSYS.';
    case 'nevm-frames':
    case 'ethereum-frames':
      return 'This wallet requires a post-quantum Frame account for EVM signing.';
    default:
      return 'This network is unavailable for wallet activity.';
  }
}

export function rejectLegacyEvmSigning(
  network: WalletNetworkPolicyInput
): never {
  throw Object.assign(new Error(legacyEvmSigningDisabledReason(network)), {
    transactionNotBroadcast: true,
  });
}

/** These methods still reach the legacy wallet handlers on this branch. */
const legacyEvmDappSigningMethods = new Set([
  'eth_sendTransaction',
  'eth_signTransaction',
  'eth_sign',
  'personal_sign',
  'eth_signTypedData',
  'eth_signTypedData_v3',
  'eth_signTypedData_v4',
  'wallet_sendCalls',
  'wallet_prepareSmartAccount',
  'wallet_requestSmartAccountModuleInstall',
  'wallet_requestSmartAccountModuleUninstall',
]);

export function isLegacyEvmDappSigningMethod(method: string): boolean {
  return legacyEvmDappSigningMethods.has(method);
}

export function isSupportedSyscoinNetwork(
  network: WalletNetworkPolicyInput
): boolean {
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
  return getPqFrameLaunchNetworkMode(network) !== 'unsupported';
}

export function assertSupportedSyscoinNetwork(
  network: Parameters<typeof isSupportedSyscoinNetwork>[0]
): void {
  if (!isSupportedSyscoinNetwork(network))
    throw new Error('This network is unavailable for wallet activity.');
}
