import type {
  IEvmTransaction,
  ISysTransaction,
} from 'scripts/Background/controllers/transactions/types';
import {
  IKeyringAccountState,
  IPasskeyCredentialProfile,
  KeyringAccountType,
  INetwork,
  INetworkType,
} from 'types/network';
import { ITokenEthProps, ITokenSysProps } from 'types/tokens';
import type { IWalletNavigationScope } from 'utils/navigationState';
import type { UtxoAcknowledgedInputs } from 'utils/utxoAcknowledgedInputs';

import type { UtxoActivityReplacement } from '../../shared/utxoActivityStatus';
import type {
  AccountRecords,
  AccountRecordSelection,
} from '../../wallet/accountRecords';

// Clean account assets structure - NFTs are included in ethereum array as assets with isNft: true
export interface IAccountAssets {
  ethereum: ITokenEthProps[];
  syscoin: ITokenSysProps[];
}

// Clean account transactions structure
export interface IAccountTransactions {
  ethereum: { [chainId: number]: IEvmTransaction[] };
  syscoin: { [chainId: number]: ISysTransaction[] };
  utxoActivityReset?: Record<
    number,
    { acknowledgements?: UtxoAcknowledgedInputs[]; revision: number }
  >;
}

// Loading states interface for transient UI states
export interface ILoadingStates {
  isLoadingBalances: boolean;
}

// Global state shared across all slip44s (stored in main state)
export interface IGlobalState {
  // Current active slip44 - single source of truth
  activeSlip44: number | null;

  // User preferences - should be shared across all networks
  advancedSettings: {
    [k: string]: boolean | number; // Allow both boolean and number values
  };

  // Optional ENS cache for quick display of names in UI (address -> { name, timestamp })
  ensCache?: {
    [addressLower: string]: { name: string; timestamp: number };
  };

  // Global UI states
  error: string | null;

  hasEncryptedVault: boolean;
  hasEthProperty: boolean;
  // Track if current updates are from polling (background) vs user action
  isPollingUpdate: boolean;
  // Track when we're loading initial data after network switch
  // This prevents UI flashing (faucet modals, skeleton loaders) during initial load
  isPostNetworkSwitchLoading?: boolean;
  isSwitchingAccount: boolean;
  // Authentication & security
  lastLogin: number;

  // Transient loading states - never persisted across app restarts
  loadingStates: ILoadingStates;

  // Network quality tracking
  networkQuality?: {
    hasCriticalErrors?: boolean;
    hasSlowOperations?: boolean;
    lastBalanceLatency?: number; // For timeouts/failures
    timestamp?: number;
  };

  networkStatus: 'idle' | 'switching' | 'error' | 'connecting';

  networkTarget?: INetwork;

  // Global networks - shared across all vaults
  networks: INetworksVault;

  transactionHistoryStatus?: {
    checkedAt?: number;
    displacedEvmWindow?: string;
    explorerHasMore?: boolean;
    requestId: number;
    scope: IWalletNavigationScope;
    state: 'pending' | 'ready' | 'error';
  };
  utxoActivityReplacements?: {
    scope: IWalletNavigationScope;
    winners: Record<string, UtxoActivityReplacement>;
  };
}

// Slip44-specific state (per network type) - this is what IVaultState represents
export interface ISlip44State {
  accountAssets: {
    [key in KeyringAccountType]: { [id: number]: IAccountAssets };
  };

  accountTransactions: {
    [key in KeyringAccountType]: { [id: number]: IAccountTransactions };
  };

  // Network-specific data
  accounts: AccountRecords;

  activeAccount: AccountRecordSelection;

  activeChain: INetworkType;
  activeNetwork: INetwork;
  // Network-specific states
  isBitcoinBased: boolean;
  passkeyCredentialProfile?: IPasskeyCredentialProfile;

  shouldShowFaucetModal: { [k: number]: boolean };
}

// For backward compatibility, IVaultState is the slip44-specific state
// Components can access global state via state.vaultGlobal
export type IVaultState = ISlip44State;

export interface INetworksVault {
  [INetworkType.Ethereum]: {
    [chainId: number]: INetwork;
  };
  [INetworkType.Syscoin]: {
    [chainId: number]: INetwork;
  };
}
// eslint-disable-next-line no-shadow
export enum TransactionsType {
  Ethereum = 'ethereum',
  Syscoin = 'syscoin',
}

// Removed: IPaliAccount and related types - use separated structures instead
export type IOmmitedAccount = Omit<IKeyringAccountState, 'xprv'>;

export type IOmittedVault = Omit<IVaultState, 'accounts'> & {
  accounts: { [key in KeyringAccountType]: { [id: number]: IOmmitedAccount } };
};
