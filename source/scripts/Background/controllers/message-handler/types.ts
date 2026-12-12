/* eslint-disable no-shadow */
export type Message = {
  data: any;
  id: string;
  type: string;
};

// Method handler types
export enum MethodHandlerType {
  Eth = 'eth',
  Internal = 'internal',
  Sys = 'sys',
  Wallet = 'wallet',
}

// Network preference - which network type the method prefers
export enum NetworkPreference {
  Any = 'any', // Method works on any network type
  EVM = 'evm', // Method prefers EVM networks
  UTXO = 'utxo', // Method prefers UTXO networks
}

// Network enforcement - when to enforce network preference
export enum NetworkEnforcement {
  Always = 'always', // Enforce before every method execution
  BeforeConnection = 'beforeConnection', // Enforce while establishing a new connection
  Never = 'never', // Never enforce; the network is only a preference
}

// Popup routes for methods that need UI
export enum MethodRoute {
  AddEthChain = 'add-EthChain',
  CallsStatus = 'tx/calls-status',
  ChangeAccount = 'change-account',
  ChangeActiveConnectedAccount = 'change-active-connected-account',
  Connect = 'connect-wallet',
  DecryptKey = 'tx/decrypt',
  EncryptKey = 'tx/encryptKey',
  EthSign = 'tx/ethSign',
  Login = 'login',
  SendCalls = 'tx/send/calls',
  SendEthTx = 'tx/send/ethTx',
  PqSignIn = 'pq-sign-in',
  SentryLink = 'sentry-link',
  SentryOperation = 'sentry-operation',
  SentryVote = 'sentry-vote',
  SignPsbt = 'tx/sign-psbt',
  SignTx = 'tx/sign',
  SmartAccount = 'smart-account',
  SmartAccountModules = 'smart-account-modules',
  SwitchEthChain = 'switch-EthChain',
  SwitchNetwork = 'switch-network',
  SwitchUtxoEvm = 'switch-UtxoEvm',
  WatchAsset = 'watch-asset',
}

// Method configuration
export interface IMethodConfig {
  allowHardwareWallet: boolean;
  cacheKey?: string;

  cacheTTL?: number;
  handlerType: MethodHandlerType;
  // UI/Popup configuration
  hasPopup: boolean;
  // Special flags
  isBlocking?: boolean;

  // Basic info
  name: string;

  networkEnforcement: NetworkEnforcement;
  // Network configuration
  networkPreference: NetworkPreference;
  popupEventName?: string;
  popupRoute?: MethodRoute;

  requiresActiveAccount?: boolean;
  requiresAuth: boolean;
  requiresConnection: boolean;

  // Middleware requirements
  requiresTabId: boolean;
  // Response handling
  returnsArray?: boolean;
}

// Method registry type
export type MethodRegistry = Record<string, IMethodConfig>;

// Enhanced request context for pipeline processing
export interface IEnhancedRequestContext {
  methodConfig: IMethodConfig;
  methodName?: string;
  originalRequest: {
    host: string;
    messageId?: string;
    method: string;
    network?: string;
    params?: any[];
    sender: chrome.runtime.MessageSender;
    signal?: AbortSignal;
    type: string;
  };
  prefix?: string;
}

export enum HardWallets {
  LEDGER = 'LEDGER',
  TREZOR = 'TREZOR',
}

//TODO: addtype for rpc subscription notifications here
export enum PaliEvents {
  accountsChanged = 'pali_accountsChanged',
  addProperty = 'pali_addProperty',
  chainChanged = 'pali_chainChanged',
  isBitcoinBased = 'pali_isBitcoinBased',
  lockStateChanged = 'pali_unlockStateChanged',
  removeProperty = 'pali_removeProperty',
  xpubChanged = 'pali_xpubChanged',
}
export enum PaliSyscoinEvents {
  blockExplorerChanged = 'pali_blockExplorerChanged',
  lockStateChanged = 'pali_unlockStateChanged',
  xpubChanged = 'pali_xpubChanged',
}
