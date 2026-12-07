import type { PasskeyBackupStatus } from './passkey';
import type { GuardianRecoveryClaim } from '../utils/smartAccount/guardianRecoveryClaim';
export { PasskeyBackupStatus } from './passkey';

// Shared network types - mirror sysweb3 types without importing the package
// This prevents frontend bundles from pulling in sysweb3 dependencies

/* eslint-disable no-shadow */
export enum INetworkType {
  Ethereum = 'ethereum',
  Syscoin = 'syscoin',
}
/* eslint-enable no-shadow */

export interface INetwork {
  apiUrl?: string;
  chainId: number;
  coingeckoId?: string;
  coingeckoPlatformId?: string;
  currency: string;
  default?: boolean;
  explorer?: string;
  /** A new EVM registration deliberately left the explorer field blank. */
  explorerExplicitlyAbsent?: boolean;
  key?: string;
  kind: INetworkType;
  label: string;
  slip44: number;
  url: string;
  utxoBackendChain?: string;
}

/* eslint-disable no-shadow */
export enum KeyringAccountType {
  HDAccount = 'HDAccount',
  Imported = 'Imported',
  Ledger = 'Ledger',
  SmartAccount = 'SmartAccount',
  Trezor = 'Trezor',
}
/* eslint-enable no-shadow */

export interface ISmartAccountMetadata {
  auth?: {
    data: string;
    module?: 'composite' | 'custom' | 'ecdsa' | 'p256-webauthn' | 'slh-dsa';
    scheme?: 'composite' | 'custom' | 'ecdsa' | 'p256-webauthn' | 'slh-dsa';
    validator: string;
  };
  availableModules?: Array<{
    displayName: string;
    id:
      | 'composite'
      | 'custom'
      | 'ecdsa'
      | 'guardian-recovery'
      | 'p256-webauthn'
      | 'slh-dsa';
    installed?: boolean;
    kind?: 'builtin' | 'custom';
    supported?: boolean;
  }>;
  chainId: number;
  contractVersion: string;
  /** Bring-your-own modules to probe during hydration (durable). */
  customModules?: SmartAccountCustomModuleRecord[];
  /** Original constructor inputs, independent of the active validator. */
  deploymentAuth?: Readonly<{ data: string; validator: string }>;
  deploymentGasPayer?: {
    address: string;
    id: number;
    type: KeyringAccountType;
  };
  deploymentSalt: string;
  descriptor?: {
    accountIndex: number;
    accountVersion: string;
    anchor: string;
    anchorHash: string;
    chainId: number;
    deploymentSalt: string;
    factoryAddress: string;
  };
  factoryAddress?: string;
  guardianRecoveryClaim?: GuardianRecoveryClaim;
  guardianRecoveryReplacement?: GuardianRecoveryClaim['replacement'];
  installedModules?: SmartAccountInstalledModule[];
  isDeployed: boolean;
}

export type SmartAccountInstalledModule =
  | SmartAccountValidatorModule
  | SmartAccountExecutorModule;

export type SmartAccountValidatorModule =
  | {
      address: string;
      config: SmartAccountP256WebAuthnConfig;
      data?: string;
      id: 'p256-webauthn';
      type: 'validator';
    }
  | {
      address: string;
      config: SmartAccountEcdsaConfig;
      data?: string;
      id: 'ecdsa';
      type: 'validator';
    }
  | {
      address: string;
      config: SmartAccountSLHDSAConfig;
      data?: string;
      id: 'slh-dsa';
      type: 'validator';
    }
  | {
      address: string;
      config: SmartAccountCompositeConfig;
      data?: string;
      id: 'composite';
      type: 'validator';
    }
  // Bring-your-own validator: user/dapp-supplied ERC-7579 module identified
  // by address. Pali cannot sign with it natively; signing goes through the
  // external-signature flow and activation is guarded against lockout.
  | {
      address: string;
      config: SmartAccountCustomModuleConfig;
      data?: string;
      id: 'custom';
      type: 'validator';
    };

export type SmartAccountExecutorModule = {
  address: string;
  config: SmartAccountGuardianRecoveryConfig;
  data?: string;
  id: 'guardian-recovery';
  type: 'executor';
};

export type SmartAccountP256WebAuthnConfig = {
  backupStatus?: PasskeyBackupStatus;
  credentialId?: string;
  credentialIdHash?: string;
  passkeyName?: string;
  publicKey: {
    originHash: string;
    originLength: number;
    rpIdHash: string;
    x: string;
    y: string;
  };
};

export type SmartAccountEcdsaConfig = {
  owners: string[];
  threshold: number;
};

export type SmartAccountCompositeConfig = {
  childValidators: string[];
  threshold: number;
};

export type SmartAccountSLHDSAConfig = {
  keyId: string;
  parameterSet: 'SLH-DSA-SHA2-128-24';
  pkRoot: string;
  pkSeed: string;
  signatureLimit: number;
};

export type SmartAccountGuardianRecoveryConfig = {
  delaySeconds: number;
  expirationSeconds?: number;
  guardians: string[];
  threshold: number;
};

export type SmartAccountCustomModuleConfig = {
  /** True only when the module opts into Pali's full-context composite API. */
  compositeCompatible?: boolean;
  /** Init data the module was installed with (for display/uninstall hints). */
  initData?: string;
  /** ERC-7579 module type id (1 = validator, 2 = executor, ...). */
  moduleType: number;
  /** User-facing label chosen at install time. */
  name: string;
};

/**
 * Durable record of a bring-your-own module. Unlike `installedModules`
 * (rebuilt from chain on every hydration), these records persist in the
 * wallet state so hydration knows which non-builtin addresses to probe.
 */
export type SmartAccountCustomModuleRecord = SmartAccountCustomModuleConfig & {
  address: string;
};

export interface IPasskeyCredentialProfile {
  backupStatus?: PasskeyBackupStatus;
  credentialId: string;
  credentialIdHash: string;
  passkeyName: string;
  publicKey: SmartAccountP256WebAuthnConfig['publicKey'];
  // WebAuthn user handle (base64url) the credential was registered with;
  // required for Signal API cleanup of stale credential-manager entries.
  userHandle?: string;
}
export type IKeyringBalances = {
  [INetworkType.Syscoin]: number;
  [INetworkType.Ethereum]: number;
};

export interface INativeBalanceCacheEntry {
  balance: number | string;
  updatedAt: number;
}

export interface IKeyringAccountState {
  address: string;
  balances: IKeyringBalances;
  evmActivityClearedAtByChainId?: Record<number, number>;
  // Per-chain EVM tx count hint (chainId -> txCount)
  // Used to decide if explorer paging can be enabled safely
  evmTxCountByChainId?: Record<number, number>;
  id: number;
  isImported: boolean;
  isLedgerWallet: boolean;
  isSmartAccount?: boolean;
  isTrezorWallet: boolean;
  label: string;
  // Native balances are network-specific even though `balances` retains the
  // legacy active-chain shape used throughout the UI.
  nativeBalanceCache?: Record<string, INativeBalanceCacheEntry>;
  paymentCommitment?: string;
  paymentDerivationIndex?: number;
  paymentSuite?: 'regtest-shrincs';
  // Accounts are derived inside a slip44-specific vault. Persist that origin so
  // a delayed popup patch can never present (or select) an account from a
  // different UTXO network merely because both use non-hex addresses.
  slip44?: number;
  smartAccount?: ISmartAccountMetadata;
  // Per-chain last block scanned for ERC-4337 UserOperationEvent logs
  // (smart accounts only; chainId -> blockNumber)
  smartAccountUserOpScanByChainId?: Record<number, number>;
  xprv: string;
  xpub: string;
}

export const initialActiveHdAccountState: IKeyringAccountState = {
  address: '',
  balances: {
    ethereum: 0,
    syscoin: 0,
  },
  id: 0,
  isTrezorWallet: false,
  isLedgerWallet: false,
  label: 'Account 1',
  isSmartAccount: false,
  evmTxCountByChainId: {},
  xprv: '',
  xpub: '',
  isImported: false,
};
