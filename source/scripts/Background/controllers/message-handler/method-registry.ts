import {
  MethodRegistry,
  MethodHandlerType,
  NetworkPreference,
  NetworkEnforcement,
  MethodRoute,
  IMethodConfig,
} from './types';

/**
 * The single source of truth for all method configurations.
 * This registry defines how each method should be handled throughout the system.
 */
/* eslint-disable camelcase */
// Standard blockchain/wallet API method names use underscore convention
export const METHOD_REGISTRY: MethodRegistry = {
  // ===== Internal Methods =====
  ENABLE: {
    name: 'ENABLE',
    handlerType: MethodHandlerType.Internal,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth
    requiresConnection: false, // This IS the connection method
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.Any,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: true,
    popupRoute: MethodRoute.Connect,
    popupEventName: 'connect',
  },

  DISABLE: {
    name: 'DISABLE',
    handlerType: MethodHandlerType.Internal,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.Any,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  IS_UNLOCKED: {
    name: 'IS_UNLOCKED',
    handlerType: MethodHandlerType.Internal,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.Any,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  // ===== Wallet Methods =====
  wallet_isLocked: {
    name: 'wallet_isLocked',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.Any,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  wallet_isConnected: {
    name: 'wallet_isConnected',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.Any,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  wallet_getChangeAddress: {
    name: 'wallet_getChangeAddress',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: true,
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: false,
    requiresActiveAccount: true,
    isBlocking: true,
  },

  wallet_getAccount: {
    name: 'wallet_getAccount',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.Any,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  wallet_getBalance: {
    name: 'wallet_getBalance',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.Any,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
    requiresActiveAccount: true,
  },

  wallet_getNetwork: {
    name: 'wallet_getNetwork',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.Any,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  wallet_getPublicKey: {
    name: 'wallet_getPublicKey',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.Any,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
    requiresActiveAccount: true,
  },

  wallet_getAddress: {
    name: 'wallet_getAddress',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.Any,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
    requiresActiveAccount: true,
  },

  wallet_getTokens: {
    name: 'wallet_getTokens',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false, // Read-only - just token metadata
    // Passive read: do not trigger a connect popup. The handler returns an
    // empty list unless this origin already has a connected account.
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.Any,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  wallet_estimateFee: {
    name: 'wallet_estimateFee',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false, // Read-only - just fee estimates
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.Any,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  wallet_changeAccount: {
    name: 'wallet_changeAccount',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.Any,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: true,
    popupRoute: MethodRoute.ChangeAccount,
    popupEventName: 'accountsChanged',
  },

  wallet_requestPermissions: {
    name: 'wallet_requestPermissions',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: true,
    popupRoute: MethodRoute.ChangeAccount,
    popupEventName: 'requestPermissions',
  },

  wallet_getPermissions: {
    name: 'wallet_getPermissions',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false, // Should not require auth per EIP-2255
    requiresConnection: false, // Can check permissions without being connected
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.BeforeConnection,
    hasPopup: false,
    requiresActiveAccount: false, // Don't require active account to check permissions
  },

  wallet_revokePermissions: {
    name: 'wallet_revokePermissions',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.BeforeConnection,
    hasPopup: false,
  },

  wallet_watchAsset: {
    name: 'wallet_watchAsset',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: true,
    popupRoute: MethodRoute.WatchAsset,
    popupEventName: 'wallet_watchAsset',
  },

  wallet_addEthereumChain: {
    name: 'wallet_addEthereumChain',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: true,
    popupRoute: MethodRoute.AddEthChain,
    popupEventName: 'wallet_addEthereumChain',
  },

  wallet_switchEthereumChain: {
    name: 'wallet_switchEthereumChain',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: true,
    popupRoute: MethodRoute.SwitchEthChain,
    popupEventName: 'wallet_switchEthereumChain',
  },

  sys_switchChain: {
    name: 'sys_switchChain',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: true,
    popupRoute: MethodRoute.SwitchUtxoEvm,
    popupEventName: 'sys_switchChain',
  },

  wallet_getProviderState: {
    name: 'wallet_getProviderState',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
    // Recovery snapshots must reflect current unlock and origin permissions.
  },

  wallet_getSysProviderState: {
    name: 'wallet_getSysProviderState',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
    // Recovery snapshots must reflect current unlock and origin permissions.
  },

  wallet_getSysAssetMetadata: {
    name: 'wallet_getSysAssetMetadata',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false, // Read-only - just asset metadata
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  wallet_sendCalls: {
    name: 'wallet_sendCalls',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: true,
    popupRoute: MethodRoute.SendCalls,
    popupEventName: 'wallet_sendCalls',
    isBlocking: true,
  },

  wallet_prepareSmartAccount: {
    name: 'wallet_prepareSmartAccount',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth and user consent.
    requiresConnection: false,
    allowHardwareWallet: false,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: true,
    popupRoute: MethodRoute.SmartAccount,
    popupEventName: 'wallet_prepareSmartAccount',
    isBlocking: true,
  },

  wallet_getSmartAccountModules: {
    name: 'wallet_getSmartAccountModules',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: true,
    allowHardwareWallet: false,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: false,
    requiresActiveAccount: true,
  },

  wallet_requestSmartAccountModuleInstall: {
    name: 'wallet_requestSmartAccountModuleInstall',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth and user consent.
    requiresConnection: true,
    allowHardwareWallet: false,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: true,
    popupRoute: MethodRoute.SmartAccountModules,
    popupEventName: 'wallet_requestSmartAccountModuleInstall',
    isBlocking: true,
  },

  wallet_requestSmartAccountModuleUninstall: {
    name: 'wallet_requestSmartAccountModuleUninstall',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth and user consent.
    requiresConnection: true,
    allowHardwareWallet: false,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: true,
    popupRoute: MethodRoute.SmartAccountModules,
    popupEventName: 'wallet_requestSmartAccountModuleUninstall',
    isBlocking: true,
  },

  wallet_getCapabilities: {
    name: 'wallet_getCapabilities',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  wallet_getCallsStatus: {
    name: 'wallet_getCallsStatus',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: true,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  wallet_showCallsStatus: {
    name: 'wallet_showCallsStatus',
    handlerType: MethodHandlerType.Wallet,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: true,
    popupRoute: MethodRoute.CallsStatus,
    popupEventName: 'wallet_showCallsStatus',
  },

  // ===== Ethereum Methods =====
  eth_chainId: {
    name: 'eth_chainId',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
    cacheKey: 'chainId',
    cacheTTL: 10000, // 10 seconds
  },

  eth_accounts: {
    name: 'eth_accounts',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
    returnsArray: true,
    // Keep local disclosure handling, but recheck unlock and permissions each time.
    cacheKey: 'accounts',
  },

  eth_requestAccounts: {
    name: 'eth_requestAccounts',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: true, // Must be authenticated before connecting
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: false, // Let connectionMiddleware handle the popup
    returnsArray: true,
  },

  eth_sendTransaction: {
    name: 'eth_sendTransaction',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: true,
    popupRoute: MethodRoute.SendEthTx,
    popupEventName: 'eth_sendTransaction',
    isBlocking: true,
  },

  personal_sign: {
    name: 'personal_sign',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: true,
    popupRoute: MethodRoute.EthSign,
    popupEventName: 'personal_sign',
    isBlocking: true,
  },

  eth_signTypedData: {
    name: 'eth_signTypedData',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: true,
    popupRoute: MethodRoute.EthSign,
    popupEventName: 'eth_signTypedData',
    isBlocking: true,
  },

  eth_signTypedData_v3: {
    name: 'eth_signTypedData_v3',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: true,
    popupRoute: MethodRoute.EthSign,
    popupEventName: 'eth_signTypedData_v3',
    isBlocking: true,
  },

  eth_signTypedData_v4: {
    name: 'eth_signTypedData_v4',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: true,
    popupRoute: MethodRoute.EthSign,
    popupEventName: 'eth_signTypedData_v4',
    isBlocking: true,
  },

  // Non-blocking ETH methods (most web3 calls)
  eth_getBalance: {
    name: 'eth_getBalance',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  // Subscription methods (not supported in Pali)
  eth_subscribe: {
    name: 'eth_subscribe',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: false,
  },

  eth_unsubscribe: {
    name: 'eth_unsubscribe',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: false,
  },

  eth_getCode: {
    name: 'eth_getCode',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_getTransactionCount: {
    name: 'eth_getTransactionCount',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_getTransactionReceipt: {
    name: 'eth_getTransactionReceipt',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_call: {
    name: 'eth_call',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_estimateGas: {
    name: 'eth_estimateGas',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_gasPrice: {
    name: 'eth_gasPrice',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_maxPriorityFeePerGas: {
    name: 'eth_maxPriorityFeePerGas',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_blockNumber: {
    name: 'eth_blockNumber',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  net_version: {
    name: 'net_version',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
    cacheKey: 'netVersion',
    cacheTTL: 10000, // 10 seconds
  },

  // Additional unrestricted Ethereum methods
  eth_sendRawTransaction: {
    name: 'eth_sendRawTransaction',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.BeforeConnection,
    hasPopup: false,
    isBlocking: false,
  },

  personal_ecRecover: {
    name: 'personal_ecRecover',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_coinbase: {
    name: 'eth_coinbase',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_getBlockByHash: {
    name: 'eth_getBlockByHash',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_getBlockByNumber: {
    name: 'eth_getBlockByNumber',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_getBlockTransactionCountByHash: {
    name: 'eth_getBlockTransactionCountByHash',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_getBlockTransactionCountByNumber: {
    name: 'eth_getBlockTransactionCountByNumber',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_getFilterChanges: {
    name: 'eth_getFilterChanges',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: false,
  },

  eth_getFilterLogs: {
    name: 'eth_getFilterLogs',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_getLogs: {
    name: 'eth_getLogs',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_getProof: {
    name: 'eth_getProof',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_getStorageAt: {
    name: 'eth_getStorageAt',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_getTransactionByBlockHashAndIndex: {
    name: 'eth_getTransactionByBlockHashAndIndex',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_getTransactionByBlockNumberAndIndex: {
    name: 'eth_getTransactionByBlockNumberAndIndex',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_getTransactionByHash: {
    name: 'eth_getTransactionByHash',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_getUncleByBlockHashAndIndex: {
    name: 'eth_getUncleByBlockHashAndIndex',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_getUncleByBlockNumberAndIndex: {
    name: 'eth_getUncleByBlockNumberAndIndex',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_getUncleCountByBlockHash: {
    name: 'eth_getUncleCountByBlockHash',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_getUncleCountByBlockNumber: {
    name: 'eth_getUncleCountByBlockNumber',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_getWork: {
    name: 'eth_getWork',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_hashrate: {
    name: 'eth_hashrate',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_mining: {
    name: 'eth_mining',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_newBlockFilter: {
    name: 'eth_newBlockFilter',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: false,
  },

  eth_newFilter: {
    name: 'eth_newFilter',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: false,
  },

  eth_newPendingTransactionFilter: {
    name: 'eth_newPendingTransactionFilter',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: false,
  },

  eth_protocolVersion: {
    name: 'eth_protocolVersion',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_submitHashrate: {
    name: 'eth_submitHashrate',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_submitWork: {
    name: 'eth_submitWork',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_syncing: {
    name: 'eth_syncing',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_uninstallFilter: {
    name: 'eth_uninstallFilter',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: false,
  },

  eth_feeHistory: {
    name: 'eth_feeHistory',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  net_listening: {
    name: 'net_listening',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  net_peerCount: {
    name: 'net_peerCount',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  web3_clientVersion: {
    name: 'web3_clientVersion',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  web3_sha3: {
    name: 'web3_sha3',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  eth_getEncryptionPublicKey: {
    name: 'eth_getEncryptionPublicKey',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth
    requiresConnection: true,
    allowHardwareWallet: false,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: true,
    popupRoute: MethodRoute.EncryptKey,
    popupEventName: 'eth_getEncryptionPublicKey',
    isBlocking: true,
  },

  eth_decrypt: {
    name: 'eth_decrypt',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth
    requiresConnection: true,
    allowHardwareWallet: false,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: true,
    popupRoute: MethodRoute.DecryptKey,
    popupEventName: 'eth_decrypt',
    isBlocking: true,
  },

  eth_changeUTXOEVM: {
    name: 'eth_changeUTXOEVM',
    handlerType: MethodHandlerType.Eth,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.EVM,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  // ===== Syscoin Methods =====
  sys_requestAccounts: {
    name: 'sys_requestAccounts',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: true, // Must be authenticated before connecting
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: false, // No popup needed - just returns UTXO address
    returnsArray: true,
  },

  sys_getTransactions: {
    name: 'sys_getTransactions',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  sys_transaction: {
    name: 'sys_transaction',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: false,
  },

  sys_getAccount: {
    name: 'sys_getAccount',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  sys_isConnected: {
    name: 'sys_isConnected',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  sys_getNetwork: {
    name: 'sys_getNetwork',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  sys_getPublicKey: {
    name: 'sys_getPublicKey',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  sys_getCurrentAddressPubkey: {
    name: 'sys_getCurrentAddressPubkey',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: false,
    isBlocking: true,
  },

  sys_getBip32Path: {
    name: 'sys_getBip32Path',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: false,
    isBlocking: true,
  },

  sys_getChangeAddress: {
    name: 'sys_getChangeAddress',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: true,
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: false,
    isBlocking: true,
  },

  sys_sign: {
    name: 'sys_sign',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: true,
    popupRoute: MethodRoute.SignPsbt,
    popupEventName: 'txSign',
    isBlocking: true,
  },

  pali_signInWithPQ: {
    name: 'pali_signInWithPQ',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: true,
    requiresConnection: true,
    requiresActiveAccount: true,
    allowHardwareWallet: false,
    networkPreference: NetworkPreference.Any,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: true,
    popupRoute: MethodRoute.PqSignIn,
    popupEventName: 'pqSignInApproved',
    isBlocking: true,
  },

  sys_getSentryCapabilities: {
    name: 'sys_getSentryCapabilities',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: false,
  },

  sys_signSentryOperation: {
    name: 'sys_signSentryOperation',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: true,
    requiresConnection: true,
    requiresActiveAccount: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: true,
    popupRoute: MethodRoute.SentryOperation,
    popupEventName: 'sentryOperationSigned',
    isBlocking: true,
  },
  sys_linkSentryNode: {
    name: 'sys_linkSentryNode',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: true,
    requiresConnection: true,
    requiresActiveAccount: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: true,
    popupRoute: MethodRoute.SentryLink,
    popupEventName: 'sentryNodeLinked',
    isBlocking: true,
  },
  sys_signSentryVote: {
    name: 'sys_signSentryVote',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: true,
    requiresConnection: true,
    requiresActiveAccount: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: true,
    popupRoute: MethodRoute.SentryVote,
    popupEventName: 'sentryVoteSigned',
    isBlocking: true,
  },

  sys_signAndSend: {
    name: 'sys_signAndSend',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Always,
    hasPopup: true,
    popupRoute: MethodRoute.SignTx,
    popupEventName: 'txSignAndSend',
    isBlocking: true,
  },

  sys_isNFT: {
    name: 'sys_isNFT',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  sys_isValidSYSAddress: {
    name: 'sys_isValidSYSAddress',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: false,
    requiresConnection: false,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },

  sys_changeUTXOEVM: {
    name: 'sys_changeUTXOEVM',
    handlerType: MethodHandlerType.Sys,
    requiresTabId: true,
    requiresAuth: false, // Popup handles auth
    requiresConnection: true,
    allowHardwareWallet: true,
    networkPreference: NetworkPreference.UTXO,
    networkEnforcement: NetworkEnforcement.Never,
    hasPopup: false,
  },
};
/* eslint-enable camelcase */

// Helper function to get method config
export function getMethodConfig(method: string): IMethodConfig | undefined {
  return typeof method === 'string' &&
    Object.prototype.hasOwnProperty.call(METHOD_REGISTRY, method)
    ? METHOD_REGISTRY[method]
    : undefined;
}

// Helper function to check if method requires authentication
export function methodRequiresAuth(method: string): boolean {
  const config = getMethodConfig(method);
  return config?.requiresAuth ?? false;
}

// Helper function to check if method requires connection
export function methodRequiresConnection(method: string): boolean {
  const config = getMethodConfig(method);
  return config?.requiresConnection ?? false;
}

// Helper function to check if method is allowed for hardware wallets
export function isMethodAllowedForHardwareWallet(method: string): boolean {
  const config = getMethodConfig(method);
  return config?.allowHardwareWallet ?? true;
}

// Helper function to get all methods of a specific type
export function getMethodsByHandlerType(type: MethodHandlerType): string[] {
  return Object.entries(METHOD_REGISTRY)
    .filter(([, config]) => config.handlerType === type)
    .map(([method]) => method);
}

// Helper function to get all blocking methods
export function getBlockingMethods(): string[] {
  return Object.entries(METHOD_REGISTRY)
    .filter(([, config]) => config.isBlocking)
    .map(([method]) => method);
}

// Helper function to get methods that require specific network type
export function getMethodsByNetworkPreference(
  preference: NetworkPreference
): string[] {
  return Object.entries(METHOD_REGISTRY)
    .filter(([, config]) => config.networkPreference === preference)
    .map(([method]) => method);
}

// Helper function to check if method has popup
export function methodHasPopup(method: string): boolean {
  const config = getMethodConfig(method);
  return config?.hasPopup ?? false;
}

// Helper function to get popup configuration
export function getMethodPopupConfig(
  method: string
): { eventName?: string; route?: MethodRoute } | null {
  const config = getMethodConfig(method);
  if (!config || !config.hasPopup) return null;

  return {
    route: config.popupRoute,
    eventName: config.popupEventName,
  };
}

// Helper function to check if method requires tab ID
export function methodRequiresTabId(method: string): boolean {
  const config = getMethodConfig(method);
  return config?.requiresTabId ?? true;
}

// Helper function to get all unrestricted methods
export function getUnrestrictedMethods(): string[] {
  return Object.entries(METHOD_REGISTRY)
    .filter(
      ([, config]) =>
        !config.requiresAuth &&
        !config.requiresConnection &&
        !config.hasPopup &&
        config.handlerType === MethodHandlerType.Eth
    )
    .map(([method]) => method);
}

// Helper function to get all restricted methods
export function getRestrictedMethods(): string[] {
  return Object.entries(METHOD_REGISTRY)
    .filter(
      ([, config]) =>
        (config.requiresAuth || config.requiresConnection) &&
        config.handlerType === MethodHandlerType.Eth
    )
    .map(([method]) => method);
}

// Helper function to validate method exists
export function isValidMethod(method: string): boolean {
  return !!METHOD_REGISTRY[method];
}

// Helper function to get cache configuration
export function getMethodCacheConfig(
  method: string
): { key?: string; ttl?: number } | null {
  const config = getMethodConfig(method);
  if (!config || !config.cacheKey) return null;

  return {
    key: config.cacheKey,
    ttl: config.cacheTTL,
  };
}
