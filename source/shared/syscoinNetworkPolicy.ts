import {
  CHAIN_IDS,
  EVM_NETWORK_DEFINITIONS,
  OPTIONAL_EVM_NETWORK_DEFINITIONS,
} from './evmNetworks.ts';

const supportedEvm = new Set<number>([
  CHAIN_IDS.ETHEREUM_MAINNET,
  CHAIN_IDS.ETHEREUM_SEPOLIA,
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
  testnet?: boolean;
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
  if (id === CHAIN_IDS.ETHEREUM_SEPOLIA) {
    const sepolia = OPTIONAL_EVM_NETWORK_DEFINITIONS.find(
      (entry) => entry.network.chainId === id
    );
    // The extension stores INetwork without a testnet flag. A native
    // registration must explicitly retain the bundled testnet designation.
    return sepolia?.testnet &&
      (network.kind === 'evm'
        ? network.testnet === true
        : network.testnet !== false) &&
      (network.url ?? network.rpcUrl) === sepolia.network.url
      ? 'ethereum-frames'
      : 'unsupported';
  }
  const official = EVM_NETWORK_DEFINITIONS.find(
    (entry) => entry.network.chainId === id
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

// A registered zkSYS network can display legacy balances but needs its own Frame signer.
export function supportsEvmDappSigning(
  network: WalletNetworkPolicyInput,
  type: unknown
) {
  if (
    network.slip44 !== 60 ||
    !(
      isLegacyEvmWalletAccountType(type) ||
      type === 'Ledger' ||
      type === 'Trezor'
    )
  )
    return false;
  const mode = getPqFrameLaunchNetworkMode(network);
  return mode === 'ethereum-frames' || mode === 'nevm-frames';
}

/** A wallet migration transfer has a separate review from a dapp request. */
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
      return 'zkSYS requires a post-quantum Frame account. Legacy signing is unavailable on zkSYS.';
    case 'nevm-frames':
    case 'ethereum-frames':
      return 'An ordinary account requires an approved request. A post-quantum Frame account requires its own signer.';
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

const reviewedEvmDappMethods = new Set([
  'eth_sendTransaction',
  'personal_sign',
  'eth_signTypedData',
  'eth_signTypedData_v3',
  'eth_signTypedData_v4',
]);

const disabledEvmDappMethods = new Set([
  'eth_signTransaction',
  'eth_sign',
  'wallet_sendCalls',
  'wallet_prepareSmartAccount',
  'wallet_requestSmartAccountModuleInstall',
  'wallet_requestSmartAccountModuleUninstall',
]);

export function isLegacyEvmDappSigningMethod(method: string): boolean {
  return (
    reviewedEvmDappMethods.has(method) || disabledEvmDappMethods.has(method)
  );
}

/** Only the separate, reviewed Frame route can submit a site call on zkSYS. */
export function assertZksysDappPolicy(
  method: string,
  network: WalletNetworkPolicyInput
) {
  const chain = Number(network?.chainId);
  if (
    (chain === CHAIN_IDS.ZKSYS_MAINNET ||
      chain === CHAIN_IDS.ZKSYS_TANENBAUM_TESTNET) &&
    (method === 'eth_sendRawTransaction' ||
      isLegacyEvmDappSigningMethod(method))
  )
    throw Object.assign(
      new Error(
        'This request requires a supported zkSYS Frame account. Legacy signatures and raw submissions are unavailable.'
      ),
      { code: 4200 }
    );
}

export function canReviewEvmDappRequest(
  method: string,
  network: WalletNetworkPolicyInput,
  type: unknown
) {
  return (
    reviewedEvmDappMethods.has(method) && supportsEvmDappSigning(network, type)
  );
}

export function isSupportedSyscoinNetwork(
  network: WalletNetworkPolicyInput
): boolean {
  const id = Number(network.chainId);
  if (network.kind === 'syscoin' || network.kind === 'utxo') {
    const chain = network.utxoBackendChain ?? network.backendChain;
    return (
      (network.chainId === 0 && network.slip44 === 0 && chain === 'main') ||
      (id === 57 && network.slip44 === 57 && chain === 'main') ||
      (id === 5700 && network.slip44 === 1 && chain === 'test')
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
