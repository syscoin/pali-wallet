// Removed unused import: ethErrors

import {
  KeyringManager,
  CustomJsonRpcProvider,
  PsbtUtils,
  readPublicSyscoinFee,
  type IReviewedEvmTokenFees,
  type IReviewedEvmTokenApproval,
} from '@sidhujag/sysweb3-keyring';
import {
  getEvmFeeData,
  parseEvmFeeQuantity,
} from '@sidhujag/sysweb3-keyring/cjs/evm-fees.js';
import {
  serializePreparedEvmTransaction,
  snapshotPreparedEvmTransaction,
} from '@sidhujag/sysweb3-keyring/cjs/transactions/evm-envelope.js';
import { evmSubmissionFailure } from '@sidhujag/sysweb3-keyring/cjs/transactions/evm-submission.js';
import { createTrezorWebExtensionHost } from '@sidhujag/sysweb3-keyring/cjs/trezor/webextension-host';
import {
  coins,
  findUtxoCoinByRegistration,
  getSysRpc,
  observeSysRpc,
  getEthRpc,
  INetwork,
  clearRpcCaches,
  validateEvmRpcBatch,
  getNetworkConfig,
} from '@sidhujag/sysweb3-network';
import { txUtils, ITxid } from '@sidhujag/sysweb3-utils';
import {
  validateEOAAddress,
  getErc20Abi,
  getErc21Abi,
  getErc55Abi,
  isValidSYSAddress,
} from '@sidhujag/sysweb3-utils';
import { Transaction } from 'ethers/transaction';
import isEmpty from 'lodash/isEmpty';
import isEqual from 'lodash/isEqual';
import isNil from 'lodash/isNil';
import * as syscoinjs from 'syscoinjs-lib';
import { utils as syscoinTransactionTypes } from 'syscointx-js';

import { getController, notificationManager } from '..';
import { getBundledEvmChainMetadata } from '../../../shared/chainCatalogueData';
import {
  classifyDappGasEstimateError,
  DappFeeReviewError,
} from '../../../shared/dappFeeReviewError';
import { normalizeDappTransaction } from '../../../shared/dappTransaction';
import { assertSupportedEvmFees } from '../../../shared/dappTransaction.ts';
import { readStoredDappPermissions } from '../../../shared/dappTypes';
import { readWalletFee } from '../../../shared/dappWalletReads';
import {
  ENS_RESOLUTION_CHAIN_ID,
  isEnsRecipientName,
  resolveEnsRecipientName,
  selectEnsResolutionNetwork,
} from '../../../shared/ensRecipient';
import {
  encodeErc20Transfer,
  formatErc20Balance,
  parseErc20Units,
} from '../../../shared/erc20';
import {
  availableEvmNativeBalance,
  availableEvmReplacementBalance,
} from '../../../shared/evmAutoNonce';
import {
  assertEvmCancellationPayerReady,
  isEvmEmptySelfCall,
  isEvmProtectedEmptySelfCall,
} from '../../../shared/evmCancellationPayer.ts';
import {
  prepareEvmDappQuote,
  prepareEvmDappDisplayQuote,
  type EvmDappBlock,
  type EvmDappFeeDisplayBlock,
  type EvmDappPreparationPorts,
} from '../../../shared/evmDappPreparation';
import {
  prepareEvmDappReview,
  type EvmDappReviewPorts,
} from '../../../shared/evmDappReview';
import {
  NATIVE_EVM_FEE_FUNDING,
  type EvmFeeFunding,
} from '../../../shared/evmFeeApproval';
import {
  assertEvmFeeApprovalCurrent,
  assertEvmFeeRefreshApproved,
  assertEvmSpeedUpExecutable,
  EvmFeeBalanceError,
} from '../../../shared/evmFeeApproval';
import { assertSynchronousEvmFeeGuard } from '../../../shared/evmFeeGuard';
import {
  EVM_TRANSACTION_HISTORY_SOURCE,
  getEvmExplorerHasMore,
  isEvmHistoryIncomplete,
  markEvmSmartOutcome,
  needsVisibleEvmPlacementCheck,
} from '../../../shared/evmHistory';
import {
  readFreshEvmState,
  verifyEvmCanonicalBlock,
  withEvmReadPhase,
} from '../../../shared/evmReadPhase';
import {
  assertEvmReceiptCoherence,
  assertEvmReceiptPlacement,
  readHistoricalEvmReceiptRoot,
  observeEvmTransaction,
  readEvmRpcHash,
  readEvmRpcQuantity,
} from '../../../shared/evmTransactionObservation';
import { getEvmTransferCost } from '../../../shared/evmTransferCost';
import {
  BLOCKBOOK_TICKER_PATH,
  readBlockbookNativeQuote,
} from '../../../shared/nativeCoinQuotes';
import { snapshotNftTransferIntent } from '../../../shared/nftTransfer';
import { usesP2MRPaymentSigner } from '../../../shared/p2mrPaymentAddress';
import {
  REGTEST_SHRINCS_GENESIS,
  p2mrPaymentNetwork,
  p2mrPaymentParameters,
} from '../../../shared/p2mrPaymentAddress';
import { p2mrAddressChain } from '../../../shared/p2mrPublication';
import { getPrivacyPoolActivity } from '../../../shared/privacyPoolActivity';
import {
  capturePsbtEnvelope,
  type PsbtEnvelope,
} from '../../../shared/psbtEnvelope';
import { readPublicJson } from '../../../shared/publicMarketRead';
import {
  DEFAULT_GENERATED_PHRASE_WORD_COUNT,
  isRecoveryPhraseWordCount,
} from '../../../shared/recoveryPhrase';
import { createRpcReadCapabilitiesOwner } from '../../../shared/rpcReadCapabilities';
import {
  filterSmartAccountNativeRecipientOperations,
  isSmartAccountNativeRecipient,
} from '../../../shared/smartAccountExecutions';
import { utxoFeeRateUnits } from '../../../shared/transactionFeeChoice';
import {
  boundUtxoActivityParticipants,
  type UtxoActivityParticipants,
} from '../../../shared/utxoActivityParticipants';
import { utxoRegistrationDisplayName } from '../../../shared/utxoChainCatalogue';
import { unionUtxoExclusions } from '../../../shared/utxoExclusions';
import { createUtxoRegistrationPin } from '../../../shared/utxoRegistration';
import { assertUtxoSoftwareSpend } from '../../../shared/utxoSoftwareCustody';
import {
  walletTokenReviewError,
  type WalletTokenReviewPayload,
  type WalletTokenReviewRequest,
} from '../../../shared/walletTokenReview';
import { createDappApprovalLifetime } from '../../../utils/dappApprovalLifetime.ts';
import {
  clearNavigationState,
  clearTransactionNavigationState,
  getWalletNavigationScope,
  IWalletNavigationScope,
} from '../../../utils/navigationState';
import { assertRetainedSmartAccountExecution } from '../../../utils/smartAccount/executionSimulation';
import { readSmartAccountNonce } from '../../../utils/smartAccount/financialReads';
import { signSmartAccountOwnerIntent } from '../../../utils/smartAccount/ownerSigning.ts';
import { getSmartAccountUserOpHash } from '../../../utils/smartAccount/userOperationHash';
import { bindVerifiedSyscoinBurn } from '../../../utils/syscoinPsbtReview';
import { assertAccountCreationAvailable } from '../../../wallet/accountRecords';
import {
  createBrowserLocalPasskeyStorage,
  LOCAL_PASSKEY_STORAGE_KEY,
} from '../../../wallet/browserLocalPasskeyStorage';
import { readRetainedEoaCall } from '../../../wallet/dappCallsBundles.ts';
import { projectEvmActivityRow } from '../../../wallet/evmActivityRow';
import {
  createEvmSignedRecordLifecycle,
  EVM_SIGNED_RECORD_LIMITS,
  EVM_SIGNED_RECORD_NONCE_CONFLICT,
  EVM_SIGNED_RECORD_PREFIX,
} from '../../../wallet/evmSignedRecords';
import {
  retainedEvmAssetPreflightConflict,
  type EvmSignedRecords,
  retainedEvmTransaction,
  type EvmSignedRetirementReadForChain,
} from '../../../wallet/evmSignedRecords';
import {
  observeRetainedEvmTransaction,
  projectSavedEvmTransaction,
} from '../../../wallet/evmSignedReplay';
import {
  assertImportedRecoveryAccount,
  importAccountWithRecovery,
  type ImportedRecoveryEntry,
} from '../../../wallet/importedAccountRecovery';
import {
  createOwnedLocalPasskeyController,
  type LocalPasskeyAuthority,
  type LocalPasskeyEnrollment,
} from '../../../wallet/localPasskeyController';
import {
  localPasskeyError,
  PasswordCooldownError,
  type LocalPasskeyController,
} from '../../../wallet/localPasskeyTypes';
import {
  bindP2MRPaymentSigner,
  bindRegtestShrincsPayment,
} from '../../../wallet/p2mrPaymentSigner';
import { createPrivateVaultSession } from '../../../wallet/privateVaultInspection';
import {
  signVerifiedPsbt,
  isP2MRScript,
  verifyPsbtEnvelope,
  type PsbtSigningPorts,
  type VerifiedSigningPsbt,
} from '../../../wallet/psbtApprovals';
import { createSlhDsaProfileStateCrypto } from '../../../wallet/slhDsaStateCrypto';
import {
  decodeSmartAccountOperations,
  observeSmartAccountOperations,
} from '../../../wallet/smartAccountActivity';
import { captureSignedSmartAccountOperation } from '../../../wallet/smartAccountAuthorization';
import {
  assertSmartAccountCancellation,
  assertSmartAccountCancellationOperation,
  decodeSmartAccountCancellation,
  smartAccountCancellationMetadata,
  type SmartAccountCancellationDispatch,
} from '../../../wallet/smartAccountCancellation';
import { projectSmartAccountSavedTransaction } from '../../../wallet/smartAccountSignedReplay';
import { signTrezorReplacementPsbt } from '../../../wallet/trezorReplacementSigner';
import {
  createOwnedUtxoBlockbookRead,
  type UtxoBlockbookReadScope,
} from '../../../wallet/utxoBlockbookReads';
import {
  availableUtxoReplacementKinds,
  prepareUtxoReplacement as buildUtxoReplacement,
  readUtxoReplacementFee,
  utxoReplacementReads,
  type UtxoReplacementKind,
} from '../../../wallet/utxoReplacement';
import {
  createUtxoTransactionBinding,
  extractUtxoSignedTransaction,
  utxoSubmissionUrl,
  type UtxoSignedScope,
} from '../../../wallet/utxoSignedBinding';
import {
  UTXO_SIGNED_RECORD_PREFIX,
  type UtxoRetainedSubmission,
  type UtxoSignedRecords,
} from '../../../wallet/utxoSignedRecords';
import {
  observeRetainedUtxo,
  reconcileRetainedUtxo,
  createUtxoSubmissionDisposition,
  submitReviewedUtxo,
} from '../../../wallet/utxoSubmission';
import { checkForUpdates } from '../handlers/handlePaliUpdates';
import { getLedgerHost } from '../ledgerHost';
import {
  AccountRecoveryRequiredError,
  assertCompleteHDAccountData,
  assertEmptyHDAccountMetadata,
} from '../utils/assertCompleteHDAccountData';
import { readWalletPresence } from '../utils/readWalletPresence';
import PaliLogo from 'assets/all_assets/favicon-32.png';
import {
  assertWalletPersistenceAllowed,
  walletPersistenceGate,
} from 'state/paliStorage';
import { setPrices } from 'state/price';
import { rehydrateStore } from 'state/rehydrate';
import store from 'state/store';
import {
  loadAndActivateSlip44Vault,
  persistAccountLabel,
  persistAccountCreation,
  persistAccountRemoval,
  persistAssetMutation,
  persistEvmActivityClear,
  persistUtxoActivityClear,
  persistAdvancedSetting,
  persistCommittedWalletState,
  persistFiatCurrency,
  persistHasEthProperty,
  persistNetworkRegistry,
  persistNetworkRemoval,
  restoreSourceVaultAfterUncommittedSwitch,
  saveMainState,
} from 'state/store';
import {
  createAccount,
  initializeCleanVaultForSlip44,
  forgetWallet,
  setAccountBalanceForNetwork,
  setAccountPropertyByIdAndType,
  setActiveAccount,
  setFaucetModalState,
  setNetworkChange,
  setSingleTransactionToState,
  setAccountAssets,
  setAccountTransactions,
} from 'state/vault';
import { IVaultState, TransactionsType } from 'state/vault/types';
import vaultCache, {
  getSlip44ForNetwork,
  DEFAULT_EVM_SLIP44,
  DEFAULT_UTXO_SLIP44,
} from 'state/vaultCache';
import {
  setActiveSlip44,
  setAdvancedSettings,
  setHasEncryptedVault,
  setLastLogin,
  resetNetworkStatus,
  setIsSwitchingAccount,
  startSwitchNetwork,
  switchNetworkError,
  switchNetworkSuccess,
  setError as setStoreError,
  setIsLoadingBalances,
  setNetworks,
  setIsPollingUpdate,
  updateNetworkQualityLatency,
  clearNetworkQualityIfStale,
  resetNetworkQualityForNewNetwork,
  setPostNetworkSwitchLoading,
  setEnsName,
  setTransactionHistoryStatus,
  setUtxoActivityReplacements,
} from 'state/vaultGlobal';
import {
  INetworkType,
  ISmartAccountMetadata,
  IKeyringAccountState,
  KeyringAccountType,
  initialActiveHdAccountState,
} from 'types/network';
import { IBlacklistCheckResult } from 'types/security';
import {
  ITokenEthProps,
  IWatchAssetTokenProps,
  ISysAssetMetadata,
  ITokenDetails,
  INftTokenIdsResult,
  WatchAssetType,
} from 'types/tokens';
import {
  EvmRpcDraft,
  IDecodedTx,
  RpcConnectionResult,
  UtxoRpcDraft,
} from 'types/transactions';
import {
  getFirstCompatibleAccountForNetwork,
  isAccountCompatibleWithNetwork,
} from 'utils/accountCompatibility';
import {
  AsyncMutex,
  networkSwitchMutex,
  accountSwitchMutex,
  walletPersistenceMutex,
} from 'utils/asyncMutex';
import {
  SYSCOIN_UTXO_MAINNET_NETWORK,
  PALI_NETWORKS_STATE,
} from 'utils/constants';
import {
  Contract,
  formatUnits,
  getAddress,
  isAddress,
} from 'utils/ethersV6Compat';
import { decodeTransactionData } from 'utils/ethUtil';
import { getBlacklistTargetsForEvmCallWithContractType } from 'utils/evmCallBlacklist';
import { getEoaNonceFromHistoryTransaction } from 'utils/evmNonce';
import {
  buildEvmMinedNonceIndex,
  getEvmSettlementStatus,
} from 'utils/evmReplacement';
import {
  EVM_TRANSACTION_CONTEXT_CHANGED,
  IEvmTransactionContext,
} from 'utils/evmTransactionContext';
import { logError } from 'utils/logger';
import {
  getFreshNativeBalance,
  isSameBalanceNetwork,
} from 'utils/nativeBalanceCache';
import { getNetworkChain } from 'utils/network';
import {
  NETWORK_REGISTRATION_CHANGED,
  NETWORK_REGISTRATION_SWITCHING,
  NETWORK_SWITCH_REVIEW_CHANGED,
  networkRegistrationFingerprint,
  resolvePinnedUtxoBackendChain,
  withPinnedUtxoBackendChain,
} from 'utils/networkRegistration';
import { normalizeNftTokenId } from 'utils/nftTokenId';
import { PRIVACY_DEPOSIT_GAS_LIMIT } from 'utils/privacy/depositFees';
import type { IClassicNoteIdentity } from 'utils/privacy/note';
import type { INoteBackupController } from 'utils/privacy/noteBackupTypes';
import type {
  IPrivacyNoteReader,
  IPrivateVaultController,
  PrivateVaultArchiveSelection,
} from 'utils/privacy/privateVaultTypes';
import type { IPrivacyRelayerClient } from 'utils/privacy/relayers';
import {
  assertPrivacyServiceStable,
  getPrivacyServiceOrigin,
  privacyServiceRevision,
} from 'utils/privacy/service';
import type {
  IPrivacyDepositSession,
  IPrivacyTransactionsController,
  IPrivacyTransactionsHost,
} from 'utils/privacy/transactionTypes';
import type { IPrivacySnapshotReader } from 'utils/privacy/trustedSnapshot';
import {
  privacyFeeQuantity,
  privacyWithdrawalFees,
} from 'utils/privacy/withdrawalFees';
import type { IPrivacyWithdrawalJournal } from 'utils/privacy/withdrawalTransactionTypes';
import type {
  IPrivacyWithdrawalSession,
  IPrivacyWithdrawalAttempt,
} from 'utils/privacy/withdrawalTransactionTypes';
import type {
  IPrivacyWithdrawalsController,
  IPrivacyWithdrawalsHost,
} from 'utils/privacy/withdrawTypes';
import { blacklistService } from 'utils/security/blacklistService';
import {
  getSentryCollateralReservations,
  withSentryCollateralBroadcast,
  withSentryCollateralSignatureRelease,
} from 'utils/sentry/collateral';
import { isSentryTransactionVersion } from 'utils/sentry/feeAuthorization';
import { getSentryNetwork, SENTRY_NETWORKS } from 'utils/sentry/network';
import { runSentryCrypto } from 'utils/sentry/workerClient';
import {
  getSLHDSASessionGeneration,
  assertSLHDSASessionGeneration,
  cancelSLHDSAWorkerInOffscreen,
  clearRuntimeSLHDSAStates,
  clearSLHDSAPublicPrecomputeCache,
  clearSLHDSAXmssTreeCache,
  clearSLHDSASmartAccountSetupStatus,
  configureSLHDSASessionStateCrypto,
  getSLHDSAPreparedSmartAccountSigner,
  getSLHDSAStateStorageKey,
  getSLHDSASmartAccountSetupStatus,
  loadEncryptedSLHDSAState,
  putRuntimeSLHDSAState,
  provisionSLHDSASmartAccountValidator,
  signSLHDSAActionHashLocal,
  startSLHDSASmartAccountValidatorSetup,
  type SLHDSASmartAccountSetupStatus,
  type SLHDSAPreparedSmartAccountSigner,
  type SLHDSASignActionHashParams,
} from 'utils/slhDsa';
import type { SLHDSADispatchApproval } from 'utils/slhDsa/types';
import type {
  PaliRecoveryTarget,
  PaliSmartAccountAuthenticatorSetup,
  SmartAccountPackedUserOperation,
  SmartAccountGuardianRecoveryOperation,
} from 'utils/smartAccount';
import { requireSmartAccountAddressIdentity } from 'utils/smartAccount/addressIdentity';
import {
  getPaliEntryPointAddress,
  paliEntryPointInterface,
} from 'utils/smartAccount/contracts';
import type { SmartAccountSubmitParams } from 'utils/smartAccount/submitOperation';
import { chromeStorage } from 'utils/storageAPI';
import {
  assertUtxoBuilderFee,
  assertUtxoFeeReview,
  type UtxoFeeReview,
} from 'utils/syscoinPsbtValues';
import { getKnownTokenLogo } from 'utils/tokens';
import {
  isTransactionInBlock,
  getTransactionBlockInfo,
} from 'utils/transactionUtils';
import {
  assertNoRecentAcknowledgedInputOverlap,
  createUtxoAcknowledgedInputs,
  utxoNetworkCatchingUpError,
  utxoInputOutpoints,
  type UtxoAcknowledgedInputs,
} from 'utils/utxoAcknowledgedInputs';
import {
  IUtxoSigningContext,
  isUtxoWalletFeeReview,
  type UtxoDappSigningAuthority,
  type UtxoWalletFeeReview,
  UTXO_SIGNING_CONTEXT_CHANGED,
} from 'utils/utxoSigningContext';
import {
  assertPublicWatchOnlyIdentifier,
  isPublicWatchOnlyIdentifier,
} from 'utils/watchOnlyIdentifier';
import {
  WATCH_ONLY_VALIDATION_TIMEOUT,
  WATCH_ONLY_VALIDATION_TIMEOUT_MS,
} from 'utils/watchOnlyImport';

import EthAccountController, { IEthAccountController } from './account/evm';
import SysAccountController, { ISysAccountController } from './account/syscoin';
import AssetsManager from './assets';
import EvmAssetsController from './assets/evm';
import { IAssetsManager } from './assets/types';
import { canCommitAssetUpdate, ensureTrailingSlash } from './assets/utils';
import BalancesManager from './balances';
import {
  ReceiptBalanceRefresh,
  readTrackedTokenBalance,
  receiptBalanceTargets,
  tokenBalanceKey,
} from './balances/ReceiptBalanceRefresh';
import { IBalancesManager } from './balances/types';
import {
  createBrowserKeyringHost,
  readBrowserDeviceUnlockVaultPair,
} from './browserKeyringHost';
import ChainListService from './chainlist';
import {
  inspectWorkerAssetState,
  signedWorkerAsset,
  type WorkerAsset,
} from './evmAssetState';
import {
  assertNoObservedLegacyPending,
  planExtensionEvmNonce,
  planExtensionEvmNonceForQuote,
  reviewedExtensionNonce,
  type ExtensionReviewedNonce,
} from './evmAutoNonce';
import { assertEvmReplacementExecution } from './evmReplacementExecution';
import {
  assertEvmCancellationFunds,
  readLiveEvmChainId,
} from './evmReplacementReads';
import {
  assertEvmSignedRecordSdk,
  createChromeEvmSignedRecords,
  createChromeUtxoSignedRecords,
} from './evmSignedRecords';
import { ExtensionActivityNotifications } from './extensionActivityNotifications';
import {
  captureReviewedNativeEvmTransfer,
  freshSdkGasEstimate,
  getSdkGasOverrides,
  recheckReviewedNativeEvmTransfer,
  readNativeEvmReviewBlock,
} from './freshNativeGasEstimate';
import { clearProviderCache } from './message-handler/requests';
import {
  recordSendCallsBundle,
  bindEoaCallsSignedLifecycle,
  settleEoaCallsSignedSubmission,
  captureEoaCallsSignedMetadata,
  recoverStoppedEoaCalls,
  recordStoppedEoaAttempt,
} from './message-handler/sendCallsBundles';
import { PaliEvents, PaliSyscoinEvents } from './message-handler/types';
import {
  bindGenericEvmFeeDispatch,
  bindPrivateNoteFeeAttempt,
  captureGenericEvmFeeSdkEntryState,
  markGenericEvmFeeSdkEntered,
  captureGenericEvmFeeDispatch,
  consumeGenericEvmFeeReview,
  issueGenericEvmFeeReview,
  readSettingsEvmFeeNonce,
  consumeNativeEvmFeeReview,
  discardNativeEvmFeeReview,
  issueNativeEvmFeeReview,
} from './nativeEvmFeeReviews';
import type {
  IPrivateVaultDepositController,
  IPrivateVaultWithdrawalController,
  IPrivateVaultRestoreController,
  IPrivateVaultSession,
} from './privateVault';
import {
  CancellablePromises,
  PromiseTargets,
} from './promises/cancellablesPromises';
import { ensureEvmDisplayIdentity } from './providers/evmDisplayIdentity';
import { patchFetchWithPaliHeaders } from './providers/patchFetchWithPaliHeaders';
import { withUtxoRpcVerification } from './providers/utxoRpcVerification';
import { withWalletBackend } from './providers/walletHttpIdentity';
import type { SentryWalletScope } from './sentry';
import type { SentryController } from './sentry';
import SmartAccountController from './smartAccount';
import { StorageManager } from './storageManager';
import TransactionsManager from './transactions';
import EvmTransactionsController from './transactions/evm';
import { getBlockbookHistoryHasMore } from './transactions/syscoin';
import {
  IEvmTransactionResponse,
  ISysTransaction,
  ITransactionsManager,
  type UtxoActivityDetailsReply,
} from './transactions/types';
import { didExpireAllExplorerPending } from './transactions/utils';
import { getHistoryTransaction } from './transactions/utils';
import { createUtxoActivityParticipantProjection } from './transactions/utxoActivityParticipants';
import { clearFetchBackendAccountCache } from './utils/fetchBackendAccountWrapper';
import {
  HARDWARE_UTXO_REPLACEMENT_TIMEOUT_MS,
  type ExtensionUtxoReplacementActions,
  type ExtensionUtxoReplacementAuthority,
  type ExtensionUtxoReplacementReview,
  type PreparedUtxoReplacement,
} from './utxoReplacementReview';
import type {
  ActivityNotificationFact,
  ActivityNotificationScope,
} from '../../../shared/activityNotifications';
import type { EvmAutoNonceSnapshot } from '../../../shared/evmAutoNonce';
import type { SmartAccountControllerAuthority } from '../../../shared/smartAccountControllerAuthority';
import type { WalletAuthentication } from '../../../shared/walletAuthentication';
import type {
  GuardianRecoveryClaim,
  GuardianRecoveryReplacement,
} from '../../../utils/smartAccount/guardianRecoveryClaim';
import type { GuardianRecoveryIntent } from '../../../utils/smartAccount/guardianRecoveryIntent';
import type { GuardianRecoveryTransactionRecords } from '../../../utils/smartAccount/guardianRecoveryLifecycle';
import type { SmartAccountOwnerSigningIntent } from '../../../utils/smartAccount/ownerSigningIntent.ts';
import type { SmartAccountSignedActivity } from '../../../wallet/evmActivityRow';
import type { EoaCallsStopped } from '../../../wallet/evmCallsSequence.ts';
import type { SentryRequestLifetime } from '../../../wallet/sentryApprovalTypes';
import type {
  EvmReplacementFeeApproval,
  EvmSubmissionContext,
  EvmSignedSubmission,
  KeyringHost,
} from '@sidhujag/sysweb3-keyring';
import type {
  DeviceUnlockControls,
  DeviceUnlockPort,
} from '@sidhujag/sysweb3-keyring/cjs/keyring-core';
import type {
  SentryAuthorityRole,
  SentryAuthorityScheme,
  SentryRequiredAuthorization,
} from '@sidhujag/sysweb3-sentry';

export type AccountRemovalContext = {
  activeAccount: { address: string; id: number; type: KeyringAccountType };
  address: string;
  network: Pick<INetwork, 'chainId' | 'kind' | 'url'>;
  slip44: number | null;
};

export type AccountLabelEditContext = {
  account: { address: string; xpub?: string };
  walletScope: IWalletNavigationScope;
};

// Default slip44 values for fallback cases

const NETWORK_CHANGE_CANCELLED_ERROR = 'Network change cancelled';
const WALLET_SESSION_CHANGED_ERROR =
  'Wallet session changed. Unlock the wallet and try again.';
const NETWORK_REMOVAL_IN_PROGRESS_ERROR =
  'Network removal is in progress. Retry after it completes.';
const NETWORK_SWITCH_REMOVAL_ERROR =
  'Network removal is in progress. Retry the network change after it completes.';
const NETWORK_SWITCH_RESET_ERROR =
  'Wallet reset is in progress. Retry the network change after it completes.';
const SIGNER_SESSION_UNAVAILABLE = 'not available in this unlocked session';
const INVALID_PASSWORD_ERROR = 'Invalid password';
const PROVIDER_UNAVAILABLE_ERROR = 'Web3 provider not available';
const NETWORK_ALREADY_EXISTS_ERROR =
  'network already exists, remove or edit it';
const TOKEN_BALANCE_CONTEXT_CHANGED_ERROR =
  'Token balance refresh context changed';
const NETWORK_SWITCH_AFTER_UPDATES = 'network-switch-after-updates';

const isSettingsEvmFeeOperation = (metadata?: Record<string, unknown>) =>
  metadata?.smartAccountGuardianRecovery === true ||
  metadata?.smartAccountGuardianRecoveryFinalize === true ||
  metadata?.smartAccountInfrastructureDeployment === true;

// These wallet-built commands deliberately omit fees. Bind their complete
// intent separately from the RPC-filled envelope held by the review registry.
const settingsEvmFeeIntent = (
  request: ReturnType<typeof normalizeDappTransaction>,
  metadata: Record<string, unknown>
) => {
  if (
    !isSettingsEvmFeeOperation(metadata) ||
    Object.keys(request).some(
      (key) =>
        !['chainId', 'from', 'nonce', 'data', 'to', 'value'].includes(key)
    )
  )
    throw new Error('Invalid settings transaction fee intent');
  return JSON.stringify([
    Object.keys(metadata)
      .sort()
      .map((key) => [key, metadata[key]]),
    request.from?.toLowerCase(),
    request.to?.toLowerCase(),
    request.data.toLowerCase(),
    BigInt(request.value ?? 0).toString(),
    request.chainId === undefined ? null : BigInt(request.chainId).toString(),
    request.nonce === undefined ? null : BigInt(request.nonce).toString(),
  ]);
};

const fiatNetworkKey = (network: INetwork) =>
  JSON.stringify([
    network.kind,
    network.chainId,
    network.url,
    network.apiUrl,
    network.slip44,
    network.coingeckoId,
  ]);

function readKeyringVaultState() {
  const { vault, vaultGlobal } = store.getState();
  const activeNetwork = withPinnedUtxoBackendChain(
    vault.activeNetwork,
    vaultGlobal.networks?.syscoin?.[vault.activeNetwork.chainId]
  );
  return activeNetwork === vault.activeNetwork
    ? vault
    : { ...vault, activeNetwork };
}

const supportsRetainedSpeedUpIntent = (
  transactions: KeyringManager['ethereumTransaction'] | undefined
) =>
  !!transactions &&
  'supportsRetainedSpeedUpIntent' in transactions &&
  transactions.supportsRetainedSpeedUpIntent === true;

const utxoRecordsByWallet = new WeakMap<MainController, UtxoSignedRecords>();

class PrivateSubmissionError extends Error {
  readonly failure: Readonly<{
    signedTransactionHash?: string;
    transactionNotBroadcast: boolean;
  }>;
  constructor(
    failure: {
      signedTransactionHash?: string;
      transactionNotBroadcast: boolean;
    },
    cause?: unknown
  ) {
    super(cause instanceof Error ? cause.message : 'privacy_submission_failed');
    this.failure = Object.freeze({ ...failure });
  }
}

type NativeBalanceUpdate =
  | { status: 'updated' | 'skipped' }
  | { error?: unknown; status: 'superseded' };

class MainController {
  // Map of keyrings indexed by slip44
  private keyrings: Map<number, KeyringManager> = new Map();
  private keyringHost?: KeyringHost;
  private localPasskeyControls?: WeakMap<KeyringManager, DeviceUnlockControls>;
  private localPasskeySdkPort?: DeviceUnlockPort;
  private localPasskeyControllers?: Set<LocalPasskeyController>;
  private retiredPasskeyKeyrings?: WeakSet<KeyringManager>;

  public account: {
    eth: IEthAccountController;
    sys: ISysAccountController;
  };
  public assets: IAssetsManager;
  public transactions: ITransactionsManager;
  private assetsManager: IAssetsManager;
  private transactionsManager: ITransactionsManager;
  private balancesManager: IBalancesManager;
  private balanceLoadingRequestId = 0;
  private assetUpdateRequestId = 0;
  private transactionUpdateRequestId = 0;
  private transactionUpdateCommitId = 0;
  private postSwitchHistorySave?: () => boolean;
  private historyRetry?: {
    generation: string;
    promise: Promise<void>;
    scope: IWalletNavigationScope;
  };
  private lastVisibleRpcRead?: { key: string; startedAt: number };
  private latestUpdate?: object;
  private isNetworkSwitchMainStateDirty = false;
  private smartAccount: SmartAccountController;
  private cancellablePromises: CancellablePromises;
  private currentPromise: {
    cancel: () => void;
    promise: Promise<{ chainId: string; networkVersion: number }>;
  } | null = null;
  private justUnlocked = false;
  private isStartingUp = false;
  // Add a property to track account switching state
  private isAccountSwitching = false;
  // Add a property to track network switching state
  private isNetworkSwitching = false;
  private isRemovingNetwork = false;
  private networkRegistrationOperations?: Map<
    string,
    { kind: 'edit' | 'switch'; pending: number }
  >;
  private walletSessionGeneration = 0;
  private extensionActivityNotifications?: ExtensionActivityNotifications;
  private guardianNotificationScan?: Promise<void>;
  private smartOwnerInvalidators?: Set<() => void>;
  private utxoWalletReviewKey?: Promise<CryptoKey>;
  private activeUtxoReads?: Set<AbortController>;
  private activeUtxoSpends?: Set<{ signal?: AbortSignal; url: string }>;
  private activeSelectedBalanceReads?: Set<AbortController>;
  private activeFiatReads?: Set<AbortController>;
  private utxoFeeCache?: { fee: number; observedAt: number; url: string };
  private fiatQuoteGeneration = 0;
  private fiatPreferenceGeneration = 0;
  // Session changes cancel in-flight work; only reset invalidates valid queued
  // source-vault saves across ordinary network changes and locks.
  private walletStateGeneration = 0;
  private networkRequestGeneration = 0;
  private isCreatingWallet = false;
  private recoveryJournalPending = false;
  private isResettingWallet = false;
  private authenticationMutex = new AsyncMutex();
  private privateVaultController?: Promise<
    IPrivateVaultController &
      IPrivateVaultDepositController &
      IPrivateVaultWithdrawalController &
      IPrivateVaultRestoreController
  >;
  private noteBackupController?: Promise<Readonly<INoteBackupController>>;
  private noteBackupInvalidators?: Set<() => void>;
  private privacyTransactionsController?: Promise<IPrivacyTransactionsController>;
  private privacyWithdrawalsController?: Promise<IPrivacyWithdrawalsController>;
  private unsignedWithdrawalRuntime?: string;
  private knownUnbroadcast = new Map<
    string,
    {
      attemptHash: string;
      context: IPrivacyWithdrawalAttempt['context'];
      intentId: string;
      noteId: string;
      profileId: string;
      walletStateGeneration: number;
    }
  >();
  private privacyDepositSessions = new WeakMap<
    () => void,
    {
      acknowledgementSession: IPrivateVaultSession;
      provider: CustomJsonRpcProvider;
      session: IPrivateVaultSession;
    }
  >();
  private privacyDepositContexts = new WeakMap<
    IEvmTransactionContext,
    {
      acknowledgementSession: IPrivateVaultSession;
      assertCurrent: () => void;
      provider: CustomJsonRpcProvider;
      session: IPrivateVaultSession;
    }
  >();
  private privateVaultNoteReader?: IPrivacyNoteReader;
  private privacySnapshotReader?: IPrivacySnapshotReader;
  private sentryController: Promise<SentryController> | undefined;
  private ethPropertyMutex = new AsyncMutex();
  private accountLabelMutex = new AsyncMutex();
  private advancedSettingsMutex = new AsyncMutex();
  private ensResolutionRequests = new Map<string, object>();

  // Auto-lock timer management
  private autoLockAlarmName = 'pali_auto_lock_timer';

  // Centralized wallet state saving
  private saveTimeout: NodeJS.Timeout | null = null;
  private saveTimeoutIsScoped = false;

  // Track active rapid polls to avoid duplicates
  private activeRapidPolls = new Map<string, NodeJS.Timeout>();
  private pendingEvmReceiptChecks = new Map<string, number>();
  private receiptBalanceRefresh = new ReceiptBalanceRefresh();
  private nativeBalanceRevision = 0;
  private targetedBalanceVersions = new Map<string, object>();
  private targetedBalanceEvictions = 0;

  // SYSCOIN: The same address may occupy multiple wallet records. Reads commit
  // to one record, so both queued jobs and freshness versions need its identity.
  private accountBalanceKeyPrefix(
    network: INetwork,
    account: { id: number; type: KeyringAccountType },
    address: string
  ): string {
    return `${network.chainId}:${network.url}:${account.type}:${
      account.id
    }:${address.toLowerCase()}:`;
  }

  private captureBalanceReadVersion(key: string): () => boolean {
    const version = this.targetedBalanceVersions.get(key);
    const evictions = this.targetedBalanceEvictions;
    return () =>
      this.targetedBalanceVersions.get(key) === version &&
      // SYSCOIN: An absent marker must not pass after create-then-evict ABA.
      (version !== undefined || this.targetedBalanceEvictions === evictions);
  }

  private beginTargetedBalanceRead(key: string): () => boolean {
    const version = {};
    this.targetedBalanceVersions.delete(key);
    this.targetedBalanceVersions.set(key, version);
    if (this.targetedBalanceVersions.size > 512) {
      this.targetedBalanceEvictions += 1;
      this.targetedBalanceVersions.delete(
        this.targetedBalanceVersions.keys().next().value!
      );
    }
    return () => this.targetedBalanceVersions.get(key) === version;
  }

  // Persistent providers for reading blockchain data (survives lock/unlock)
  private persistentProviders = new Map<string, CustomJsonRpcProvider>();
  private readonly rpcReadCapabilities = createRpcReadCapabilitiesOwner();
  private persistentProviderAbortControllers = new Map<
    string,
    AbortController
  >();

  // Get or create a persistent provider for a given chain/RPC URL
  private getOrCreatePersistentProvider(
    chainId: number,
    url: string
  ): CustomJsonRpcProvider {
    const providerKey = `${chainId}|${url}`;
    const existing = this.persistentProviders.get(providerKey);
    if (existing) return existing;

    const abortController = new AbortController();
    const provider = new CustomJsonRpcProvider(
      abortController.signal,
      url,
      chainId,
      { capabilities: this.rpcReadCapabilities.get(String(chainId), url) }
    );
    this.persistentProviders.set(providerKey, provider);
    this.persistentProviderAbortControllers.set(providerKey, abortController);
    return provider;
  }

  // Read-only provider for an arbitrary configured EVM chain. Used by
  // EIP-5792 status resolution, which must query the bundle's original
  // chain even after the user switches the active network. Null when the
  // chain is not configured in the wallet.
  public getEvmProviderForChain(chainId: number): CustomJsonRpcProvider | null {
    const { networks } = store.getState().vaultGlobal;
    const network = networks?.ethereum?.[chainId];
    if (!network?.url) return null;
    return this.getOrCreatePersistentProvider(chainId, network.url);
  }

  // Resolve the configured Ethereum mainnet provider (cached)
  private getEnsMainnetProvider(): CustomJsonRpcProvider | null {
    const { networks } = store.getState().vaultGlobal;
    const mainnet = selectEnsResolutionNetwork(
      Object.values(networks?.ethereum ?? {}),
      (network) => network.chainId
    );
    if (!mainnet?.url) return null;
    return this.getOrCreatePersistentProvider(
      ENS_RESOLUTION_CHAIN_ID,
      mainnet.url
    );
  }

  // Centralized reset routine used by both forgetWallet and createWallet(import)
  private async resetWalletState(options?: { resetNetworks?: boolean }) {
    this.isResettingWallet = true;
    try {
      await this.resetWalletStateExclusive(options);
    } finally {
      this.isResettingWallet = false;
    }
  }

  private async retireWalletRuntime() {
    this.fiatQuoteGeneration += 1;
    this.advanceWalletSession();
    this.walletStateGeneration += 1;
    this.knownUnbroadcast?.clear();
    this.networkRequestGeneration += 1;
    const privacyTransactions = this.privacyTransactionsController;
    this.privacyTransactionsController = undefined;
    void privacyTransactions
      ?.then((controller) => controller.close())
      .catch(() => undefined);
    const withdrawals = this.privacyWithdrawalsController;
    this.privacyWithdrawalsController = undefined;
    void withdrawals
      ?.then((controller) => controller.close())
      .catch(() => undefined);
    // Clear all timers first to prevent any background operations
    this.clearAllTimers();
    // Receipt jobs have their own queue and in-flight freshness markers. Stop
    // them before reset I/O so restoring the same account cannot revive reads.
    this.stopAllRapidPolling();

    // Clean up notification manager to prevent memory leaks
    notificationManager.cleanup();

    // Properly dispose of all keyrings to prevent memory leaks
    this.disposeAllKeyrings();

    // Clear all keyring instances from memory
    this.keyrings.clear();

    // Clean up persistent providers
    this.cleanupPersistentProviders();

    // Cancel any pending async operations
    if (this.cancellablePromises.transactionPromise) {
      this.cancellablePromises.transactionPromise.cancel();
    }
    if (this.cancellablePromises.assetsPromise) {
      this.cancellablePromises.assetsPromise.cancel();
    }
    // Prevent an unabortable RPC from an earlier visit to this same network
    // (A -> B -> A) from committing against the new vault snapshot.
    this.assetUpdateRequestId += 1;
    this.cancelActiveBalanceUpdate();
    if (this.cancellablePromises.nftsPromise) {
      this.cancellablePromises.nftsPromise.cancel();
    }
    if (this.currentPromise) {
      this.currentPromise.cancel();
      this.currentPromise = null;
    }

    // Stop auto-lock timer
    await this.stopAutoLockTimer();

    // Reset internal state flags
    this.justUnlocked = false;
    this.isStartingUp = false;
    this.isAccountSwitching = false;
    this.isNetworkSwitching = false;
    this.isNetworkSwitchMainStateDirty = false;

    // Clear vault cache
    vaultCache.clearCache();
    await cancelSLHDSAWorkerInOffscreen();
    clearRuntimeSLHDSAStates();

    // Clear all in-memory caches and session data
    if (this.transactionsManager) {
      this.transactionsManager.utils.clearCache();
    }
    clearProviderCache();
    clearFetchBackendAccountCache();
    clearRpcCaches();
  }

  private async resetWalletStateExclusive(options?: {
    resetNetworks?: boolean;
  }) {
    await this.retireWalletRuntime();
    await clearSLHDSAPublicPrecomputeCache();
    await clearSLHDSAXmssTreeCache();
    const { resetNetworks = false } = options || {};

    await walletPersistenceMutex.runExclusive(async () => {
      // Clear all vault-related storage completely
      try {
        await chromeStorage.removeItem('sysweb3-vault');
        await chromeStorage.removeItem('sysweb3-vault-keys');
      } catch (error) {
        console.error(
          '[MainController] Error clearing vault storage during reset:',
          error
        );
        throw error;
      }

      // Clear all slip44-specific vault states and persisted Redux state
      try {
        const allItems = await new Promise<{ [key: string]: any }>(
          (resolve, reject) => {
            chrome.storage.local.get(null, (items) => {
              if (chrome.runtime.lastError) {
                reject(
                  new Error(
                    `Failed to get all items: ${chrome.runtime.lastError.message}`
                  )
                );
                return;
              }
              resolve(items);
            });
          }
        );

        const keysToRemove = Object.keys(allItems).filter(
          (key) =>
            key.match(/^state-vault-\d+$/) ||
            key.startsWith('sysweb3-vault-') ||
            key.startsWith(EVM_SIGNED_RECORD_PREFIX) ||
            key.startsWith(UTXO_SIGNED_RECORD_PREFIX) ||
            key.startsWith('pali-slh-dsa-state:') ||
            key.startsWith('sentry-operator-v1:') ||
            key.startsWith('sentry-settings-v1:') ||
            key.startsWith('sentry-collateral-v1:') ||
            key.startsWith('sentry-linked-v1:') ||
            key.startsWith('pali-slh-dsa-precompute:') ||
            key.startsWith('pali-slh-dsa-smart-account-setup:') ||
            key.startsWith('pali-slh-dsa-prepared-smart-account-signer:v1:') ||
            key === LOCAL_PASSKEY_STORAGE_KEY ||
            key === 'state' ||
            key.startsWith('state-')
        );

        if (keysToRemove.length > 0) {
          const removals = await Promise.allSettled(
            keysToRemove.map((key) => chromeStorage.removeItem(key))
          );
          const failed = removals.find(
            (result) => result.status === 'rejected'
          );
          if (failed?.status === 'rejected') throw failed.reason;
        }
      } catch (error) {
        console.error(
          '[MainController] Error clearing slip44 vault states during reset:',
          error
        );
        throw error;
      }

      store.dispatch(forgetWallet());
    });

    // Clear global settings via Redux
    store.dispatch(setHasEncryptedVault(false));
    store.dispatch(
      setAdvancedSettings({
        advancedProperty: 'refresh',
        value: false,
        isFirstTime: true,
      })
    );

    // Optionally reset networks to defaults (used by import flow and forget wallet)
    if (resetNetworks) {
      store.dispatch(setNetworks(PALI_NETWORKS_STATE));
    }
  }

  /** Resolve ENS names through the same guarded ethers path as single lookups. */
  public async batchResolveEns(
    names: string[]
  ): Promise<Record<string, string | null>> {
    const result: Record<string, string | null> = {};
    const uniqueNames = Array.from(
      new Set(
        (names || []).filter(
          (n) => typeof n === 'string' && n.toLowerCase().endsWith('.eth')
        )
      )
    );
    if (uniqueNames.length === 0) return result;

    if (!this.getEnsMainnetProvider()) {
      throw new Error(
        'Ethereum mainnet RPC not configured. Cannot batch-resolve ENS.'
      );
    }

    const generation = this.walletStateGeneration;
    let index = 0;
    const runNext = async (): Promise<void> => {
      while (index < uniqueNames.length) {
        const name = uniqueNames[index++];
        result[name] = null;
        // Queued work belongs to the original wallet, just like in-flight work.
        if (generation !== this.walletStateGeneration) continue;
        try {
          const address = await this.resolveEns(name);
          if (generation === this.walletStateGeneration) result[name] = address;
        } catch {
          // One unavailable name must not discard the other results.
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(3, uniqueNames.length) }, () => runNext())
    );
    if (generation !== this.walletStateGeneration)
      uniqueNames.forEach((name) => (result[name] = null));
    return result;
  }

  // Cache for UTXO network price data (same pattern as EVM)
  private utxoPriceDataCache = new Map<
    string,
    {
      data: { available: boolean; price: number; priceChange24h?: number };
      timestamp: number;
    }
  >();

  // Rate limiting for failed unlock attempts (persisted to storage)
  private failedUnlockAttempts = 0;
  private lastFailedUnlockTime = 0;
  private readonly MAX_FAILED_ATTEMPTS = 10;
  private readonly LOCKOUT_DURATION = 5 * 60 * 1000; // 5 minutes in milliseconds
  private readonly RATE_LIMIT_STORAGE_KEY = 'pali_rate_limit_state';
  private rateLimitInitialized = false;

  private readonly UTXO_PRICE_CACHE_DURATION = 5 * 60 * 1000; // 5 minutes cache for price data

  constructor() {
    // Patch fetch to add Pali headers to all RPC requests
    patchFetchWithPaliHeaders();

    // 🔥 REMOVED: Eager ChainList initialization - now lazy-loads on first use
    // This prevents loading large rpcs.json file on every app startup

    // Get initial slip44 from Redux global state (single source of truth)
    let initialSlip44 = DEFAULT_UTXO_SLIP44;

    try {
      const globalState = store.getState().vaultGlobal;
      if (globalState.activeSlip44 !== null) {
        initialSlip44 = globalState.activeSlip44;
        console.log(
          `[MainController] Using activeSlip44 from Redux global state: ${initialSlip44}`
        );
      } else {
        // Fallback: check if we can determine from vault state
        const vaultState = store.getState().vault;
        if (vaultState?.activeNetwork?.slip44 !== undefined) {
          initialSlip44 = vaultState.activeNetwork.slip44;
        } else if (
          vaultState &&
          typeof vaultState.isBitcoinBased === 'boolean'
        ) {
          initialSlip44 = vaultState.isBitcoinBased
            ? DEFAULT_UTXO_SLIP44
            : DEFAULT_EVM_SLIP44;
        }
        // Update Redux with detected/fallback slip44
        store.dispatch(setActiveSlip44(initialSlip44));

        // Save main state immediately to persist the initial activeSlip44
        saveMainState().catch((error) => {
          console.error(
            `[MainController] Failed to save main state after initial activeSlip44 setup:`,
            error
          );
        });
      }

      console.log(
        `[MainController] Constructor using slip44: ${initialSlip44}`
      );
    } catch (error) {
      console.warn(
        '[MainController] Could not determine initial slip44, using default'
      );
      // Ensure Redux has a valid slip44
      store.dispatch(setActiveSlip44(initialSlip44));

      // Save main state immediately to persist the fallback activeSlip44
      saveMainState().catch((saveError) => {
        console.error(
          `[MainController] Failed to save main state after fallback activeSlip44 setup:`,
          saveError
        );
      });
    }

    // Initialize keyring based on detected slip44
    this.initializeKeyring(initialSlip44);

    this.assetsManager = AssetsManager();
    this.transactionsManager = TransactionsManager();
    this.balancesManager = BalancesManager();
    this.cancellablePromises = new CancellablePromises();
    this.smartAccount = new SmartAccountController({
      reconcileMinedTransaction: async (hash, chainId, assertCurrent) => {
        assertCurrent();
        const transaction = await this.getEvmTransactionFromProvider(hash);
        assertCurrent();
        if (transaction && isTransactionInBlock(transaction))
          await this.updateTrackedEvmTransactionCopies(
            hash,
            chainId,
            transaction
          );
      },
      captureReadLifetime: (assertCurrent) =>
        this.captureSmartOwnerLifetime(
          assertCurrent,
          null,
          Date.now() + 12_000
        ),
      getEthereumTransaction: () => this.ethereumTransaction,
      captureGuardianRecoveryTransactions: (chainId, assertCurrent) =>
        this.captureGuardianRecoveryTransactions(chainId, assertCurrent),
      captureSmartAccountPendingRecords: async (
        chainId,
        address,
        assertCurrent
      ) => {
        assertCurrent();
        const keyring = this.getActiveKeyring();
        const generation = this.walletSessionGeneration;
        const guard = () => {
          this.assertCurrentWalletSession(generation, keyring);
          assertCurrent();
        };
        return this.getRetainedEvmRecords().captureSmartAccountPendingRecords(
          { keyring, assertCurrent: guard },
          String(chainId),
          address
        );
      },
      getWalletSessionGeneration: () => this.walletSessionGeneration,
      retainSmartAccountAuthorization: (input, assertCurrent) => {
        assertCurrent();
        const keyring = this.getActiveKeyring(),
          generation = this.walletSessionGeneration;
        const guard = () => {
          this.assertCurrentWalletSession(generation, keyring);
          assertCurrent();
        };
        return this.getRetainedEvmRecords().retainSmartAccountAuthorization(
          { keyring, assertCurrent: guard },
          input
        );
      },
      getWalletStateGeneration: () => this.walletStateGeneration,
      getLatestUpdateForCurrentAccount: (
        isPolling,
        forceUpdate,
        isAssetPolling,
        skipCache
      ) =>
        this.getLatestUpdateForCurrentAccount(
          isPolling,
          forceUpdate,
          isAssetPolling,
          skipCache
        ),
      saveWalletState: (operation, isUserActivity, sync) =>
        this.saveWalletState(operation, isUserActivity, sync),
      signSmartAccountOperationOwner: (id, owner, guard, signal) =>
        this.signSmartAccountOperationOwnerInternal(id, owner, guard, signal),
      signSmartAccountRecoveryOwner: (id, owner, guard) =>
        this.signSmartAccountRecoveryOwnerInternal(id, owner, guard, null),
      signSLHDSARecoveryTargetActionHash: (params) =>
        this.signSLHDSARecoveryTargetActionHash(params),
      sendAndSaveEthTransaction: (
        params,
        isLegacy,
        targetAccount,
        transactionMetadata,
        saveOptions
      ) =>
        this.sendAndSaveEthTransaction(
          params,
          isLegacy,
          targetAccount,
          transactionMetadata,
          saveOptions
        ),
      reviewSettingsEvmFee: (...args) => this.reviewSettingsEvmFee(...args),
      readSettingsEvmFeeNonce: (id, contractId) =>
        readSettingsEvmFeeNonce(this, id, contractId),
      sendAndSaveTransaction: (tx, targetAccount, options) =>
        this.sendAndSaveTransaction(tx, targetAccount, options),
    });
    this.account = {
      eth: EthAccountController(),
      sys: SysAccountController(() => this.updateUtxoReceivingAddress()),
    };

    this.bindMethods();

    // Initialize blacklist service
    setTimeout(() => {
      this.initializeBlacklistService();
    }, 1000);
  }

  private async initializeBlacklistService() {
    try {
      // Initialize blacklist service asynchronously without blocking startup
      await blacklistService.initialize();
      console.log('[MainController] Blacklist service initialized');
    } catch (error) {
      console.error(
        '[MainController] Failed to initialize blacklist service:',
        error
      );
    }
  }

  // Initialize a keyring for a specific slip44
  private retainedEvmRecords?: EvmSignedRecords;
  private clearingActivity = false;

  private async captureGuardianRecoveryTransactions(
    chainId: number,
    assertCurrent: () => void
  ): Promise<GuardianRecoveryTransactionRecords> {
    assertCurrent();
    const keyring = this.getActiveKeyring();
    const generation = this.walletSessionGeneration;
    const revision = this.walletStateGeneration;
    const provider = this.ethereumTransaction.web3Provider;
    const records = this.getRetainedEvmRecords();
    const guard = () => {
      this.assertCurrentWalletSession(generation, keyring);
      assertCurrent();
      if (revision !== this.walletStateGeneration)
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    };
    const session = { keyring, assertCurrent: guard };
    // Include former selections as well as today's default payer. No RPC
    // is made while selecting retained bytes from the bounded local store.
    const addresses = [
      ...new Set(
        Object.entries(store.getState().vault.accounts)
          .filter(([type]) => type !== KeyringAccountType.SmartAccount)
          .flatMap(([, accounts]) =>
            Object.values(accounts).flatMap((account) => {
              try {
                return [getAddress(account.address) as string];
              } catch {
                return [];
              }
            })
          )
      ),
    ];
    return {
      read: async () => {
        const entries = [];
        for (const address of addresses) {
          guard();
          const saved = await records.readRecent(
            session,
            String(chainId),
            address,
            EVM_SIGNED_RECORD_LIMITS.transactions
          );
          entries.push(...saved.entries);
        }
        guard();
        return entries;
      },
      observe: (entry) =>
        observeRetainedEvmTransaction(
          records,
          session,
          String(chainId),
          entry.from,
          entry.hash,
          (request) =>
            observeEvmTransaction(
              request,
              (method, params) => provider.send(method, [...params]),
              guard
            ),
          guard
        ),
    };
  }

  private getRetainedEvmRecords(): EvmSignedRecords {
    this.retainedEvmRecords ??= createChromeEvmSignedRecords();
    return this.retainedEvmRecords;
  }

  private getRetainedUtxoRecords(): UtxoSignedRecords {
    let records = utxoRecordsByWallet.get(this);
    if (!records) {
      // An old session's admitted Chrome write may still be settling.
      records = createChromeUtxoSignedRecords(this, () => this.lock());
      utxoRecordsByWallet.set(this, records);
    }
    return records;
  }

  private async reconcileRetainedUtxoTransfers(txid?: string): Promise<void> {
    // Public history polling also runs while locked. It must never open the
    // encrypted journal or acquire a private-record session in that state.
    if (!this.isUnlocked()) return;
    const signing = this.captureUtxoSigningContext();
    const scope = getWalletNavigationScope();
    const assertCurrent = () => {
      signing.assertWalletReviewCurrent();
      if (getWalletNavigationScope() !== scope)
        throw new Error('Saved UTXO status changed');
    };
    assertCurrent();
    await this.withUtxoReadOwner(assertCurrent, async (signal) => {
      const request: Omit<Parameters<typeof observeRetainedUtxo>[0], 'txid'> = {
        ...this.retainedUtxoRead(signing, assertCurrent),
        signal,
        onReplacementObservation(winner, replacement) {
          assertCurrent();
          const previous =
            store.getState().vaultGlobal.utxoActivityReplacements;
          const winners =
            previous?.scope.account === scope.account &&
            previous.scope.network === scope.network
              ? previous.winners
              : {};
          if (isEqual(winners[winner], replacement)) return;
          const updated = { ...winners };
          if (replacement) updated[winner] = replacement;
          else delete updated[winner];
          store.dispatch(
            setUtxoActivityReplacements({ scope, winners: updated })
          );
        },
      };
      if (txid) await observeRetainedUtxo({ ...request, txid });
      else await reconcileRetainedUtxo(request);
    });
  }

  public checkRetainedUtxoTransfer(txid: string) {
    return this.observeCapturedRetainedUtxo(
      this.captureUtxoSigningContext(),
      txid
    );
  }

  private observeCapturedRetainedUtxo(
    signing: ReturnType<MainController['captureUtxoSigningContext']>,
    txid: string,
    approvalSignal?: AbortSignal
  ) {
    const assertCurrent = signing.assertWalletReviewCurrent;
    return this.withUtxoReadOwner(
      assertCurrent,
      (signal) =>
        observeRetainedUtxo({
          ...this.retainedUtxoRead(signing, assertCurrent),
          txid,
          signal,
        }),
      approvalSignal
    );
  }

  private retainedUtxoRead(
    signing: ReturnType<MainController['captureUtxoSigningContext']>,
    assertCurrent: () => void
  ): Omit<Parameters<typeof observeRetainedUtxo>[0], 'txid' | 'signal'> {
    const { vault, vaultGlobal } = store.getState();
    const network = vault.activeNetwork;
    const owner = this.utxoRecordOwner(network, signing.context.account);
    const backendChain = resolvePinnedUtxoBackendChain(
      network,
      vaultGlobal.networks?.syscoin?.[network.chainId]
    );
    if (!backendChain)
      throw new Error('Verify this UTXO network before checking a transfer');
    return {
      records: this.getRetainedUtxoRecords(),
      session: { keyring: signing.keyring, assertCurrent },
      owner,
      backendChain,
      async fetch(input, init) {
        if (typeof input !== 'string' || init?.method !== 'GET')
          throw new Error('Invalid saved UTXO status request');
        return withWalletBackend(input, () => {
          assertCurrent();
          if (init.signal?.aborted)
            throw new Error('Saved UTXO status changed');
          return globalThis.fetch(input, init);
        });
      },
    };
  }

  private utxoReplacementReview?: {
    abort: AbortController;
    binding: PreparedUtxoReplacement;
    expires: number;
    id: string;
    predecessor: UtxoRetainedSubmission;
    scope: string;
    signedScope: UtxoSignedScope;
    started: boolean;
    timer: ReturnType<typeof setTimeout>;
  };

  private captureReplacementSigning(authority?: UtxoDappSigningAuthority) {
    const signing = this.captureUtxoSigningContext(undefined, authority);
    const { account } = signing.context;
    const selected =
      store.getState().vault.accounts[account.type]?.[account.id];
    const { type } = account;
    const hardware =
      type === KeyringAccountType.Ledger || type === KeyringAccountType.Trezor;
    if (
      (!hardware &&
        type !== KeyringAccountType.HDAccount &&
        type !== KeyringAccountType.Imported) ||
      !selected ||
      (selected.isLedgerWallet === true &&
        type !== KeyringAccountType.Ledger) ||
      (selected.isTrezorWallet === true && type !== KeyringAccountType.Trezor)
    )
      throw new Error('UTXO replacement requires a supported signing account');
    signing.assertSoftwareSpend([]);
    return {
      ...signing,
      hardware,
      context: {
        ...signing.context,
        account: { ...account, type },
      },
    };
  }

  private async readUtxoReplacementCandidate(
    signing: ReturnType<MainController['captureReplacementSigning']>,
    txid: string,
    options: { passive?: true; signal?: AbortSignal } = {}
  ) {
    if (!/^[0-9a-f]{64}$/.test(txid)) return undefined;
    const network = store.getState().vault.activeNetwork;
    const owner = this.utxoRecordOwner(network, signing.context.account);
    const session = {
      keyring: signing.keyring,
      assertCurrent: signing.assertWalletReviewCurrent,
    };
    const records = this.getRetainedUtxoRecords();
    const url = utxoSubmissionUrl(network.url);
    if (!options.passive) {
      const original = await records.readExact(session, owner, txid);
      if (
        !original ||
        original.url !== url ||
        !availableUtxoReplacementKinds(original).length ||
        (await this.observeCapturedRetainedUtxo(
          signing,
          txid,
          options.signal
        )) !== 'seen'
      )
        return undefined;
    }
    session.assertCurrent();
    const candidate = await records.replacementCandidate(
      session,
      owner,
      txid,
      options.passive
    );
    session.assertCurrent();
    return candidate?.url === url ? candidate : undefined;
  }

  public async getUtxoReplacementActions(
    txid: string,
    expectedScope?: IWalletNavigationScope
  ): Promise<ExtensionUtxoReplacementActions> {
    try {
      if (expectedScope !== undefined)
        this.assertAssetMutationContext(expectedScope);
      const signing = this.captureReplacementSigning();
      const predecessor = await this.readUtxoReplacementCandidate(
        signing,
        txid,
        {
          passive: true,
        }
      );
      const kinds = predecessor
        ? availableUtxoReplacementKinds(predecessor)
        : [];
      return {
        cancel: kinds.includes('cancel'),
        speedUp: kinds.includes('speed-up'),
        ...(signing.hardware && { hardware: true as const }),
      };
    } catch {
      // An unavailable private journal supplies no eligibility.
      return { cancel: false, speedUp: false };
    }
  }

  public async prepareUtxoReplacement(
    txid: string,
    kind: UtxoReplacementKind,
    expectedScope?: IWalletNavigationScope,
    authority?: UtxoDappSigningAuthority,
    onFundingProgress?: (completed: number, total: number) => void
  ): Promise<ExtensionUtxoReplacementReview> {
    if (expectedScope !== undefined)
      this.assertAssetMutationContext(expectedScope);
    if (kind !== 'speed-up' && kind !== 'cancel')
      throw new Error('Invalid UTXO replacement action');
    authority?.assertCurrent();
    // The quote port owns preparation reads. The binding also lives through
    // Confirm, where signing is guarded by its own document and the same wallet scope.
    const signing = this.captureReplacementSigning();
    const network = { ...store.getState().vault.activeNetwork };
    const owner = this.utxoRecordOwner(network, signing.context.account);
    const predecessor = await this.readUtxoReplacementCandidate(signing, txid, {
      signal: authority?.signal,
    });
    authority?.assertCurrent();
    if (
      !predecessor ||
      !availableUtxoReplacementKinds(predecessor).includes(kind)
    )
      throw new Error('UTXO replacement unavailable');
    const profileId = await signing.keyring.getPrivateRecordProfileId();
    authority?.assertCurrent();
    const { context, assertWalletReviewCurrent } = signing;
    assertWalletReviewCurrent();
    const scope: UtxoSignedScope = {
      profileId,
      account: context.account,
      network: {
        kind: 'syscoin',
        chainId: owner.chainId,
        genesisHash: owner.genesisHash,
        slip44: owner.slip44,
        currency: network.currency,
        url: network.url,
      },
    };
    const binding = await signing.withRead(async (read) => {
      const rate = await readUtxoReplacementFee(network.url, read);
      read.assertCurrent();
      const prepared = await buildUtxoReplacement({
        scope,
        predecessor,
        kind,
        feeRateSatoshisPerVbyte:
          rate === undefined ? undefined : String(utxoFeeRateUnits(rate)),
        ...utxoReplacementReads(scope, read),
        isOwnedAddress: (address) => address === context.account.address,
        assertCurrent: assertWalletReviewCurrent,
        onFundingProgress,
      });
      await this.assertNoSentryCollateralInputs(
        PsbtUtils.fromPali(prepared.psbt, network)
      );
      read.assertCurrent();
      return prepared;
    }, authority?.signal);
    authority?.assertCurrent();
    assertWalletReviewCurrent();
    if (this.utxoReplacementReview?.started)
      throw new Error('UTXO replacement already in progress');
    if (this.utxoReplacementReview)
      this.discardUtxoReplacement(this.utxoReplacementReview.id);
    const id = crypto.randomUUID();
    const validForMs = 90_000;
    this.utxoReplacementReview = {
      id,
      binding,
      predecessor,
      scope: signing.walletReviewScope,
      signedScope: scope,
      started: false,
      expires: performance.now() + validForMs,
      abort: new AbortController(),
      timer: setTimeout(() => this.discardUtxoReplacement(id), validForMs),
    };
    const { feeSatoshis, outputs, previousFeeSatoshis } = binding.review;
    return {
      id,
      kind,
      validForMs,
      feeSatoshis,
      outputs,
      previousFeeSatoshis,
      ...(signing.hardware && { hardware: true as const }),
    };
  }

  public discardUtxoReplacement(id: string) {
    const review = this.utxoReplacementReview;
    if (review?.id !== id) return;
    this.utxoReplacementReview = undefined;
    clearTimeout(review.timer);
    review.abort.abort();
  }

  public async confirmUtxoReplacement(
    id: string,
    authority: ExtensionUtxoReplacementAuthority
  ): Promise<{ txid: string }> {
    const submission = createUtxoSubmissionDisposition();
    const review = this.utxoReplacementReview;
    if (!authority || !review || review.id !== id || review.started)
      throw Object.assign(new Error('UTXO replacement approval expired'), {
        transactionNotBroadcast: true,
      });
    const abort = () => review.abort.abort();
    authority.signal.addEventListener('abort', abort, { once: true });
    if (authority.signal.aborted) abort();
    review.started = true;
    let resumePolling: (() => void) | undefined;
    try {
      const signing = this.captureReplacementSigning({
        assertCurrent() {
          authority.assertCurrent();
          if (performance.now() >= review.expires)
            throw new Error('UTXO replacement approval expired');
        },
        signal: review.abort.signal,
      });
      const assertCurrent = signing.assertWalletReviewCurrent;
      if (
        review.scope !== signing.walletReviewScope ||
        (signing.hardware && !authority.attachedTab)
      )
        throw new Error('UTXO replacement approval expired');
      assertCurrent();
      resumePolling = this.yieldUtxoPolling(
        signing.context.rpcUrl,
        review.abort.signal
      );
      if (signing.hardware) {
        clearTimeout(review.timer);
        review.expires =
          performance.now() + HARDWARE_UTXO_REPLACEMENT_TIMEOUT_MS;
        review.timer = setTimeout(
          () => this.discardUtxoReplacement(id),
          HARDWARE_UTXO_REPLACEMENT_TIMEOUT_MS
        );
      }
      const { predecessor, binding } = review;
      const assertPredecessorCurrent = async () => {
        const current = await this.readUtxoReplacementCandidate(
          signing,
          predecessor.txid,
          { signal: review.abort.signal }
        );
        assertCurrent();
        if (current?.signedDigest !== predecessor.signedDigest)
          throw new Error('UTXO replacement predecessor is no longer pending');
      };
      const network = { ...store.getState().vault.activeNetwork };
      const psbt = PsbtUtils.fromPali(binding.psbt, network);
      const feeReview = createUtxoTransactionBinding(
        psbt,
        binding.review.feeSatoshis,
        assertCurrent
      ).review;
      await assertPredecessorCurrent();
      const signed = await this.signReviewedSyscoinPsbt(
        { psbt: binding.psbt, utxoFeeReview: feeReview },
        signing,
        signing.context.account.type === KeyringAccountType.Trezor
          ? {
              signPSBT: ({ psbt }, read) =>
                signTrezorReplacementPsbt({
                  psbt,
                  scope: review.signedScope,
                  trezor: signing.keyring.trezorSigner,
                  assertCurrent: read.assertCurrent,
                  signal: read.signal,
                }),
            }
          : undefined
      );
      const { record: bound } = binding.bindSigned(signed);
      assertCurrent();
      const record = Object.freeze({
        owner: predecessor.owner,
        operation: 'wallet' as const,
        replacementOf: predecessor.txid,
        replacementKind: binding.kind,
        rawTransaction: bound.rawTransaction,
        txid: bound.txid,
        url: bound.url,
        virtualSize: bound.virtualSize,
        feeSatoshis: bound.review.feeSatoshis,
        outpoints: bound.review.outpoints,
      });
      const sentryScope = this.getSentryCollateralScope();
      const submit = async (markInvoked: () => void) => {
        await this.assertNoSentryCollateralInputs(psbt);
        await assertPredecessorCurrent();
        return withWalletBackend(signing.context.rpcUrl, () =>
          submitReviewedUtxo({
            record,
            sender: signing.transactions,
            session: { keyring: signing.keyring, assertCurrent },
            records: this.getRetainedUtxoRecords(),
            signal: review.abort.signal,
            fetch: submission.trackPost(record, (input, init) => {
              markInvoked();
              return globalThis.fetch(input, init);
            }),
          })
        );
      };
      const result = sentryScope
        ? await withSentryCollateralBroadcast(sentryScope, submit)
        : await submit(() => undefined);
      try {
        assertCurrent();
        await this.sendAndSaveTransaction(result, signing.context.account, {
          clearNavigation: false,
          localAcknowledgedInputs: createUtxoAcknowledgedInputs(psbt.txInputs, {
            accountXpub: signing.context.account.xpub,
            networkUrl: signing.context.rpcUrl,
            replacement: {
              kind: record.replacementKind,
              originalTxid: record.replacementOf,
            },
          }),
        });
      } catch {
        // An exact network acknowledgment remains valid if local history lags.
      }
      return result;
    } catch (error) {
      const disposition = submission.read();
      throw Object.assign(
        new Error(
          disposition.transactionNotBroadcast
            ? 'UTXO replacement was not sent'
            : 'UTXO replacement submission could not be verified'
        ),
        disposition,
        {
          code: disposition.transactionNotBroadcast
            ? 'UTXO_SUBMISSION_NOT_DISPATCHED'
            : error?.code === 'UTXO_SUBMISSION_RATE_LIMITED'
            ? 'UTXO_SUBMISSION_RATE_LIMITED'
            : 'UTXO_SUBMISSION_UNKNOWN',
        }
      );
    } finally {
      resumePolling?.();
      authority.signal.removeEventListener('abort', abort);
      this.discardUtxoReplacement(id);
    }
  }

  private captureSavedEvmActivity(expectedScope?: IWalletNavigationScope) {
    this.assertWalletReadyForSigning();
    const { vault } = store.getState();
    const reference = { ...vault.activeAccount };
    const network = { ...vault.activeNetwork };
    const account = vault.accounts[reference.type]?.[reference.id];
    if (
      !account?.address ||
      vault.isBitcoinBased ||
      (reference.type === KeyringAccountType.Imported && !account.xprv)
    )
      throw new Error('Saved activity requires a signing account');
    const address = account.address;
    const keyring = this.getActiveKeyring();
    const scope = getWalletNavigationScope();
    if (
      expectedScope !== undefined &&
      (!expectedScope ||
        expectedScope.account !== scope.account ||
        expectedScope.network !== scope.network)
    )
      throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    const generation = this.walletSessionGeneration;
    const stateGeneration = this.walletStateGeneration;
    const networkRequest = this.networkRequestGeneration;
    const assertCurrent = () => {
      this.assertWalletReadyForSigning();
      this.assertCurrentWalletSession(generation, keyring);
      const current = store.getState().vault;
      const currentScope = getWalletNavigationScope();
      const selected = current.accounts[reference.type]?.[reference.id];
      if (
        stateGeneration !== this.walletStateGeneration ||
        networkRequest !== this.networkRequestGeneration ||
        scope.account !== currentScope.account ||
        scope.network !== currentScope.network ||
        current.isBitcoinBased ||
        current.activeNetwork.chainId !== network.chainId ||
        current.activeAccount.id !== reference.id ||
        current.activeAccount.type !== reference.type ||
        selected?.address?.toLowerCase() !== address.toLowerCase() ||
        (reference.type === KeyringAccountType.Imported && !selected?.xprv)
      )
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    };
    assertCurrent();
    return {
      account,
      address,
      chainId: String(network.chainId),
      isSmart: reference.type === KeyringAccountType.SmartAccount,
      session: { keyring, assertCurrent },
      records: this.getRetainedEvmRecords(),
      assertCurrent,
    };
  }

  public async clearEvmActivityAndNonce(
    expectedScope: IWalletNavigationScope,
    confirmation: 'clear-activity-and-nonce-data'
  ): Promise<number> {
    this.assertWalletReadyForSigning();
    this.assertAssetMutationContext(expectedScope);
    const { vault } = store.getState();
    const reference = vault.activeAccount;
    const account = vault.accounts[reference.type]?.[reference.id];
    if (
      confirmation !== 'clear-activity-and-nonce-data' ||
      vault.isBitcoinBased ||
      !isAddress(account?.address) ||
      !Number.isSafeInteger(vault.activeNetwork.chainId) ||
      vault.activeNetwork.chainId <= 0
    )
      throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);

    const from = account.address;
    const chainId = vault.activeNetwork.chainId;
    const keyring = this.getActiveKeyring();
    const records = this.getRetainedEvmRecords();
    const generation = this.walletSessionGeneration + 1;
    const historyAvailable = Boolean(vault.activeNetwork.apiUrl);
    let finishResetStatus: (() => void) | undefined;
    const isSameWallet = () =>
      generation === this.walletSessionGeneration &&
      keyring === this.getActiveKeyring();
    const assertCurrent = () => {
      this.assertCurrentWalletSession(generation, keyring);
      this.assertAssetMutationContext(expectedScope);
      const current = store.getState().vault;
      if (
        current.isBitcoinBased ||
        current.activeNetwork.chainId !== chainId ||
        current.accounts[reference.type]?.[reference.id]?.address !== from
      )
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    };
    this.clearingActivity = true;
    let removed: number;
    try {
      // Revoke signing, replay and read owners before yielding to storage.
      this.advanceWalletSession();
      this.retainedEvmRecords = records;
      this.networkRequestGeneration += 1;
      finishResetStatus = this.beginActivityReset(
        expectedScope,
        historyAvailable
      );
      this.clearWalletSaveTimeout();
      this.stopAllRapidPolling();
      this.pendingEvmReceiptChecks.clear();
      this.transactionsManager.utils.clearCache();
      clearRpcCaches();
      const session = records.captureSession({ keyring, assertCurrent });
      const profileId = await keyring.getPrivateRecordProfileId();
      assertCurrent();
      removed = await records.clearScope(session, {
        profileId,
        chainId: String(chainId),
        from,
        ...(reference.type === KeyringAccountType.SmartAccount
          ? { smartAccount: true }
          : {}),
      });
      assertCurrent();
      await persistEvmActivityClear(from, chainId, assertCurrent, isSameWallet);
      assertCurrent();
    } catch (error) {
      finishResetStatus?.();
      // A failed second store write must not leave an unlocked host using a
      // mixture of cleared private records and its previous public nonce cache.
      if (isSameWallet()) this.lock();
      throw error;
    } finally {
      this.clearingActivity = false;
    }
    void Promise.resolve()
      .then(() => {
        assertCurrent();
        return this.updateUserTransactionsState({
          activeNetwork: vault.activeNetwork,
          isBitcoinBased: false,
          forceRefresh: true,
          bypassCompletedCache: true,
        });
      })
      .catch(() => undefined)
      .finally(finishResetStatus);
    return removed;
  }
  private beginActivityReset(
    scope: IWalletNavigationScope,
    historyAvailable: boolean
  ) {
    const requestId = ++this.transactionUpdateRequestId;
    store.dispatch(
      setTransactionHistoryStatus(
        historyAvailable ? { requestId, scope, state: 'pending' } : undefined
      )
    );
    this.cancellablePromises.transactionPromise?.cancel();
    return () => {
      if (
        store.getState().vaultGlobal.transactionHistoryStatus?.requestId ===
        requestId
      )
        store.dispatch(setTransactionHistoryStatus(undefined));
    };
  }

  public async clearUtxoActivity(
    expectedScope: IWalletNavigationScope,
    confirmation: 'clear-utxo-activity'
  ): Promise<void> {
    this.assertWalletReadyForSigning();
    this.assertAssetMutationContext(expectedScope);
    const { isBitcoinBased, activeAccount, activeNetwork, accounts } =
      store.getState().vault;
    const account = accounts[activeAccount.type]?.[activeAccount.id];
    const identifier = account?.xpub;
    if (
      confirmation !== 'clear-utxo-activity' ||
      !isBitcoinBased ||
      !identifier ||
      !activeNetwork.url
    )
      throw new Error(UTXO_SIGNING_CONTEXT_CHANGED);
    const chainId = activeNetwork.chainId;
    const coin = findUtxoCoinByRegistration(activeNetwork);
    const registration = networkRegistrationFingerprint(activeNetwork);
    const keyring = this.getActiveKeyring();
    const generation = this.walletSessionGeneration + 1;
    const networkGeneration = this.networkRequestGeneration + 1;
    const cacheScope = { identifier, networkUrl: activeNetwork.url };
    const isSameWallet = () =>
      generation === this.walletSessionGeneration &&
      keyring === this.getActiveKeyring();
    const assertCurrent = () => {
      this.assertCurrentWalletSession(generation, keyring);
      this.assertAssetMutationContext(expectedScope);
      if (
        this.networkRequestGeneration !== networkGeneration ||
        networkRegistrationFingerprint(store.getState().vault.activeNetwork) !==
          registration
      )
        throw new Error(UTXO_SIGNING_CONTEXT_CHANGED);
    };
    this.clearingActivity = true;
    let finishResetStatus: (() => void) | undefined;
    try {
      this.advanceWalletSession();
      this.networkRequestGeneration += 1;
      finishResetStatus = this.beginActivityReset(expectedScope, true);
      this.clearWalletSaveTimeout();
      // Legacy watch-only descriptors can exceed the signed journal's key limit.
      if (coin?.hashGenesisBlock && identifier.length <= 256) {
        await this.getRetainedUtxoRecords().clearScope(
          { keyring, assertCurrent },
          {
            account: { ...activeAccount, xpub: identifier },
            chainId,
            genesisHash: coin.hashGenesisBlock,
            slip44: activeNetwork.slip44,
          }
        );
        assertCurrent();
      }
      await persistUtxoActivityClear(
        activeAccount,
        chainId,
        assertCurrent,
        isSameWallet
      );
      assertCurrent();
      clearFetchBackendAccountCache(false, cacheScope);
    } catch (error) {
      finishResetStatus?.();
      if (isSameWallet()) this.lock();
      throw error;
    } finally {
      this.clearingActivity = false;
    }
    void Promise.resolve()
      .then(() => {
        assertCurrent();
        return this.refreshTransactionHistory(expectedScope);
      })
      .catch(() => undefined)
      .finally(finishResetStatus);
  }

  public async getSavedEvmTransaction(
    hash: string,
    expectedScope?: IWalletNavigationScope
  ) {
    if (typeof hash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(hash))
      throw new Error('Invalid transaction hash');
    const {
      account,
      address,
      chainId,
      isSmart,
      records,
      session,
      assertCurrent,
    } = this.captureSavedEvmActivity(expectedScope);
    const normalized = hash.toLowerCase();
    if (isSmart) {
      const record = await records.readSmartAccountReplayExact(
        session,
        chainId,
        address,
        normalized
      );
      assertCurrent();
      const clearedAt =
        account.evmActivityClearedAtByChainId?.[Number(chainId)];
      return record &&
        (clearedAt === undefined || record.entry.createdAt > clearedAt)
        ? projectSmartAccountSavedTransaction(record, address)
        : null;
    }
    const record = await records.readExact(
      session,
      chainId,
      address,
      normalized
    );
    assertCurrent();
    return record ? projectSavedEvmTransaction(record) : null;
  }

  /** Reconcile a visible Smart Account outer transaction from its signed record. */
  public async observeSavedSmartAccountActivity(
    hash: string,
    expectedScope: IWalletNavigationScope
  ): Promise<void> {
    if (typeof hash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(hash)) return;
    const {
      account,
      address,
      chainId,
      isSmart,
      records,
      session,
      assertCurrent,
    } = this.captureSavedEvmActivity(expectedScope);
    if (!isSmart) return;
    const record = await records.readSmartAccountReplayExact(
      session,
      chainId,
      address,
      hash.toLowerCase()
    );
    assertCurrent();
    const clearedAt = account.evmActivityClearedAtByChainId?.[Number(chainId)];
    if (
      !record ||
      record.cancellation ||
      decodeSmartAccountCancellation(record.entry) ||
      !['signed', 'attempted', 'submitted'].includes(record.entry.phase) ||
      (clearedAt !== undefined && record.entry.createdAt <= clearedAt)
    )
      return;
    const operations = record.operations.filter(
      (operation) => operation.account.toLowerCase() === address.toLowerCase()
    );
    if (!operations.length) return;
    const owner = { ...store.getState().vault.activeAccount };
    const read = this.captureFreshEvmRead(expectedScope);
    let timestamp = Math.floor(record.entry.createdAt / 1000);
    const observation = await read.run((provider) =>
      withEvmReadPhase(provider, assertCurrent, (phase) =>
        observeSmartAccountOperations(
          {
            account: address,
            chainId,
            hash: record.entry.hash,
            payer: record.entry.from,
            nonce: record.entry.nonce,
            operations,
          },
          async (method, params) => {
            const result = await phase.send(method, [...params]);
            if (
              method === 'eth_getBlockByNumber' &&
              typeof result?.timestamp === 'string' &&
              /^0x[0-9a-f]+$/i.test(result.timestamp) &&
              Number.isSafeInteger(Number(result.timestamp))
            )
              timestamp = Number(result.timestamp);
            return result;
          },
          assertCurrent
        )
      )
    );
    assertCurrent();
    if (observation.status !== 'mined') return;
    const { accountTransactions } = store.getState().vault;
    const existing = accountTransactions[owner.type]?.[owner.id]?.ethereum?.[
      Number(chainId)
    ]?.some(
      (transaction) =>
        typeof transaction.hash === 'string' &&
        transaction.hash.toLowerCase() === record.entry.hash
    );
    if (existing) return;
    const saved = projectSmartAccountSavedTransaction(record, address);
    const summary = projectEvmActivityRow(saved);
    const success = observation.outcome === 'confirmed';
    const transaction = markEvmSmartOutcome(
      {
        hash: saved.hash,
        historySource: EVM_TRANSACTION_HISTORY_SOURCE.LocalSigned,
        chainId: Number(chainId),
        nonce: saved.nonce,
        from: summary.from,
        to: summary.to,
        feePayer: saved.from,
        value: summary.value,
        gas: saved.gasLimit,
        gasPrice: saved.feePerGas,
        type: saved.type,
        timestamp,
        methodSelector: summary.methodSelector,
        isSpeedUp: saved.operation === 'speed-up',
        ...(saved.originalHash ? { replacesHash: saved.originalHash } : {}),
        blockHash: observation.block.hash,
        blockNumber: Number(observation.block.number),
        confirmations: 1,
        smartAccountExecution: true,
        smartAccountExecutionFrom: address,
        status: success ? 'success' : 'failed',
        success,
        isError: success ? '0' : '1',
        // eslint-disable-next-line camelcase
        txreceipt_status: success ? '1' : '0',
      } as unknown as IEvmTransactionResponse,
      success,
      address
    );
    store.dispatch(
      setSingleTransactionToState({
        accountId: owner.id,
        accountType: owner.type,
        chainId: Number(chainId),
        networkType: TransactionsType.Ethereum,
        transaction,
      })
    );
  }

  public async canCancelSavedSmartAccountTransaction(
    hash: string,
    expectedScope: IWalletNavigationScope,
    retryCancellation = false
  ): Promise<boolean> {
    if (typeof hash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(hash))
      return false;
    const {
      account,
      address,
      chainId,
      isSmart,
      records,
      session,
      assertCurrent,
    } = this.captureSavedEvmActivity(expectedScope);
    if (!isSmart) return false;
    const record = await records.readSmartAccountReplayExact(
      session,
      chainId,
      address,
      hash.toLowerCase(),
      { excludeRevoked: true }
    );
    assertCurrent();
    const clearedAt = account.evmActivityClearedAtByChainId?.[Number(chainId)];
    if (
      record?.operations.length !== 1 ||
      (clearedAt !== undefined && record.entry.createdAt <= clearedAt) ||
      record.cancellation
    )
      return false;
    const revocation = decodeSmartAccountCancellation(record.entry);
    if (Boolean(revocation) !== retryCancellation) return false;
    const nonce = BigInt(record.operations[0].operationNonce);
    const read = this.captureFreshEvmRead(expectedScope);
    const eligible = await read.run((provider) =>
      withEvmReadPhase(provider, assertCurrent, async (phase) => {
        const currentNonce = await readSmartAccountNonce(
          phase,
          Number(chainId),
          address,
          nonce >> BigInt(64),
          'latest'
        );
        if (BigInt(currentNonce) !== nonce) return false;
        if (!revocation) return true;
        const observation = await observeSmartAccountOperations(
          {
            account: address,
            chainId,
            hash: record.entry.hash,
            payer: record.entry.from,
            nonce: record.entry.nonce,
            operations: record.operations,
          },
          (method, params) => phase.send(method, [...params]),
          assertCurrent
        );
        return (
          observation.status === 'mined' && observation.outcome === 'reverted'
        );
      })
    );
    assertCurrent();
    return eligible;
  }

  public async getSavedEvmTransactions(
    beforeHash?: string | null,
    limit = 30,
    expectedScope?: IWalletNavigationScope
  ) {
    const {
      account,
      address,
      chainId,
      isSmart,
      records,
      session,
      assertCurrent,
    } = this.captureSavedEvmActivity(expectedScope);
    if (isSmart) {
      const after = account.evmActivityClearedAtByChainId?.[Number(chainId)];
      const page = await records.readSmartAccountReplayPage(
        session,
        chainId,
        address,
        {
          after,
          beforeHash: beforeHash ?? undefined,
          maximum: limit,
        }
      );
      const signedOperations = new Map<string, SmartAccountSignedActivity>();
      if (!beforeHash) {
        // Apply the display limit after checking consumed nonces. Many old
        // records can share one nonce key, so read that key once for the batch.
        const { entries } = await records.listSmartAccountAuthorizations(
          session,
          chainId,
          address,
          {
            after,
            maximum: EVM_SIGNED_RECORD_LIMITS.transactions,
            withoutOuter: true,
          }
        );
        if (entries.length) {
          const nonceKeys = new Set(
            entries.map((entry) => BigInt(entry.operationNonce) >> BigInt(64))
          );
          const nonces = new Map<bigint, bigint>();
          try {
            const read = this.captureFreshEvmRead(getWalletNavigationScope());
            await read.run((provider) =>
              withEvmReadPhase(provider, assertCurrent, async (phase) => {
                await Promise.allSettled(
                  [...nonceKeys].map(async (key) => {
                    const nonce = await readSmartAccountNonce(
                      phase,
                      Number(chainId),
                      address,
                      key,
                      'latest'
                    );
                    nonces.set(key, BigInt(nonce));
                  })
                );
              })
            );
          } catch {
            nonces.clear();
          }
          assertCurrent();
          for (const entry of entries) {
            const nonce = BigInt(entry.operationNonce);
            const current = nonces.get(nonce >> BigInt(64));
            if (current !== undefined && current > nonce) continue;
            const reference =
              entry.replacesOperationHash ?? entry.operationHash;
            if (
              signedOperations.has(reference)
                ? entry.replacesOperationHash
                : signedOperations.size >= limit
            )
              continue;
            signedOperations.set(reference, {
              account: entry.account,
              chainId: entry.chainId,
              createdAt: entry.createdAt,
              operationHash: entry.operationHash,
              ...(entry.replacesOperationHash
                ? { replacesOperationHash: entry.replacesOperationHash }
                : {}),
              status: current === undefined ? 'unavailable' : 'unresolved',
            });
          }
        }
      }
      assertCurrent();
      return {
        nextCursor: page.nextCursor,
        transactions: page.entries.map((record) =>
          projectSmartAccountSavedTransaction(record, address)
        ),
        ...(signedOperations.size
          ? { signedOperations: [...signedOperations.values()] }
          : {}),
      };
    }
    const page = await records.readPage(session, chainId, address, {
      beforeHash: beforeHash ?? undefined,
      maximum: limit,
    });
    assertCurrent();
    return {
      nextCursor: page.nextCursor,
      transactions: page.entries.map(projectSavedEvmTransaction),
    };
  }

  private captureEvmSignedSubmission(
    keyring: KeyringManager,
    context: EvmSubmissionContext
  ) {
    this.assertWalletReadyForSigning();
    const generation = this.walletSessionGeneration;
    const networkRequest = this.networkRequestGeneration;
    const navigation = getWalletNavigationScope();
    const selected = { ...store.getState().vault.activeAccount };
    const replacementProvider =
      context.operation === 'cancel' || context.operation === 'speed-up'
        ? keyring.ethereumTransaction.web3Provider
        : null;
    const assertCurrent = () => {
      this.assertWalletReadyForSigning();
      this.assertCurrentWalletSession(generation, keyring);
      const { vault, vaultGlobal } = store.getState();
      const currentNavigation = getWalletNavigationScope();
      const payer =
        vault.accounts[context.account.type as KeyringAccountType]?.[
          context.account.id
        ];
      if (
        networkRequest !== this.networkRequestGeneration ||
        (replacementProvider !== null &&
          keyring.ethereumTransaction.web3Provider !== replacementProvider) ||
        currentNavigation.account !== navigation.account ||
        currentNavigation.network !== navigation.network ||
        vault.activeAccount.id !== selected.id ||
        vault.activeAccount.type !== selected.type ||
        vault.isBitcoinBased ||
        vault.activeNetwork.chainId !== context.network.chainId ||
        vault.activeNetwork.url !== context.network.url ||
        vaultGlobal.activeSlip44 !== context.network.slip44 ||
        payer?.address?.toLowerCase() !== context.account.address.toLowerCase()
      ) {
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
      }
    };
    assertCurrent();
    const records = this.getRetainedEvmRecords();
    const feePreflight = captureGenericEvmFeeDispatch(this, context);
    const retainUnsignedNative =
      ['send', 'erc20', 'erc721', 'erc1155'].includes(context.operation) &&
      supportsRetainedSpeedUpIntent(keyring.ethereumTransaction);
    const session = records.captureSession({ keyring, assertCurrent });
    const retirementReadForChain: EvmSignedRetirementReadForChain = (
      chainId,
      signal,
      assertRetirementCurrent
    ) => {
      assertCurrent();
      assertRetirementCurrent();
      const network =
        store.getState().vaultGlobal.networks?.ethereum?.[chainId];
      if (
        !network?.url ||
        String(network.chainId) !== chainId ||
        network.kind !== 'ethereum'
      )
        return null;
      const read = this.captureFreshEvmRead(navigation, network);
      if (read.keyring !== keyring)
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
      return async (method, params) => {
        assertCurrent();
        assertRetirementCurrent();
        const result = await read.run(
          (provider) => provider.send(method, [...params]),
          signal
        );
        assertCurrent();
        assertRetirementCurrent();
        return result;
      };
    };
    if (
      replacementProvider === null ||
      (context.operation !== 'cancel' && context.operation !== 'speed-up')
    ) {
      // The SDK freezes the approved nonce with the exact payer and endpoint.
      const reviewed = context.walletNonce;
      const assetOperation =
        context.operation === 'erc20' ||
        context.operation === 'erc721' ||
        context.operation === 'erc1155';
      if (!reviewed) {
        if (assetOperation) throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
        return createEvmSignedRecordLifecycle(records, session, {
          retirementReadForChain,
          retainUnsignedNative,
        });
      }
      const read = this.captureFreshEvmRead(navigation);
      if (read.keyring !== keyring || read.network.url !== context.network.url)
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
      const cancellation = feePreflight?.smartAccountCancellation;
      const replacement = cancellation?.replaceOuter
        ? records.captureSmartAccountCancellationReplacement(session, {
            chainId: context.network.chainId,
            newUserOperation: cancellation.userOperation,
            originalHash: cancellation.cancellation.originalHash,
            payer: context.account.address,
          })
        : undefined;
      if (replacement) void replacement.catch(() => undefined);
      const lifecycle = createEvmSignedRecordLifecycle(records, session, {
        retirementReadForChain,
        retainUnsignedNative:
          retainUnsignedNative && !feePreflight?.smartAccountCancellation,
        ...(replacement ? { replacement } : {}),
        automaticNonceEndpoint: context.network.url,
        retainAssetPreflightFailure: assetOperation,
        smartPayerCleanupSession: feePreflight?.smartPayer
          ? session
          : undefined,
        walletSendCleanupSession:
          selected.type !== KeyringAccountType.SmartAccount &&
          (!feePreflight || feePreflight.walletSend) &&
          !context.origin
            ? session
            : undefined,
        metadata: feePreflight?.metadata,
        preflight: async (record, assertDispatchCurrent, snapshot) => {
          if (feePreflight?.beforePersist) {
            await feePreflight.preflight(
              record,
              assertDispatchCurrent,
              snapshot
            );
            return;
          }
          if (feePreflight && !assetOperation) {
            await feePreflight.preflight(
              record,
              assertDispatchCurrent,
              snapshot
            );
            return;
          }
          const signed = Transaction.from(record.rawTransaction);
          const feePerGas = signed.maxFeePerGas ?? signed.gasPrice;
          if (feePerGas === null)
            throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
          const { total, maximumFee } = getEvmTransferCost(
            signed.value,
            signed.gasLimit,
            feePerGas
          );
          if (
            context.operation === 'send' &&
            signed.data === '0x' &&
            signed.value > BigInt(0)
          ) {
            const native = captureReviewedNativeEvmTransfer(
              {
                from: record.from,
                to: signed.to,
                data: signed.data,
                value: signed.value.toString(),
                nonce: signed.nonce,
                chainId: signed.chainId.toString(),
                type: signed.type,
                gasLimit: signed.gasLimit.toString(),
                gasPrice: signed.gasPrice?.toString(),
                maxFeePerGas: signed.maxFeePerGas?.toString(),
                maxPriorityFeePerGas: signed.maxPriorityFeePerGas?.toString(),
                accessList: signed.accessList,
              },
              signed.type === 0,
              maximumFee.toString(),
              record.from,
              read.network.chainId,
              read.overrides,
              record.hash
            );
            await read.run((provider) =>
              withEvmReadPhase(
                provider,
                assertDispatchCurrent,
                async (phase) => {
                  const block = await readNativeEvmReviewBlock(
                    phase,
                    assertDispatchCurrent
                  );
                  const plan = await this.inspectOrdinaryEvmNonce(
                    read,
                    record.from,
                    {
                      reviewed,
                      snapshot,
                      currentSignedHash: record.hash,
                      assertCurrent: assertDispatchCurrent,
                      quotePhase: { provider: phase, block },
                    }
                  );
                  await recheckReviewedNativeEvmTransfer(
                    native,
                    phase,
                    assertDispatchCurrent,
                    plan
                  );
                }
              )
            );
            return;
          }
          await this.inspectOrdinaryEvmNonce(read, record.from, {
            reviewed,
            snapshot,
            currentSignedHash: record.hash,
            minimumBalance: total,
            assertCurrent: assertDispatchCurrent,
            ...(assetOperation
              ? {
                  asset: signedWorkerAsset(
                    {
                      chainId: record.chainId,
                      from: record.from,
                      hash: record.hash,
                      nonce: record.nonce,
                      operation: record.context.operation,
                      rawTransaction: record.rawTransaction,
                      networkUrl: record.context.network.url,
                    },
                    signed
                  ),
                }
              : {}),
          });
          if (feePreflight)
            await feePreflight.preflight(
              record,
              assertDispatchCurrent,
              snapshot
            );
        },
      });
      if (feePreflight?.beforePersist) {
        return Object.freeze({
          ...lifecycle,
          async persistSigned(record: EvmSignedSubmission) {
            assertCurrent();
            const snapshot = await records.captureAutoNonceSnapshot(
              session,
              record.chainId,
              record.from
            );
            await feePreflight.beforePersist!(record, assertCurrent, snapshot);
            assertCurrent();
            await lifecycle.persistSigned(record);
          },
        });
      }
      const metadata = feePreflight?.metadata;
      return metadata && 'eoaCalls' in metadata
        ? bindEoaCallsSignedLifecycle(
            lifecycle,
            metadata.eoaCalls as Parameters<
              typeof bindEoaCallsSignedLifecycle
            >[1]
          )
        : lifecycle;
    }
    const payer = context.account.address;
    const originalHash = context.originalHash?.toLowerCase();
    const original = store
      .getState()
      .vault.accountTransactions[selected.type]?.[selected.id]?.ethereum?.[
        context.network.chainId
      ]?.find((row) => row.hash?.toLowerCase() === originalHash);
    const nonce = getEoaNonceFromHistoryTransaction(
      { ...original, smartAccountExecutionFrom: undefined },
      payer
    );
    if (!originalHash) throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    const replacementChain = String(context.network.chainId);
    const replacementOperation = context.operation;
    const retainedIntent =
      context.operation === 'speed-up' &&
      selected.type !== KeyringAccountType.SmartAccount &&
      supportsRetainedSpeedUpIntent(keyring.ethereumTransaction)
        ? records
            .readEoaSpeedUpIntent(
              session,
              replacementChain,
              payer,
              originalHash
            )
            .then((retained) =>
              retained?.original.signer.id === selected.id &&
              retained.original.signer.type === selected.type
                ? retained
                : null
            )
        : Promise.resolve(null);
    const smartAddress =
      selected.type === KeyringAccountType.SmartAccount
        ? store.getState().vault.accounts[selected.type]?.[selected.id]?.address
        : undefined;
    const retainedSmart =
      context.operation === 'speed-up' &&
      smartAddress &&
      supportsRetainedSpeedUpIntent(keyring.ethereumTransaction)
        ? records
            .readSmartAccountSpeedUpIntent(
              session,
              replacementChain,
              smartAddress,
              originalHash
            )
            .then((retained) =>
              retained?.original.from.toLowerCase() === payer.toLowerCase() &&
              retained.original.signer.id === context.account.id &&
              retained.original.signer.type === context.account.type
                ? retained
                : null
            )
        : Promise.resolve(null);
    const replacement = Promise.all([retainedIntent, retainedSmart]).then(
      ([eoa, smart]) => {
        if (smart) return smart.binding;
        if (nonce !== undefined)
          return records.captureVerifiedReplacement(session, {
            chainId: replacementChain,
            from: payer,
            nonce,
            originalHash,
            operation: replacementOperation,
          });
        if (eoa) return eoa.binding;
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
      }
    );
    // The capture starts before SDK RPC/signing; persistence observes any rejection.
    void replacement.catch(() => undefined);
    return createEvmSignedRecordLifecycle(records, session, {
      retirementReadForChain,
      replacement,
      walletSendCleanupSession:
        selected.type !== KeyringAccountType.SmartAccount ? session : undefined,
      preflight: async (record, assertDispatchCurrent, snapshot) => {
        if (context.operation === 'speed-up') {
          const transaction = Transaction.from(record.rawTransaction);
          const originalSmart = await retainedSmart;
          if (originalSmart) {
            const expected = Transaction.from(
              originalSmart.original.unsignedTransaction
            );
            if (expected.type === 0) expected.gasPrice = transaction.gasPrice;
            else {
              expected.maxFeePerGas = transaction.maxFeePerGas;
              expected.maxPriorityFeePerGas = transaction.maxPriorityFeePerGas;
            }
            if (expected.unsignedSerialized !== transaction.unsignedSerialized)
              throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
          }
          if (!isEvmEmptySelfCall(transaction)) {
            await withEvmReadPhase(
              replacementProvider,
              assertDispatchCurrent,
              async (phase) => {
                const block = await readNativeEvmReviewBlock(
                  phase,
                  assertDispatchCurrent
                );
                const tag = `0x${BigInt(block.number).toString(16)}`;
                const [latest, pending, canonicalBalance, pendingBalance] =
                  await Promise.all([
                    phase.send('eth_getTransactionCount', [payer, tag]),
                    phase.send('eth_getTransactionCount', [payer, 'pending']),
                    phase.send('eth_getBalance', [payer, tag]),
                    phase.send('eth_getBalance', [payer, 'pending']),
                  ]);
                assertEvmSpeedUpExecutable(transaction, latest, {
                  gasLimit: block.gasLimit,
                  baseFeePerGas: block.baseFee,
                });
                const feePerGas =
                  transaction.maxFeePerGas ?? transaction.gasPrice;
                if (feePerGas === null)
                  throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
                const { total } = getEvmTransferCost(
                  transaction.value,
                  transaction.gasLimit,
                  feePerGas
                );
                const available = await availableEvmReplacementBalance(
                  snapshot,
                  String(context.network.chainId),
                  payer,
                  Number(readEvmRpcQuantity(latest)),
                  Number(readEvmRpcQuantity(pending)),
                  transaction.nonce,
                  total,
                  {
                    canonical: readEvmRpcQuantity(canonicalBalance),
                    pending: readEvmRpcQuantity(pendingBalance),
                  },
                  assertDispatchCurrent
                );
                if (total > available) throw new EvmFeeBalanceError();
                const retained = await retainedIntent;
                if (retained && transaction.data !== '0x') {
                  await assertEvmReplacementExecution(
                    (method, params) => phase.send(method, params),
                    transaction,
                    retained,
                    snapshot,
                    { number: tag, hash: block.hash },
                    assertDispatchCurrent
                  );
                  const finalNonce = await readFreshEvmState(
                    phase,
                    'eth_getTransactionCount',
                    [payer, 'latest']
                  );
                  if (
                    readEvmRpcQuantity(finalNonce) > BigInt(transaction.nonce)
                  )
                    throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
                }
                await assertRetainedSmartAccountExecution(
                  phase,
                  record.rawTransaction,
                  record.hash,
                  context.network.chainId,
                  snapshot,
                  assertDispatchCurrent
                );
                const current = await readFreshEvmState(
                  phase,
                  'eth_getBlockByNumber',
                  [tag, false]
                );
                if (
                  readEvmRpcHash(current?.hash) !== block.hash ||
                  readEvmRpcQuantity(current?.number).toString() !==
                    block.number
                )
                  throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
              }
            );
            return;
          }
          if (!isEvmProtectedEmptySelfCall(transaction, context.operation))
            throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
        }
        await withEvmReadPhase(
          replacementProvider,
          assertDispatchCurrent,
          async (phase) => {
            const readiness = assertEvmCancellationPayerReady(
              payer,
              record.nonce,
              (method, address, tag) => phase.send(method, [address, tag]),
              assertDispatchCurrent
            );
            let affordability: Promise<void> | undefined;
            if (context.operation === 'cancel') {
              const transaction = Transaction.from(record.rawTransaction);
              const feePerGas =
                transaction.maxFeePerGas ?? transaction.gasPrice;
              if (feePerGas === null)
                throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
              const { maximumFee } = getEvmTransferCost(
                transaction.value,
                transaction.gasLimit,
                feePerGas
              );
              affordability = assertEvmCancellationFunds(
                phase,
                payer,
                maximumFee,
                assertDispatchCurrent
              );
            }
            await Promise.all([readiness, affordability]);
          }
        );
      },
    });
  }

  private initializeKeyring(slip44: number): KeyringManager {
    if (!this.keyrings.has(slip44)) {
      console.log(
        `[MainController] Initializing keyring for slip44: ${slip44}`
      );
      this.keyrings.set(slip44, this.createKeyringOnDemand());
    }
    return this.keyrings.get(slip44)!;
  }

  // Get the active keyring
  private getActiveKeyring(): KeyringManager {
    const activeSlip44 = store.getState().vaultGlobal.activeSlip44;
    let keyring = this.keyrings.get(activeSlip44);
    if (!keyring) {
      console.log(
        `[MainController] Creating new keyring for slip44: ${activeSlip44} (no existing keyring - likely after wallet forget/restart)`
      );
      // Create keyring on-demand to handle state rehydration edge cases
      keyring = this.initializeKeyring(activeSlip44);
    }

    return keyring;
  }
  // Switch active keyring based on network
  private async switchActiveKeyring(
    network: INetwork,
    isCurrent: () => boolean = () => true
  ): Promise<void> {
    if (this.isRemovingNetwork) {
      throw new Error(NETWORK_SWITCH_REMOVAL_ERROR);
    }
    if (this.isResettingWallet) {
      throw new Error(NETWORK_SWITCH_RESET_ERROR);
    }
    if (this.isCreatingWallet) {
      throw new Error(
        'Wallet creation is in progress. Retry the network change after it completes.'
      );
    }
    // Invalidate pending secret exports/unlocks, including an A -> B -> A switch.
    this.advanceWalletSession();
    const switchGeneration = this.walletSessionGeneration;
    const walletStateGeneration = this.walletStateGeneration;
    const isCurrentSwitch = () =>
      switchGeneration === this.walletSessionGeneration && isCurrent();
    const assertCurrentSwitch = () => {
      this.assertCurrentWalletSession(switchGeneration);
      if (!isCurrent()) throw new Error(WALLET_SESSION_CHANGED_ERROR);
    };
    assertCurrentSwitch();
    const slip44 = getSlip44ForNetwork(network);
    let hasExistingVaultState = false;
    const activeSlip44 = store.getState().vaultGlobal.activeSlip44;

    // 🔥 FIX: Determine if we're switching slip44 BEFORE activeSlip44 gets updated
    const isSwitchingSlip44 = slip44 !== activeSlip44;

    // Create a state transaction to ensure atomic updates
    const stateTransaction: {
      deferredSaveData: { slip44: number; vaultState: IVaultState } | null;
      needsSessionTransfer: boolean;
      sourceKeyring: KeyringManager | null;
      sourceSlip44: number | null;
      targetKeyring: KeyringManager | null;
    } = {
      sourceKeyring: null,
      sourceSlip44: null,
      targetKeyring: null,
      deferredSaveData: null,
      needsSessionTransfer: false,
    };

    try {
      // 🔥 FIX: Capture unlocked keyring reference BEFORE any state changes
      // This ensures we have a valid keyring to transfer session from
      if (isSwitchingSlip44) {
        const unlockedKeyringEntry = Array.from(this.keyrings.entries()).find(
          ([, kr]) => {
            try {
              return kr.isUnlocked();
            } catch (error) {
              console.warn(
                `[MainController] Error checking keyring unlock status:`,
                error
              );
              return false;
            }
          }
        );

        if (unlockedKeyringEntry) {
          const [sourceSlip44, unlockedKeyring] = unlockedKeyringEntry;
          stateTransaction.sourceKeyring = unlockedKeyring;
          stateTransaction.sourceSlip44 = sourceSlip44;
          stateTransaction.needsSessionTransfer = true;
        } else {
          console.warn(
            `[MainController] WARNING: Switching slip44 but no unlocked keyring found! This will fail.`
          );
        }
      }

      // Capture current vault state for deferred save (non-blocking)
      if (isSwitchingSlip44) {
        console.log(
          `[MainController] Switching keyring from slip44 ${activeSlip44} to ${slip44}`
        );

        // Create shallow copy of current state for deferred save (fast, relies on Redux immutability)
        const currentState = store.getState().vault;
        if (currentState && activeSlip44 !== null) {
          // Shallow copy - safe because Redux state updates are immutable
          // The old state tree remains unchanged after loadAndActivateSlip44Vault dispatches
          const vaultStateCopy = { ...currentState };
          stateTransaction.deferredSaveData = {
            slip44: activeSlip44,
            vaultState: vaultStateCopy,
          };
          // Preserve the source before any target awaits. Superseding a switch
          // must not lose unsaved source data; only wallet reset cancels this.
          this.performDeferredVaultSave(
            stateTransaction.deferredSaveData,
            walletStateGeneration
          );
        }

        // Load vault state for target slip44
        try {
          // CRITICAL FIX: Defer activeSlip44 update to ensure atomic state change
          // This prevents the race condition where activeSlip44 is updated before vault is loaded
          hasExistingVaultState = await loadAndActivateSlip44Vault(
            slip44,
            network,
            true, // Defer activeSlip44 update until after session transfer
            isCurrentSwitch
          );
          assertCurrentSwitch();
        } catch (vaultLoadError) {
          console.error(
            `[MainController] Failed to load vault for slip44 ${slip44}:`,
            vaultLoadError
          );
          // A failed target hydration is not the same as a missing target
          // vault. Continuing would create target accounts in the still-active
          // source vault and permanently mix slip44 account/asset state.
          throw vaultLoadError;
        }

        // Update vault state with correct network info
        // This is critical for slip44 switches where we load vault from storage
        // The loaded vault might have stale network info that needs updating
        store.dispatch(setNetworkChange({ activeNetwork: network }));
      }

      // Ensure the target keyring exists
      let targetKeyring = this.keyrings.get(slip44);
      let keyringWasJustCreated = false;

      if (
        isSwitchingSlip44 &&
        targetKeyring &&
        this.retiredPasskeyKeyrings?.has(targetKeyring)
      ) {
        targetKeyring = await this.createFreshTransferTarget(
          slip44,
          assertCurrentSwitch
        );
        keyringWasJustCreated = true;
      } else if (!targetKeyring) {
        console.log('[MainController] Creating new keyring on demand');
        targetKeyring = this.createKeyringOnDemand();
        keyringWasJustCreated = true;
        // Store the new keyring immediately so it's available for subsequent operations
        this.keyrings.set(slip44, targetKeyring);
      }

      stateTransaction.targetKeyring = targetKeyring;

      // Validate persisted identities before transferring the unlocked session.
      // A failed target must leave the source wallet and its metadata intact.
      if (hasExistingVaultState || !isSwitchingSlip44) {
        const targetVault = store.getState().vault;
        assertCompleteHDAccountData(targetVault.accounts.HDAccount);
        if (
          hasExistingVaultState &&
          Object.keys(targetVault.accounts.HDAccount).length === 0
        ) {
          assertEmptyHDAccountMetadata(targetVault);
        }
      }

      // 🔥 FIX: Transfer session using the source keyring reference we captured
      const needsSessionTransfer =
        isSwitchingSlip44 &&
        stateTransaction.needsSessionTransfer &&
        stateTransaction.sourceKeyring &&
        (!keyringWasJustCreated || !targetKeyring.isUnlocked());

      if (!targetKeyring) {
        throw new Error(`Failed to get keyring for slip44: ${slip44}`);
      }

      assertCurrentSwitch();
      // Handle session transfer if needed
      if (needsSessionTransfer && stateTransaction.sourceKeyring) {
        try {
          // Double-check source keyring is still valid before transfer
          if (!stateTransaction.sourceKeyring.isUnlocked()) {
            throw new Error(
              `Source keyring (slip44: ${stateTransaction.sourceSlip44}) became locked before session transfer!`
            );
          }

          const preparedTransfer =
            await stateTransaction.sourceKeyring.prepareSessionTransfer(
              targetKeyring,
              assertCurrentSwitch
            );
          preparedTransfer.transfer();
          (this.retiredPasskeyKeyrings ??= new WeakSet()).add(
            stateTransaction.sourceKeyring
          );

          // CRITICAL FIX: Only update activeSlip44 AFTER successful session transfer
          // This ensures atomic state change to prevent race conditions
          if (isSwitchingSlip44) {
            // A newer request may start after this pointer changes but before
            // this switch reaches persistence. Preserve the global-state commit
            // requirement for that request even if it stays on this slip44.
            this.isNetworkSwitchMainStateDirty = true;
            store.dispatch(setActiveSlip44(slip44));
          }
        } catch (error) {
          console.error(`[MainController] Error transferring session:`, error);
          throw new Error(
            `Failed to transfer session to new keyring: ${error.message}`
          );
        }
      } else if (!targetKeyring.isUnlocked()) {
        // If target keyring is not unlocked and we didn't transfer session
        if (isSwitchingSlip44) {
          // This is a critical error - we're switching keyrings but can't unlock the target
          console.error(
            `[MainController] No unlocked keyring found to transfer session from. Available keyrings: ${Array.from(
              this.keyrings.keys()
            )}`
          );
          throw new Error(
            `Target keyring for slip44 ${slip44} is locked. Please unlock the wallet first.`
          );
        }
        // For same slip44, the keyring should already be unlocked from previous operations
      }

      // A superseded switch may have transferred the sole session and committed
      // activeSlip44 before its first derivation finished. The next request must
      // finish that genuinely empty HD0 target before configuring its provider.
      const targetVault = store.getState().vault;
      assertCompleteHDAccountData(targetVault.accounts.HDAccount);
      const expectedSelection = targetVault.activeAccount;
      const selectedAccount =
        targetVault.accounts[expectedSelection.type]?.[expectedSelection.id];
      const shouldCreateFirstAccount =
        Object.keys(targetVault.accounts.HDAccount).length === 0 &&
        (needsSessionTransfer ||
          (!isSwitchingSlip44 &&
            targetVault.activeAccount.type === KeyringAccountType.HDAccount &&
            targetVault.activeAccount.id === 0));

      if (
        Object.keys(targetVault.accounts.HDAccount).length === 0 &&
        !shouldCreateFirstAccount &&
        (!selectedAccount ||
          selectedAccount.id !== expectedSelection.id ||
          typeof selectedAccount.address !== 'string' ||
          selectedAccount.address.trim() === '')
      ) {
        throw new AccountRecoveryRequiredError();
      }

      if (shouldCreateFirstAccount) {
        assertCurrentSwitch();
        this.assertCurrentWalletSession(switchGeneration, targetKeyring);
        assertEmptyHDAccountMetadata(targetVault);
        const account = await targetKeyring.createFirstAccount();
        assertCurrentSwitch();
        this.assertCurrentWalletSession(switchGeneration, targetKeyring);
        assertCompleteHDAccountData({ 0: account });
        // Never assign a delayed identity to newly arrived records or metadata.
        const currentVault = store.getState().vault;
        assertCompleteHDAccountData(currentVault.accounts.HDAccount);
        if (
          Object.keys(currentVault.accounts.HDAccount).length > 0 ||
          currentVault.activeAccount.type !== expectedSelection.type ||
          currentVault.activeAccount.id !== expectedSelection.id
        ) {
          throw new AccountRecoveryRequiredError();
        }
        assertEmptyHDAccountMetadata(currentVault);

        store.dispatch(
          createAccount({
            account,
            accountType: KeyringAccountType.HDAccount,
          })
        );
        store.dispatch(
          setActiveAccount({
            id: account.id,
            type: KeyringAccountType.HDAccount,
          })
        );
      }

      assertCurrentSwitch();
      const signerResult = await targetKeyring.setSignerNetwork(network);
      assertCurrentSwitch();
      if (!signerResult?.success) {
        throw new Error('Failed to configure the selected network');
      }

      // Ensure the keyring is stored in the map (might have been done earlier, but be sure)
      this.keyrings.set(slip44, targetKeyring);

      // Lock all other keyrings for security AFTER everything is complete
      // Await to guarantee hardware transports are fully released
      for (const [keyringSlip44, keyring] of this.keyrings.entries()) {
        assertCurrentSwitch();
        if (keyringSlip44 !== slip44 && keyring.isUnlocked()) {
          console.log(
            `[MainController] Locking non-active keyring for slip44: ${keyringSlip44}`
          );
          try {
            await keyring.lockWallet();
          } catch (lockErr) {
            console.warn(
              `[MainController] Failed to lock non-active keyring ${keyringSlip44}:`,
              lockErr
            );
          }
        }
      }
    } catch (error) {
      const sourceVault = stateTransaction.deferredSaveData;
      if (
        walletStateGeneration === this.walletStateGeneration &&
        isSwitchingSlip44 &&
        sourceVault &&
        restoreSourceVaultAfterUncommittedSwitch(
          sourceVault.slip44,
          sourceVault.vaultState
        )
      ) {
        console.warn(
          `[MainController] Restored source vault for slip44 ${sourceVault.slip44} after the target switch failed before commit`
        );
      }
      console.error('[MainController] Error in switchActiveKeyring:', error);
      throw error;
    }
  }

  private async createFreshTransferTarget(
    slip44: number,
    assertCurrent: () => void
  ): Promise<KeyringManager> {
    assertSynchronousEvmFeeGuard(assertCurrent);
    const previous = this.keyrings.get(slip44);
    if (previous) await previous.destroy();
    assertSynchronousEvmFeeGuard(assertCurrent);
    // The SDK permanently retires source device-unlock controls on transfer.
    // Returning to that chain requires a fresh recipient, never reactivated controls.
    const target = this.createKeyringOnDemand();
    this.keyrings.set(slip44, target);
    return target;
  }

  private createKeyringOnDemand(): KeyringManager {
    assertEvmSignedRecordSdk();
    const host = (this.keyringHost ??= createBrowserKeyringHost(
      chrome.storage.local,
      {
        readCredential: (pair) => {
          if (!this.localPasskeySdkPort)
            return Promise.reject(localPasskeyError());
          return this.localPasskeySdkPort.readCredential(pair);
        },
        writeCredential: (credential, check) => {
          if (!this.localPasskeySdkPort)
            return Promise.reject(localPasskeyError());
          return this.localPasskeySdkPort.writeCredential(credential, check);
        },
      }
    ));
    let controls: DeviceUnlockControls | undefined;
    const keyring = new KeyringManager(host, {
      signP2MRPayment: bindP2MRPaymentSigner(runSentryCrypto),
      ...bindRegtestShrincsPayment(runSentryCrypto, async (network, check) => {
        const guard = () => {
          check();
          const active = store.getState().vault.activeNetwork;
          if (
            active.kind !== 'syscoin' ||
            active.chainId !== 31337 ||
            active.slip44 !== 1 ||
            network.kind !== active.kind ||
            network.chainId !== active.chainId ||
            network.slip44 !== active.slip44 ||
            network.url !== active.url
          )
            throw new Error('Regtest SHRINCS network changed');
        };
        await this.withOwnedUtxoRead(
          { kind: 'status', url: network.url },
          guard,
          (read) => read.assertP2MRPaymentActive(REGTEST_SHRINCS_GENESIS)
        );
      }),
      receiveDeviceUnlock: (value) => {
        controls = value;
      },
      ledgerHost: getLedgerHost(),
      trezorHost: createTrezorWebExtensionHost({
        manifest: {
          appName: 'Pali Wallet',
          appUrl: 'https://paliwallet.com/',
          email: 'support@syscoin.org',
        },
        debug: false,
        coreMode: 'auto',
      }),
      captureEvmSubmission: (context) =>
        this.captureEvmSignedSubmission(keyring, context),
    });
    if (controls)
      (this.localPasskeyControls ??= new WeakMap()).set(keyring, controls);

    keyring.setVaultStateGetter(readKeyringVaultState);

    // Note: Session transfer is handled in switchActiveKeyring method
    // to avoid double transfers and ensure proper state management
    return keyring;
  }

  // Lock all keyrings - used when user explicitly locks wallet
  private lockAllKeyrings(): void {
    this.keyrings.forEach((keyring, slip44) => {
      try {
        if (keyring.isUnlocked()) {
          Promise.resolve(keyring.lockWallet()).catch((error) => {
            console.error(
              `[MainController] Error cleaning up locked keyring ${slip44}:`,
              error
            );
          });
        }

        // Clean up some Web3 provider listeners during normal lock to prevent accumulation
        // (but don't dispose of the entire provider - just remove listeners)
        if (
          keyring.ethereumTransaction &&
          keyring.ethereumTransaction.web3Provider
        ) {
          try {
            const provider = keyring.ethereumTransaction.web3Provider;
            if (typeof provider.removeAllListeners === 'function') {
              provider.removeAllListeners();
            }
          } catch (providerError) {
            console.warn(
              `[MainController] Error cleaning Web3 provider listeners for slip44 ${slip44}:`,
              providerError
            );
          }
        }
      } catch (error) {
        console.error(
          `[MainController] Error locking keyring for slip44 ${slip44}:`,
          error
        );
        // Continue with other keyrings even if one fails
      }
    });
  }

  private clearWalletSaveTimeout(): void {
    if (this.saveTimeout) clearTimeout(this.saveTimeout);
    this.saveTimeout = null;
    this.saveTimeoutIsScoped = false;
  }

  // Clear all pending timers to prevent memory leaks
  private clearAllTimers(): void {
    this.clearWalletSaveTimeout();

    // Clear all rapid polling timeouts
    this.activeRapidPolls.forEach((timeoutId) => {
      clearTimeout(timeoutId);
    });
    this.activeRapidPolls.clear();

    console.log('[MainController] Cleared all pending timers');
  }

  // Properly dispose of keyring instances to prevent memory leaks
  private disposeAllKeyrings(): void {
    clearRuntimeSLHDSAStates();
    const disposalErrors: Array<{ error: any; slip44: number }> = [];

    this.keyrings.forEach((keyring, slip44) => {
      try {
        console.log(`[MainController] Disposing keyring for slip44: ${slip44}`);

        // Lock the keyring first to clear session data
        try {
          if (keyring.isUnlocked()) {
            keyring.lockWallet();
          }
        } catch (lockError) {
          console.warn(
            `[MainController] Failed to lock keyring ${slip44} during disposal:`,
            lockError
          );
          // Continue with disposal even if lock fails
        }
        // Clean up Web3 providers if they exist
        if (
          keyring.ethereumTransaction &&
          keyring.ethereumTransaction.web3Provider
        ) {
          try {
            const provider = keyring.ethereumTransaction.web3Provider;

            // Remove all listeners from Web3 provider
            if (provider && typeof provider.removeAllListeners === 'function') {
              try {
                provider.removeAllListeners();
                console.log(
                  `[MainController] Removed Web3 provider listeners for slip44 ${slip44}`
                );
              } catch (listenerError) {
                console.warn(
                  `[MainController] Failed to remove Web3 provider listeners for slip44 ${slip44}:`,
                  listenerError
                );
              }
            } else if (provider && provider._events) {
              // Fallback: Try to clear events object directly for providers that don't have removeAllListeners
              try {
                provider._events = {};
                console.log(
                  `[MainController] Cleared _events for Web3 provider slip44 ${slip44}`
                );
              } catch (eventError) {
                console.warn(
                  `[MainController] Could not clear events for slip44 ${slip44}:`,
                  eventError
                );
              }
            }

            // Destroy provider if it has a destroy method
            if (typeof provider.destroy === 'function') {
              try {
                provider.destroy();
                console.log(
                  `[MainController] Destroyed Web3 provider for slip44 ${slip44}`
                );
              } catch (destroyError) {
                console.warn(
                  `[MainController] Failed to destroy Web3 provider for slip44 ${slip44}:`,
                  destroyError
                );
              }
            }

            // Clear the provider reference
            keyring.ethereumTransaction.web3Provider = null;
          } catch (providerError) {
            console.error(
              `[MainController] Error disposing Web3 provider for slip44 ${slip44}:`,
              providerError
            );
            disposalErrors.push({ slip44, error: providerError });
          }
        }

        // Clear any event listeners if keyring extends EventEmitter
        try {
          if (
            keyring &&
            typeof (keyring as any).removeAllListeners === 'function'
          ) {
            (keyring as any).removeAllListeners();
            console.log(
              `[MainController] Removed event listeners for keyring slip44 ${slip44}`
            );
          }
        } catch (listenerError) {
          console.error(
            `[MainController] Failed to remove listeners for keyring ${slip44}:`,
            listenerError
          );
          disposalErrors.push({ slip44, error: listenerError });
        }

        // Clear any remaining references
        if (keyring.syscoinTransaction) {
          keyring.syscoinTransaction = null;
        }
        if (keyring.ethereumTransaction) {
          keyring.ethereumTransaction = null;
        }

        console.log(
          `[MainController] Successfully disposed keyring for slip44: ${slip44}`
        );
      } catch (error) {
        console.error(
          `[MainController] Error disposing keyring for slip44 ${slip44}:`,
          error
        );
        disposalErrors.push({ slip44, error });
      }
    });

    // Clear the keyrings map after disposal
    this.keyrings.clear();
    console.log('[MainController] Cleared all keyrings from memory');

    // Log summary of disposal errors if any occurred
    if (disposalErrors.length > 0) {
      console.error(
        `[MainController] Keyring disposal completed with ${disposalErrors.length} errors:`,
        disposalErrors
      );
    } else {
      console.log('[MainController] All keyrings disposed successfully');
    }
  }

  private utxoWalletReviewMessage(
    scope: string,
    review: UtxoFeeReview,
    envelope: PsbtEnvelope
  ) {
    return new TextEncoder().encode(
      JSON.stringify([
        scope,
        review.feeSatoshis,
        review.unsignedHash,
        envelope.psbt,
        envelope.assets,
      ])
    );
  }

  private async attestUtxoWalletReview(
    scope: string,
    review: UtxoFeeReview,
    envelope: PsbtEnvelope
  ): Promise<UtxoWalletFeeReview> {
    this.utxoWalletReviewKey ??= crypto.subtle.generateKey(
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign', 'verify']
    );
    const signature = await crypto.subtle.sign(
      'HMAC',
      await this.utxoWalletReviewKey,
      this.utxoWalletReviewMessage(scope, review, envelope)
    );
    return Object.freeze({
      ...review,
      approvalTag: Buffer.from(signature).toString('hex'),
    });
  }

  private async assertUtxoWalletReview(
    scope: string,
    review: UtxoWalletFeeReview | undefined,
    envelope: PsbtEnvelope
  ): Promise<void> {
    if (
      !review ||
      !this.utxoWalletReviewKey ||
      !(await crypto.subtle.verify(
        'HMAC',
        await this.utxoWalletReviewKey,
        Uint8Array.from(Buffer.from(review.approvalTag, 'hex')),
        this.utxoWalletReviewMessage(scope, review, envelope)
      ))
    )
      throw Object.assign(new Error(UTXO_SIGNING_CONTEXT_CHANGED), {
        code: UTXO_SIGNING_CONTEXT_CHANGED,
        transactionNotBroadcast: true,
      });
  }

  // Protect linked collateral during selection as well as at the signing boundary.
  public async getEstimateSysTransactionFee(
    params: Parameters<
      KeyringManager['syscoinTransaction']['getEstimateSysTransactionFee']
    >[0],
    authority?: UtxoDappSigningAuthority,
    onFundingProgress?: (completed: number, total: number) => void
  ) {
    const signing = this.captureUtxoSigningContext(undefined, authority);
    signing.assertSoftwareSpend([]);
    const collateral = await this.getProtectedSentryOutpoints();
    signing.assertCurrent();
    const owner = this.utxoRecordOwner(
      store.getState().vault.activeNetwork,
      signing.context.account
    );
    const journal = await this.getRetainedUtxoRecords().fundingExclusions(
      { keyring: signing.keyring, assertCurrent: signing.assertCurrent },
      owner
    );
    signing.assertCurrent();
    const excludedOutpoints = unionUtxoExclusions(
      collateral,
      journal.outpoints
    );
    return signing.withRead(async (read) => {
      const result = await signing.transactions
        .getEstimateSysTransactionFee({ ...params, excludedOutpoints }, read)
        .catch((error) => {
          read.assertCurrent();
          if (
            params.nativeSweep === true &&
            journal.submitted.size > 0 &&
            error?.error === true &&
            error.code === 'INSUFFICIENT_FUNDS' &&
            Array.isArray(error.excludedNativeOutpoints)
          ) {
            if (
              error.excludedNativeOutpoints.some((point: string) =>
                journal.submitted.has(point)
              )
            )
              throw utxoNetworkCatchingUpError();
          }
          throw error;
        });
      read.assertCurrent();
      if (!result?.psbt) return result;
      const envelope = capturePsbtEnvelope(result.psbt);
      const { psbt, summary } = await this.verifySyscoinPsbt(
        envelope,
        read,
        onFundingProgress
      );
      read.assertCurrent();
      signing.assertSoftwareSpend(summary.inputScripts, psbt.txOutputs);
      await this.assertNoSentryCollateralInputs(psbt);
      read.assertCurrent();
      this.assertOrdinaryUtxoInputsCurrent(psbt, signing.context);
      // The builder reports a numeric fee derived from the funding snapshot.
      // Never display or authorize it if authenticated prevouts disagree.
      assertUtxoBuilderFee(result.fee, summary.feeSatoshis);
      const utxoFeeReview = await this.attestUtxoWalletReview(
        signing.walletReviewScope,
        createUtxoTransactionBinding(
          psbt,
          summary.feeSatoshis,
          read.assertCurrent
        ).review,
        envelope
      );
      signing.assertWalletReviewCurrent();
      return { ...result, psbt: envelope, utxoFeeReview };
    });
  }

  public get ethereumTransaction() {
    this.assertWalletReadyForSigning();
    return this.getActiveKeyring().ethereumTransaction;
  }

  // Additional public methods for UX access (used by controllerEmitter)
  public validateZprv(zprv: string, targetNetwork?: any) {
    return this.getActiveKeyring().validateZprv(zprv, targetNetwork);
  }

  public validateWif(wif: string, targetNetwork?: any) {
    return (this.getActiveKeyring() as any).validateWif(wif, targetNetwork);
  }

  public async previewP2MRPaymentBackup(encoded: string) {
    const { keyring, assertCurrent } = this.accountMutationContext();
    const network = store.getState().vault.activeNetwork;
    const result = encoded.startsWith('sysshrincsdev1:')
      ? await keyring.previewRegtestShrincsPaymentBackup(encoded)
      : await keyring.previewP2MRPaymentBackup(encoded);
    assertCurrent();
    if (store.getState().vault.activeNetwork !== network)
      throw new Error('Account import network changed. Please retry.');
    return { address: result.address };
  }

  public getChangeAddress(id: number) {
    return this.withUtxoAddressRead(id, (keyring, read) =>
      keyring.getChangeAddress(id, read)
    );
  }

  public getCurrentAddressPubkey(id: number, isChangeAddress: boolean) {
    return this.withUtxoAddressRead(id, (keyring, read) =>
      keyring.getPubkey(id, isChangeAddress, read)
    );
  }

  public getBip32Path(id: number, isChangeAddress: boolean) {
    return this.withUtxoAddressRead(id, (keyring, read) =>
      keyring.getBip32Path(id, isChangeAddress, read)
    );
  }

  private withUtxoAddressRead<T>(
    id: number,
    operation: (
      keyring: KeyringManager,
      read: ReturnType<typeof createOwnedUtxoBlockbookRead>
    ) => Promise<T>
  ): Promise<T> {
    const owner = this.captureUtxoSigningContext();
    if (id !== owner.context.account.id)
      throw new Error(UTXO_SIGNING_CONTEXT_CHANGED);
    return owner.withRead((read) => operation(owner.keyring, read));
  }

  private async updateUtxoReceivingAddress(): Promise<string> {
    const owner = this.captureUtxoSigningContext();
    const { id, type } = owner.context.account;
    const address = await owner.withRead((read) =>
      owner.keyring.updateReceivingAddress(read)
    );
    owner.assertWalletReviewCurrent();
    store.dispatch(
      setAccountPropertyByIdAndType({
        id,
        type,
        property: 'address',
        value: address,
      })
    );
    return address;
  }

  public async getSeed(pwd: string) {
    this.assertWalletReadyForSigning();
    const generation = this.walletSessionGeneration;
    return this.authenticationMutex.runExclusive(() =>
      this.getSeedForCurrentSession(pwd, generation)
    );
  }

  private getSentryController(): Promise<SentryController> {
    if (!this.sentryController) {
      this.sentryController = import(
        /* webpackChunkName: "sentry-controller" */ './sentry'
      )
        .then(
          ({ SentryController: SentryControllerConstructor }) =>
            new SentryControllerConstructor({
              captureScope: () => this.captureSentryWalletScope(),
              captureApprovalScope: (origin) => {
                const assertGrant =
                  getController().dapp.captureApproval(origin);
                const scope = this.captureSentryWalletScope();
                const { vault } = store.getState();
                const grant = getController().dapp.get(origin);
                if (
                  !vault.isBitcoinBased ||
                  vault.activeNetwork.kind !== INetworkType.Syscoin ||
                  grant?.accountId !== vault.activeAccount.id ||
                  grant.accountType !== vault.activeAccount.type
                )
                  throw new Error(
                    'The connected account is no longer selected'
                  );
                return {
                  ...scope,
                  assertRequestCurrent: () => {
                    assertGrant();
                    if (
                      this.captureSentryWalletScope().identity !==
                      scope.identity
                    )
                      throw new Error(
                        'Wallet account, network or session changed. Start the Sentry operation again.'
                      );
                  },
                };
              },
              getSeed: (password) => this.getSeed(password),
              ownsCollateral: (outpoint, scope) =>
                this.ownsSentryCollateral(outpoint, scope),
              hasWalletAuthority: async (address, scope) =>
                this.canSignSentryWalletAuthority(address, scope),
              resolveWalletAuthority: (params, scope) =>
                this.resolveSentryWalletAuthority(params, scope),
              resolveVotingAuthority: (params, scope) =>
                this.resolveSentryWalletAuthority(params, scope, 'voting'),
            })
        )
        .catch((error) => {
          this.sentryController = undefined;
          throw error;
        });
    }
    return this.sentryController;
  }

  private captureSentryWalletScope(): SentryWalletScope {
    this.assertWalletReadyForSigning();
    const { vault, vaultGlobal } = store.getState();
    const rootPublicIdentity = vault.accounts.HDAccount?.[0]?.xpub;
    if (!rootPublicIdentity)
      throw new Error('Unlock a seeded wallet to manage Sentry keys');
    const account =
      vault.accounts[vault.activeAccount.type]?.[vault.activeAccount.id];
    return {
      ...(usesP2MRPaymentSigner(
        vault.activeAccount.type,
        account,
        vault.activeNetwork
      ) && {
        selectedPaymentAddress: account.address,
      }),
      rootPublicIdentity,
      network: vault.activeNetwork,
      identity: JSON.stringify({
        rootPublicIdentity,
        session: this.walletSessionGeneration,
        slip44: vaultGlobal.activeSlip44,
        account: vault.activeAccount,
        network: vault.activeNetwork,
      }),
    };
  }

  public async getSentrySettings() {
    return (await this.getSentryController()).getSettings();
  }
  public async saveSentrySettings(params: {
    maxFeeSatoshis: string;
    password: string;
    serviceUrl: string;
  }) {
    return (await this.getSentryController()).saveSettings(params);
  }
  public async importSentryKey(params: {
    label: string;
    ownerMaster?: true;
    password: string;
    role?: SentryAuthorityRole;
    scheme: SentryAuthorityScheme;
    secretKey: string;
  }) {
    return (await this.getSentryController()).importKey(params);
  }
  public async removeSentryKey(params: { id: string; password: string }) {
    return (await this.getSentryController()).removeKey(params);
  }
  public async importSentryKeys(params: {
    entries: Array<{ label: string; secretKey: string }>;
    ownerMaster?: true;
    password: string;
    role?: SentryAuthorityRole;
    scheme: SentryAuthorityScheme;
  }) {
    return (await this.getSentryController()).importKeys(params);
  }
  public async releaseSentryCollateral(params: {
    acknowledgeNodeStops: boolean;
    password: string;
    reservation: import('utils/sentry/collateral').SentryCollateralReservation;
  }) {
    return (await this.getSentryController()).releaseCollateral(params);
  }
  public async prepareSentryOperation(
    request: unknown,
    origin: string,
    lifetime: SentryRequestLifetime
  ) {
    return (await this.getSentryController()).prepare(
      request,
      origin,
      lifetime
    );
  }
  public async prepareSentryVote(
    request: unknown,
    origin: string,
    lifetime: SentryRequestLifetime
  ) {
    return (await this.getSentryController()).votes.prepare(
      request,
      origin,
      lifetime
    );
  }
  public async getSentryVoteApproval(id: string) {
    return (await this.getSentryController()).votes.getApproval(id);
  }
  public async signSentryVoteApproval(params: {
    id: string;
    password: string;
  }) {
    return (await this.getSentryController()).votes.sign(params);
  }
  public async cancelSentryVoteApproval(id: string) {
    return (await this.getSentryController()).votes.cancel(id);
  }
  public async prepareSentryLink(request: unknown, origin: string) {
    return (await this.getSentryController()).prepareLink(request, origin);
  }
  public async getSentryLinkApproval(id: string) {
    return (await this.getSentryController()).getLinkApproval(id);
  }
  public async approveSentryLink(id: string) {
    return (await this.getSentryController()).approveLink(id);
  }
  public async cancelSentryLink(id: string) {
    return (await this.getSentryController()).cancelLink(id);
  }
  public async getSentryApproval(id: string) {
    return (await this.getSentryController()).getApproval(id);
  }
  public async captureSentryFeeDisclosure(id: string) {
    const controller = await this.getSentryController();
    return Object.freeze({
      disclose: () => controller.publishFeeAuthorization(id),
      retire: () => controller.cancel(id),
    });
  }
  public async cancelSentryApproval(id: string) {
    return (await this.getSentryController()).cancel(id);
  }
  public async signSentryApproval(params: {
    authorizationId?: SentryRequiredAuthorization['id'];
    id: string;
    keyId: string;
    password: string;
  }) {
    return (await this.getSentryController()).sign(params);
  }

  private async getSeedForCurrentSession(pwd: string, generation: number) {
    // This pre-admitted export owns authenticationMutex; setup cannot begin
    // its reset until it finishes. Session checks still reject a later lock.
    this.assertCurrentWalletSession(generation);
    const walletStateGeneration = this.walletStateGeneration;
    const keyring = this.getActiveKeyring();
    // Check rate limiting before password validation
    const remainingLockout = await this.checkRateLimit();
    if (remainingLockout > 0) {
      this.assertCurrentWalletSession(generation, keyring);
      throw new PasswordCooldownError(remainingLockout);
    }

    try {
      const seed = await keyring.getSeed(pwd);
      this.assertCurrentWalletSession(generation, keyring);
      // Reset rate limit on success
      await this.resetRateLimit();
      this.assertCurrentWalletSession(generation, keyring);
      return seed;
    } catch (error) {
      // Record failed attempt if it's a password error
      if (
        error.message === INVALID_PASSWORD_ERROR &&
        walletStateGeneration === this.walletStateGeneration
      ) {
        await this.recordFailedAttempt();
      }
      throw error;
    }
  }

  public async getPrivateKeyByAccountId(
    id: number,
    accountType: any,
    pwd: string
  ) {
    this.assertWalletReadyForSigning();
    const generation = this.walletSessionGeneration;
    return this.authenticationMutex.runExclusive(() =>
      this.getPrivateKeyForCurrentSession(id, accountType, pwd, generation)
    );
  }

  private async getPrivateKeyForCurrentSession(
    id: number,
    accountType: any,
    pwd: string,
    generation: number
  ) {
    this.assertCurrentWalletSession(generation);
    const walletStateGeneration = this.walletStateGeneration;
    const keyring = this.getActiveKeyring();
    // Check rate limiting before password validation
    const remainingLockout = await this.checkRateLimit();
    if (remainingLockout > 0) {
      throw new Error(
        `Too many failed attempts. Please wait ${remainingLockout} seconds before trying again.`
      );
    }

    try {
      const privateKey = await keyring.getPrivateKeyByAccountId(
        id,
        accountType,
        pwd
      );
      this.assertCurrentWalletSession(generation, keyring);
      // Reset rate limit on success
      await this.resetRateLimit();
      this.assertCurrentWalletSession(generation, keyring);
      return privateKey;
    } catch (error) {
      // Record failed attempt if it's a password error
      if (
        error.message === INVALID_PASSWORD_ERROR &&
        walletStateGeneration === this.walletStateGeneration
      ) {
        await this.recordFailedAttempt();
      }
      throw error;
    }
  }

  public getActiveAccount() {
    return this.getActiveKeyring().getActiveAccount();
  }

  public createNewSeed(
    wordCount: number = DEFAULT_GENERATED_PHRASE_WORD_COUNT
  ) {
    if (!isRecoveryPhraseWordCount(wordCount)) {
      throw new RangeError('Unsupported BIP39 word count');
    }
    const phrase = this.getActiveKeyring().createNewSeed(wordCount);
    if (typeof phrase !== 'string' || phrase.split(' ').length !== wordCount) {
      throw new Error(
        'Generated phrase does not match the requested word count'
      );
    }
    return phrase;
  }

  /**
   * Get remaining lockout time in seconds (for UI display)
   * Returns 0 if not locked out
   */
  public async getRemainingLockoutTime(): Promise<number> {
    return await this.checkRateLimit();
  }

  // =============================================
  // Rate Limiting Persistence Methods
  // =============================================

  /**
   * Load rate limiting state from persistent storage
   * This ensures rate limits survive browser restarts
   */
  private async loadRateLimitState(): Promise<void> {
    if (this.rateLimitInitialized) return;

    try {
      const stored = await chromeStorage.getItem(this.RATE_LIMIT_STORAGE_KEY);
      // A committed recovery can reset authentication while this read waits.
      if (this.rateLimitInitialized) return;
      if (stored && typeof stored === 'object') {
        const { failedAttempts, lastFailedTime } = stored as {
          failedAttempts: number;
          lastFailedTime: number;
        };
        this.failedUnlockAttempts = failedAttempts || 0;
        this.lastFailedUnlockTime = lastFailedTime || 0;

        // Check if lockout has expired and reset if so
        const now = Date.now();
        if (this.failedUnlockAttempts >= this.MAX_FAILED_ATTEMPTS) {
          const timeSinceLastFailed = now - this.lastFailedUnlockTime;
          if (timeSinceLastFailed >= this.LOCKOUT_DURATION) {
            // Reset expired lockout
            this.failedUnlockAttempts = 0;
            this.lastFailedUnlockTime = 0;
            await this.saveRateLimitState();
          }
        }
      }
      this.rateLimitInitialized = true;
    } catch (error) {
      console.warn('[MainController] Failed to load rate limit state:', error);
      this.rateLimitInitialized = true;
    }
  }

  /**
   * Save rate limiting state to persistent storage
   */
  private async saveRateLimitState(): Promise<void> {
    try {
      await chromeStorage.setItem(this.RATE_LIMIT_STORAGE_KEY, {
        failedAttempts: this.failedUnlockAttempts,
        lastFailedTime: this.lastFailedUnlockTime,
      });
    } catch (error) {
      console.warn('[MainController] Failed to save rate limit state:', error);
    }
  }

  /**
   * Check if currently locked out due to too many failed attempts
   * Returns remaining lockout time in seconds, or 0 if not locked out
   */
  private async checkRateLimit(): Promise<number> {
    await this.loadRateLimitState();

    if (this.failedUnlockAttempts >= this.MAX_FAILED_ATTEMPTS) {
      const now = Date.now();
      const timeSinceLastFailed = now - this.lastFailedUnlockTime;
      if (timeSinceLastFailed < this.LOCKOUT_DURATION) {
        return Math.ceil((this.LOCKOUT_DURATION - timeSinceLastFailed) / 1000);
      } else {
        // Reset after lockout period
        this.failedUnlockAttempts = 0;
        this.lastFailedUnlockTime = 0;
        await this.saveRateLimitState();
      }
    }
    return 0;
  }

  /**
   * Record a failed password attempt
   */
  private async recordFailedAttempt(): Promise<void> {
    this.failedUnlockAttempts++;
    this.lastFailedUnlockTime = Date.now();
    await this.saveRateLimitState();
  }

  /**
   * Reset rate limiting on successful authentication
   */
  private resetRateLimitState(): void {
    this.failedUnlockAttempts = 0;
    this.lastFailedUnlockTime = 0;
    this.rateLimitInitialized = true;
  }

  private async resetRateLimit(): Promise<void> {
    this.resetRateLimitState();
    await this.saveRateLimitState();
  }

  // =============================================
  // End Rate Limiting Methods
  // =============================================

  private assertCurrentWalletSession(
    generation: number,
    keyring?: KeyringManager
  ) {
    if (
      walletPersistenceGate.blocked ||
      generation !== this.walletSessionGeneration ||
      (keyring &&
        (keyring !== this.getActiveKeyring() || !keyring.isUnlocked()))
    ) {
      throw new Error(WALLET_SESSION_CHANGED_ERROR);
    }
  }

  public setPrivateVaultNoteReader(reader: IPrivacyNoteReader): void {
    this.privateVaultNoteReader = reader;
  }

  public setPrivacySnapshotReader(reader: IPrivacySnapshotReader): void {
    this.privacySnapshotReader = reader;
  }

  private capturePrivateVaultSession(): IPrivateVaultSession {
    if (this.getWalletSetupStatus())
      throw new Error('privacy_vault_unavailable');
    const generation = this.walletSessionGeneration;
    const keyring = this.getActiveKeyring();
    if (!keyring.isUnlocked()) throw new Error('privacy_vault_locked');
    return createPrivateVaultSession({
      generation,
      keyring,
      assertCurrent: () => {
        if (this.getWalletSetupStatus())
          throw new Error('privacy_vault_session_changed');
        try {
          this.assertCurrentWalletSession(generation, keyring);
        } catch {
          throw new Error('privacy_vault_session_changed');
        }
      },
    });
  }

  private capturePrivateVaultAcknowledgementSession(
    session: IPrivateVaultSession
  ): IPrivateVaultSession {
    session.assertCurrent();
    const keyring = this.getActiveKeyring();
    if (session.keyring !== keyring)
      throw new Error('privacy_vault_session_changed');
    const assertUnlocked = keyring.captureUnlockedSessionGuard();
    const walletGeneration = this.walletStateGeneration;
    const assertCurrent = () => {
      assertSynchronousEvmFeeGuard(assertUnlocked);
      if (
        this.getWalletSetupStatus() ||
        walletGeneration !== this.walletStateGeneration ||
        keyring !== this.getActiveKeyring()
      )
        throw new Error('privacy_vault_session_changed');
    };
    assertCurrent();
    return createPrivateVaultSession({
      generation: session.generation,
      keyring,
      assertCurrent,
    });
  }

  private advanceWalletSession(): void {
    this.walletSessionGeneration += 1;
    this.activeSelectedBalanceReads?.forEach((owner) => owner.abort());
    this.activeFiatReads?.forEach((owner) => owner.abort());
    this.localPasskeyControllers?.forEach((controller) => {
      void controller.dispose();
    });
    this.smartOwnerInvalidators?.forEach((retire) => retire());
    this.postSwitchHistorySave = undefined;
    this.activeUtxoReads?.forEach((operation) => operation.abort());
    this.activeUtxoSpends?.clear();
    if (store.getState().vaultGlobal?.utxoActivityReplacements)
      store.dispatch(setUtxoActivityReplacements(undefined));
    this.utxoFeeCache = undefined;
    this.retainedEvmRecords = undefined;
    utxoRecordsByWallet.delete(this);
    // Revoke decoded file staging synchronously, before a lock or account switch
    // can yield. A pending KDF can finish only into a revoked operation.
    this.noteBackupInvalidators?.forEach((invalidate) => invalidate());
  }

  private getNoteBackupController(): Promise<Readonly<INoteBackupController>> {
    if (!this.noteBackupController) {
      this.noteBackupController = Promise.all([
        import(/* webpackChunkName: "note-backup" */ './noteBackup'),
        this.getPrivateVaultController(),
      ])
        .then(([{ createExtensionNoteBackupController }, vault]) =>
          createExtensionNoteBackupController({
            vault,
            captureSession: () => this.capturePrivateVaultSession(),
            crypto: globalThis.crypto,
            monotonicNow: () => performance.now(),
            randomId: () => crypto.randomUUID(),
            scheduleExpiry: (expire, delay) => {
              const timer = setTimeout(expire, delay);
              return () => clearTimeout(timer);
            },
            subscribeInvalidation: (invalidate) => {
              this.noteBackupInvalidators ??= new Set();
              this.noteBackupInvalidators.add(invalidate);
              return () => this.noteBackupInvalidators?.delete(invalidate);
            },
          })
        )
        .catch(() => {
          this.noteBackupController = undefined;
          throw new Error('BACKUP_UNAVAILABLE');
        });
    }
    return this.noteBackupController;
  }

  private async useNoteBackup<T>(
    operation: (controller: Readonly<INoteBackupController>) => Promise<T>
  ): Promise<T> {
    const session = this.capturePrivateVaultSession();
    const controller = await this.getNoteBackupController();
    session.assertCurrent();
    const result = await operation(controller);
    session.assertCurrent();
    return result;
  }

  public beginNoteBackup() {
    return this.useNoteBackup((controller) => controller.begin());
  }

  public async cancelNoteBackup(id: string): Promise<void> {
    // Cancellation remains available after locking, and cannot create a service
    // or disturb an unrelated operation in another extension page.
    const controller = await this.noteBackupController;
    await controller?.cancel(id);
  }

  public exportEncryptedNoteBackup(
    id: string,
    walletPassword: string,
    backupPassword: string
  ) {
    return this.useNoteBackup((controller) =>
      controller.exportEncrypted(id, walletPassword, backupPassword)
    );
  }

  public prepareNoteBackupImport(
    id: string,
    file: string,
    backupPassword: string
  ) {
    return this.useNoteBackup((controller) =>
      controller.prepareImport(id, file, backupPassword)
    );
  }

  public commitNoteBackupImport(id: string, walletPassword: string) {
    return this.useNoteBackup((controller) =>
      controller.commitImport(id, walletPassword)
    );
  }

  public readNoteBackupCommitReceipt(id: string) {
    return this.useNoteBackup((controller) => controller.readCommitReceipt(id));
  }

  public verifyNoteBackupExport(
    id: string,
    file: string,
    backupPassword: string
  ) {
    return this.useNoteBackup((controller) =>
      controller.verifyExport(id, file, backupPassword)
    );
  }

  private getPrivateVaultController(): Promise<
    IPrivateVaultController &
      IPrivateVaultDepositController &
      IPrivateVaultWithdrawalController &
      IPrivateVaultRestoreController
  > {
    if (!this.privateVaultController) {
      this.privateVaultController = import(
        /* webpackChunkName: "private-vault" */ './privateVault'
      )
        .then(({ createPrivateVaultController }) =>
          createPrivateVaultController(
            {
              captureSession: () => this.capturePrivateVaultSession(),
              prepareCompletionProof: (
                identity,
                withdrawal,
                session,
                selection
              ) =>
                this.preparePrivateVaultCompletionProof(
                  identity,
                  withdrawal,
                  session,
                  selection
                ),
              readNote: (identity) =>
                this.privateVaultNoteReader
                  ? this.privateVaultNoteReader(identity)
                  : Promise.resolve({ phase: 'waiting' }),
              authenticate: (password, session, reveal) => {
                if (typeof password !== 'string')
                  return Promise.reject(new Error('privacy_vault_unavailable'));
                return this.authenticatePrivateVault(password, session, reveal);
              },
            },
            {
              readPrivateNonceResetGeneration: (payer, session) =>
                this.getRetainedEvmRecords().readPrivateNonceResetGeneration(
                  session,
                  payer
                ),
            }
          )
        )
        .catch(() => {
          this.privateVaultController = undefined;
          throw new Error('privacy_vault_unavailable');
        });
    }
    return this.privateVaultController;
  }

  private async usePrivateVault<T>(
    operation: (vault: IPrivateVaultController) => Promise<T>,
    session = this.capturePrivateVaultSession()
  ): Promise<T> {
    const vault = await this.getPrivateVaultController();
    session.assertCurrent();
    const result = await operation(vault);
    session.assertCurrent();
    return result;
  }

  private withdrawalLifetime(): string {
    this.unsignedWithdrawalRuntime ??= crypto.randomUUID();
    return `${this.unsignedWithdrawalRuntime}:${this.walletSessionGeneration}`;
  }

  private async reconcileKnownUnbroadcast() {
    if (!this.knownUnbroadcast?.size) return;
    try {
      const session = this.capturePrivateVaultSession();
      const current = this.capturePrivacyDepositContext();
      const profileId = await session.keyring.getPrivateRecordProfileId();
      session.assertCurrent();
      current.assertCurrent();
      for (const [id, pending] of this.knownUnbroadcast) {
        try {
          const expected = pending.context,
            actual = current.context;
          if (
            pending.walletStateGeneration !== this.walletStateGeneration ||
            pending.profileId !== profileId ||
            expected.slip44 !== actual.slip44 ||
            expected.chainId !== actual.chainId ||
            expected.rpcUrl !== actual.rpcUrl ||
            expected.account.id !== actual.account.id ||
            expected.account.type !== actual.account.type ||
            expected.account.address.toLowerCase() !==
              actual.account.address.toLowerCase()
          )
            continue;
          const vault = await this.getPrivateVaultController();
          current.assertCurrent();
          await vault.clearKnownUnbroadcastWithdrawal(
            pending.noteId,
            pending.intentId,
            pending.attemptHash,
            pending.profileId,
            session,
            current.assertCurrent
          );
          this.knownUnbroadcast.delete(id);
        } catch {
          /* A stale journal does not block independent attempts. */
        }
      }
    } catch {
      /* Retain only while this worker can prove no send was entered. */
    }
  }

  // Only invoked by the explicit user-confirmed clear action. Keep the
  // configured RPC, account, provider and wallet session bound through proof
  // preparation and the vault's later pre-write revalidation.
  private async preparePrivateVaultCompletionProof(
    identity: IClassicNoteIdentity,
    withdrawal: IPrivacyWithdrawalJournal,
    session: IPrivateVaultSession,
    selection?: PrivateVaultArchiveSelection
  ): Promise<{ revalidate: () => Promise<void> }> {
    session.assertCurrent();
    const state = store.getState();
    const ref = state.vault.activeAccount;
    const account = state.vault.accounts[ref.type]?.[ref.id];
    const network = state.vault.activeNetwork;
    if (
      state.vault.isBitcoinBased ||
      network.kind !== 'ethereum' ||
      network.chainId !== 1 ||
      typeof network.url !== 'string' ||
      !account?.address ||
      !/^0x[0-9a-fA-F]{40}$/.test(account.address) ||
      this.isNetworkSwitching ||
      this.isAccountSwitching
    )
      throw new Error('privacy_spent_proof_unavailable');
    const rpcUrl = network.url;
    const accountType = ref.type,
      accountId = ref.id,
      address = account.address.toLowerCase();
    const slip44 = state.vaultGlobal.activeSlip44;
    const walletGeneration = this.walletStateGeneration;
    const networkGeneration = this.networkRequestGeneration;
    const provider = this.ethereumTransaction.web3Provider;
    const assertCurrent = () => {
      session.assertCurrent();
      const now = store.getState(),
        selected = now.vault.activeAccount;
      const active = now.vault.accounts[selected.type]?.[selected.id];
      if (
        walletGeneration !== this.walletStateGeneration ||
        networkGeneration !== this.networkRequestGeneration ||
        this.isNetworkSwitching ||
        this.isAccountSwitching ||
        now.vault.isBitcoinBased ||
        now.vault.activeNetwork.kind !== 'ethereum' ||
        now.vault.activeNetwork.chainId !== 1 ||
        now.vault.activeNetwork.url !== rpcUrl ||
        now.vaultGlobal.activeSlip44 !== slip44 ||
        selected.type !== accountType ||
        selected.id !== accountId ||
        active?.address?.toLowerCase() !== address ||
        this.ethereumTransaction.web3Provider !== provider
      )
        throw new Error('privacy_spent_proof_unavailable');
    };
    const [
      { prepareSpentCompletion, spentCompletionWithdrawals },
      { readCompletionRpc },
      { getPrivacyPool },
    ] = await Promise.all([
      import(
        /* webpackChunkName: "private-vault" */ 'utils/privacy/spentCompletion'
      ),
      import(/* webpackChunkName: "private-vault" */ 'utils/privacy/client'),
      import(/* webpackChunkName: "private-vault" */ 'utils/privacy/registry'),
    ]);
    assertCurrent();
    return prepareSpentCompletion({
      poolAddress: getPrivacyPool(identity.poolId).address,
      nullifierHash: identity.nullifierHash,
      ...spentCompletionWithdrawals(withdrawal, selection),
      assertCurrent,
      rpc: (method, params, signal) =>
        readCompletionRpc(rpcUrl, method, params, signal),
    });
  }

  public clearPrivateVaultCompletedNotes(
    ids: string[],
    selection?: PrivateVaultArchiveSelection
  ) {
    return this.usePrivateVault((vault) =>
      vault.clearCompletedNotes(ids, selection)
    );
  }

  public getArchivedPrivateVaultNotes() {
    return this.usePrivateVault((vault) => vault.getArchivedNotes());
  }

  public restoreArchivedPrivateVaultNote(
    id: string,
    password: WalletAuthentication
  ) {
    return this.usePrivateVault((vault) =>
      vault.restoreArchivedNote(id, password)
    );
  }

  public clearPrivateVaultArchive(password: WalletAuthentication) {
    return this.usePrivateVault((vault) => vault.clearArchive(password));
  }

  private async pendingPrivacyWithdrawalNotes(
    context: IPrivacyDepositSession,
    session: IPrivateVaultSession
  ) {
    const assertCurrent = () => {
      context.assertCurrent();
      session.assertCurrent();
    };
    assertCurrent();
    const pending =
      await this.getRetainedEvmRecords().pendingPrivacyWithdrawalNotes(
        { keyring: session.keyring, assertCurrent },
        context.context.account.address
      );
    assertCurrent();
    return pending;
  }

  public async getPrivateVaultNotes() {
    // Admission belongs to the current session even if reconciliation yields.
    const session = this.capturePrivateVaultSession();
    await this.reconcileKnownUnbroadcast();
    session.assertCurrent();
    let current: IPrivacyDepositSession | undefined;
    try {
      current = this.capturePrivacyDepositContext();
    } catch {
      // Notes remain viewable on accounts/networks that cannot withdraw them.
    }
    if (current) {
      const vault = await this.getPrivateVaultController();
      current.assertCurrent();
      const result = await vault.reconcileUnsignedWithdrawals(
        current.context,
        this.withdrawalLifetime(),
        session,
        true
      );
      current.assertCurrent();
      session.assertCurrent();
      if (!result.notes.length) return result;
      const pending = await this.pendingPrivacyWithdrawalNotes(
        current,
        session
      );
      return {
        ...result,
        notes: result.notes.map((note) =>
          pending.has(note.id)
            ? { ...note, withdrawalPending: true as const }
            : note
        ),
      };
    }
    return this.usePrivateVault((vault) => vault.getNotes(true), session);
  }

  public getPrivateVaultCapacity() {
    return this.usePrivateVault((vault) => vault.getCapacity());
  }

  public setPrivateVaultCapacity(
    capacity: Parameters<IPrivateVaultController['setCapacity']>[0]
  ) {
    return this.usePrivateVault((vault) => vault.setCapacity(capacity));
  }

  public importPrivateVaultNote(note: string) {
    return this.usePrivateVault((vault) => vault.importNote(note));
  }

  public createPrivateVaultDepositNote(
    poolId: Parameters<IPrivateVaultController['createDepositNote']>[0]
  ) {
    return this.usePrivateVault((vault) => vault.createDepositNote(poolId));
  }

  public revealPrivateVaultNote(id: string, password: string) {
    return this.usePrivateVault((vault) => vault.revealNote(id, password));
  }

  private capturePrivacyDepositContext(
    requireDepositSigner = false
  ): IPrivacyDepositSession {
    this.assertWalletReadyForSigning();
    const privateSession = this.capturePrivateVaultSession();
    const { vault, vaultGlobal } = store.getState();
    const selected = vault.activeAccount;
    const account = vault.accounts[selected.type]?.[selected.id];
    if (
      vault.isBitcoinBased ||
      vault.activeNetwork.kind !== 'ethereum' ||
      vault.activeNetwork.chainId !== 1 ||
      !account?.address ||
      !/^0x[0-9a-fA-F]{40}$/.test(account.address) ||
      this.isNetworkSwitching ||
      this.isAccountSwitching
    )
      throw new Error('privacy_deposit_context_invalid');
    // Private deposits currently expose software EOA approvals. Hardware and
    // Smart-account deposits require their own reviewed product flow.
    if (
      (selected.type !== KeyringAccountType.HDAccount &&
        selected.type !== KeyringAccountType.Imported) ||
      account.isLedgerWallet ||
      account.isTrezorWallet ||
      account.isSmartAccount ||
      (requireDepositSigner &&
        selected.type === KeyringAccountType.Imported &&
        !account.xprv)
    )
      throw new Error('privacy_deposit_unsupported_account');
    const provider = this.ethereumTransaction.web3Provider;
    const context: IEvmTransactionContext = Object.freeze({
      account: Object.freeze({
        id: selected.id,
        type: selected.type,
        address: account.address,
      }),
      chainId: 1,
      rpcUrl: vault.activeNetwork.url,
      slip44: vaultGlobal.activeSlip44,
      sessionGeneration: privateSession.generation,
    });
    const assertCurrent = () => {
      privateSession.assertCurrent();
      const current = store.getState();
      const ref = current.vault.activeAccount;
      const active = current.vault.accounts[ref.type]?.[ref.id];
      if (
        this.isNetworkSwitching ||
        this.isAccountSwitching ||
        current.vault.isBitcoinBased ||
        current.vault.activeNetwork.chainId !== 1 ||
        current.vault.activeNetwork.url !== context.rpcUrl ||
        current.vaultGlobal.activeSlip44 !== context.slip44 ||
        ref.id !== context.account.id ||
        ref.type !== context.account.type ||
        active?.isLedgerWallet ||
        active?.isTrezorWallet ||
        active?.isSmartAccount ||
        (requireDepositSigner &&
          ref.type === KeyringAccountType.Imported &&
          !active?.xprv) ||
        active?.address?.toLowerCase() !==
          context.account.address.toLowerCase() ||
        this.ethereumTransaction.web3Provider !== provider
      )
        throw new Error('privacy_deposit_context_changed');
    };
    this.privacyDepositSessions.set(assertCurrent, {
      acknowledgementSession:
        this.capturePrivateVaultAcknowledgementSession(privateSession),
      session: privateSession,
      provider,
    });
    return { context, assertCurrent };
  }

  private createPrivacyTransactionsHost(): IPrivacyTransactionsHost {
    const binding = (session: IPrivacyDepositSession) => {
      const value = this.privacyDepositSessions.get(session.assertCurrent);
      if (!value) throw new Error('privacy_deposit_context_changed');
      return value;
    };
    const original = (
      attempt: Parameters<IPrivacyTransactionsHost['beforeSubmission']>[0]
    ) => {
      const value = this.privacyDepositContexts.get(attempt.context);
      if (!value) throw new Error('privacy_deposit_context_changed');
      return value;
    };
    const reviews = new WeakMap<
      IEvmTransactionContext,
      Readonly<{
        submit(
          assertBeforeSign: () => void,
          onBroadcast: (response: IEvmTransactionResponse) => Promise<void>,
          dispatch?: () => Promise<void>
        ): Promise<IEvmTransactionResponse>;
        token: ReturnType<typeof issueGenericEvmFeeReview>;
      }>
    >();
    const reviewed = (context: IEvmTransactionContext) => {
      const result = reviews.get(context);
      if (!result)
        throw new PrivateSubmissionError({
          transactionNotBroadcast: true,
        });
      return result;
    };
    return {
      classifySubmissionFailure: (error) =>
        error instanceof PrivateSubmissionError
          ? error.failure
          : { transactionNotBroadcast: false },
      captureContext: () => this.capturePrivacyDepositContext(true),
      prepareNote: async (poolId, noteId, session) => {
        const saved = binding(session);
        session.assertCurrent();
        this.privacyDepositContexts.set(session.context, {
          ...saved,
          assertCurrent: session.assertCurrent,
        });
        const vault = await this.getPrivateVaultController();
        session.assertCurrent();
        const result = await vault.prepareDepositNote(
          poolId,
          noteId,
          saved.session
        );
        session.assertCurrent();
        return result;
      },
      withCommitment: async (noteId, session, use) => {
        const saved = binding(session);
        session.assertCurrent();
        const vault = await this.getPrivateVaultController();
        session.assertCurrent();
        const result = await vault.withDepositCommitment(
          noteId,
          saved.session,
          use
        );
        session.assertCurrent();
        return result;
      },
      prepareFees: async (transaction, session) => {
        binding(session);
        const check = () => session.assertCurrent();
        check();
        const prepared = await this.prepareGenericEvmFeeReview(
          { ...transaction, gasLimit: PRIVACY_DEPOSIT_GAS_LIMIT },
          session.context,
          undefined,
          check,
          { assertCurrentContext: check },
          { kind: 'private-deposit', request: session }
        );
        check();
        reviews.set(session.context, prepared);
        const quote = prepared.token.transaction;
        return {
          nonce: quote.nonce,
          gasLimit: quote.gasLimit,
          ...(quote.type === 0
            ? { gasPrice: quote.gasPrice }
            : {
                maxFeePerGas: quote.maxFeePerGas,
                maxPriorityFeePerGas: quote.maxPriorityFeePerGas,
              }),
        };
      },
      beforeSubmission: async (attempt) => {
        const saved = original(attempt);
        reviewed(attempt.context);
        const vault = await this.getPrivateVaultController();
        saved.assertCurrent();
        bindPrivateNoteFeeAttempt(
          this,
          reviewed(attempt.context).token.id,
          attempt.context,
          { kind: 'deposit', attempt }
        );
        let assertRestoreCurrent: (() => void) | undefined;
        await vault.reserveDepositAttempt(
          attempt,
          saved.session,
          (assertion) => {
            assertRestoreCurrent = assertion;
          }
        );
        saved.assertCurrent();
        if (!assertRestoreCurrent) throw new Error('privacy_vault_unavailable');
        return () => {
          saved.assertCurrent();
          assertRestoreCurrent!();
        };
      },
      recordBroadcast: async (attempt, hash) => {
        const saved = original(attempt);
        saved.acknowledgementSession.assertCurrent();
        const vault = await this.getPrivateVaultController();
        saved.acknowledgementSession.assertCurrent();
        await vault.recordDepositBroadcast(
          attempt,
          hash,
          saved.acknowledgementSession
        );
      },
      recordNotBroadcast: async (attempt) => {
        const saved = original(attempt);
        saved.acknowledgementSession.assertCurrent();
        const vault = await this.getPrivateVaultController();
        saved.acknowledgementSession.assertCurrent();
        await vault.clearUnbroadcastDepositAttempt(
          attempt,
          saved.acknowledgementSession
        );
      },
      sendTransaction: (
        transaction,
        session,
        onBroadcast,
        assertBeforeSign
      ) => {
        const prepared = reviewed(session.context);
        // The shared intent transports quantities as RPC hex. Restore the SDK's
        // canonical decimal envelope before matching the private fee capability.
        try {
          const envelope = snapshotPreparedEvmTransaction({
            chainId: String(transaction.chainId),
            from: transaction.from,
            to: transaction.to,
            data: transaction.data,
            value: String(parseEvmFeeQuantity(transaction.value)),
            nonce: String(parseEvmFeeQuantity(transaction.nonce)),
            gasLimit: String(parseEvmFeeQuantity(transaction.gasLimit)),
            ...(transaction.gasPrice !== undefined
              ? {
                  type: 0,
                  gasPrice: String(parseEvmFeeQuantity(transaction.gasPrice)),
                }
              : {
                  type: 2,
                  accessList: [],
                  maxFeePerGas: String(
                    parseEvmFeeQuantity(transaction.maxFeePerGas)
                  ),
                  maxPriorityFeePerGas: String(
                    parseEvmFeeQuantity(transaction.maxPriorityFeePerGas)
                  ),
                }),
          });
          if (
            serializePreparedEvmTransaction(envelope) !==
            serializePreparedEvmTransaction(prepared.token.transaction)
          )
            throw new Error('privacy_deposit_quote_changed');
        } catch (error) {
          throw new PrivateSubmissionError({
            transactionNotBroadcast: true,
          });
        }
        reviews.delete(session.context);
        return prepared.submit(assertBeforeSign, onBroadcast);
      },
    };
  }

  private getPrivacyTransactionsController(): Promise<IPrivacyTransactionsController> {
    if (!this.privacyTransactionsController) {
      this.privacyTransactionsController = import(
        /* webpackChunkName: "privacy-transactions" */ '../../../wallet/privacyTransactions'
      )
        .then(({ createPrivacyTransactionsController }) =>
          createPrivacyTransactionsController(
            this.createPrivacyTransactionsHost()
          )
        )
        .catch(() => {
          this.privacyTransactionsController = undefined;
          throw new Error('privacy_deposit_unavailable');
        });
    }
    return this.privacyTransactionsController;
  }

  public async preparePrivacyDeposit(
    request: Parameters<IPrivacyTransactionsController['prepareDeposit']>[0]
  ) {
    const session = this.capturePrivacyDepositContext(true);
    const controller = await this.getPrivacyTransactionsController();
    session.assertCurrent();
    const result = await controller.prepareDeposit(request);
    session.assertCurrent();
    return result;
  }

  public async submitPrivacyDeposit(intentId: string) {
    return (await this.getPrivacyTransactionsController()).submitDeposit(
      intentId
    );
  }

  public async discardPrivacyDeposit(intentId: string) {
    return (await this.getPrivacyTransactionsController()).discardDeposit(
      intentId
    );
  }

  private createPrivacyWithdrawalsHost(
    relayers: IPrivacyRelayerClient
  ): IPrivacyWithdrawalsHost {
    const reservationIdentity = new WeakMap<
      IPrivacyWithdrawalAttempt,
      {
        assertRestoreCurrent: () => void;
        attemptHash: string;
        profileId: string;
        walletStateGeneration: number;
      }
    >();
    const rememberKnownUnbroadcast = (attempt: IPrivacyWithdrawalAttempt) => {
      const identity = reservationIdentity.get(attempt);
      if (
        !identity ||
        identity.walletStateGeneration !== this.walletStateGeneration
      )
        return;
      if (!this.knownUnbroadcast) this.knownUnbroadcast = new Map();
      // Eviction keeps the existing unknown journal; it never authorizes reuse.
      if (
        !this.knownUnbroadcast.has(attempt.intentId) &&
        this.knownUnbroadcast.size >= 8
      ) {
        const oldest = this.knownUnbroadcast.keys().next().value;
        if (oldest) this.knownUnbroadcast.delete(oldest);
      }
      this.knownUnbroadcast.set(attempt.intentId, {
        attemptHash: identity.attemptHash,
        profileId: identity.profileId,
        walletStateGeneration: identity.walletStateGeneration,
        noteId: attempt.noteId,
        intentId: attempt.intentId,
        context: attempt.context,
      });
    };
    const reviews = new WeakMap<
      IEvmTransactionContext,
      Readonly<{
        submit(
          assertBeforeSign: () => void,
          onBroadcast: (response: IEvmTransactionResponse) => Promise<void>,
          dispatch?: () => Promise<void>
        ): Promise<IEvmTransactionResponse>;
        token: ReturnType<typeof issueGenericEvmFeeReview>;
      }>
    >();
    const sessions = new WeakMap<
      IEvmTransactionContext,
      {
        acknowledgementSession: IPrivateVaultSession;
        assertCurrent: () => void;
        provider: CustomJsonRpcProvider;
        session: IPrivateVaultSession;
      }
    >();
    const lifetimes = new WeakMap<IEvmTransactionContext, string>();
    const capturedLifetimes = new WeakMap<() => void, string>();
    const capturedSessions = new WeakMap<
      () => void,
      {
        acknowledgementSession: IPrivateVaultSession;
        assertCurrent: () => void;
        provider: CustomJsonRpcProvider;
        session: IPrivateVaultSession;
      }
    >();
    const sessionBinding = (session: IPrivacyWithdrawalSession) => {
      const saved = capturedSessions.get(session.assertCurrent);
      if (!saved) throw new Error('privacy_withdrawal_context_changed');
      sessions.set(session.context, saved);
      const lifetime = capturedLifetimes.get(session.assertCurrent);
      if (!lifetime) throw new Error('privacy_withdrawal_context_changed');
      lifetimes.set(session.context, lifetime);
      return saved;
    };
    const binding = (context: IEvmTransactionContext) => {
      const saved = sessions.get(context);
      if (!saved) throw new Error('privacy_withdrawal_context_changed');
      return saved;
    };
    const read = async <T>(
      session: IPrivacyWithdrawalSession,
      operation: () => Promise<T>
    ) => {
      session.assertCurrent();
      const result = await operation();
      session.assertCurrent();
      return result;
    };
    return {
      classifySubmissionFailure: (error) =>
        error instanceof PrivateSubmissionError
          ? error.failure
          : { transactionNotBroadcast: false },
      prove: async (request, options) => {
        const [{ provePrivacyWithdrawal }, { runPrivacyProof }] =
          await Promise.all([
            import(
              /* webpackChunkName: "privacy-withdrawal" */ 'utils/privacy/withdrawal'
            ),
            import(
              /* webpackChunkName: "privacy-prover" */ 'utils/privacy/prover'
            ),
          ]);
        return provePrivacyWithdrawal(request, {
          ...options,
          runProof: runPrivacyProof,
        });
      },
      relayers,
      captureSession: (requireSigner = false) => {
        const captured = this.capturePrivacyDepositContext(requireSigner);
        const saved = this.privacyDepositSessions.get(captured.assertCurrent);
        if (!saved) throw new Error('privacy_withdrawal_context_changed');
        capturedLifetimes.set(
          captured.assertCurrent,
          this.withdrawalLifetime()
        );
        capturedSessions.set(captured.assertCurrent, {
          ...saved,
          assertCurrent: captured.assertCurrent,
        });
        return captured;
      },
      getSnapshot: async (poolId) => {
        if (!this.privacySnapshotReader)
          throw new Error('privacy_verification_pending');
        return this.privacySnapshotReader(poolId);
      },
      hasPendingWithdrawal: async (noteId, session) => {
        const saved = sessionBinding(session);
        const pending = await this.pendingPrivacyWithdrawalNotes(
          session,
          saved.session
        );
        return pending.has(noteId);
      },
      getWithdrawalAttempt: async (noteId, session) => {
        const saved = sessionBinding(session);
        session.assertCurrent();
        const vault = await this.getPrivateVaultController();
        session.assertCurrent();
        return vault.getWithdrawalAttempt(noteId, saved.session);
      },
      recordJobStatus: async (
        noteId,
        attemptHash,
        acknowledgement,
        session
      ) => {
        const saved = sessionBinding(session);
        session.assertCurrent();
        if (!acknowledgement.jobId)
          throw new Error('privacy_withdrawal_ack_invalid');
        const vault = await this.getPrivateVaultController();
        session.assertCurrent();
        await vault.recordWithdrawalJobStatus(
          noteId,
          attemptHash,
          {
            jobId: acknowledgement.jobId,
            transactionHash: acknowledgement.transactionHash,
          },
          saved.session
        );
      },
      withNote: async (noteId, session, use) => {
        const saved = sessionBinding(session);
        session.assertCurrent();
        const vault = await this.getPrivateVaultController();
        session.assertCurrent();
        const result = await vault.withWithdrawalNote(
          noteId,
          saved.session,
          use
        );
        session.assertCurrent();
        return result;
      },
      quoteDirectFees: async (session) => {
        const { provider } = sessionBinding(session);
        if (
          privacyFeeQuantity(
            await readLiveEvmChainId(provider, session.assertCurrent)
          ) !== BigInt(1)
        )
          throw new Error('privacy_withdrawal_context_changed');
        const fees = await read(session, () => provider.getFeeData());
        const owned = this.captureFreshEvmRead(getWalletNavigationScope());
        const check = () => {
          session.assertCurrent();
          owned.assertCurrent();
        };
        const plan = await this.inspectOrdinaryEvmNonce(
          owned,
          session.context.account.address,
          { assertCurrent: check }
        ).catch((error: unknown) => {
          if (
            error instanceof Error &&
            'code' in error &&
            error.code === EVM_SIGNED_RECORD_NONCE_CONFLICT
          )
            throw new Error('privacy_withdrawal_nonce_conflict');
          throw error;
        });
        check();
        const nonce = plan.nonce;
        const balance = await read(session, () =>
          provider.getBalance(session.context.account.address)
        );
        // This fixed bound was qualified against all four deployed pool runtimes
        // and their real verifier. Never disclose a note in gas-estimation calls.
        return privacyWithdrawalFees(fees, nonce, balance);
      },
      quoteRelayerGasPrice: async (session) => {
        const { provider } = sessionBinding(session);
        if (
          privacyFeeQuantity(
            await readLiveEvmChainId(provider, session.assertCurrent)
          ) !== BigInt(1)
        )
          throw new Error('privacy_withdrawal_context_changed');
        const fee = await read(session, () => provider.getFeeData());
        const price = privacyFeeQuantity(fee.maxFeePerGas ?? fee.gasPrice);
        if (!price) throw new Error('privacy_withdrawal_fee_invalid');
        return String(price);
      },
      beforeSubmission: async (attempt, approval) => {
        const saved = binding(attempt.context);
        saved.assertCurrent();
        if (attempt.mode === 'direct') {
          const walletNonce = reviewedExtensionNonce(
            Number(privacyFeeQuantity(attempt.transaction.nonce)),
            'automatic'
          );
          const prepared = await this.prepareGenericEvmFeeReview(
            attempt.transaction,
            attempt.context,
            walletNonce,
            saved.assertCurrent,
            { assertCurrentContext: saved.assertCurrent },
            { kind: 'private-withdrawal', request: saved }
          );
          saved.assertCurrent();
          bindPrivateNoteFeeAttempt(this, prepared.token.id, attempt.context, {
            kind: 'withdrawal',
            attempt,
          });
          reviews.set(attempt.context, prepared);
        }
        const vault = await this.getPrivateVaultController();
        saved.assertCurrent();
        const walletStateGeneration = this.walletStateGeneration;
        try {
          await vault.reserveWithdrawalAttempt(
            attempt,
            saved.session,
            lifetimes.get(attempt.context)!,
            (identity) =>
              reservationIdentity.set(attempt, {
                ...identity,
                walletStateGeneration,
              }),
            approval
          );
          const identity = reservationIdentity.get(attempt);
          if (!identity) throw new Error('privacy_vault_unavailable');
          return () => {
            saved.assertCurrent();
            identity.assertRestoreCurrent();
          };
        } catch (error) {
          // This host has not entered send: identity is scoped to that attempt.
          rememberKnownUnbroadcast(attempt);
          throw error;
        }
      },
      beforeDispatch: async (attempt, approval) => {
        const saved = binding(attempt.context);
        saved.assertCurrent();
        const vault = await this.getPrivateVaultController();
        saved.assertCurrent();
        await vault.consumeUnsignedWithdrawal(
          attempt,
          saved.acknowledgementSession,
          lifetimes.get(attempt.context)!,
          approval
        );
        saved.assertCurrent();
      },
      recordSubmission: async (attempt, acknowledgement) => {
        const saved = binding(attempt.context);
        saved.acknowledgementSession.assertCurrent();
        const vault = await this.getPrivateVaultController();
        saved.acknowledgementSession.assertCurrent();
        await vault.recordWithdrawalSubmission(
          attempt,
          acknowledgement,
          saved.acknowledgementSession
        );
      },
      recordNotBroadcast: async (attempt) => {
        try {
          const saved = binding(attempt.context);
          saved.acknowledgementSession.assertCurrent();
          const vault = await this.getPrivateVaultController();
          saved.acknowledgementSession.assertCurrent();
          await vault.clearUnbroadcastWithdrawalAttempt(
            attempt,
            saved.acknowledgementSession
          );
        } catch (error) {
          rememberKnownUnbroadcast(attempt);
          throw error;
        }
      },
      sendTransaction: async (
        _transaction,
        session,
        onBroadcast,
        assertBeforeSign,
        beforeDispatch
      ) => {
        const prepared = reviews.get(session.context);
        if (!prepared)
          throw new PrivateSubmissionError({ transactionNotBroadcast: true });
        reviews.delete(session.context);
        return prepared.submit(assertBeforeSign, onBroadcast, beforeDispatch);
      },
    };
  }

  private getPrivacyWithdrawalsController(): Promise<IPrivacyWithdrawalsController> {
    if (!this.privacyWithdrawalsController) {
      this.privacyWithdrawalsController = Promise.all([
        import(
          /* webpackChunkName: "privacy-withdrawals" */ '../../../wallet/privacyWithdrawals'
        ),
        import(
          /* webpackChunkName: "privacy-relayers" */ 'utils/privacy/relayers'
        ),
      ])
        .then(
          ([
            { createPrivacyWithdrawalsController },
            { createPrivacyRelayerClient },
          ]) =>
            createPrivacyWithdrawalsController(
              this.createPrivacyWithdrawalsHost(
                createPrivacyRelayerClient({
                  getDirectoryUrl: async () =>
                    `${await getPrivacyServiceOrigin()}/api/privacy/v1/relayers`,
                  getServiceRevision: privacyServiceRevision,
                  assertServiceCurrent: assertPrivacyServiceStable,
                })
              )
            )
        )
        .catch(() => {
          this.privacyWithdrawalsController = undefined;
          throw new Error('privacy_withdrawal_unavailable');
        });
    }
    return this.privacyWithdrawalsController;
  }

  public async getPrivacyRelayers() {
    this.capturePrivateVaultSession().assertCurrent();
    return (await this.getPrivacyWithdrawalsController()).getRelayers();
  }

  public async preparePrivacyWithdrawal(
    request: Parameters<IPrivacyWithdrawalsController['prepareWithdrawal']>[0]
  ) {
    const session = this.capturePrivacyDepositContext();
    const controller = await this.getPrivacyWithdrawalsController();
    session.assertCurrent();
    return controller.prepareWithdrawal(request);
  }

  public async submitPrivacyWithdrawal(intentId: string) {
    return (await this.getPrivacyWithdrawalsController()).submitWithdrawal(
      intentId
    );
  }

  public async discardPrivacyWithdrawal(intentId: string) {
    return (await this.getPrivacyWithdrawalsController()).discardWithdrawal(
      intentId
    );
  }

  public async getPrivacyWithdrawalStatus(noteId: string) {
    return (await this.getPrivacyWithdrawalsController()).statusByNote(noteId);
  }

  public cancelPrivacyWithdrawalPreparation() {
    void this.privacyWithdrawalsController
      ?.then((controller) => controller.cancelPreparation())
      .catch(() => undefined);
  }

  public async invalidatePrivacyServiceWithdrawals() {
    const previous = this.privacyWithdrawalsController;
    this.privacyWithdrawalsController = undefined;
    if (previous) {
      const controller = await previous.catch(() => undefined);
      controller?.close();
    }
  }

  private authenticatePrivateVault(
    password: string,
    session: IPrivateVaultSession,
    reveal: () => Promise<string>
  ): Promise<string> {
    // Reset also takes authentication before persistence. Never acquire these
    // in the reverse order when a reveal waits for password verification.
    return this.authenticationMutex.runExclusive(async () => {
      session.assertCurrent();
      const result = await this.unlockWithRateLimit(
        password,
        session.generation
      );
      session.assertCurrent();
      if (!result.canLogin) throw new Error(INVALID_PASSWORD_ERROR);
      const note = await reveal();
      session.assertCurrent();
      return note;
    });
  }

  private async unlockKeyring(pwd: string, generation: number) {
    this.assertCurrentWalletSession(generation);
    await this.prepareWalletRecoveryAccess();
    this.assertCurrentWalletSession(generation);
    const keyring = this.getActiveKeyring();
    const walletStateGeneration = this.walletStateGeneration;
    const isCurrent = () =>
      walletStateGeneration === this.walletStateGeneration &&
      generation === this.walletSessionGeneration &&
      keyring === this.getActiveKeyring();
    let result: Awaited<ReturnType<typeof keyring.unlock>>;
    try {
      result = await keyring.unlock(pwd);
    } catch (error) {
      if (!isCurrent()) throw new Error(WALLET_SESSION_CHANGED_ERROR);
      throw error;
    }
    if (
      !result ||
      typeof result !== 'object' ||
      Array.isArray(result) ||
      typeof result.canLogin !== 'boolean' ||
      (result.needsAccountCreation !== undefined &&
        typeof result.needsAccountCreation !== 'boolean')
    ) {
      await keyring.lockWallet();
      throw new Error('Invalid wallet authentication result');
    }
    // A lifecycle lock or network change cancels delivery, not the SDK's
    // credential verdict. Charge it once to the same wallet before checking
    // that session; a reset/replacement must never inherit the old attempt.
    if (
      !result.canLogin &&
      walletStateGeneration === this.walletStateGeneration
    )
      await this.recordFailedAttempt();
    if (!isCurrent()) {
      // KDF/decryption cannot be aborted. Drop the session it created if a
      // lock/reset/network change happened while it was running.
      if (result.canLogin) await keyring.lockWallet();
      throw new Error(WALLET_SESSION_CHANGED_ERROR);
    }
    return result;
  }

  private async migrateRetainedTransfers(
    keyring: KeyringManager,
    assertCurrent: () => void
  ) {
    const session = { keyring, assertCurrent };
    assertCurrent();
    await this.getRetainedEvmRecords().migrateUnsignedNative(session, {
      nativeEoa: supportsRetainedSpeedUpIntent(keyring.ethereumTransaction),
    });
    assertCurrent();
    await this.getRetainedUtxoRecords().migrate(session);
    assertCurrent();
  }

  public async unlock(pwd: string) {
    const generation = this.walletSessionGeneration;
    return this.authenticationMutex.runExclusive(() =>
      this.unlockWithRateLimit(pwd, generation)
    );
  }

  private async unlockWithRateLimit(pwd: string, generation: number) {
    this.assertCurrentWalletSession(generation);
    await this.prepareWalletRecoveryAccess();
    this.assertCurrentWalletSession(generation);
    console.log('[MainController] Attempting to unlock wallet');

    const remainingLockout = await this.checkRateLimit();
    if (remainingLockout > 0) {
      throw new Error(
        `Too many failed attempts. Please wait ${remainingLockout} seconds before trying again.`
      );
    }

    const keyring = this.getActiveKeyring();
    const wasUnlocked = keyring.isUnlocked();
    try {
      const result = await this.unlockKeyring(pwd, generation);

      if (result.canLogin) {
        this.assertCurrentWalletSession(generation, keyring);
        console.log('[MainController] Wallet unlocked successfully');
        // Reset rate limit on successful login
        await this.resetRateLimit();
        this.assertCurrentWalletSession(generation, keyring);
        if (!wasUnlocked) {
          const assertCurrent = () =>
            this.assertCurrentWalletSession(generation, keyring);
          try {
            await this.migrateRetainedTransfers(keyring, assertCurrent);
          } catch (error) {
            assertCurrent();
            await keyring.lockWallet();
            throw error;
          }
          await clearNavigationState();
          this.assertCurrentWalletSession(generation, keyring);
        }
      } else {
        console.warn('[MainController] Wallet unlock returned canLogin=false');
      }

      return result;
    } catch (error) {
      console.error('[MainController] Error during wallet unlock:', error);
      // Requires the upstream keyring contract: canLogin=false only for
      // authentication failure; operational errors must propagate.
      throw error;
    }
  }

  public isUnlocked() {
    return this.getActiveKeyring().isUnlocked();
  }

  public getWalletSetupStatus(): 'busy' | 'recovery-required' | undefined {
    if (this.isCreatingWallet || this.isResettingWallet) return 'busy';
    if (this.recoveryJournalPending || walletPersistenceGate.blocked)
      return 'recovery-required';
    return undefined;
  }

  private assertWalletReadyForSigning(): void {
    if (this.clearingActivity || this.getWalletSetupStatus())
      throw new Error(
        'Wallet setup is in progress. Try again after it completes.'
      );
  }

  public isAnyKeyringUnlocked() {
    // Check if ANY keyring is unlocked, not just the active one
    // This prevents unnecessary login popups during network switching
    for (const keyring of this.keyrings.values()) {
      if (keyring.isUnlocked()) {
        return true;
      }
    }
    return false;
  }

  public isSeedValid(phrase: string) {
    return this.getActiveKeyring().isSeedValid(phrase);
  }

  private async setSignerNetwork(
    network: INetwork,
    isCurrent: () => boolean = () => true
  ) {
    // Use AsyncMutex for cross-context synchronization
    // This prevents concurrent network switches across all contexts
    return networkSwitchMutex.runExclusive(async () => {
      if (!isCurrent()) throw new Error(NETWORK_CHANGE_CANCELLED_ERROR);
      // Set network switching flag for UI/logging purposes
      this.isNetworkSwitching = true;

      try {
        // switchActiveKeyring handles everything: creating keyring if needed and setting up network
        await this.switchActiveKeyring(network, isCurrent);

        // Return the current wallet state from the keyring
        return {
          success: true,
        };
      } finally {
        // Clear network switching flag
        if (isCurrent()) this.isNetworkSwitching = false;
      }
    });
  }

  // Fiat price fetching functionality moved from ControllerUtils

  public async saveFiatCurrency(currency: string): Promise<void> {
    const generation = this.fiatQuoteGeneration;
    const walletGeneration = this.walletStateGeneration;
    // Saving a preference must not wait for the quote service or its mutex.
    // Only acknowledge the guarded durable write; refresh the display separately.
    await persistFiatCurrency(
      currency,
      () => walletGeneration === this.walletStateGeneration
    );
    this.fiatPreferenceGeneration += 1;
    this.activeFiatReads?.forEach((owner) => owner.abort());
    if (generation !== this.fiatQuoteGeneration) return;
    void this.setFiat().catch((error) =>
      console.error('[MainController] Failed to refresh saved currency:', error)
    );
  }

  public async setFiat(currency?: string): Promise<void> {
    const generation = this.fiatQuoteGeneration;
    const preferenceGeneration = this.fiatPreferenceGeneration;
    const session = this.walletSessionGeneration;
    currency = currency || store.getState().price.fiat.asset || 'usd';
    if (currency !== store.getState().price.fiat.asset) {
      this.activeFiatReads?.forEach((owner) => owner.abort());
      store.dispatch(
        setPrices({ asset: currency, available: false, price: 0 })
      );
    }
    const { activeNetwork, isBitcoinBased } = store.getState().vault;
    const id = getNetworkChain(isBitcoinBased);
    const networkKey = fiatNetworkKey(activeNetwork);
    const priceSource = () =>
      isBitcoinBased
        ? undefined
        : store.getState().vaultGlobal?.networks?.ethereum?.[
            activeNetwork.chainId
          ]?.coingeckoId;
    const sourceId = priceSource();
    const owner = new AbortController();
    (this.activeFiatReads ??= new Set()).add(owner);
    const isCurrent = () =>
      !owner.signal.aborted &&
      session === this.walletSessionGeneration &&
      generation === this.fiatQuoteGeneration &&
      preferenceGeneration === this.fiatPreferenceGeneration &&
      currency === store.getState().price.fiat.asset &&
      networkKey === fiatNetworkKey(store.getState().vault.activeNetwork) &&
      sourceId === priceSource();
    const unsubscribe = store.subscribe(() => {
      if (!isCurrent()) owner.abort();
    });
    try {
      if (!isCurrent()) return;
      let priceData: {
        available?: boolean;
        price: number;
        priceChange24h?: number;
      };
      try {
        if (id === INetworkType.Syscoin)
          priceData = await this.getUtxoPriceData(
            activeNetwork.url,
            currency,
            owner.signal
          );
        else if (id === INetworkType.Ethereum)
          priceData = await this.getTokenPriceData(
            activeNetwork.chainId,
            currency,
            owner.signal
          );
        else return;
      } catch (error) {
        if (!isCurrent()) return;
        if (id === INetworkType.Ethereum)
          logError('Failed to retrieve asset price - EVM', '', error);
        priceData = { available: false, price: 0 };
      }
      if (!isCurrent()) return;
      store.dispatch(
        setPrices({
          asset: currency,
          available: priceData.available !== false,
          price: priceData.price,
          priceChange24h: priceData.priceChange24h,
        })
      );
    } finally {
      unsubscribe();
      owner.abort();
      this.activeFiatReads.delete(owner);
    }
  }

  public setHasEthProperty(exist: boolean) {
    return persistHasEthProperty(exist);
  }

  public async saveCurrentState(
    reason = 'manual-save',
    sync = true
  ): Promise<void> {
    // Public method to trigger a state save - this is considered user activity
    return this.saveWalletState(reason, true, sync);
  }

  public async setAdvancedSettings(
    advancedProperty: string,
    value: boolean | number
  ) {
    const generation = this.walletStateGeneration;
    return this.advancedSettingsMutex.runExclusive(() =>
      this.setAdvancedSettingsExclusive(advancedProperty, value, generation)
    );
  }

  public async saveAdvancedSettings(
    settings: { autolock: number; refresh: boolean },
    expectedScope: IWalletNavigationScope
  ): Promise<void> {
    if (
      !settings ||
      typeof settings.refresh !== 'boolean' ||
      !Number.isInteger(settings.autolock) ||
      (settings.autolock !== 0 &&
        (settings.autolock < 5 || settings.autolock > 120))
    ) {
      throw new Error('Invalid advanced settings');
    }
    const scope = getWalletNavigationScope();
    if (
      this.getWalletSetupStatus() ||
      expectedScope?.account !== scope.account ||
      expectedScope?.network !== scope.network
    ) {
      throw new Error('Wallet state changed before saving settings');
    }
    const { refresh, autolock } = settings;
    const generation = this.walletStateGeneration;
    // A Save owns one generation even between its individual durable writes.
    // A late reply must not let the UI submit the rest into a replacement wallet.
    return this.advancedSettingsMutex.runExclusive(async () => {
      await this.setAdvancedSettingsExclusive('refresh', refresh, generation);
      await this.setAdvancedSettingsExclusive('autolock', autolock, generation);
    });
  }

  private async setAdvancedSettingsExclusive(
    advancedProperty: string,
    value: boolean | number,
    generation: number
  ) {
    const assertCurrent = () => {
      if (generation !== this.walletStateGeneration)
        throw new Error('Wallet state changed before saving settings');
    };
    assertCurrent();
    // Normalize and validate autolock value before storing/acting
    let normalizedValue: boolean | number = value;
    if (advancedProperty === 'autolock') {
      const minutesRaw: any = value as any;
      let minutes = Number(minutesRaw);
      if (!Number.isFinite(minutes)) {
        minutes = 0; // Disable on invalid input
      }
      // Allow 0 to disable; otherwise clamp to 5-120
      if (minutes !== 0) {
        minutes = Math.max(5, Math.min(120, minutes));
      }
      normalizedValue = minutes;
    }

    this.resetAutoLockTimer();
    await persistAdvancedSetting(
      advancedProperty,
      normalizedValue,
      () => generation === this.walletStateGeneration
    );
    assertCurrent();

    // If this is the autolock setting, handle timer using normalized value
    if (advancedProperty === 'autolock') {
      const minutes = Number(normalizedValue);
      if (!Number.isFinite(minutes) || minutes === 0) {
        await this.stopAutoLockTimer();
      } else {
        await this.startAutoLockTimer();
      }
    }
  }

  private async startAutoLockTimer() {
    try {
      const vaultGlobalState = store.getState().vaultGlobal;

      // Get the timer value from advancedSettings
      const autoLockRaw: any =
        (vaultGlobalState?.advancedSettings?.autolock as any) ?? 0; // Use 0 (disabled) as default
      const minutes = Number(autoLockRaw);

      // If autolock is <= 0 or invalid, it's disabled - don't start the timer
      if (!Number.isFinite(minutes) || minutes <= 0) {
        console.log('[MainController] Auto-lock is disabled (set to 0)');
        return;
      }

      if (!this.isUnlocked()) {
        return;
      }

      // A same-name alarm replaces the deadline without a clear/re-arm gap.
      await chrome.alarms.create(this.autoLockAlarmName, {
        delayInMinutes: minutes,
      });

      console.log(
        `[MainController] Auto-lock timer started: ${minutes} minutes`
      );
    } catch (error) {
      console.error('[MainController] Error in startAutoLockTimer:', error);
      // Fail silently - auto-lock is a convenience feature, not critical
    }
  }

  private async stopAutoLockTimer() {
    // Clear the Chrome alarm
    await chrome.alarms.clear(this.autoLockAlarmName);

    console.log('[MainController] Auto-lock timer stopped');
  }

  // Route activity is already coalesced; never leave the old deadline armed
  // while waiting to acknowledge newer user activity.
  public resetAutoLockTimer() {
    void this.startAutoLockTimer();
  }

  // Perform deferred vault save in background (non-blocking)
  private performDeferredVaultSave(
    deferredSaveData: {
      slip44: number;
      vaultState: IVaultState;
    },
    walletStateGeneration = this.walletStateGeneration
  ) {
    // Enqueue immediately so a later switch back to this slip44 cannot commit
    // first and then be overwritten by this older snapshot. The promise remains
    // non-blocking, while VaultCache serializes the actual storage operation.
    void vaultCache
      .setSlip44Vault(
        deferredSaveData.slip44,
        deferredSaveData.vaultState,
        () => walletStateGeneration === this.walletStateGeneration
      )
      .catch((error) => {
        console.error(
          `[MainController] Deferred save failed for slip44 ${deferredSaveData.slip44}:`,
          error
        );
      });
  }

  // Internal method to perform the actual save
  private async performSave(
    operation: string,
    isCurrent?: () => boolean
  ): Promise<void> {
    const activeSlip44 = store.getState().vaultGlobal.activeSlip44;

    if (activeSlip44 !== null) {
      // Serialize with network-switch and emergency commits. The storage helper
      // batches vault + changed main state into one Chrome storage operation.
      await persistCommittedWalletState(true, true, isCurrent);

      console.log(
        `[MainController] Wallet state saved successfully for operation: ${operation}`
      );
    } else {
      console.warn(
        `[MainController] No active slip44 to save wallet state for operation: ${operation}`
      );
    }
  }

  // Centralized wallet state saving with debouncing - auto-lock timer reset only for user operations
  private async saveWalletState(
    operation: string,
    isUserActivity = false,
    sync = false,
    isCurrent?: () => boolean
  ): Promise<void> {
    try {
      if (isCurrent && !isCurrent()) return;
      // Only reset auto-lock timer for explicit user activities, not automatic saves
      if (isUserActivity) {
        this.resetAutoLockTimer();
      }

      // If sync is true, save immediately
      if (sync) {
        // Clear any pending debounced save to prevent duplicate saves
        this.clearWalletSaveTimeout();

        try {
          await this.performSave(operation, isCurrent);
        } catch (error) {
          console.error(
            `[MainController] Failed to save wallet state for operation ${operation}:`,
            error
          );
          throw error; // Re-throw for sync saves so caller knows it failed
        }
        return;
      }

      // A pending unscoped save already includes the latest vault snapshot.
      // A scoped follow-up must never replace it with a cancellable save.
      if (isCurrent && this.saveTimeout && !this.saveTimeoutIsScoped) return;
      this.clearWalletSaveTimeout();

      const timeout = setTimeout(async () => {
        if (this.saveTimeout !== timeout) return;
        // Release this timer before I/O so another save can be queued while
        // the current one owns (or waits for) the persistence mutex.
        this.saveTimeout = null;
        this.saveTimeoutIsScoped = false;
        if (isCurrent && !isCurrent()) return;
        try {
          await this.performSave(operation, isCurrent);
        } catch (error) {
          console.error(
            `[MainController] Failed to save wallet state for operation ${operation}:`,
            error
          );
        }
      }, 100);
      this.saveTimeout = timeout;
      this.saveTimeoutIsScoped = Boolean(isCurrent);
    } catch (error) {
      console.error(
        `[MainController] Error in saveWalletState for operation ${operation}:`,
        error
      );
      // Fail silently for async saves - the main operation succeeded, saving is just persistence
      if (sync) {
        throw error;
      }
    }
  }

  public async forgetWallet(pwd: string) {
    const walletStateGeneration = this.walletStateGeneration;
    return this.authenticationMutex.runExclusive(() => {
      if (walletStateGeneration !== this.walletStateGeneration) {
        throw new Error('Wallet state changed before reset');
      }
      return this.forgetWalletExclusive(pwd);
    });
  }

  private async forgetWalletExclusive(pwd: string) {
    await this.prepareWalletRecoveryAccess();
    const generation = this.walletSessionGeneration;
    // Authenticate without the SDK's destructive root-key deletion. The
    // discarded seed never leaves the background; cleanup owns its backup.
    await this.getSeedForCurrentSession(pwd, generation);
    const { forgetWalletWithRecovery } = await import('./walletRecovery');
    this.assertCurrentWalletSession(generation);
    const dapp = getController().dapp;
    const previousOrigins = Object.keys(dapp.getAll());
    await forgetWalletWithRecovery(this, this.walletRecoveryContext());

    await this.finishWalletRemoval(previousOrigins);
  }

  private async finishWalletRemoval(previousOrigins: string[]) {
    // Reset activeSlip44 to default after forgetting wallet to ensure clean state
    store.dispatch(setActiveSlip44(DEFAULT_UTXO_SLIP44));
    console.log(
      `[MainController] Reset activeSlip44 to default: ${DEFAULT_UTXO_SLIP44}`
    );

    store.dispatch(forgetWallet());
    store.dispatch(setLastLogin());
    await getController().dapp.resetSessions(previousOrigins);

    // Send a specific message to indicate wallet was forgotten (not just locked)
    chrome.runtime.sendMessage({ type: 'wallet_forgotten' }).catch(() => {
      // Ignore errors - message handling is best effort
    });
  }

  public createLocalPasskeyController(
    authority: LocalPasskeyAuthority
  ): LocalPasskeyController {
    let retired = false;
    const generation = this.walletSessionGeneration;
    const walletGeneration = this.walletStateGeneration;
    const keyring = this.getActiveKeyring();
    const vault = store.getState().vault;
    const selection = { ...vault.activeAccount };
    const accountIdentity = (account: IKeyringAccountState | undefined) =>
      JSON.stringify([
        account?.id,
        account?.address,
        account?.xpub,
        account?.isLedgerWallet,
        account?.isTrezorWallet,
        account?.isImported,
        account?.isSmartAccount,
      ]);
    const networkIdentity = (network: INetwork) =>
      JSON.stringify([
        network.kind,
        network.chainId,
        network.url,
        network.slip44,
      ]);
    const account = accountIdentity(
      vault.accounts[selection.type]?.[selection.id]
    );
    const network = networkIdentity(vault.activeNetwork);
    const slip44 = store.getState().vaultGlobal.activeSlip44;
    const check = () => {
      assertSynchronousEvmFeeGuard(authority.assertCurrent);
      const current = store.getState();
      if (
        retired ||
        authority.signal.aborted ||
        walletPersistenceGate.blocked ||
        generation !== this.walletSessionGeneration ||
        walletGeneration !== this.walletStateGeneration ||
        keyring !== this.getActiveKeyring() ||
        current.vaultGlobal.activeSlip44 !== slip44 ||
        networkIdentity(current.vault.activeNetwork) !== network ||
        current.vault.activeAccount.id !== selection.id ||
        current.vault.activeAccount.type !== selection.type ||
        accountIdentity(
          current.vault.accounts[selection.type]?.[selection.id]
        ) !== account ||
        this.getWalletSetupStatus()
      )
        throw localPasskeyError();
    };
    check();
    let pairFingerprint: string | undefined;
    const readPair = async () => {
      check();
      const pair = await readBrowserDeviceUnlockVaultPair(chrome.storage.local);
      check();
      if (
        !pair ||
        (pairFingerprint !== undefined &&
          pair.pairFingerprint !== pairFingerprint)
      )
        throw localPasskeyError();
      pairFingerprint = pair.pairFingerprint;
      return pair;
    };
    const randomId = () => crypto.randomUUID().replace(/-/g, '');
    const origin = chrome.runtime.getURL('').replace(/\/$/, '');
    const storage = createBrowserLocalPasskeyStorage({
      storage: chrome.storage.local,
      runExclusive: (work) => walletPersistenceMutex.runExclusive(work),
      readVaultPair: readPair,
      randomId,
      origin,
      assertCurrent: check,
    });
    const run = <T>(task: () => Promise<T>) =>
      this.authenticationMutex.runExclusive(async () => {
        check();
        await this.prepareWalletRecoveryAccess();
        check();
        await readPair();
        return task();
      });
    const withSdk = async <T>(
      enrollment: LocalPasskeyEnrollment,
      action: (controls: DeviceUnlockControls) => Promise<T>
    ) => {
      check();
      const controls = this.localPasskeyControls?.get(keyring);
      if (!controls || this.localPasskeySdkPort) throw localPasskeyError();
      this.localPasskeySdkPort = enrollment.sdkPort;
      try {
        return await action(controls);
      } finally {
        if (this.localPasskeySdkPort === enrollment.sdkPort)
          this.localPasskeySdkPort = undefined;
      }
    };
    const controller = createOwnedLocalPasskeyController({
      authority: { signal: authority.signal, assertCurrent: check },
      storage,
      origin,
      crypto,
      randomId,
      now: () => performance.now(),
      wallTime: Date.now,
      issue: (enrollment, password, assertCurrent) =>
        run(async () => {
          const remaining = await this.checkRateLimit();
          check();
          if (remaining > 0) throw new PasswordCooldownError(remaining);
          assertSynchronousEvmFeeGuard(assertCurrent);
          if (!keyring.isUnlocked()) throw localPasskeyError();
          const accepted = await withSdk(enrollment, (controls) =>
            enrollment.issue(
              async (guard) => {
                const result = await controls.issue(password, guard);
                if (
                  result === false &&
                  walletGeneration === this.walletStateGeneration
                ) {
                  // A definitive password verdict is charged once to the same vault,
                  // even if its document retired while the KDF was running.
                  const observed = await readBrowserDeviceUnlockVaultPair(
                    chrome.storage.local
                  );
                  if (
                    walletGeneration === this.walletStateGeneration &&
                    observed?.pairFingerprint === pairFingerprint
                  )
                    await this.recordFailedAttempt();
                }
                return result;
              },
              assertCurrent,
              null
            )
          );
          check();
          await readPair();
          assertSynchronousEvmFeeGuard(assertCurrent);
          if (accepted) {
            await this.resetRateLimit();
            check();
          }
          return accepted;
        }),
      resume: (enrollment, assertCurrent) =>
        run(async () => {
          check();
          assertSynchronousEvmFeeGuard(assertCurrent);
          if (keyring.isUnlocked()) throw localPasskeyError();
          let complete = false;
          try {
            const accepted = await withSdk(enrollment, (controls) =>
              enrollment.resume(
                (guard) => controls.resume(guard),
                assertCurrent,
                () => keyring.lockWallet()
              )
            );
            check();
            await readPair();
            assertSynchronousEvmFeeGuard(assertCurrent);
            if (!accepted) return false;
            await this.finishControllerUnlock(
              generation,
              keyring,
              false,
              false,
              assertCurrent
            );
            check();
            complete = true;
            return true;
          } finally {
            if (!complete) await keyring.lockWallet();
          }
        }),
      disable: (action, password, assertCurrent) =>
        run(async () => {
          check();
          assertSynchronousEvmFeeGuard(assertCurrent);
          if (!keyring.isUnlocked()) throw localPasskeyError();
          await this.getSeedForCurrentSession(password, generation);
          check();
          await readPair();
          assertSynchronousEvmFeeGuard(assertCurrent);
          await action();
          check();
        }),
      onDispose: () => {
        retired = true;
        this.localPasskeyControllers?.delete(controller);
      },
    });
    (this.localPasskeyControllers ??= new Set()).add(controller);
    return controller;
  }

  public async unlockFromController(pwd: string): Promise<boolean> {
    const generation = this.walletSessionGeneration;
    return this.authenticationMutex.runExclusive(() =>
      this.unlockFromControllerExclusive(pwd, generation)
    );
  }

  private async unlockFromControllerExclusive(
    pwd: string,
    generation: number
  ): Promise<boolean> {
    this.assertCurrentWalletSession(generation);
    await this.prepareWalletRecoveryAccess();
    this.assertCurrentWalletSession(generation);
    const keyring = this.getActiveKeyring();
    const wasUnlocked = keyring.isUnlocked();
    // Check rate limiting for failed unlock attempts (uses persisted state)
    const remainingLockout = await this.checkRateLimit();
    this.assertCurrentWalletSession(generation);
    if (remainingLockout > 0) {
      throw new Error(
        `Too many failed attempts. Please wait ${remainingLockout} seconds before trying again.`
      );
    }

    // Ensure clean network state during login
    store.dispatch(resetNetworkStatus());
    let authenticated = false;

    try {
      console.log('[MainController] Attempting unlock...');

      // Ensure storage is initialized before attempting unlock
      const storageManager = StorageManager.getInstance();
      await storageManager.ensureInitialized();
      this.assertCurrentWalletSession(generation);
      console.log(
        '[MainController] Storage initialized, proceeding with unlock...'
      );

      // DEFENSIVE CHECK: Ensure vault state is properly initialized before keyring operations
      const currentVaultState = store.getState().vault;

      if (!currentVaultState.activeNetwork) {
        console.warn(
          '[MainController] activeNetwork is undefined during unlock, initializing vault state'
        );
        store.dispatch(
          setNetworkChange({
            activeNetwork: SYSCOIN_UTXO_MAINNET_NETWORK,
          })
        );
      }

      if (!currentVaultState.activeAccount) {
        console.warn(
          '[MainController] activeAccount is undefined during unlock, setting default'
        );
        store.dispatch(
          setActiveAccount({
            id: 0,
            type: KeyringAccountType.HDAccount,
          })
        );
      }

      this.lockAllKeyrings();
      // Skip rate limiting here since it's handled above in unlockFromController
      const { canLogin, needsAccountCreation } = await this.unlockKeyring(
        pwd,
        generation
      );

      if (!canLogin) {
        console.error('[MainController] Unlock failed - invalid password');
        throw new Error(INVALID_PASSWORD_ERROR);
      }
      authenticated = true;
      this.assertCurrentWalletSession(generation, keyring);
      await this.resetRateLimit();

      return await this.finishControllerUnlock(
        generation,
        keyring,
        wasUnlocked,
        needsAccountCreation,
        () => undefined
      );
    } catch (error) {
      console.error('[MainController] Unlock error:', error);

      if (
        authenticated &&
        generation === this.walletSessionGeneration &&
        keyring === this.getActiveKeyring()
      ) {
        // Authentication succeeded, but this session must not remain usable
        // after the UI reports a startup failure. This is not a bad password.
        this.justUnlocked = false;
        this.isStartingUp = false;
        try {
          await keyring.lockWallet();
        } catch (lockError) {
          console.error('[MainController] Session cleanup failed:', lockError);
        }
      }

      throw error;
    }
  }

  private async finishControllerUnlock(
    generation: number,
    keyring: KeyringManager,
    wasUnlocked: boolean,
    needsAccountCreation: boolean | undefined,
    assertOwner: () => void
  ): Promise<boolean> {
    const check = () => {
      this.assertCurrentWalletSession(generation, keyring);
      assertSynchronousEvmFeeGuard(assertOwner);
      this.assertCurrentWalletSession(generation, keyring);
    };
    check();
    const controller = getController();
    console.log('[MainController] Unlock successful');

    // A new authenticated session never inherits an older unsigned draft.
    // Password verification inside an existing session keeps its caller.
    if (!wasUnlocked) {
      await clearNavigationState();
      check();
    }

    // Check if this is a migration from old vault format that needs account creation
    if (needsAccountCreation) {
      const assertSafeFirstAccountCreation = () => {
        const migrationVault = store.getState().vault;
        assertCompleteHDAccountData(migrationVault.accounts.HDAccount);
        // The keyring flag also covers a stale/missing active selection. It is
        // not permission to replace an existing default account or its data.
        if (
          Object.keys(migrationVault.accounts.HDAccount).length > 0 ||
          migrationVault.activeAccount.type !== KeyringAccountType.HDAccount ||
          migrationVault.activeAccount.id !== 0
        ) {
          throw new AccountRecoveryRequiredError();
        }
        assertEmptyHDAccountMetadata(migrationVault);
      };
      assertSafeFirstAccountCreation();

      console.log(
        '[MainController] Detected migration from old vault format - creating first account'
      );

      try {
        const account = await keyring.createFirstAccount();
        check();
        assertCompleteHDAccountData({ 0: account });
        // Recheck after asynchronous derivation, immediately before commit.
        assertSafeFirstAccountCreation();

        console.log(
          '[MainController] Created first account after migration:',
          account.address
        );

        // Add account to Redux state
        store.dispatch(
          createAccount({
            account: account,
            accountType: KeyringAccountType.HDAccount,
          })
        );

        store.dispatch(
          setActiveAccount({
            id: account.id,
            type: KeyringAccountType.HDAccount,
          })
        );

        // Save the newly created account
        this.saveWalletState('migration-account-creation', true);
      } catch (error) {
        console.error(
          '[MainController] Failed to create account after migration:',
          error
        );
        throw new Error('Failed to create account after migration');
      }
    }

    // Never rebuild persisted accounts as a side effect of authentication.
    assertCompleteHDAccountData(store.getState().vault.accounts.HDAccount);
    check();

    // Set flags to indicate we just unlocked and are starting up
    this.justUnlocked = true;
    this.isStartingUp = true;

    // Redux state should already be correct from persistence
    // The active keyring and Redux should be in sync - no need to update

    controller.dapp
      .handleStateChange(PaliEvents.lockStateChanged, {
        method: PaliEvents.lockStateChanged,
        params: {
          // Don't send accounts array - let DAppController determine accounts per dapp
          isUnlocked: true, // We just unlocked successfully
        },
      })
      .catch((error) => {
        console.error(
          '[MainController] Failed to notify dapps about unlock:',
          error
        );
        // Non-critical - popup update failure doesn't affect unlock success
      });

    // No need to update xprv in Redux store - private keys should only be accessed
    // through KeyringManager methods for security
    store.dispatch(setLastLogin());

    // Run full Pali update in background (non-blocking)
    setTimeout(() => {
      if (generation !== this.walletSessionGeneration) return;
      // Fetch fresh fiat prices immediately after successful unlock
      Promise.all([
        this.setFiat().catch((error) =>
          console.error(
            '[MainController] Failed to set fiat after unlock:',
            error
          )
        ),
        this.getLatestUpdateForCurrentAccount(true, true, false, true).catch(
          (error) =>
            console.error(
              '[MainController] Failed to update account after unlock:',
              error
            )
        ),
      ]);
    }, 10);

    // Start auto-lock timer if enabled (> 0)
    const { advancedSettings } = store.getState().vaultGlobal;
    {
      const _raw = (advancedSettings?.autolock as any) ?? 0;
      const _minutes = Number(_raw);
      if (Number.isFinite(_minutes) && _minutes > 0) {
        await this.startAutoLockTimer();
      }
    }

    // Clear startup flags after 2 seconds
    setTimeout(() => {
      if (generation !== this.walletSessionGeneration) return;
      this.justUnlocked = false;
      this.isStartingUp = false;

      // Also clean up stale network quality data after startup
      store.dispatch(clearNetworkQualityIfStale());
    }, 2000); // 2 seconds - enough time for all initialization

    check();
    return true;
  }

  public async createWallet(password: string, phrase: string): Promise<void> {
    return this.runWalletSetup(false, password, phrase);
  }

  public async beginWalletRecovery(): Promise<string> {
    const generation = this.walletSessionGeneration;
    return this.authenticationMutex.runExclusive(async () => {
      const recovery = await import('./walletRecovery');
      this.assertCurrentWalletSession(generation);
      return recovery.beginWalletRecovery(this, this.walletRecoveryContext());
    });
  }

  public async beginLockedWalletReset(): Promise<string> {
    const generation = this.walletSessionGeneration;
    return this.authenticationMutex.runExclusive(async () => {
      const recovery = await import('./walletRecovery');
      this.assertCurrentWalletSession(generation);
      return recovery.beginLockedWalletReset(
        this,
        this.walletRecoveryContext()
      );
    });
  }

  public async resetLockedWallet(
    ticket: unknown,
    confirmation: unknown
  ): Promise<boolean> {
    if (this.isCreatingWallet || this.isResettingWallet)
      throw new Error('Wallet setup is already in progress');
    // Reserve before awaiting the mutex: a lost reply cannot queue another
    // destructive reset or wallet creation behind this explicit request.
    this.isCreatingWallet = true;
    const generation = this.walletSessionGeneration;
    try {
      return await this.authenticationMutex.runExclusive(async () => {
        const recovery = await import('./walletRecovery');
        this.assertCurrentWalletSession(generation);
        const previousOrigins = Object.keys(getController().dapp.getAll());
        await recovery.resetLockedWallet(
          this,
          ticket,
          confirmation,
          this.walletRecoveryContext()
        );
        // The old password's lockout must not follow the new empty wallet.
        // Failure remains an unknown outcome to the UI, which reloads rather
        // than retrying the destructive operation.
        try {
          await this.resetRateLimit();
        } finally {
          // The erase is committed; disconnect old dapps even if lockout cleanup fails.
          await this.finishWalletRemoval(previousOrigins);
        }
        return true;
      });
    } finally {
      this.isCreatingWallet = false;
    }
  }

  private walletRecoveryContext() {
    return {
      getState: store.getState,
      persistenceMutex: walletPersistenceMutex,
      readPresence: readWalletPresence,
      rehydrate: (state: any) =>
        rehydrateStore(
          store,
          {
            ...state,
            ...(state.dapp
              ? { dapp: readStoredDappPermissions(state.dapp) }
              : {}),
          },
          state.vaultGlobal?.activeSlip44,
          false
        ),
      storage: chromeStorage,
    };
  }

  private async prepareWalletRecoveryAccess(): Promise<void> {
    if (this.recoveryJournalPending)
      await (
        await import('./walletRecovery')
      ).prepareWalletRecoveryAccess(this, this.walletRecoveryContext());
  }

  public async recoverWalletFromSeed(
    password: string,
    phrase: string,
    ticket: string
  ): Promise<void> {
    return this.runWalletSetup(true, password, phrase, ticket);
  }

  private async runWalletSetup(
    recovery: boolean,
    password: string,
    phrase: string,
    ticket?: string
  ): Promise<void> {
    if (this.isCreatingWallet)
      throw new Error('Wallet creation is already in progress');
    // Reserve before the mutex await so a lost reply cannot queue a second
    // destructive reset behind the original creation.
    this.isCreatingWallet = true;
    const walletStateGeneration = this.walletStateGeneration;
    const generation = this.walletSessionGeneration;
    try {
      return await (
        await import('./walletRecovery')
      ).runWalletSetup(
        this,
        recovery,
        password,
        phrase,
        ticket,
        walletStateGeneration,
        generation,
        this.walletRecoveryContext()
      );
    } finally {
      this.isCreatingWallet = false;
    }
  }

  private async activateRecoveredWallet(
    password: string,
    assertCurrent: () => void
  ): Promise<void> {
    assertCurrent();
    const keyring = this.getActiveKeyring();
    const result = await keyring.unlock(password);
    assertCurrent();
    if (
      keyring !== this.getActiveKeyring() ||
      result?.canLogin !== true ||
      result.needsAccountCreation
    ) {
      await keyring.lockWallet();
      throw new Error('Recovered wallet authentication failed');
    }
  }

  private async createWalletExclusive(
    password: string,
    phrase: string
  ): Promise<void> {
    // Check required crypto before any cleanup for the admitted new setup.
    if (!globalThis.crypto?.subtle || !globalThis.crypto?.getRandomValues) {
      throw new Error('WebCrypto is required for wallet creation');
    }
    let creationKeyring: KeyringManager | undefined;
    try {
      // Ensure a FULL reset before creating a new wallet (import/fresh create)
      await this.resetWalletState({ resetNetworks: true });

      // Reset active slip44 and create a TRULY clean vault for default UTXO network
      store.dispatch(setActiveSlip44(DEFAULT_UTXO_SLIP44));
      store.dispatch(forgetWallet());
      store.dispatch(
        // Clean slate: no accounts/assets/txs; sets activeNetwork to provided network
        initializeCleanVaultForSlip44(SYSCOIN_UTXO_MAINNET_NETWORK)
      );

      // CRITICAL FIX: Ensure vault state is properly initialized before keyring operations
      // The keyring manager expects activeNetwork and activeAccount to exist
      const currentVaultState = store.getState().vault;

      if (!currentVaultState.activeNetwork) {
        console.warn(
          '[MainController] activeNetwork is undefined, initializing vault state'
        );
        // Force initialization of vault state with defaults
        // This ensures activeNetwork exists before keyring operations
        store.dispatch(
          setNetworkChange({
            activeNetwork: SYSCOIN_UTXO_MAINNET_NETWORK,
          })
        );
      }

      if (!currentVaultState.activeAccount) {
        console.warn(
          '[MainController] activeAccount is undefined, setting default'
        );
        // Ensure activeAccount exists
        store.dispatch(
          setActiveAccount({
            id: 0,
            type: KeyringAccountType.HDAccount,
          })
        );
      }

      const keyring = this.getActiveKeyring();
      creationKeyring = keyring;
      const creationGeneration = this.walletSessionGeneration;

      // This now uses the separated approach internally:
      // 1. initializeSession() - creates session data only
      // 2. createFirstAccount() - creates account without signer setup
      const account = await keyring.initializeWalletSecurely(phrase, password);
      this.assertCurrentWalletSession(creationGeneration, keyring);
      assertCompleteHDAccountData({ 0: account });

      // Add account to Redux state FIRST (before signer setup)
      store.dispatch(
        createAccount({
          account: account,
          accountType: KeyringAccountType.HDAccount,
        })
      );
      store.dispatch(
        setActiveAccount({
          id: account.id,
          type: KeyringAccountType.HDAccount,
        })
      );

      // Now account exists in vault state, so signer setup will work properly
      // (This is handled in the session transfer logic for network switching)

      // Update global settings to mark that we now have an encrypted vault
      store.dispatch(setHasEncryptedVault(true));
      store.dispatch(setLastLogin());

      // Save vault state to persistent storage after creating the first account
      // Use sync=true to ensure save completes before continuing
      await this.saveWalletState('create-wallet', true, true);
      this.assertCurrentWalletSession(creationGeneration, keyring);

      // Start auto-lock timer if enabled (> 0)
      const { advancedSettings } = store.getState().vaultGlobal;
      {
        const _raw = (advancedSettings?.autolock as any) ?? 0;
        const _minutes = Number(_raw);
        if (Number.isFinite(_minutes) && _minutes > 0) {
          await this.startAutoLockTimer();
          this.assertCurrentWalletSession(creationGeneration, keyring);
        }
      }

      setTimeout(() => {
        if (creationGeneration !== this.walletSessionGeneration) return;
        // Wrap in try-catch to prevent unhandled errors
        Promise.all([
          this.setFiat().catch((error) =>
            console.error(
              '[MainController] Failed to set fiat after wallet creation:',
              error
            )
          ),
          this.getLatestUpdateForCurrentAccount(false, true).catch((error) =>
            console.error(
              '[MainController] Failed to update account after wallet creation:',
              error
            )
          ),
        ]);
      }, 10);
    } catch (error) {
      if (creationKeyring) {
        try {
          await creationKeyring.lockWallet();
        } catch (lockError) {
          console.error(
            '[MainController] Creation session cleanup failed:',
            lockError
          );
        }
      }
      console.error('[MainController] Failed to create wallet:', error);
      throw error;
    }
  }

  public lock() {
    this.fiatQuoteGeneration += 1;
    this.advanceWalletSession();
    this.networkRequestGeneration += 1;
    this.isNetworkSwitching = false;
    const controller = getController();

    // Clear any pending timers before locking
    this.clearAllTimers();

    // Clean up notification manager to prevent memory leaks
    notificationManager.cleanup();

    void cancelSLHDSAWorkerInOffscreen();
    clearRuntimeSLHDSAStates();
    this.lockAllKeyrings();
    // Lock can happen with no popup open to perform UI cleanup.
    void clearNavigationState();

    // Stop auto-lock timer when wallet is locked
    // This is best-effort - don't let timer cleanup failures prevent wallet lock
    this.stopAutoLockTimer().catch((error) => {
      console.error(
        '[MainController] Failed to stop auto-lock timer on lock:',
        error
      );
      // Continue with lock even if timer cleanup fails
      // The timer will be cleared on next unlock anyway
    });

    // Emergency save any dirty vaults before clearing cache
    vaultCache.emergencySave().catch((error) => {
      console.error(
        '[MainController] Failed to emergency save on lock:',
        error
      );
    });

    // Clear vault cache on lock
    vaultCache.clearCache();

    // Stop all rapid polling when wallet is locked
    this.stopAllRapidPolling();

    store.dispatch(setLastLogin());

    // Send lockStateChanged event which will trigger accountsChanged internally
    // The provider will call _handleUnlockStateChanged which then calls _handleAccountsChanged
    controller.dapp
      .handleStateChange(PaliEvents.lockStateChanged, {
        method: PaliEvents.lockStateChanged,
        params: {
          // Don't send accounts array - DAppController will set it to empty when isUnlocked is false
          isUnlocked: false, // Explicitly set to false when locking
        },
      })
      .catch((error) => {
        console.error(
          '[MainController] Failed to notify dapps about lock state:',
          error
        );
        // Non-critical - dapp notification failure doesn't prevent wallet lock
      });
    return;
  }

  private accountMutationContext() {
    this.assertWalletReadyForSigning();
    const generation = this.walletSessionGeneration;
    const keyring = this.getActiveKeyring();
    return {
      keyring,
      assertCurrent: () => {
        this.assertWalletReadyForSigning();
        this.assertCurrentWalletSession(generation);
        if (keyring !== this.getActiveKeyring())
          throw new Error(WALLET_SESSION_CHANGED_ERROR);
      },
    };
  }

  public async createAccount(
    label?: string,
    accountType: KeyringAccountType = KeyringAccountType.HDAccount
  ): Promise<IKeyringAccountState> {
    const { keyring, assertCurrent } = this.accountMutationContext();
    if (accountType === KeyringAccountType.SmartAccount) {
      return this.createSmartAccountRecord({ label });
    }

    assertCompleteHDAccountData(store.getState().vault.accounts.HDAccount);
    const newAccount = await keyring.addNewAccount(label);
    assertCurrent();
    assertCompleteHDAccountData(store.getState().vault.accounts.HDAccount);

    // Validate account creation was successful before storing in Redux
    if (!newAccount.address || !newAccount.xpub) {
      console.error(
        '[MainController] Account creation returned invalid data:',
        {
          hasAddress: !!newAccount.address,
          hasXpub: !!newAccount.xpub,
          keyringUnlocked: keyring.isUnlocked(),
        }
      );
      throw new Error(
        'Account creation failed: invalid account data returned from keyring'
      );
    }

    await this.storeCreatedAccount(
      newAccount,
      KeyringAccountType.HDAccount,
      assertCurrent
    );

    // Double-check the account was stored correctly
    const { accounts } = store.getState().vault;
    const storedAccount = accounts.HDAccount[newAccount.id];
    if (!storedAccount?.xpub) {
      console.error(
        '[MainController] WARNING: Account stored without xpub, attempting repair...'
      );
      // Attempt immediate repair
      store.dispatch(
        setAccountPropertyByIdAndType({
          id: newAccount.id,
          type: KeyringAccountType.HDAccount,
          property: 'xpub',
          value: newAccount.xpub,
        })
      );
    }

    setTimeout(() => {
      this.refreshActiveAccountLightweight('account creation');
      store.dispatch(setIsPollingUpdate(false));
      store.dispatch(setPostNetworkSwitchLoading(false));
    }, 10);
    return newAccount;
  }

  public async createSmartAccount(params?: { label?: string }) {
    if (params && ('address' in params || 'metadata' in params))
      throw new Error(
        'Smart account creation does not accept an address or metadata'
      );
    return this.createSmartAccountRecord({ label: params?.label });
  }

  private async createSmartAccountRecord(params: {
    label?: string;
  }): Promise<IKeyringAccountState> {
    const { keyring, assertCurrent: assertWallet } =
      this.accountMutationContext();
    const networkRequest = this.networkRequestGeneration;
    const assertWalletCurrent = () => {
      assertWallet();
      if (
        !keyring.isUnlocked() ||
        this.isNetworkSwitching ||
        this.isAccountSwitching ||
        this.networkRequestGeneration !== networkRequest
      )
        throw new Error(WALLET_SESSION_CHANGED_ERROR);
    };
    const bootstrap =
      this.smartAccount.captureSmartAccountBootstrap(assertWalletCurrent);
    const { assertCurrent } = bootstrap;
    const chainId = store.getState().vault.activeNetwork.chainId;
    assertCurrent();
    const account = await keyring.createSmartAccount({
      deriveAccount: bootstrap.deriveAccount,
      label: params.label,
    });
    assertCurrent();
    requireSmartAccountAddressIdentity(account, chainId);

    await this.storeCreatedAccount(
      account,
      KeyringAccountType.SmartAccount,
      assertCurrent
    );

    setTimeout(() => {
      this.refreshActiveAccountLightweight('smart account creation');
      store.dispatch(setIsPollingUpdate(false));
      store.dispatch(setPostNetworkSwitchLoading(false));
    }, 10);

    return account;
  }

  public async prepareSmartAccount(params: {
    accountIndex?: number;
    authenticator: PaliSmartAccountAuthenticatorSetup;
    label?: string;
  }): Promise<{
    address: string;
    deploymentActionHash?: string;
    deploymentExecution?: {
      data: string;
      deadline: number;
      nonce: string;
      target: string;
      value: string;
    };
    deploymentExecutions?: Array<{
      data: string;
      deadline: number;
      nonce: string;
      target: string;
      value: string;
    }>;
    factoryAddress: string;
    metadata: ISmartAccountMetadata;
  }> {
    this.assertWalletReadyForSigning();
    return this.smartAccount.prepareSmartAccount(params);
  }

  public async registerSmartAccountOnChain(
    params: { accountId: number; expectedContext?: IEvmTransactionContext },
    authority: SmartAccountControllerAuthority
  ) {
    this.assertWalletReadyForSigning();
    if (authority?.kind !== 'document' || !authority.signal)
      throw new Error('Owned document authority is required');
    assertSynchronousEvmFeeGuard(authority.assertCurrent);
    if (authority.signal.aborted)
      throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    return this.smartAccount.registerSmartAccountOnChain(params, authority);
  }

  public async hydrateSmartAccount(
    accountId: number,
    expectedContext?: IEvmTransactionContext
  ): Promise<ISmartAccountMetadata> {
    return this.smartAccount.hydrateSmartAccount(accountId, expectedContext);
  }

  public async getSmartAccountNativeGasStatus(params: {
    accountId: number;
  }): Promise<{
    balance: string;
    gasUnitsReserve: string;
    hasNativeGas: boolean;
    hasZkSysGasTankGas: boolean;
    requiredBalance: string;
  }> {
    return this.smartAccount.getSmartAccountNativeGasStatus(params);
  }

  public async preflightSmartAccountCustomValidator(params: {
    accountId: number;
    address: string;
  }) {
    return this.smartAccount.preflightSmartAccountCustomValidator(params);
  }

  public async addSmartAccountCustomModule(params: {
    accountId: number;
    expectedContext?: IEvmTransactionContext;
    record: {
      address: string;
      initData?: string;
      moduleType: number;
      name: string;
    };
  }): Promise<ISmartAccountMetadata> {
    return this.smartAccount.addSmartAccountCustomModule(params);
  }

  public async removeSmartAccountCustomModule(params: {
    accountId: number;
    address: string;
    expectedContext?: IEvmTransactionContext;
  }): Promise<ISmartAccountMetadata> {
    return this.smartAccount.removeSmartAccountCustomModule(params);
  }

  public assertSmartAccountSupported(): Promise<boolean> {
    return this.smartAccount.assertSmartAccountSupported();
  }

  public getSmartAccountInfrastructureStatus(forceRefresh = false) {
    return this.smartAccount.getSmartAccountInfrastructureStatus(forceRefresh);
  }

  public deploySmartAccountInfrastructure(params?: { feeReviewId?: string }) {
    this.assertWalletReadyForSigning();
    return this.smartAccount.deploySmartAccountInfrastructure(params);
  }

  public async prepareSmartAccountExecution(params: {
    accountId?: number;
    data?: string;
    target: string;
    value: string;
  }): Promise<{
    accountId: number;
    actionHash: string;
    execution: {
      data: string;
      nonce: string;
      target: string;
      value: string;
    };
    executionCalldata: string;
    executions: Array<{
      data: string;
      nonce: string;
      target: string;
      value: string;
    }>;
    gasPayer: {
      address: string;
      id: number;
      type: KeyringAccountType;
    };
    mode: string;
    userOperation: SmartAccountPackedUserOperation;
    validator: string;
  }> {
    this.assertWalletReadyForSigning();
    return this.smartAccount.prepareSmartAccountExecution(params);
  }

  public async prepareSmartAccountExecutions(
    params: Array<{
      data?: string;
      target: string;
      value: string;
    }>,
    accountId?: number,
    options?: Parameters<
      typeof this.smartAccount.prepareSmartAccountExecutions
    >[2]
  ): Promise<{
    accountId: number;
    actionHash: string;
    execution: {
      data: string;
      nonce: string;
      target: string;
      value: string;
    };
    executionCalldata: string;
    executionContextId: string;
    executions: Array<{
      data: string;
      nonce: string;
      target: string;
      value: string;
    }>;
    gasPayer: {
      address: string;
      id: number;
      type: KeyringAccountType;
    };
    maxFeePerGas: string;
    maxPriorityFeePerGas?: string;
    mode: string;
    userOperation: SmartAccountPackedUserOperation;
    validator: string;
  }> {
    this.assertWalletReadyForSigning();
    return this.smartAccount.prepareSmartAccountExecutions(
      params,
      accountId,
      options
    );
  }

  private captureSmartAccountAuthorizationSession(
    expected?: IEvmTransactionContext,
    accountId?: number
  ) {
    this.assertWalletReadyForSigning();
    const read = this.captureFreshEvmRead(getWalletNavigationScope());
    const generation = this.walletSessionGeneration;
    const { vault } = store.getState();
    const selected = { ...vault.activeAccount };
    const account = vault.accounts[selected.type]?.[selected.id];
    if (
      selected.type !== KeyringAccountType.SmartAccount ||
      !account?.isSmartAccount ||
      !account.smartAccount ||
      vault.isBitcoinBased ||
      (accountId !== undefined && accountId !== selected.id)
    )
      throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    const assertCurrent = () => {
      this.assertWalletReadyForSigning();
      this.assertCurrentWalletSession(generation, read.keyring);
      read.assertCurrent();
      if (expected)
        this.smartAccount.assertExpectedExecutionContext(expected, selected.id);
      const current = store.getState().vault;
      if (
        current.activeAccount.id !== selected.id ||
        current.activeAccount.type !== selected.type ||
        current.accounts[selected.type]?.[selected.id]?.address !==
          account.address
      )
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    };
    assertCurrent();
    return {
      account,
      read,
      assertCurrent,
      records: this.getRetainedEvmRecords(),
      session: { keyring: read.keyring, assertCurrent },
    };
  }

  public async prepareSmartAccountCancellation(
    request: import('../../../wallet/smartAccountCancellation').SmartAccountCancellationRequest,
    accountId: number,
    options: { expectedContext: IEvmTransactionContext }
  ) {
    if (
      !options?.expectedContext ||
      !request ||
      typeof request.originalHash !== 'string' ||
      !/^0x[\da-f]{64}$/i.test(request.originalHash) ||
      (request.operationHash !== undefined &&
        !/^0x[\da-f]{64}$/i.test(request.operationHash))
    )
      throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    const owned = this.captureSmartAccountAuthorizationSession(
      options.expectedContext,
      accountId
    );
    const chainId = owned.read.network.chainId;
    const referenceHash = request.originalHash.toLowerCase();
    let outer = await owned.records.readSmartAccountReplayExact(
      owned.session,
      String(chainId),
      owned.account.address,
      referenceHash
    );
    const operationHash =
      request.operationHash?.toLowerCase() ??
      outer?.operations[0]?.operationHash ??
      referenceHash;
    const authorization =
      await owned.records.readSmartAccountAuthorizationExact(
        owned.session,
        String(chainId),
        owned.account.address,
        operationHash
      );
    if (!outer && authorization)
      outer = await owned.records.findSmartAccountAuthorizationOuter(
        owned.session,
        String(chainId),
        owned.account.address,
        operationHash
      );
    owned.assertCurrent();
    const { captureSmartAccountCancellation } = await import(
      /* webpackChunkName: "smart-account" */ '../../../wallet/smartAccountCancellation'
    );
    const cancellation = await owned.read.run((provider) =>
      withEvmReadPhase(provider, owned.assertCurrent, async (phase) => {
        const block = await phase.send('eth_getBlockByNumber', [
          'latest',
          false,
        ]);
        return captureSmartAccountCancellation({
          account: owned.account.address,
          chainId,
          observedAt: {
            hash: readEvmRpcHash(block?.hash),
            number: readEvmRpcQuantity(block?.number).toString(),
          },
          ...(authorization ? { authorization } : {}),
          ...(outer ? { outer: outer.entry } : {}),
          operationHash,
          referenceHash,
        });
      })
    );
    owned.assertCurrent();
    return this.smartAccount.prepareSmartAccountCancellation(
      cancellation,
      accountId,
      options
    );
  }

  public async submitSmartAccountExecution(
    params: SmartAccountSubmitParams,
    authority: SmartAccountControllerAuthority
  ) {
    this.assertWalletReadyForSigning();
    if (authority?.kind !== 'document' || !authority.signal)
      throw new Error('Owned document authority is required');
    const generation = this.walletSessionGeneration;
    const assertCurrent = () => {
      this.assertWalletReadyForSigning();
      this.assertCurrentWalletSession(generation);
      assertSynchronousEvmFeeGuard(authority.assertCurrent);
      if (authority.signal.aborted)
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    };
    assertCurrent();
    return this.smartAccount.submitSmartAccountExecution(
      params,
      assertCurrent,
      authority.confirmFee
        ? async (review) => {
            assertCurrent();
            const id = await authority.confirmFee!(review);
            assertCurrent();
            return id;
          }
        : undefined,
      authority.allowInlinePayerBudget === true
    );
  }

  public async prepareSmartAccountGuardianRegistration(params: {
    guardian: string;
    recoveryDelay?: number;
    threshold?: number;
  }) {
    return this.smartAccount.prepareSmartAccountGuardianRegistration(params);
  }

  public async getSmartAccountGuardianRecoveryStatus(params: {
    account: string;
    guardian?: string;
    guardianApproval?: 'ecdsa' | 'contract';
    intent?: GuardianRecoveryIntent;
    knownOperationId?: string;
  }) {
    return this.smartAccount.getSmartAccountGuardianRecoveryStatus(params);
  }

  public async getSmartAccountGuardianRemovalStatus(accountId: number) {
    return this.smartAccount.getSmartAccountGuardianRemovalStatus(accountId);
  }

  public async prepareSmartAccountGuardianPolicyUpdate(params: {
    recoveryDelay: number;
    threshold?: number;
  }) {
    return this.smartAccount.prepareSmartAccountGuardianPolicyUpdate(params);
  }

  public async prepareSmartAccountGuardianRemoval(params: {
    guardian?: string;
    threshold?: number;
  }) {
    return this.smartAccount.prepareSmartAccountGuardianRemoval(params);
  }

  public async submitSmartAccountGuardianPolicyTransaction(params: {
    actionHash?: string;
    execution: {
      data: string;
      deadline: number;
      nonce: string;
      target: string;
      value: string;
    };
    executions?: Array<{
      data: string;
      deadline: number;
      nonce: string;
      target: string;
      value: string;
    }>;
    signature: string;
  }) {
    this.assertWalletReadyForSigning();
    return this.smartAccount.submitSmartAccountGuardianPolicyTransaction(
      params
    );
  }

  public async submitSmartAccountGuardianStartRecovery(params: {
    account: string;
    expectedClaimHash: string | null;
    expectedContext?: IEvmTransactionContext;
    guardian: string;
    readyAt: number;
    replacement: GuardianRecoveryReplacement;
    target: PaliRecoveryTarget;
  }) {
    this.assertWalletReadyForSigning();
    return this.smartAccount.submitSmartAccountGuardianStartRecovery(params);
  }

  public async prepareSmartAccountGuardianStartRecovery(params: {
    account: string;
    expectedClaimHash: string | null;
    expectedContext?: IEvmTransactionContext;
    guardian: string;
    operation: SmartAccountGuardianRecoveryOperation | null;
    readyAt: number;
    replacement: GuardianRecoveryReplacement;
    target: PaliRecoveryTarget;
  }) {
    this.assertWalletReadyForSigning();
    return this.smartAccount.prepareSmartAccountGuardianStartRecovery(params);
  }

  public async submitPreparedSmartAccountGuardianStartRecovery(params: {
    account: string;
    approval: { guardian: string; signature: string };
    claimHash: string;
    executionContextId?: string;
    expectedContext?: IEvmTransactionContext;
    feeReviewId?: string;
    gasPayer?: { address: string; id: number; type: KeyringAccountType };
    guardian: string;
    operation: SmartAccountGuardianRecoveryOperation;
  }) {
    this.assertWalletReadyForSigning();
    return this.smartAccount.submitPreparedSmartAccountGuardianStartRecovery(
      params
    );
  }

  public async validateSmartAccountGuardianRecoveryOperation(params: {
    account: string;
    operation: Omit<SmartAccountGuardianRecoveryOperation, 'hash'> & {
      hash?: string;
    };
  }) {
    return this.smartAccount.validateSmartAccountGuardianRecoveryOperation(
      params
    );
  }

  public async finalizeSmartAccountGuardianRecovery(params: {
    claim: GuardianRecoveryClaim;
    expectedClaimHash: string | null;
    expectedContext?: IEvmTransactionContext;
    feeReviewId?: string;
  }) {
    this.assertWalletReadyForSigning();
    return this.smartAccount.finalizeSmartAccountGuardianRecovery(params);
  }

  public async reconcileSmartAccountGuardianRecovery(params: {
    account: string;
    expectedClaimHash: string;
    expectedContext: IEvmTransactionContext;
  }) {
    this.assertWalletReadyForSigning();
    return this.smartAccount.reconcileSmartAccountGuardianRecovery(params);
  }

  public async retireSmartAccountGuardianRecovery(params: {
    account: string;
    expectedClaimHash: string;
    expectedContext: IEvmTransactionContext;
  }) {
    this.assertWalletReadyForSigning();
    return this.smartAccount.retireSmartAccountGuardianRecovery(params);
  }

  public async setAccount(
    id: number,
    type: KeyringAccountType,
    sync = false,
    expectedAddress?: string
  ): Promise<void> {
    // Use AsyncMutex for cross-context synchronization
    // This prevents concurrent account switches across all contexts
    return accountSwitchMutex.runExclusive(async () => {
      let ownsSwitchingAccount = false;
      try {
        const { accounts, activeAccount, activeNetwork } =
          store.getState().vault;
        const account = accounts[type]?.[id];
        if (!account) {
          throw new Error('Account not found');
        }
        if (expectedAddress !== undefined) {
          // Approval windows can outlive a vault change and account ids are
          // reused across vaults. Bind consent to the displayed address while
          // holding the switch mutex, before changing any wallet state.
          const matchesAddress =
            typeof expectedAddress === 'string' &&
            expectedAddress.length > 0 &&
            typeof account.address === 'string' &&
            (activeNetwork.kind === INetworkType.Ethereum
              ? account.address.toLowerCase() === expectedAddress.toLowerCase()
              : account.address === expectedAddress);
          if (!matchesAddress) {
            throw new Error(
              'Account context changed. Please cancel and retry the request.'
            );
          }
        }
        if (!isAccountCompatibleWithNetwork(account, type, activeNetwork)) {
          throw new Error('Account is not available on the active network');
        }
        if (activeAccount.id !== id || activeAccount.type !== type)
          this.advanceWalletSession();

        // Account context changed; rapid polling should not continue against the old active account.
        this.stopAllRapidPolling();

        // Cancel any pending async operations before switching accounts
        if (this.cancellablePromises.transactionPromise) {
          this.cancellablePromises.transactionPromise.cancel();
        }
        if (this.cancellablePromises.assetsPromise) {
          this.cancellablePromises.assetsPromise.cancel();
        }
        // Cancellation rejects the wrapper but cannot abort an RPC already in
        // flight. Invalidate its eventual writeback explicitly.
        this.assetUpdateRequestId += 1;
        this.cancelActiveBalanceUpdate();
        if (this.cancellablePromises.nftsPromise) {
          this.cancellablePromises.nftsPromise.cancel();
        }

        // Set switching account loading state
        store.dispatch(setIsSwitchingAccount(true));
        ownsSwitchingAccount = true;

        // Set active account
        store.dispatch(setActiveAccount({ id, type }));
        if (sync) {
          await this.saveWalletState('account-switch', true, true);
        } else {
          // Normal in-wallet account switches are session state. Persisting the
          // whole slip44 vault here can cause a delayed UI hitch on large wallets;
          // dapp flows that close immediately pass sync=true above.
          this.resetAutoLockTimer();
        }

        // Get the new account data for notification
        const newAccountData = store.getState().vault.accounts[type][id];
        // Notify about account change (notification manager handles validation)
        if (newAccountData && newAccountData.address) {
          notificationManager.notifyAccountChange({
            address: newAccountData.address,
            label: newAccountData.label,
          });
        }

        // The active account has changed; let the UI become interactive while
        // balance refresh continues in the background. Account selection is
        // session state; avoid full vault serialization on this hot path.
        store.dispatch(setIsSwitchingAccount(false));
        ownsSwitchingAccount = false;

        // Defer heavy operations to prevent blocking the UI
        if (sync) {
          await this.performPostAccountSwitchOperations();
        } else {
          this.performPostAccountSwitchOperations();
        }
      } catch (error) {
        console.error('Failed to set active account:', error);
        // Re-throw to let the UI handle the error
        throw error;
      } finally {
        if (ownsSwitchingAccount) store.dispatch(setIsSwitchingAccount(false));
      }
    });
  }

  private refreshActiveAccountLightweight(context: string) {
    const { activeNetwork, isBitcoinBased } = store.getState().vault;
    void this.updateUserTransactionsState({
      isBitcoinBased,
      activeNetwork,
      isPolling: true,
      isRapidPolling: false,
      forceRefresh: true,
    }).catch((error) =>
      console.error(
        `[MainController] Failed to refresh transactions after ${context}:`,
        error
      )
    );
    void this.getLatestUpdateForCurrentAccount(true, true, false, true).catch(
      (error) =>
        console.error(
          `[MainController] Failed to refresh balance after ${context}:`,
          error
        )
    );
  }

  private async performPostAccountSwitchOperations() {
    try {
      this.refreshActiveAccountLightweight('account switch');
      // IMPORTANT: We do NOT automatically update dapp connections when switching accounts.
      // Each dapp maintains its own connection to a specific account. When a dapp needs
      // to interact with its connected account while a different account is active,
      // it will prompt the user to switch accounts (see message-handler/requests.ts).
      // This matches the behavior of MetaMask and other wallets.

      // Note: We do NOT emit global account change events here anymore.
      // Account change events should only be sent to dapps that are actually
      // connected to the specific account. This prevents confusion where all
      // dapps receive account change events even when they're not affected.
    } catch (error) {
      console.error('Error in post-account-switch operations:', error);
    } finally {
      store.dispatch(setIsPollingUpdate(false));
      store.dispatch(setPostNetworkSwitchLoading(false));
    }
  }

  private async ensureActiveAccountCompatibleWithNetwork(
    network: INetwork
  ): Promise<boolean> {
    const { accounts, activeAccount } = store.getState().vault;
    const currentAccount = accounts[activeAccount.type]?.[activeAccount.id];
    let fallbackAccount = isAccountCompatibleWithNetwork(
      currentAccount,
      activeAccount.type,
      network
    )
      ? {
          account: currentAccount,
          id: activeAccount.id,
          type: activeAccount.type,
        }
      : null;

    if (!fallbackAccount) {
      fallbackAccount = getFirstCompatibleAccountForNetwork(accounts, network);
      if (fallbackAccount) {
        store.dispatch(
          setActiveAccount({
            id: fallbackAccount.id,
            type: fallbackAccount.type,
          })
        );
      }
    }

    if (!fallbackAccount) {
      console.warn(
        '[MainController] No compatible account found after network switch',
        {
          network: network.chainId,
          activeAccount,
        }
      );
    }

    const { dapps } = store.getState().dapp;
    const controller = getController();
    const incompatibleHosts: string[] = [];
    for (const [host, dapp] of Object.entries(dapps)) {
      const dappAccount = accounts[dapp.accountType]?.[dapp.accountId];
      if (
        isAccountCompatibleWithNetwork(dappAccount, dapp.accountType, network)
      ) {
        continue;
      }

      incompatibleHosts.push(host);
    }

    // Remove all incompatible sessions in memory first. The caller includes
    // the resulting dapp state in the same durable network-switch commit,
    // avoiding one full main-state write per disconnected site.
    await Promise.all(
      incompatibleHosts.map((host) =>
        controller.dapp.retireForTransaction(host)
      )
    );
    return incompatibleHosts.length > 0;
  }

  private holdNetworkRegistration(
    network: INetwork,
    kind: 'edit' | 'switch'
  ): () => void {
    const operations = (this.networkRegistrationOperations ??= new Map());
    const key = `${network.kind}:${network.chainId}`;
    const operation = operations.get(key) ?? { kind, pending: 0 };
    if (operation.kind !== kind) {
      throw new Error(
        kind === 'switch'
          ? NETWORK_SWITCH_REVIEW_CHANGED
          : NETWORK_REGISTRATION_SWITCHING
      );
    }
    operation.pending += 1;
    operations.set(key, operation);
    return () => {
      operation.pending -= 1;
      if (operation.pending === 0) operations.delete(key);
    };
  }

  public async setActiveNetwork(
    network: INetwork,
    syncUpdates = false,
    expectedRegistration?: string
  ): Promise<{ chainId: string; networkVersion: number }> {
    if (this.isRemovingNetwork) {
      throw new Error(NETWORK_SWITCH_REMOVAL_ERROR);
    }
    if (this.isResettingWallet) {
      throw new Error(NETWORK_SWITCH_RESET_ERROR);
    }
    this.assertWalletReadyForSigning();
    if (
      expectedRegistration !== undefined &&
      (networkRegistrationFingerprint(network) !== expectedRegistration ||
        networkRegistrationFingerprint(
          store.getState().vaultGlobal.networks[network.kind]?.[network.chainId]
        ) !== expectedRegistration)
    ) {
      throw new Error(NETWORK_SWITCH_REVIEW_CHANGED);
    }
    // A durable edit may still be waiting for its storage acknowledgement and
    // therefore absent from the registry until after this fingerprint check.
    const release =
      expectedRegistration === undefined
        ? undefined
        : this.holdNetworkRegistration(network, 'switch');
    try {
      return await this.runNetworkSwitch(network, syncUpdates);
    } finally {
      release?.();
    }
  }

  private async runNetworkSwitch(network: INetwork, syncUpdates: boolean) {
    const requestGeneration = ++this.networkRequestGeneration;
    this.activeFiatReads?.forEach((owner) => owner.abort());
    this.postSwitchHistorySave = undefined;
    const isCurrent = () => requestGeneration === this.networkRequestGeneration;
    const assertCurrent = () => {
      if (!isCurrent()) throw new Error(NETWORK_CHANGE_CANCELLED_ERROR);
    };
    const previousSlip44 = store.getState().vaultGlobal.activeSlip44;
    const previousNetwork = store.getState().vault.activeNetwork;
    // Cancel the current promise if it exists
    if (this.currentPromise) {
      this.currentPromise.cancel();
      this.currentPromise = null;
    }

    // Cancel any in-progress rapid polling
    this.stopAllRapidPolling();

    // Cancel any pending async operations upfront before switching networks
    if (this.cancellablePromises.transactionPromise) {
      this.cancellablePromises.transactionPromise.cancel();
    }
    if (this.cancellablePromises.assetsPromise) {
      this.cancellablePromises.assetsPromise.cancel();
    }
    // Prevent an unabortable RPC from an earlier visit to this same network
    // (A -> B -> A) from committing against the new vault snapshot.
    this.assetUpdateRequestId += 1;
    this.cancelActiveBalanceUpdate();
    if (this.cancellablePromises.nftsPromise) {
      this.cancellablePromises.nftsPromise.cancel();
    }

    // Ensure the network object has all required properties
    const completeNetwork: INetwork = {
      ...network,
      label: network.label || `Chain ${network.chainId}`,
    };

    const promiseWrapper = this.createCancellablePromise<{
      chainId: string;
      isBitcoinBased: boolean;
      network: INetwork;
      networkVersion: number;
    }>((resolve, reject) => {
      completeNetwork.kind;
      this.setActiveNetworkLogic(completeNetwork, resolve, reject, isCurrent);
    });

    this.currentPromise = promiseWrapper;

    // Return the promise chain with error handling attached
    return promiseWrapper.promise
      .then(async () => {
        assertCurrent();
        if (
          fiatNetworkKey(previousNetwork) !== fiatNetworkKey(completeNetwork)
        ) {
          store.dispatch(
            setPrices({
              asset: store.getState().price?.fiat?.asset || 'usd',
              available: false,
              price: 0,
            })
          );
        }
        await this.handleNetworkChangeSuccess(
          completeNetwork,
          syncUpdates,
          previousSlip44,
          isCurrent
        );
        assertCurrent();

        // Return the success result
        const isBitcoinBased = completeNetwork.kind === INetworkType.Syscoin;
        return {
          chainId: `0x${completeNetwork.chainId.toString(16)}`,
          networkVersion: completeNetwork.chainId,
          isBitcoinBased,
          network: completeNetwork,
        };
      })
      .catch((error) => {
        // Handle the error
        if (isCurrent()) {
          this.handleNetworkChangeError(error);
          // Target hydration can retire a quote before a failed switch restores
          // the source vault. Refresh that current context without hiding the error.
          if (isCurrent())
            void this.setFiat().catch((priceError) =>
              console.error(
                '[MainController] Failed to refresh fiat:',
                priceError
              )
            );
        }

        // Cancellation is not a successful switch to the requested chain.
        throw error;
      })
      .finally(() => {
        if (this.currentPromise === promiseWrapper) this.currentPromise = null;
      });
  }

  public removeWindowEthProperty() {
    return this.changeWindowEthProperty(false);
  }

  public addWindowEthProperty() {
    return this.changeWindowEthProperty(true);
  }

  private changeWindowEthProperty(enabled: boolean): Promise<void> {
    return this.ethPropertyMutex.runExclusive(async () => {
      await this.setHasEthProperty(enabled);
      const method = enabled
        ? PaliEvents.addProperty
        : PaliEvents.removeProperty;
      await getController().dapp.handleStateChange(method, {
        method,
        params: { type: method },
      });
    });
  }

  public resolveError() {
    store.dispatch(setStoreError(null));
  }

  public async previewUtxoRpc(data: UtxoRpcDraft): Promise<INetwork> {
    this.assertWalletReadyForSigning();
    const generation = this.walletSessionGeneration;
    const { url, explorer, label } = data;
    const { purpose } = data;
    if (
      purpose !== 'first-use' &&
      purpose !== 'edit' &&
      purpose !== 'pin-existing'
    )
      throw new Error('Invalid UTXO registration request');
    const chainId = data.purpose === 'first-use' ? undefined : data.chainId;
    const readCurrent = () =>
      chainId === undefined
        ? undefined
        : store.getState().vaultGlobal.networks.syscoin[chainId];
    const selected = readCurrent();
    if (
      data.purpose !== 'first-use' &&
      (!selected ||
        typeof data.expectedRegistration !== 'string' ||
        networkRegistrationFingerprint(selected) !==
          data.expectedRegistration ||
        (selected.utxoBackendChain === undefined) !==
          (purpose === 'pin-existing'))
    )
      throw new Error('Network changed. Please try again.');
    const registration = selected && {
      chainId: selected.chainId,
      slip44: selected.slip44,
    };
    const backendChain = selected?.utxoBackendChain;
    const assertCurrent = () => {
      this.assertWalletReadyForSigning();
      if (
        !this.isUnlocked() ||
        this.walletSessionGeneration !== generation ||
        readCurrent() !== selected
      )
        throw new Error('Network changed. Please try again.');
    };
    return withUtxoRpcVerification(url, assertCurrent, async (owner) => {
      const draft = { url, explorer, label };
      const result =
        registration && backendChain !== undefined
          ? await getSysRpc(draft, {
              ...owner,
              ...createUtxoRegistrationPin({ ...registration, backendChain }),
            })
          : await observeSysRpc(draft, { ...owner, registration });
      assertCurrent();
      const network = result.rpc.formattedNetwork;
      if (label) return network;
      const coin = findUtxoCoinByRegistration(network);
      return coin
        ? { ...network, label: utxoRegistrationDisplayName(coin) }
        : network;
    });
  }

  public async getRpc(data: EvmRpcDraft): Promise<INetwork> {
    if (data.isSyscoinRpc) throw new Error('Use explicit UTXO registration');

    try {
      const ethRpcResult = await withWalletBackend(data.url, () =>
        getEthRpc(data, false)
      );
      const result = ethRpcResult?.formattedNetwork;
      if (!result) {
        throw new Error('Failed to get network configuration from RPC');
      }

      return result as INetwork;
    } catch (error: any) {
      console.error('[MainController] getRpc error:', error);

      // Check for authentication errors - don't retry these
      if (
        error.message?.includes('Authentication required') ||
        error.message?.includes('API key') ||
        error.message?.includes('unauthorized') ||
        error.message?.includes('forbidden')
      ) {
        throw new Error(
          'This RPC endpoint requires authentication. Please use an RPC URL that includes your API key or choose a different provider.'
        );
      }

      // Preserve structured quality errors and ordinary error details.
      if (
        error.message?.includes('RPC response too fast') ||
        error.message?.includes('quality assurance') ||
        error instanceof Error
      ) {
        throw error;
      }

      // Fallback for non-Error objects
      throw new Error(
        'Could not add your network, please try a different RPC endpoint'
      );
    }
  }

  public async handleWatchAsset(
    assetPreview: ITokenDetails,
    expectedScope: IWalletNavigationScope
  ): Promise<boolean> {
    const { isBitcoinBased } = store.getState().vault;

    if (isBitcoinBased) {
      throw new Error('Watch asset is not supported on Bitcoin networks');
    }
    const scope = getWalletNavigationScope();
    if (
      expectedScope?.account !== scope.account ||
      expectedScope?.network !== scope.network
    )
      throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);

    try {
      const tokenId =
        assetPreview.tokenStandard === 'ERC-1155'
          ? normalizeNftTokenId(assetPreview.tokenId)
          : undefined;
      const rawBalance =
        tokenId !== undefined
          ? normalizeNftTokenId(assetPreview.rawBalance)
          : undefined;
      // Use the provided asset details (already fetched by getAssetInfo) and convert to vault format
      const assetToAdd: ITokenEthProps = {
        tokenSymbol: assetPreview.symbol,
        contractAddress: assetPreview.contractAddress,
        decimals: assetPreview.decimals,
        isNft: assetPreview.isNft || false,
        ...(assetPreview.balance !== undefined
          ? { balance: assetPreview.balance }
          : {}),
        logo:
          assetPreview.image?.large ||
          assetPreview.image?.small ||
          assetPreview.image?.thumb,
        chainId: assetPreview.chainId,
        name: assetPreview.name,
        id: assetPreview.id,
        tokenStandard: assetPreview.tokenStandard || 'ERC-20',
        ...(tokenId !== undefined && { tokenId, rawBalance }),
      };
      console.log(
        `[MainController] Using provided asset details for ${assetPreview.symbol}`
      );

      // EVM insertion runs synchronously before persistence awaits. A later
      // context change must not turn this committed import into a rejection.
      await this.saveTokenInfo(assetToAdd, expectedScope);

      console.log(
        `[MainController] Successfully added token ${assetToAdd.tokenSymbol} via dApp request`
      );
      return true;
    } catch (error) {
      console.error(
        '[MainController] Error handling dApp watch asset request:',
        error
      );
      throw new Error(error.message || 'Failed to add token');
    }
  }

  public async getAssetInfo(
    asset: IWatchAssetTokenProps,
    assetType: WatchAssetType,
    expectedScope: IWalletNavigationScope
  ): Promise<ITokenDetails> {
    if (!['ERC20', 'ERC721', 'ERC1155'].includes(assetType))
      throw new Error('Unsupported asset type');
    // Normalize before any metadata I/O. A multi-token request identifies one
    // uint256 token, not its collection or another rounded JavaScript number.
    const requestedTokenId =
      assetType === 'ERC1155' ? normalizeNftTokenId(asset.tokenId) : undefined;
    const session = this.walletSessionGeneration;
    const generation = this.walletStateGeneration;
    const assertCurrent = () => {
      const scope = getWalletNavigationScope();
      if (
        expectedScope?.account !== scope.account ||
        expectedScope?.network !== scope.network ||
        session !== this.walletSessionGeneration ||
        generation !== this.walletStateGeneration
      )
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
      this.assertAssetMutationContext(expectedScope);
    };
    assertCurrent();
    const {
      activeAccount: activeAccountInfo,
      accounts,
      isBitcoinBased,
      activeNetwork,
    } = store.getState().vault;

    if (isBitcoinBased) {
      throw new Error('Asset info is not available on Bitcoin networks');
    }

    const activeAccount =
      accounts[activeAccountInfo.type][activeAccountInfo.id];
    const provider = this.ethereumTransaction.web3Provider;

    try {
      // Use market data validation to get enhanced token info including logos
      let tokenDetails = await this.getTokenDetailsWithMarketData(
        asset.address,
        activeAccount.address
      );
      assertCurrent();

      if (!tokenDetails) {
        throw new Error('Invalid token contract or token not found');
      }
      if (tokenDetails.tokenStandard !== `ERC-${assetType.slice(3)}`)
        throw new Error('Asset type does not match token contract');

      if (tokenDetails.tokenStandard === 'ERC-1155') {
        const tokenId = requestedTokenId!;
        const contract = new Contract(asset.address, getErc55Abi(), provider);
        const rawBalance = normalizeNftTokenId(
          await contract.balanceOf(activeAccount.address, tokenId)
        );
        assertCurrent();
        tokenDetails = {
          ...tokenDetails,
          id: `${asset.address.toLowerCase()}-${
            tokenDetails.chainId
          }-${tokenId}`,
          tokenId,
          rawBalance,
          balance: Number(rawBalance),
          decimals: 0,
        };
      }

      const knownTokenLogo =
        getKnownTokenLogo(
          tokenDetails.symbol,
          tokenDetails.contractAddress,
          undefined,
          activeNetwork.chainId,
          tokenDetails.decimals
        ) ||
        getKnownTokenLogo(
          asset.symbol,
          asset.address,
          undefined,
          activeNetwork.chainId,
          tokenDetails.decimals
        );

      // Use known local logos first, then CoinGecko/provided image, then Pali logo
      const tokenLogo =
        knownTokenLogo ||
        tokenDetails.image?.large ||
        tokenDetails.image?.small ||
        tokenDetails.image?.thumb ||
        asset?.image ||
        PaliLogo;

      // Return the complete token details - UX will handle currency selection
      console.log(
        `[MainController] Retrieved enhanced asset info for ${tokenDetails.tokenStandard} token ${tokenDetails.symbol}`,
        {
          hasLogo: !!tokenLogo && tokenLogo !== PaliLogo,
          isVerified: tokenDetails.isVerified,
        }
      );

      return {
        ...tokenDetails,
        // Override with any provided asset data
        name: tokenDetails.name || asset.symbol || tokenDetails.symbol,
        // Use enhanced logo
        image: tokenLogo
          ? { large: tokenLogo, small: tokenLogo, thumb: tokenLogo }
          : tokenDetails.image,
      };
    } catch (error) {
      console.error('[MainController] Error getting asset info:', error);
      throw new Error(error.message || 'Failed to get token information');
    }
  }

  private assertUniqueUtxoNetworkVault(network: INetwork) {
    if (network.kind !== INetworkType.Syscoin || network.slip44 === undefined)
      return;
    const conflict = Object.values(
      store.getState().vaultGlobal.networks.syscoin
    ).some(
      (existing) =>
        existing.chainId !== network.chainId &&
        existing.slip44 === network.slip44
    );
    if (conflict)
      throw new Error(
        'A UTXO network already uses this coin type. Remove or edit it first.'
      );
  }

  private async persistCustomRpc(
    network: INetwork,
    isEdit: boolean,
    generation = this.walletStateGeneration
  ) {
    network = { ...network };
    const family = network.kind;
    const session = this.walletSessionGeneration;
    const previous =
      store.getState().vaultGlobal.networks[family]?.[network.chainId];
    const assertCurrent = () => {
      // Validate required display fields without rewriting user text.
      if (
        typeof network.label !== 'string' ||
        !network.label.trim() ||
        typeof network.currency !== 'string' ||
        !network.currency.trim()
      )
        throw new Error('Missing required network configuration fields');
      if (generation !== this.walletStateGeneration)
        throw new Error('Wallet state changed before saving network');
      if (family === INetworkType.Syscoin) {
        this.assertWalletReadyForSigning();
        if (!this.isUnlocked() || this.walletSessionGeneration !== session)
          throw new Error('Wallet session changed before saving network');
      }
      if (this.isRemovingNetwork)
        throw new Error(NETWORK_REMOVAL_IN_PROGRESS_ERROR);
      const current =
        store.getState().vaultGlobal.networks[family]?.[network.chainId];
      if (isEdit ? !previous || current !== previous : Boolean(current))
        throw new Error(
          isEdit ? NETWORK_REGISTRATION_CHANGED : NETWORK_ALREADY_EXISTS_ERROR
        );
      this.assertUniqueUtxoNetworkVault(network);
    };
    assertCurrent();
    if (family === INetworkType.Syscoin) {
      const { chainId, slip44, utxoBackendChain, url, explorer, label } =
        network;
      if (
        typeof utxoBackendChain !== 'string' ||
        (previous &&
          (previous.slip44 !== slip44 ||
            (previous.utxoBackendChain !== undefined &&
              previous.utxoBackendChain !== utxoBackendChain)))
      )
        throw new Error('Verify the UTXO network before saving.');
      const verified = await withUtxoRpcVerification(
        url,
        assertCurrent,
        (owner) =>
          getSysRpc(
            { url, explorer, label },
            {
              ...owner,
              ...createUtxoRegistrationPin({
                chainId,
                slip44,
                backendChain: utxoBackendChain,
              }),
            }
          )
      );
      assertCurrent();
      network = {
        ...network,
        currency: verified.rpc.formattedNetwork.currency,
      };
    }
    const commit = (assertCommitCurrent: () => void) => {
      assertCommitCurrent();
      this.resetAutoLockTimer();
      return persistNetworkRegistry(
        network,
        isEdit,
        assertCommitCurrent,
        () => generation === this.walletStateGeneration
      );
    };
    const retiringEndpoint =
      family === INetworkType.Syscoin && isEdit && previous
        ? utxoSubmissionUrl(previous.url)
        : undefined;
    if (
      retiringEndpoint &&
      retiringEndpoint !== utxoSubmissionUrl(network.url)
    ) {
      const coin = findUtxoCoinByRegistration(network);
      if (!coin?.hashGenesisBlock)
        throw new Error('Verify the UTXO network before saving.');
      const keyring = this.getActiveKeyring();
      const assertOwner = () => {
        assertCurrent();
        this.assertCurrentWalletSession(session, keyring);
      };
      await this.getRetainedUtxoRecords().replaceEndpoint(
        { keyring, assertCurrent: assertOwner },
        {
          chainId: network.chainId,
          slip44: network.slip44,
          genesisHash: coin.hashGenesisBlock,
        },
        retiringEndpoint,
        () => commit(assertOwner)
      );
    } else {
      await commit(assertCurrent);
    }
    return network;
  }

  public async addCustomRpc(network: INetwork): Promise<INetwork> {
    const generation = this.walletStateGeneration;
    if (this.isRemovingNetwork) {
      throw new Error(NETWORK_REMOVAL_IN_PROGRESS_ERROR);
    }
    const { networks } = store.getState().vaultGlobal;

    // Validate required fields
    if (
      !network.url ||
      network.chainId === null ||
      network.chainId === undefined ||
      !network.label
    ) {
      throw new Error('Missing required network configuration fields');
    }

    // Check if network already exists
    const networkType =
      network.kind === INetworkType.Syscoin ? 'syscoin' : 'ethereum';
    if (networks[networkType][network.chainId]) {
      throw new Error(NETWORK_ALREADY_EXISTS_ERROR);
    }
    this.assertUniqueUtxoNetworkVault(network);

    const bundledMetadata =
      network.kind === INetworkType.Ethereum
        ? getBundledEvmChainMetadata(network.chainId, network.url)
        : undefined;
    let networkWithCustomParams = {
      ...network,
      ...(bundledMetadata && { coingeckoId: bundledMetadata.coingeckoId }),
      default: false,
    } as INetwork;

    // Auto-detect CoinGecko IDs for EVM networks
    if (network.kind === INetworkType.Ethereum) {
      let metadataTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        console.log(
          `[MainController] Auto-detecting CoinGecko IDs for chainId ${network.chainId}`
        );
        // Optional enrichment must leave time for the actual registry commit
        // within the caller's deadline. A late result may warm its read cache,
        // but must not perform another registration or change this saved record.
        const coinGeckoIds = await Promise.race([
          this.evmAssetsController.detectCoinGeckoIds(network.chainId),
          new Promise<null>((resolve) => {
            metadataTimer = setTimeout(() => resolve(null), 1000);
          }),
        ]);

        if (coinGeckoIds) {
          networkWithCustomParams = {
            ...networkWithCustomParams,
            ...(!bundledMetadata &&
              coinGeckoIds.coingeckoId && {
                coingeckoId: coinGeckoIds.coingeckoId,
              }),
            ...(coinGeckoIds.coingeckoPlatformId && {
              coingeckoPlatformId: coinGeckoIds.coingeckoPlatformId,
            }),
          };

          console.log(
            `[MainController] Successfully detected CoinGecko IDs for ${network.label}:`,
            {
              coingeckoId: coinGeckoIds.coingeckoId,
              coingeckoPlatformId: coinGeckoIds.coingeckoPlatformId,
            }
          );
        } else {
          console.log(
            `[MainController] No CoinGecko IDs found for ${network.label} (chainId: ${network.chainId})`
          );
        }
      } catch (error) {
        console.warn(
          `[MainController] Failed to auto-detect CoinGecko IDs for ${network.label}:`,
          error
        );
        // Continue without CoinGecko IDs - network will still work for basic functionality
      } finally {
        if (metadataTimer !== undefined) clearTimeout(metadataTimer);
      }
    }

    if (generation !== this.walletStateGeneration) {
      throw new Error('Wallet state changed before adding network');
    }
    // CoinGecko discovery may have yielded while a removal acquired ownership.
    if (this.isRemovingNetwork) {
      throw new Error(NETWORK_REMOVAL_IN_PROGRESS_ERROR);
    }
    // A different request may have registered this chain during discovery.
    if (store.getState().vaultGlobal.networks[networkType][network.chainId]) {
      throw new Error(NETWORK_ALREADY_EXISTS_ERROR);
    }
    this.assertUniqueUtxoNetworkVault(network);
    return this.persistCustomRpc(networkWithCustomParams, false, generation);
  }

  public async editCustomRpc(
    network: INetwork,
    expectedRegistration: string
  ): Promise<INetwork> {
    if (this.isRemovingNetwork) {
      throw new Error(NETWORK_REMOVAL_IN_PROGRESS_ERROR);
    }
    const current =
      store.getState().vaultGlobal.networks[network.kind]?.[network.chainId];
    // The request may arrive after another window saved or replaced this
    // registration. Only the record the editor actually displayed may be edited.
    if (
      typeof expectedRegistration !== 'string' ||
      networkRegistrationFingerprint(current) !== expectedRegistration
    ) {
      throw new Error(NETWORK_REGISTRATION_CHANGED);
    }
    const release = this.holdNetworkRegistration(network, 'edit');
    try {
      return await this.persistCustomRpc(network, true);
    } finally {
      release();
    }
  }

  public async editAccountLabel(
    label: string,
    accountId: number,
    accountType: KeyringAccountType,
    expectedContext: AccountLabelEditContext
  ) {
    const generation = this.walletSessionGeneration;
    const matchesContext = () => {
      const { vault } = store.getState();
      const account = vault.accounts[accountType]?.[accountId];
      const scope = getWalletNavigationScope();
      return (
        generation === this.walletSessionGeneration &&
        Boolean(expectedContext?.account?.address) &&
        account?.address === expectedContext.account.address &&
        account?.xpub === expectedContext.account.xpub &&
        scope.account === expectedContext.walletScope?.account &&
        scope.network === expectedContext.walletScope?.network
      );
    };
    const assertCurrent = () => {
      const { vaultGlobal } = store.getState();
      if (
        this.getWalletSetupStatus() ||
        !this.isUnlocked() ||
        vaultGlobal.isSwitchingAccount ||
        vaultGlobal.networkStatus === 'switching' ||
        vaultGlobal.networkStatus === 'connecting' ||
        !matchesContext()
      )
        throw new Error(
          'Account context changed. Please save the label again.'
        );
    };
    assertCurrent();

    // Keep label edits ordered across windows.
    // A queued edit must revalidate its UI-captured identity at admission.
    return this.accountLabelMutex.runExclusive(async () => {
      assertCurrent();
      this.resetAutoLockTimer();
      await persistAccountLabel(accountId, accountType, label, assertCurrent);
    });
  }

  public async removeAccount(
    accountId: number,
    accountType: KeyringAccountType,
    expectedContext?: AccountRemovalContext
  ) {
    const initial = store.getState();
    const target = initial.vault.accounts[accountType]?.[accountId];
    const walletGeneration = this.walletStateGeneration;
    const sessionGeneration = this.walletSessionGeneration;
    const sourceSlip44 = initial.vaultGlobal.activeSlip44;
    const sourceNetwork = initial.vault.activeNetwork;
    const sourceAccount = initial.vault.activeAccount;
    const assertCurrent = () => {
      const state = store.getState();
      const { accounts, activeAccount, activeNetwork } = state.vault;
      const currentTarget = accounts[accountType]?.[accountId];
      const matchesSelection = (
        slip44: number | null | undefined,
        network: AccountRemovalContext['network'] | undefined,
        account:
          | Pick<AccountRemovalContext['activeAccount'], 'id' | 'type'>
          | undefined
      ) =>
        slip44 === state.vaultGlobal.activeSlip44 &&
        network?.kind === activeNetwork.kind &&
        network?.chainId === activeNetwork.chainId &&
        network?.url === activeNetwork.url &&
        account?.id === activeAccount.id &&
        account?.type === activeAccount.type;
      if (
        !target ||
        walletGeneration !== this.walletStateGeneration ||
        sessionGeneration !== this.walletSessionGeneration ||
        !matchesSelection(sourceSlip44, sourceNetwork, sourceAccount) ||
        target.address !== currentTarget?.address ||
        target.xpub !== currentTarget?.xpub ||
        // A confirmation from another window must not target a reused id/type.
        // Recheck before staging and after storage, before publication/events.
        (expectedContext !== undefined &&
          (this.isResettingWallet ||
            state.vaultGlobal.isSwitchingAccount ||
            state.vaultGlobal.networkStatus === 'switching' ||
            state.vaultGlobal.networkStatus === 'connecting' ||
            !matchesSelection(
              expectedContext?.slip44,
              expectedContext?.network,
              expectedContext?.activeAccount
            ) ||
            expectedContext?.activeAccount?.address !==
              accounts[activeAccount.type]?.[activeAccount.id]?.address ||
            !expectedContext?.address ||
            expectedContext.address !== currentTarget?.address))
      ) {
        throw new Error(
          'Account context changed. Please confirm removal again.'
        );
      }

      // Safety check: Don't allow removing the active account
      if (
        activeAccount.id === accountId &&
        activeAccount.type === accountType
      ) {
        throw new Error(
          'Cannot remove the currently active account. Please switch to another account first.'
        );
      }

      // Safety check: Don't allow removing the last account
      const allAccountsCount = Object.values(accounts).reduce(
        (total, accountTypeAccounts) =>
          total + Object.keys(accountTypeAccounts).length,
        0
      );

      if (allAccountsCount <= 1) {
        throw new Error('Cannot remove the last remaining account.');
      }

      // Safety check: For HD accounts, keep index 0 as the default account anchor
      // used by repair and network-switch display paths.
      if (accountType === KeyringAccountType.HDAccount) {
        if (accountId === 0) {
          throw new Error('Cannot remove the first HD account.');
        }

        const hdAccountsCount = Object.keys(accounts.HDAccount).length;
        if (hdAccountsCount <= 1) {
          throw new Error(
            'Cannot remove the only HD account. At least one HD account must remain.'
          );
        }
      }
    };
    assertCurrent();
    if (sourceNetwork.kind === INetworkType.Syscoin) {
      if (sourceSlip44 === null || !target?.xpub)
        throw new Error(WALLET_SESSION_CHANGED_ERROR);
      const pending =
        await this.getRetainedUtxoRecords().hasUnresolvedForAccount(
          { keyring: this.getActiveKeyring(), assertCurrent },
          sourceSlip44,
          { id: accountId, type: accountType, xpub: target.xpub }
        );
      assertCurrent();
      if (pending)
        throw Object.assign(
          new Error(
            'This account has an unresolved transfer. Check its transaction status before removing it.'
          ),
          { code: 'PENDING_TRANSFER' }
        );
    }
    let importedRecovery;
    if (accountType === KeyringAccountType.Imported && target?.xprv) {
      const profileId =
        await this.getActiveKeyring().getPrivateRecordProfileId();
      assertCurrent();
      importedRecovery = {
        assertAccount: assertImportedRecoveryAccount,
        profileId,
        identity: {
          kind: sourceNetwork.kind,
          slip44: sourceSlip44,
          id: accountId,
          address: target.address,
          xpub: target.xpub,
        },
      };
    }
    const retirement = getController().dapp.captureAccountSessionRetirement(
      accountId,
      accountType
    );
    this.resetAutoLockTimer();
    await persistAccountRemoval(
      {
        accountId,
        accountType,
        grants: retirement.grants,
        isSameWallet: () => walletGeneration === this.walletStateGeneration,
        retireSessions: retirement.retire,
        importedRecovery,
      },
      assertCurrent
    );
  }

  public async removeKeyringNetwork(
    chain: INetworkType,
    chainId: number,
    rpcUrl: string,
    label: string,
    expectedRegistration: string,
    key?: string
  ) {
    const generation = this.walletSessionGeneration;
    const walletStateGeneration = this.walletStateGeneration;
    const originalNetwork =
      store.getState().vaultGlobal.networks[chain]?.[chainId];
    const hasOtherOwner = (slip44: number) =>
      Object.values(store.getState().vaultGlobal.networks.syscoin).some(
        (network) => network.chainId !== chainId && network.slip44 === slip44
      );
    const assertCanRemove = () => {
      const { vault, vaultGlobal } = store.getState();
      if (
        this.currentPromise ||
        this.isNetworkSwitching ||
        this.isResettingWallet ||
        this.isCreatingWallet ||
        vaultGlobal.networkStatus === 'switching' ||
        vaultGlobal.networkStatus === 'connecting'
      ) {
        throw new Error(
          'Network change is in progress. Retry network removal after it completes.'
        );
      }
      if (
        generation !== this.walletSessionGeneration ||
        walletStateGeneration !== this.walletStateGeneration
      ) {
        throw new Error(
          'Wallet session changed. Please confirm removal again.'
        );
      }
      const network = vaultGlobal.networks[chain]?.[chainId];
      if (
        !network ||
        network !== originalNetwork ||
        typeof expectedRegistration !== 'string' ||
        networkRegistrationFingerprint(network) !== expectedRegistration ||
        network.url !== rpcUrl ||
        network.slip44 !== originalNetwork?.slip44
      ) {
        throw new Error('Network changed. Please confirm removal again.');
      }
      if (
        (vault.activeNetwork.kind === chain &&
          vault.activeNetwork.chainId === chainId) ||
        (chain === INetworkType.Syscoin &&
          network?.slip44 !== undefined &&
          network.slip44 === vaultGlobal.activeSlip44 &&
          !hasOtherOwner(network.slip44))
      ) {
        throw new Error('Cannot remove the currently active network.');
      }
    };

    if (this.isRemovingNetwork) {
      throw new Error('Network removal is already in progress.');
    }
    // Reject before queueing; never let an in-flight switch turn its target
    // into an eligible deletion. Reserve synchronously before any await.
    assertCanRemove();
    this.isRemovingNetwork = true;
    try {
      await networkSwitchMutex.runExclusive(async () => {
        assertCanRemove();
        const networkToRemove =
          store.getState().vaultGlobal.networks[chain]?.[chainId];
        // Shared UTXO vaults belong to every surviving registration.
        const removedSlip44 =
          chain === INetworkType.Syscoin &&
          networkToRemove?.slip44 !== undefined &&
          !hasOtherOwner(networkToRemove.slip44)
            ? networkToRemove.slip44
            : undefined;
        const commit = (assertCurrent: () => void) => {
          assertCurrent();
          this.resetAutoLockTimer();
          return persistNetworkRemoval(
            { chain, chainId, rpcUrl, label, key },
            () => {
              assertCurrent();
              if (removedSlip44 !== undefined && hasOtherOwner(removedSlip44))
                throw new Error(
                  'Network ownership changed. Please confirm removal again.'
                );
            },
            () => walletStateGeneration === this.walletStateGeneration,
            removedSlip44 === undefined
              ? undefined
              : {
                  slip44: removedSlip44,
                  async readSentryStores(
                    rootPublicIdentity,
                    assertRemovalCurrent
                  ) {
                    const { readSentryKeyStoresForRetirement } = await import(
                      'utils/sentry/keyStore'
                    );
                    assertRemovalCurrent();
                    return readSentryKeyStoresForRetirement(
                      rootPublicIdentity,
                      assertRemovalCurrent
                    );
                  },
                },
            () => {
              if (removedSlip44 !== undefined)
                this.keyrings.delete(removedSlip44);
            }
          );
        };
        if (
          chain === INetworkType.Syscoin &&
          networkToRemove?.slip44 !== undefined
        ) {
          const keyring = this.getActiveKeyring();
          const assertCurrent = () => {
            assertCanRemove();
            assertWalletPersistenceAllowed();
            this.assertWalletReadyForSigning();
            this.assertCurrentWalletSession(generation, keyring);
          };
          await this.getRetainedUtxoRecords().removeRegistration(
            { keyring, assertCurrent },
            { chainId, slip44: networkToRemove.slip44 },
            () => commit(assertCurrent)
          );
        } else {
          await commit(assertCanRemove);
        }
      });
    } finally {
      this.isRemovingNetwork = false;
    }
  }

  public async getRecommendedFee(): Promise<number | string> {
    const { isBitcoinBased, activeNetwork } = store.getState().vault;
    const generation = this.walletSessionGeneration;
    const { chainId, kind, slip44, url } = activeNetwork;
    const assertCurrent = () => {
      const { vault } = store.getState();
      if (
        this.walletSessionGeneration !== generation ||
        vault.isBitcoinBased !== isBitcoinBased ||
        vault.activeNetwork.kind !== kind ||
        vault.activeNetwork.chainId !== chainId ||
        vault.activeNetwork.slip44 !== slip44 ||
        vault.activeNetwork.url !== url ||
        (isBitcoinBased && this.getWalletSetupStatus())
      )
        throw new Error(UTXO_SIGNING_CONTEXT_CHANGED);
    };
    return readWalletFee(async () => {
      if (isBitcoinBased) {
        assertCurrent();
        const cached = this.utxoFeeCache;
        if (cached?.url === url && Date.now() - cached.observedAt < 60_000)
          return cached.fee;
        return await this.withOwnedUtxoRead(
          { kind: 'fee', url },
          assertCurrent,
          async (read) => {
            const fee = await readPublicSyscoinFee(url, read);
            read.assertCurrent();
            this.utxoFeeCache = { fee, observedAt: Date.now(), url };
            return fee;
          }
        );
      } else {
        // Return gas price in wei as a string (BigNumber-safe, no precision loss)
        return (await this.ethereumTransaction.getRecommendedGasPrice(
          false
        )) as string;
      }
    }, assertCurrent);
  }

  private storeCreatedAccount(
    account: IKeyringAccountState,
    accountType:
      | KeyringAccountType.HDAccount
      | KeyringAccountType.Imported
      | KeyringAccountType.SmartAccount
      | KeyringAccountType.Trezor
      | KeyringAccountType.Ledger,
    assertCurrent: () => void,
    importedRecovery?: ImportedRecoveryEntry
  ) {
    const generation = this.walletStateGeneration;
    // SDK allocation can race across extension documents. Never replace an
    // account already admitted while this import was being derived.
    const assertCreationCurrent = () => {
      assertCurrent();
      const { accounts } = store.getState().vault;
      assertAccountCreationAvailable(accounts, accountType, account.id);
    };
    this.resetAutoLockTimer();
    if (importedRecovery) {
      return persistAccountCreation(
        account,
        accountType,
        assertCreationCurrent,
        () => generation === this.walletStateGeneration,
        {
          assertAccount: assertImportedRecoveryAccount,
          entry: importedRecovery,
        }
      );
    }
    return persistAccountCreation(
      account,
      accountType,
      assertCreationCurrent,
      () => generation === this.walletStateGeneration
    );
  }

  public async importAccountFromPrivateKey(
    privKey: string,
    label?: string,
    options?: { utxoAddressType?: 'p2wpkh' | 'p2pkh' | 'p2tr' }
  ) {
    const { keyring, assertCurrent } = this.accountMutationContext();
    const network = store.getState().vault.activeNetwork;
    const checkImportContext = () => {
      assertCurrent();
      const current = store.getState().vault.activeNetwork;
      if (
        current.kind !== network.kind ||
        current.slip44 !== network.slip44 ||
        current.chainId !== network.chainId ||
        current.url !== network.url
      )
        throw new Error('Account import network changed. Please retry.');
    };
    const imported = await importAccountWithRecovery(
      keyring,
      {
        secret: privKey,
        label,
        options: options ?? undefined,
        network: { kind: network.kind, slip44: network.slip44 },
      },
      checkImportContext
    );
    const importedAccount = imported.account;
    checkImportContext();
    await this.storeCreatedAccount(
      importedAccount,
      KeyringAccountType.Imported,
      checkImportContext,
      imported.recovery
    );

    setTimeout(() => {
      this.getLatestUpdateForCurrentAccount(false, true).catch((error) =>
        console.error(
          '[MainController] Failed to update account after importing private key:',
          error
        )
      );
    }, 10);

    return importedAccount;
  }

  public async getP2MRPaymentActive(address?: string) {
    const { assertCurrent } = this.accountMutationContext();
    const network = store.getState().vault.activeNetwork;
    if (network.kind !== INetworkType.Syscoin || !p2mrPaymentNetwork(network))
      return false;
    if (
      address !== undefined &&
      (p2mrAddressChain(address, network.chainId) !== network.chainId ||
        network.kind !== INetworkType.Syscoin ||
        network.slip44 !== (network.chainId === 57 ? 57 : 1))
    )
      return false;
    const guard = () => {
      assertCurrent();
      if (store.getState().vault.activeNetwork !== network)
        throw new Error('Account creation network changed. Please retry.');
    };
    return this.withOwnedUtxoRead(
      { kind: 'status', url: network.url },
      guard,
      (read) =>
        read.getP2MRPaymentActive(
          p2mrPaymentNetwork(network) === 'regtest'
            ? REGTEST_SHRINCS_GENESIS
            : SENTRY_NETWORKS[getSentryNetwork(network)].genesisHash
        )
    );
  }

  public async createP2MRPaymentAccount(label?: string) {
    const { keyring, assertCurrent } = this.accountMutationContext();
    const network = store.getState().vault.activeNetwork;
    const checkImportContext = () => {
      assertCurrent();
      const current = store.getState().vault.activeNetwork;
      if (
        current.kind !== network.kind ||
        current.slip44 !== network.slip44 ||
        current.chainId !== network.chainId ||
        current.url !== network.url
      )
        throw new Error('Account creation network changed. Please retry.');
    };
    await this.withOwnedUtxoRead(
      { kind: 'status', url: network.url },
      checkImportContext,
      (read) =>
        read.assertP2MRPaymentActive(
          p2mrPaymentNetwork(network) === 'regtest'
            ? REGTEST_SHRINCS_GENESIS
            : SENTRY_NETWORKS[getSentryNetwork(network)].genesisHash
        )
    );
    const { backup, paymentDerivationIndex } =
      p2mrPaymentNetwork(network) === 'regtest'
        ? await keyring.generateRegtestShrincsPaymentBackup()
        : await keyring.generateP2MRPaymentBackup();
    checkImportContext();
    const imported = await importAccountWithRecovery(
      keyring,
      {
        secret: backup,
        label,
        network: { kind: network.kind, slip44: network.slip44 },
      },
      checkImportContext
    );
    checkImportContext();
    const account = { ...imported.account, paymentDerivationIndex };
    await this.storeCreatedAccount(
      account,
      KeyringAccountType.Imported,
      checkImportContext,
      imported.recovery
    );
    return account;
  }

  public validateWatchOnlyIdentifier(identifier: unknown): boolean {
    return isPublicWatchOnlyIdentifier(identifier);
  }

  public async importWatchOnlyFromController(
    identifier: string,
    label?: string
  ) {
    const { keyring, assertCurrent } = this.accountMutationContext();
    assertPublicWatchOnlyIdentifier(identifier);
    const { activeNetwork, accounts } = store.getState().vault;
    let importedAccount: IKeyringAccountState;
    let assertImportCurrent = assertCurrent;
    if (activeNetwork?.kind === INetworkType.Ethereum) {
      // EVM watch identities are public addresses, not Blockbook lookups.
      // Keep admission tied to the network that accepted this draft.
      if (!isAddress(identifier))
        throw new Error(
          'Watch-only EVM import requires a valid Ethereum address.'
        );
      const address = getAddress(identifier);
      const network = networkRegistrationFingerprint(activeNetwork);
      const slip44 = store.getState().vaultGlobal.activeSlip44;
      assertImportCurrent = () => {
        assertCurrent();
        const current = store.getState();
        if (
          current.vault.isBitcoinBased ||
          current.vault.activeNetwork.kind !== INetworkType.Ethereum ||
          networkRegistrationFingerprint(current.vault.activeNetwork) !==
            network ||
          current.vaultGlobal.activeSlip44 !== slip44
        )
          throw new Error(
            'Network changed before watch-only import. Please retry.'
          );
        if (
          Object.values(current.vault.accounts).some((bucket) =>
            Object.values(bucket).some(
              (account) =>
                typeof account?.address === 'string' &&
                account.address.toLowerCase() === address.toLowerCase()
            )
          )
        )
          throw new Error('Account already exists on your Wallet.');
      };
      assertImportCurrent();
      let id = 0;
      while (accounts.Imported[id]) id++;
      importedAccount = {
        ...initialActiveHdAccountState,
        id,
        address,
        label: label || `Watch-only ${id + 1}`,
        xpub: address,
        xprv: '',
        isImported: true,
      };
    } else {
      // The SDK only validates and constructs public account metadata here.
      // Abandon a late result before the guarded durable creation below.
      let validationTimer: ReturnType<typeof setTimeout> | undefined;
      importedAccount = await Promise.race([
        (keyring as any).importWatchOnly(identifier, label),
        new Promise<never>((_, reject) => {
          validationTimer = setTimeout(
            () => reject(new Error(WATCH_ONLY_VALIDATION_TIMEOUT)),
            WATCH_ONLY_VALIDATION_TIMEOUT_MS
          );
        }),
      ]).finally(() => {
        if (validationTimer !== undefined) clearTimeout(validationTimer);
      });
    }
    assertImportCurrent();
    await this.storeCreatedAccount(
      importedAccount,
      KeyringAccountType.Imported,
      assertImportCurrent
    );
    setTimeout(() => {
      this.getLatestUpdateForCurrentAccount(false, true).catch((err) => {
        console.warn(
          '[MainController] Post-import refresh failed:',
          err?.message || err
        );
      });
    }, 10);
    return importedAccount;
  }

  public async importTrezorAccountFromController(label?: string) {
    const { keyring, assertCurrent } = this.accountMutationContext();
    let importedAccount;
    try {
      importedAccount = await keyring.importTrezorAccount(label);
    } catch (error) {
      console.error('[MainController] Trezor import failed:', error);

      // Provide more specific error messages
      if (error.code === 'HARDWARE_SIGNER_BUSY') {
        throw Object.assign(
          new Error(
            'Finish or close the pending Trezor request in Trezor Suite, then try again.'
          ),
          { code: 'HARDWARE_SIGNER_BUSY' }
        );
      }
      if (error.message?.includes('device is in use')) {
        throw new Error(
          'Trezor device is being used by another application. Please close other apps and try again.'
        );
      } else if (error.message?.includes('cancelled')) {
        throw new Error('Trezor operation was cancelled by the user.');
      } else if (error.message?.includes('disconnected')) {
        throw new Error(
          'Trezor device was disconnected. Please reconnect and try again.'
        );
      }

      throw new Error(
        'Could not import your account. Please ensure your Trezor is connected and unlocked.'
      );
    }
    assertCurrent();

    await this.storeCreatedAccount(
      importedAccount,
      KeyringAccountType.Trezor,
      assertCurrent
    );

    // Update account with initial data
    try {
      await this.getLatestUpdateForCurrentAccount(false, true);
    } catch (updateError) {
      console.error(
        '[MainController] Failed to update Trezor account after import:',
        updateError
      );
      // Non-critical - account exists, just initial update failed
    }

    return importedAccount;
  }

  public async importLedgerAccountFromController(label?: string) {
    const { keyring, assertCurrent } = this.accountMutationContext();
    // Discovery and device reads have their own budgets. Bound their combined
    // lifetime before the UI's five-minute RPC timeout can abandon this import.
    const deadlineAt = performance.now() + 240000;
    let expired = false;
    let devicePending = true;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const timeoutError = () =>
      Object.assign(
        new Error('Ledger account import timed out. Please try again.'),
        { code: 'HARDWARE_REQUEST_TIMEOUT' }
      );
    const assertImportCurrent = () => {
      if (expired || performance.now() >= deadlineAt) throw timeoutError();
      assertCurrent();
    };
    let importedAccount;
    try {
      try {
        const deadline = new Promise<never>((_, reject) => {
          deadlineTimer = setTimeout(() => {
            expired = true;
            // Revoke the device request synchronously; late public metadata
            // cannot reach the guarded durable account creation below.
            if (devicePending)
              void getLedgerHost()
                .disconnect()
                .catch(() => undefined);
            reject(timeoutError());
          }, 240000);
        });
        importedAccount = await Promise.race([
          keyring.importLedgerAccount(label),
          deadline,
        ]);
      } catch (error) {
        console.error('[MainController] Ledger import failed:', error);

        if (expired || error.code === 'HARDWARE_REQUEST_TIMEOUT')
          throw timeoutError();
        if (error.code === 'HARDWARE_REQUEST_CANCELLED') {
          throw Object.assign(
            new Error('Ledger operation was cancelled by the user.'),
            { code: 'HARDWARE_REQUEST_CANCELLED' }
          );
        }
        if (error.code === 'HARDWARE_SIGNER_BUSY') {
          throw Object.assign(
            new Error(
              'Finish or close the pending Ledger request, then try again.'
            ),
            { code: 'HARDWARE_SIGNER_BUSY' }
          );
        }
        // Provide more specific error messages
        if (error.message?.includes('Ledger device locked')) {
          throw new Error(
            'Ledger device is locked. Please unlock it and open the Syscoin app.'
          );
        } else if (error.message?.includes('app not open')) {
          throw new Error(
            'Please open the app on your Ledger device and try again.'
          );
        } else if (error.message?.includes('disconnected')) {
          throw new Error(
            'Ledger device was disconnected. Please reconnect and try again.'
          );
        } else if (error.message?.includes('cancelled')) {
          throw new Error('Ledger operation was cancelled by the user.');
        }

        throw new Error(
          'Could not import your account. Please ensure your Ledger is connected and the Syscoin app is open.'
        );
      } finally {
        devicePending = false;
      }
      assertImportCurrent();
      await this.storeCreatedAccount(
        importedAccount,
        KeyringAccountType.Ledger,
        assertImportCurrent
      );
    } finally {
      if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
    }

    // A committed import is complete. Optional network refresh must not delay
    // its acknowledgement or make a healthy import appear to have timed out.
    void this.getLatestUpdateForCurrentAccount(false, true).catch(
      (updateError) => {
        console.error(
          '[MainController] Failed to update Ledger account after import:',
          updateError
        );
      }
    );
    return importedAccount;
  }

  public async setEvmTransactionAsAccelerated(
    oldTxHash: string,
    chainID: number,
    newTxValue: IEvmTransactionResponse
  ) {
    return this.recordEvmReplacement(oldTxHash, chainID, newTxValue, false);
  }

  public async speedUpEvmTransaction(
    txHash: string,
    isLegacy: boolean,
    chainId: number,
    signerAddress: string | undefined,
    options: EvmReplacementFeeApproval & { walletScope: IWalletNavigationScope }
  ) {
    this.assertWalletReadyForSigning();
    const { vault } = store.getState();
    const accountInfo = { ...vault.activeAccount };
    const account = { ...vault.accounts[accountInfo.type]?.[accountInfo.id] };
    const network = { ...vault.activeNetwork };
    const generation = this.walletSessionGeneration;
    const networkRequest = this.networkRequestGeneration;
    const { account: accountScope, network: networkScope } =
      getWalletNavigationScope();
    const isSmartAccount = accountInfo.type === KeyringAccountType.SmartAccount;
    const contextError = (message = EVM_TRANSACTION_CONTEXT_CHANGED) =>
      Object.assign(new Error(message), { transactionNotBroadcast: true });
    if (
      typeof txHash !== 'string' ||
      !/^0x[0-9a-f]{64}$/i.test(txHash) ||
      options?.walletScope?.account !== accountScope ||
      options.walletScope.network !== networkScope
    )
      throw contextError();
    const { approvedMaximumFee, previewOnly } = options;
    if (
      previewOnly !== true &&
      (typeof approvedMaximumFee !== 'string' ||
        !/^(0|[1-9][0-9]{0,77})$/.test(approvedMaximumFee))
    )
      throw contextError('Replacement fee approval required');
    const feeApproval: EvmReplacementFeeApproval =
      previewOnly === true
        ? { previewOnly: true }
        : { approvedMaximumFee: approvedMaximumFee! };
    const findOriginal = (currentVault = vault) =>
      currentVault.accountTransactions[accountInfo.type]?.[
        accountInfo.id
      ]?.ethereum?.[chainId]?.find(
        (tx: any) => tx.hash?.toLowerCase() === txHash.toLowerCase()
      ) as any;
    if (
      vault.isBitcoinBased ||
      this.isResettingWallet ||
      network.kind !== INetworkType.Ethereum ||
      network.chainId !== chainId ||
      !isAccountCompatibleWithNetwork(account, accountInfo.type, network)
    )
      throw contextError();
    const keyring = this.getActiveKeyring();
    const transactionController = keyring.ethereumTransaction;
    const provider = transactionController.web3Provider;
    const assertOwner = () => {
      this.assertWalletReadyForSigning();
      const currentScope = getWalletNavigationScope();
      if (
        this.isResettingWallet ||
        this.walletSessionGeneration !== generation ||
        this.networkRequestGeneration !== networkRequest ||
        currentScope.account !== accountScope ||
        currentScope.network !== networkScope ||
        this.getActiveKeyring() !== keyring ||
        keyring.ethereumTransaction !== transactionController ||
        transactionController.web3Provider !== provider
      )
        throw contextError();
    };
    const retainedIntent = await (async () => {
      if (
        !supportsRetainedSpeedUpIntent(transactionController) ||
        (findOriginal() && !this.retainedEvmRecords)
      )
        return undefined;
      const session = { keyring, assertCurrent: assertOwner };
      if (isSmartAccount)
        return (
          await this.getRetainedEvmRecords().readSmartAccountSpeedUpIntent(
            session,
            String(chainId),
            account.address,
            txHash.toLowerCase()
          )
        )?.original;
      const saved = await this.getRetainedEvmRecords().readEoaSpeedUpIntent(
        session,
        String(chainId),
        account.address,
        txHash.toLowerCase()
      );
      return saved?.original.signer.id === accountInfo.id &&
        saved.original.signer.type === accountInfo.type
        ? saved.original
        : undefined;
    })();
    assertOwner();
    const retainedTx =
      retainedIntent && Transaction.from(retainedIntent.unsignedTransaction);
    const localOriginal = retainedTx && {
      ...retainedIntent,
      to: retainedTx.to,
      value: retainedTx.value.toString(),
      input: retainedTx.data,
      ...(isSmartAccount && { smartAccountExecutionFrom: account.address }),
    };
    const original = findOriginal(store.getState().vault) ?? localOriginal;
    const sender = original?.from?.toLowerCase();
    const nonce = getEoaNonceFromHistoryTransaction(
      { ...original, smartAccountExecutionFrom: undefined },
      sender || ''
    );
    const isPendingOriginal = (tx: any) =>
      tx &&
      !tx.isReplaced &&
      tx.status !== 'replaced' &&
      !isTransactionInBlock(tx) &&
      (isSmartAccount
        ? tx.smartAccountExecutionFrom?.toLowerCase() ===
          account.address?.toLowerCase()
        : !tx.smartAccountExecutionFrom &&
          tx.from?.toLowerCase() === account.address?.toLowerCase()) &&
      (tx.chainId === undefined || Number(tx.chainId) === chainId);
    if (
      !sender ||
      nonce === undefined ||
      !isPendingOriginal(original) ||
      (signerAddress && signerAddress.toLowerCase() !== sender)
    )
      throw contextError();

    let targetAccount: { id: number; type: KeyringAccountType } | undefined;
    if (isSmartAccount) {
      for (const [type, accounts] of Object.entries(vault.accounts)) {
        if (type === KeyringAccountType.SmartAccount) continue;
        const found = Object.entries(accounts).find(
          ([, value]) =>
            value.address?.toLowerCase() === sender &&
            isAccountCompatibleWithNetwork(
              value,
              type as KeyringAccountType,
              network
            ) &&
            (type === KeyringAccountType.Ledger ||
              type === KeyringAccountType.Trezor ||
              Boolean(value.xprv))
        );
        if (found) {
          targetAccount = {
            id: Number(found[0]),
            type: type as KeyringAccountType,
          };
          break;
        }
      }
      if (
        !targetAccount ||
        (retainedIntent &&
          (retainedIntent.signer.id !== targetAccount.id ||
            retainedIntent.signer.type !== targetAccount.type))
      )
        throw contextError('Original gas payer unavailable locally');
    }
    const payerRef = targetAccount ?? accountInfo;

    const assertCurrentContext = () => {
      assertOwner();
      const current = store.getState();
      const currentAccount =
        current.vault.accounts[accountInfo.type]?.[accountInfo.id];
      const payer = current.vault.accounts[payerRef.type]?.[payerRef.id];
      const tracked = findOriginal(current.vault) ?? localOriginal;
      if (
        current.vault.isBitcoinBased ||
        !isAccountCompatibleWithNetwork(
          currentAccount,
          accountInfo.type,
          network
        ) ||
        payer?.address?.toLowerCase() !== sender ||
        !isAccountCompatibleWithNetwork(payer, payerRef.type, network) ||
        !isPendingOriginal(tracked) ||
        tracked.from?.toLowerCase() !== sender ||
        Number(tracked.nonce) !== nonce
      )
        throw contextError();
    };
    let checkedOriginal:
      | { data: string; from: string; to: string | null; value: bigint }
      | undefined;
    const validateOriginal = (transaction: any) => {
      assertCurrentContext();
      if (
        isTransactionInBlock(transaction) ||
        transaction.hash?.toLowerCase() !== txHash.toLowerCase() ||
        getEoaNonceFromHistoryTransaction(transaction, sender) !== nonce ||
        (transaction.chainId !== undefined &&
          Number(transaction.chainId) !== chainId) ||
        (original.to !== undefined &&
          transaction.to?.toLowerCase() !== original.to?.toLowerCase()) ||
        (original.value !== undefined &&
          BigInt(String(transaction.value)) !==
            BigInt(String(original.value))) ||
        ((original.input !== undefined || original.data !== undefined) &&
          (transaction.data || '0x').toLowerCase() !==
            (original.input ?? original.data).toLowerCase())
      )
        throw contextError();
      if (previewOnly)
        checkedOriginal = {
          from: sender,
          to: transaction.to ?? null,
          value: BigInt(String(transaction.value)),
          data: transaction.data ?? '0x',
        };
    };
    let broadcastStarted = false;
    try {
      assertCurrentContext();
      if (retainedIntent)
        await withEvmReadPhase(
          provider,
          assertCurrentContext,
          async (phase) => {
            const latest = await phase.send('eth_getTransactionCount', [
              sender,
              'latest',
            ]);
            assertCurrentContext();
            if (readEvmRpcQuantity(latest) > BigInt(nonce))
              throw contextError('Original transaction nonce was already used');
          }
        );
      // History hints only avoid journal reads for ordinary sends. The shared
      // journal is the authority for the signed cancellation and its lineage.
      const retainedCancellation =
        original.isCancel === true ||
        (typeof original.to === 'string' &&
          original.to.toLowerCase() === sender)
          ? await this.getRetainedEvmRecords().readPendingCancellation(
              { keyring, assertCurrent: assertCurrentContext },
              {
                chainId: String(chainId),
                from: sender,
                nonce,
                originalHash: txHash.toLowerCase(),
              }
            )
          : null;
      assertCurrentContext();
      const result = await transactionController.sendTransactionWithEditedFee(
        txHash,
        isLegacy,
        {
          ...feeApproval,
          ...(retainedIntent ? { retainedIntent } : {}),
          ...(retainedCancellation ? { retainedCancellation } : {}),
          targetAccount,
          assertCurrentContext,
          validateOriginal,
          beforeBroadcast: () => {
            assertCurrentContext();
            broadcastStarted = true;
          },
        }
      );
      if (previewOnly && !result.error && result.maximumFee !== undefined) {
        const original = checkedOriginal;
        if (!original) throw contextError();
        if (!isEvmEmptySelfCall(original)) {
          const total = original.value + BigInt(result.maximumFee);
          const snapshot =
            await this.getRetainedEvmRecords().captureAutoNonceSnapshot(
              { keyring, assertCurrent: assertCurrentContext },
              String(chainId),
              sender
            );
          const affordable = await withEvmReadPhase(
            provider,
            assertCurrentContext,
            async (phase) => {
              const block = await readNativeEvmReviewBlock(
                phase,
                assertCurrentContext
              );
              const tag = `0x${BigInt(block.number).toString(16)}`;
              const [latest, pending, canonicalBalance, pendingBalance] =
                await Promise.all([
                  phase.send('eth_getTransactionCount', [sender, tag]),
                  phase.send('eth_getTransactionCount', [sender, 'pending']),
                  phase.send('eth_getBalance', [sender, tag]),
                  phase.send('eth_getBalance', [sender, 'pending']),
                ]);
              const available = await availableEvmReplacementBalance(
                snapshot,
                String(chainId),
                sender,
                Number(readEvmRpcQuantity(latest)),
                Number(readEvmRpcQuantity(pending)),
                nonce,
                total,
                {
                  canonical: readEvmRpcQuantity(canonicalBalance),
                  pending: readEvmRpcQuantity(pendingBalance),
                },
                assertCurrentContext
              );
              return total <= available;
            }
          );
          assertCurrentContext();
          if (!affordable)
            return {
              isSpeedUp: false,
              error: true,
              code: 'INSUFFICIENT_BALANCE',
              transactionNotBroadcast: true,
            };
        }
      }
      if (retainedIntent && result.isSpeedUp && result.transaction?.hash) {
        try {
          await this.getRetainedEvmRecords().updatePhase(
            { keyring, assertCurrent: assertOwner },
            String(chainId),
            sender,
            result.transaction.hash.toLowerCase(),
            'submitted'
          );
        } catch (error) {
          // The provider acknowledged the replacement. Let the normal history
          // path retain that result even if the journal update could not finish.
          console.error(
            'Replacement acknowledgement could not be stored',
            error
          );
        }
      }
      return result;
    } catch (error) {
      throw Object.assign(error, {
        transactionNotBroadcast: !broadcastStarted,
      });
    }
  }

  public async cancelEvmTransaction(
    txHash: string,
    isLegacy: boolean | undefined,
    fallbackNonce: number | undefined,
    signerAddress: string,
    expectedContext: {
      chainId: number;
      walletScope: IWalletNavigationScope;
    },
    options: EvmReplacementFeeApproval
  ) {
    this.assertWalletReadyForSigning();
    const vault = store.getState().vault;
    const { accounts, activeNetwork, isBitcoinBased } = vault;
    const activeAccount = { ...vault.activeAccount };
    const account = accounts[activeAccount.type]?.[activeAccount.id];
    const scope = getWalletNavigationScope();
    if (
      isBitcoinBased ||
      !expectedContext ||
      activeNetwork.kind !== INetworkType.Ethereum ||
      expectedContext.chainId !== activeNetwork.chainId ||
      expectedContext.walletScope?.account !== scope.account ||
      expectedContext.walletScope?.network !== scope.network ||
      typeof txHash !== 'string' ||
      !/^0x[0-9a-f]{64}$/i.test(txHash) ||
      typeof fallbackNonce !== 'number' ||
      !Number.isSafeInteger(fallbackNonce) ||
      fallbackNonce < 0 ||
      typeof signerAddress !== 'string' ||
      !/^0x[0-9a-f]{40}$/i.test(signerAddress) ||
      !isAccountCompatibleWithNetwork(
        account,
        activeAccount.type,
        activeNetwork
      )
    )
      throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    const normalizedSignerAddress = signerAddress.toLowerCase();
    const canUseSignerOverride =
      activeAccount.type === KeyringAccountType.SmartAccount;
    if (
      !canUseSignerOverride &&
      normalizedSignerAddress &&
      accounts[activeAccount.type]?.[
        activeAccount.id
      ]?.address?.toLowerCase() !== normalizedSignerAddress
    )
      throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);

    let targetAccount: { id: number; type: KeyringAccountType } | undefined;
    if (canUseSignerOverride && normalizedSignerAddress) {
      for (const accountType of Object.keys(accounts) as KeyringAccountType[]) {
        if (accountType === KeyringAccountType.SmartAccount) {
          continue;
        }

        const accountsById = accounts[accountType];
        for (const [accountId, candidateAccount] of Object.entries(
          accountsById
        )) {
          if (
            candidateAccount?.address?.toLowerCase() ===
              normalizedSignerAddress &&
            isAccountCompatibleWithNetwork(
              candidateAccount,
              accountType,
              activeNetwork
            )
          ) {
            targetAccount = {
              id: Number(accountId),
              type: accountType,
            };
            break;
          }
        }

        if (targetAccount) {
          break;
        }
      }
    }

    if (
      !targetAccount &&
      activeAccount.type === KeyringAccountType.SmartAccount
    ) {
      throw new Error(
        `Unable to find local signer ${signerAddress} for transaction cancellation`
      );
    }

    const chainId = expectedContext.chainId;
    const normalizedHash = txHash.toLowerCase();
    const history = (currentVault = store.getState().vault) =>
      currentVault.accountTransactions?.[activeAccount.type]?.[activeAccount.id]
        ?.ethereum?.[chainId] || [];
    const findOriginal = (currentVault = store.getState().vault) =>
      history(currentVault).find(
        (tx: any) => tx.hash?.toLowerCase() === normalizedHash
      ) as any;
    const outerNonce = (tx: any) =>
      getEoaNonceFromHistoryTransaction(
        { ...tx, smartAccountExecutionFrom: undefined },
        normalizedSignerAddress
      );
    const isPendingOriginal = (
      tx: any,
      currentVault = store.getState().vault
    ) =>
      Boolean(
        tx &&
          tx.hash?.toLowerCase() === normalizedHash &&
          tx.from?.toLowerCase() === normalizedSignerAddress &&
          outerNonce(tx) === fallbackNonce &&
          (tx.chainId === undefined || Number(tx.chainId) === chainId) &&
          (canUseSignerOverride
            ? tx.smartAccountExecutionFrom?.toLowerCase() ===
              account.address.toLowerCase()
            : !tx.smartAccountExecutionFrom) &&
          getEvmSettlementStatus(
            tx,
            chainId,
            buildEvmMinedNonceIndex(history(currentVault), chainId)
          ) === 'pending'
      );
    if (!isPendingOriginal(findOriginal()))
      throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);

    // An explorer nonce alone cannot authorize the SDK's missing-RPC fallback.
    // Require a cached signed envelope whose hash commits to this exact nonce.
    const readSignedSubmission = (tx: any): Transaction | null => {
      try {
        const quantity = (value: any) =>
          value && typeof value === 'object'
            ? value._hex ?? value.hex ?? value.toString()
            : value;
        const type =
          tx.type === null || tx.type === undefined
            ? undefined
            : Number(tx.type);
        const signed = Transaction.from(
          typeof tx.raw === 'string'
            ? tx.raw
            : {
                type,
                chainId: tx.chainId,
                nonce: outerNonce(tx),
                to: tx.to,
                value: quantity(tx.value),
                data: tx.input ?? tx.data ?? '0x',
                gasLimit: quantity(tx.gasLimit ?? tx.gas),
                ...(type === 0 || type === 1
                  ? { gasPrice: quantity(tx.gasPrice) }
                  : {
                      maxFeePerGas: quantity(tx.maxFeePerGas),
                      maxPriorityFeePerGas: quantity(tx.maxPriorityFeePerGas),
                    }),
                ...(type === 1 || type === 2
                  ? { accessList: tx.accessList ?? [] }
                  : {}),
                signature: tx.signature ?? { r: tx.r, s: tx.s, v: tx.v },
              }
        );
        return (signed.type === 0 || signed.type === 1 || signed.type === 2) &&
          signed.signature !== null &&
          signed.hash === normalizedHash &&
          signed.from?.toLowerCase() === normalizedSignerAddress &&
          signed.chainId === BigInt(chainId) &&
          signed.nonce === fallbackNonce
          ? signed
          : null;
      } catch {
        return null;
      }
    };
    const assertNotPrivateWithdrawal = (transaction: {
      data: string;
      to: string | null;
    }) => {
      if (
        getPrivacyPoolActivity(chainId, transaction.to, transaction.data)
          ?.kind === 'withdrawal'
      )
        throw new Error('EVM_PRIVATE_NOTE_REPLACEMENT_UNAVAILABLE');
    };

    const keyring = this.getActiveKeyring();
    const transactionController = keyring.ethereumTransaction;
    const provider = transactionController.web3Provider;
    const generation = this.walletSessionGeneration;
    const networkRequest = this.networkRequestGeneration;
    const approvedMaximumFee = options?.approvedMaximumFee;
    const previewOnly = options?.previewOnly === true;
    let usingFallback = false;
    const assertCurrentContext = () => {
      this.assertWalletReadyForSigning();
      const currentScope = getWalletNavigationScope();
      const currentVault = store.getState().vault;
      const currentOriginal = findOriginal(currentVault);
      const payerRef = targetAccount ?? activeAccount;
      const payer = currentVault.accounts[payerRef.type]?.[payerRef.id];
      if (
        this.walletSessionGeneration !== generation ||
        this.networkRequestGeneration !== networkRequest ||
        currentScope.account !== scope.account ||
        currentScope.network !== scope.network ||
        this.getActiveKeyring() !== keyring ||
        keyring.ethereumTransaction !== transactionController ||
        transactionController.web3Provider !== provider ||
        payer?.address?.toLowerCase() !== normalizedSignerAddress ||
        !isAccountCompatibleWithNetwork(payer, payerRef.type, activeNetwork) ||
        !isPendingOriginal(currentOriginal, currentVault) ||
        (usingFallback && !readSignedSubmission(currentOriginal))
      )
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    };
    const validateOriginal = (transaction: any | null) => {
      assertCurrentContext();
      if (transaction === null) {
        const signed = readSignedSubmission(findOriginal());
        if (!signed) throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
        assertNotPrivateWithdrawal(signed);
        usingFallback = true;
        return;
      }
      if (
        !transaction ||
        transaction.hash?.toLowerCase() !== normalizedHash ||
        transaction.from?.toLowerCase() !== normalizedSignerAddress ||
        outerNonce(transaction) !== fallbackNonce ||
        Number(transaction.chainId) !== chainId ||
        isTransactionInBlock(transaction)
      )
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
      assertNotPrivateWithdrawal(transaction);
    };
    assertCurrentContext();
    if (
      !previewOnly &&
      (typeof approvedMaximumFee !== 'string' ||
        !/^(0|[1-9][0-9]{0,77})$/.test(approvedMaximumFee))
    )
      throw new Error('Cancellation fee approval required');
    const send = provider.send.bind(provider);
    await assertEvmCancellationPayerReady(
      normalizedSignerAddress,
      fallbackNonce,
      (method, address, tag) => send(method, [address, tag]),
      assertCurrentContext
    );
    assertCurrentContext();
    if (!previewOnly)
      await assertEvmCancellationFunds(
        provider,
        normalizedSignerAddress,
        BigInt(approvedMaximumFee!),
        assertCurrentContext
      );
    const result = await transactionController.cancelSentTransaction(
      txHash,
      isLegacy,
      fallbackNonce,
      {
        assertCurrentContext,
        validateOriginal,
        targetAccount,
        ...(previewOnly
          ? { previewOnly: true as const }
          : {
              previewOnly: false as const,
              approvedMaximumFee: approvedMaximumFee!,
            }),
      }
    );
    if (previewOnly && !result.error && result.maximumFee !== undefined)
      await assertEvmCancellationFunds(
        provider,
        normalizedSignerAddress,
        BigInt(result.maximumFee),
        assertCurrentContext
      );
    return result;
  }

  public async setEvmTransactionCancelSubmitted(
    oldTxHash: string,
    chainID: number,
    newTxValue?: IEvmTransactionResponse
  ) {
    if (!newTxValue) {
      throw new Error('Cancel transaction response was not returned');
    }
    return this.recordEvmReplacement(oldTxHash, chainID, newTxValue, true);
  }

  private async recordEvmReplacement(
    oldTxHash: string,
    chainId: number,
    transaction: IEvmTransactionResponse,
    cancellation: boolean
  ) {
    const submittedError = (message: string) =>
      Object.assign(new Error(message), {
        transactionHash: transaction.hash,
        transactionNotBroadcast: false,
      });
    const { vault, vaultGlobal } = store.getState();
    const accountInfo = { ...vault.activeAccount };
    const account = { ...vault.accounts[accountInfo.type]?.[accountInfo.id] };
    const network = { ...vault.activeNetwork };
    const slip44 = vaultGlobal.activeSlip44;
    const generation = this.walletSessionGeneration;
    const currentTransactions =
      vault.accountTransactions[accountInfo.type]?.[accountInfo.id]?.ethereum?.[
        chainId
      ] || [];
    const byHash = new Map<string, any>(
      currentTransactions.map((tx: any) => [String(tx.hash).toLowerCase(), tx])
    );
    let original = byHash.get(oldTxHash.toLowerCase());
    const sender = transaction.from?.toLowerCase();
    const isSmartAccount = accountInfo.type === KeyringAccountType.SmartAccount;
    if (
      !original &&
      !cancellation &&
      sender &&
      account.address &&
      (isSmartAccount || sender === account.address.toLowerCase()) &&
      !vault.isBitcoinBased &&
      network.chainId === chainId &&
      /^0x[0-9a-f]{64}$/i.test(transaction.hash)
    ) {
      const keyring = this.getActiveKeyring();
      const scope = getWalletNavigationScope();
      const assertCurrent = () => {
        const current = getWalletNavigationScope();
        if (
          this.walletSessionGeneration !== generation ||
          this.getActiveKeyring() !== keyring ||
          current.account !== scope.account ||
          current.network !== scope.network
        )
          throw submittedError(EVM_TRANSACTION_CONTEXT_CHANGED);
      };
      const records = this.getRetainedEvmRecords();
      const session = { keyring, assertCurrent };
      const entry = await records.readExact(
        session,
        String(chainId),
        sender,
        transaction.hash.toLowerCase()
      );
      if (
        (entry?.phase === 'submitted' || entry?.phase === 'confirmed') &&
        entry.operation === 'speed-up' &&
        entry.originalHash === oldTxHash.toLowerCase()
      ) {
        const previous = isSmartAccount
          ? (
              await records.readSmartAccountReplayExact(
                session,
                String(chainId),
                account.address,
                entry.originalHash
              )
            )?.entry
          : await records.readExact(
              session,
              String(chainId),
              sender,
              entry.originalHash
            );
        assertCurrent();
        if (previous?.from.toLowerCase() === sender) {
          const previousTx = retainedEvmTransaction(previous);
          original = {
            hash: previous.hash,
            chainId,
            from: previous.from,
            to: previousTx.to,
            nonce: previous.nonce,
            type: previousTx.type,
            input: previousTx.data,
            value: previousTx.value.toString(),
            timestamp: Math.floor(previous.createdAt / 1000),
            ...(isSmartAccount && {
              smartAccountExecutionFrom: account.address,
            }),
            ...(previous.originalHash && {
              replacesHash: previous.originalHash,
            }),
          };
        }
      }
    }
    const originalNonce = getEoaNonceFromHistoryTransaction(
      { ...original, smartAccountExecutionFrom: undefined },
      sender || ''
    );
    const submittedNonce = getEoaNonceFromHistoryTransaction(
      { ...transaction, smartAccountExecutionFrom: undefined },
      sender || ''
    );
    const ownsSender =
      accountInfo.type === KeyringAccountType.SmartAccount
        ? original?.smartAccountExecutionFrom?.toLowerCase() ===
            account?.address?.toLowerCase() &&
          sender === original?.from?.toLowerCase()
        : sender === account?.address?.toLowerCase();
    if (
      vault.isBitcoinBased ||
      this.isResettingWallet ||
      !account?.address ||
      network.kind !== INetworkType.Ethereum ||
      network.chainId !== chainId ||
      !original ||
      (transaction.chainId !== undefined &&
        Number(transaction.chainId) !== chainId) ||
      (original?.chainId !== undefined &&
        Number(original.chainId) !== chainId) ||
      !ownsSender ||
      originalNonce === undefined ||
      submittedNonce !== originalNonce
    )
      throw submittedError(EVM_TRANSACTION_CONTEXT_CHANGED);

    const transactionController = this.ethereumTransaction;
    const provider = transactionController?.web3Provider;
    const isCurrent = () => {
      const current = store.getState();
      return (
        !this.isResettingWallet &&
        this.walletSessionGeneration === generation &&
        !current.vault.isBitcoinBased &&
        current.vault.activeAccount.id === accountInfo.id &&
        current.vault.activeAccount.type === accountInfo.type &&
        current.vault.accounts[accountInfo.type]?.[
          accountInfo.id
        ]?.address?.toLowerCase() === account.address.toLowerCase() &&
        current.vault.activeNetwork.chainId === chainId &&
        current.vault.activeNetwork.url === network.url &&
        current.vault.activeNetwork.kind === network.kind &&
        current.vault.activeNetwork.slip44 === network.slip44 &&
        current.vaultGlobal.activeSlip44 === slip44 &&
        this.ethereumTransaction === transactionController &&
        this.ethereumTransaction?.web3Provider === provider
      );
    };
    let rootHash = original.replacementRootHash || oldTxHash;
    let inheritedCancellation = original.isCancel === true;
    const visited = new Set([oldTxHash.toLowerCase()]);
    let ancestor = original;
    for (let depth = 0; ancestor?.replacesHash && depth < 30; depth += 1) {
      const parentHash = String(ancestor.replacesHash);
      if (visited.has(parentHash.toLowerCase())) break;
      visited.add(parentHash.toLowerCase());
      const parent = byHash.get(parentHash.toLowerCase());
      if (
        !parent ||
        (parent.chainId !== undefined && Number(parent.chainId) !== chainId) ||
        getEoaNonceFromHistoryTransaction(
          { ...parent, smartAccountExecutionFrom: undefined },
          sender || ''
        ) !== originalNonce
      )
        break;
      // Legacy speedups may have lost the label but retain a recorded cancel
      // ancestor. Only the same outer transaction nonce can carry that intent.
      inheritedCancellation ||= parent.isCancel === true;
      if (!original.replacementRootHash)
        rootHash = parent.replacementRootHash || parentHash;
      ancestor = parent;
    }
    const transactionWithMetadata = {
      ...transaction,
      chainId,
      timestamp: Math.floor(Date.now() / 1000),
      isCancel: cancellation || inheritedCancellation,
      isSpeedUp: !cancellation,
      replacesHash: oldTxHash,
      replacementRootHash: rootHash,
      smartAccountExecutionFrom: original?.smartAccountExecutionFrom,
      balanceRefreshTokenAddresses: original?.balanceRefreshTokenAddresses,
      balanceRefreshNativeAddresses: original?.balanceRefreshNativeAddresses,
    };
    if (original && !isTransactionInBlock(original))
      store.dispatch(
        setSingleTransactionToState({
          accountId: accountInfo.id,
          accountType: accountInfo.type,
          chainId,
          networkType: TransactionsType.Ethereum,
          transaction: { ...original, isReplaced: true, status: 'replaced' },
        })
      );
    store.dispatch(
      setSingleTransactionToState({
        accountId: accountInfo.id,
        accountType: accountInfo.type,
        chainId,
        networkType: TransactionsType.Ethereum,
        transaction: transactionWithMetadata,
      })
    );
    try {
      await persistCommittedWalletState(true, true, isCurrent);
      if (!isCurrent()) throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    } catch (error) {
      throw submittedError(
        error?.message || 'Replacement history could not be saved'
      );
    }
    const tracked = store
      .getState()
      .vault.accountTransactions[accountInfo.type]?.[
        accountInfo.id
      ]?.ethereum?.[chainId]?.find(
        (tx: any) => tx.hash?.toLowerCase() === transaction.hash.toLowerCase()
      );
    if (tracked && !tracked.isReplaced && !isTransactionInBlock(tracked)) {
      notificationManager.notifyTransaction({
        transaction: tracked,
        type: 'pending',
        account: { address: account.address, label: account.label },
        network,
        isEvm: true,
      });
      try {
        this.startRapidTransactionPolling(
          transaction.hash,
          chainId,
          false,
          accountInfo,
          isCurrent
        );
      } catch (error) {
        console.error(
          '[MainController] Failed to schedule replacement polling:',
          error
        );
      }
    }
    return transactionWithMetadata;
  }

  private getEvmMinedTransactionNotificationType(
    transaction: any
  ): 'confirmed' | 'failed' {
    const isErrorFlag = transaction?.isError;
    const receiptStatus = transaction?.txreceipt_status;
    const isExplicitExplorerSuccess =
      isErrorFlag === '0' || isErrorFlag === 0 || isErrorFlag === false;

    return isErrorFlag === '1' ||
      isErrorFlag === 1 ||
      isErrorFlag === true ||
      (receiptStatus === '0' && !isExplicitExplorerSuccess) ||
      transaction?.status === 0 ||
      transaction?.status === '0x0'
      ? 'failed'
      : 'confirmed';
  }

  private capturePostSwitchHistoryScope(isCurrentNetwork: () => boolean) {
    const { activeAccount, activeNetwork } = store.getState().vault;
    const chainId = activeNetwork.chainId;
    const readHistory = () =>
      store.getState().vault.accountTransactions[activeAccount.type]?.[
        activeAccount.id
      ]?.ethereum?.[chainId] || [];
    let submittedHistory: ReturnType<typeof readHistory> | undefined;
    const session = this.walletSessionGeneration;
    const scope = getWalletNavigationScope();
    const isCurrent = () => {
      if (
        !isCurrentNetwork() ||
        session !== this.walletSessionGeneration ||
        activeAccount !== store.getState().vault.activeAccount
      )
        return false;
      const currentScope = getWalletNavigationScope();
      return (
        currentScope.account === scope.account &&
        currentScope.network === scope.network
      );
    };
    return {
      isCurrent,
      captureSubmittedHistory: () => {
        submittedHistory ??= readHistory();
      },
      historyChanged: () =>
        submittedHistory !== undefined &&
        !isEqual(submittedHistory, readHistory()),
    };
  }

  private schedulePostSwitchHistorySave(isCurrent: () => boolean) {
    this.postSwitchHistorySave = undefined;
    void this.saveWalletState(
      NETWORK_SWITCH_AFTER_UPDATES,
      false,
      false,
      isCurrent
    );
  }

  public refreshTransactionHistory(
    expectedScope: IWalletNavigationScope,
    onlyIfMissing: boolean | 'visible' = false
  ) {
    this.assertWalletReadyForSigning();
    const scope = getWalletNavigationScope();
    const { vault, vaultGlobal } = store.getState();
    const rpcOnly = !vault.isBitcoinBased && !vault.activeNetwork.apiUrl;
    if (
      !this.isUnlocked() ||
      (rpcOnly && onlyIfMissing !== 'visible') ||
      vaultGlobal.isSwitchingAccount ||
      vaultGlobal.networkStatus === 'switching' ||
      vaultGlobal.networkStatus === 'connecting' ||
      expectedScope?.account !== scope.account ||
      expectedScope?.network !== scope.network
    )
      throw new Error('Transaction history context changed');
    const generation = `${this.walletSessionGeneration}:${this.networkRequestGeneration}`;
    if (
      this.historyRetry?.generation === generation &&
      this.historyRetry.scope.account === scope.account &&
      this.historyRetry.scope.network === scope.network
    )
      return this.historyRetry.promise;
    const status = vaultGlobal.transactionHistoryStatus;
    const sameScope =
      status?.scope.account === scope.account &&
      status.scope.network === scope.network;
    const visible = onlyIfMissing === 'visible';
    if (visible && rpcOnly) {
      const key = JSON.stringify([generation, scope.account, scope.network]);
      const startedAt = Date.now();
      const rows =
        vault.accountTransactions[vault.activeAccount.type]?.[
          vault.activeAccount.id
        ]?.ethereum?.[vault.activeNetwork.chainId];
      if (
        // Allow delivery jitter between the popup's 15s ticks and this worker.
        (this.lastVisibleRpcRead?.key === key &&
          startedAt - this.lastVisibleRpcRead.startedAt < 14_000) ||
        !rows?.some((row) => needsVisibleEvmPlacementCheck(row, startedAt))
      )
        return Promise.resolve();
      this.lastVisibleRpcRead = { key, startedAt };
    } else if (
      visible
        ? vault.isBitcoinBased ||
          !sameScope ||
          status.state === 'pending' ||
          (status.checkedAt !== undefined &&
            Date.now() - status.checkedAt < 15_000)
        : onlyIfMissing && sameScope
    )
      return Promise.resolve();
    const promise = this.updateUserTransactionsState({
      isBitcoinBased: vault.isBitcoinBased,
      activeNetwork: vault.activeNetwork,
      forceRefresh: !visible,
      bypassCompletedCache: true,
      retainHistoryStatus: visible,
    }).finally(() => {
      if (this.historyRetry?.promise === promise) this.historyRetry = undefined;
    });
    this.historyRetry = { scope, generation, promise };
    return promise;
  }

  private activityNotificationObserver() {
    return (this.extensionActivityNotifications ??=
      new ExtensionActivityNotifications());
  }

  private activityNotificationScope(
    accountInfo: { id: number; type: KeyringAccountType },
    account: IKeyringAccountState,
    network: INetwork,
    isBitcoinBased: boolean
  ): ActivityNotificationScope {
    return {
      accountId: String(accountInfo.id),
      accountType: accountInfo.type,
      accountAddress: isBitcoinBased
        ? account.xpub || account.address
        : account.address,
      chainId: String(network.chainId),
      networkType: isBitcoinBased ? 'utxo' : 'evm',
      networkKey: JSON.stringify([
        network.kind,
        network.url,
        network.apiUrl ?? '',
      ]),
    };
  }

  private deliverActivityNotification(
    fact: ActivityNotificationFact,
    transactions: readonly any[],
    account: IKeyringAccountState,
    network: INetwork,
    isBitcoinBased: boolean,
    isCurrent: () => boolean
  ) {
    if (!isCurrent()) return;
    const type =
      fact.kind === 'transaction-pending'
        ? 'pending'
        : fact.kind === 'transaction-confirmed'
        ? 'confirmed'
        : fact.kind === 'transaction-failed'
        ? 'failed'
        : null;
    const transaction = transactions.find(
      (tx) => String(tx.hash || tx.txid).toLowerCase() === fact.transactionHash
    );
    if (type && transaction)
      notificationManager.notifyTransaction({
        transaction,
        type,
        account: { address: account.address, label: account.label },
        network,
        isEvm: !isBitcoinBased,
        fact,
        isCurrent,
      });
    else notificationManager.notifyActivity?.(fact, isCurrent);
  }

  /** The existing selected-account tick must not query sibling accounts or chains. */
  private scheduleGuardianActivityNotifications(activeNetwork: INetwork) {
    if (this.guardianNotificationScan) return;
    const session = this.walletSessionGeneration;
    const namespace = this.walletStateGeneration ?? 0;
    const { vault } = store.getState();
    const accountInfo = vault.activeAccount;
    const account = vault.accounts[accountInfo.type]?.[accountInfo.id];
    if (
      !account?.isSmartAccount ||
      account.smartAccount?.chainId !== activeNetwork.chainId ||
      vault.activeNetwork.url !== activeNetwork.url ||
      vault.activeNetwork.chainId !== activeNetwork.chainId
    )
      return;
    const network = activeNetwork;
    const observer = this.activityNotificationObserver();
    const scan = (async () => {
      const scope = this.activityNotificationScope(
        accountInfo,
        account,
        network,
        false
      );
      const isCurrent = () => {
        const latest = store.getState();
        const current =
          latest.vault.accounts[accountInfo.type]?.[accountInfo.id];
        const configured =
          latest.vaultGlobal.networks?.ethereum?.[network.chainId];
        return (
          session === this.walletSessionGeneration &&
          namespace === (this.walletStateGeneration ?? 0) &&
          latest.vault.activeAccount.id === accountInfo.id &&
          latest.vault.activeAccount.type === accountInfo.type &&
          latest.vault.activeNetwork.chainId === network.chainId &&
          latest.vault.activeNetwork.url === network.url &&
          current?.address.toLowerCase() === account.address.toLowerCase() &&
          current?.isSmartAccount === true &&
          current.smartAccount?.chainId === network.chainId &&
          configured?.url === network.url &&
          configured?.apiUrl === network.apiUrl
        );
      };
      const assertCurrent = () => {
        if (!isCurrent())
          throw new Error('Guardian notification scope changed');
      };
      await observer.guardian({
        namespace,
        scope,
        isCurrent,
        read: (knownOperationId) => {
          assertCurrent();
          return this.smartAccount.getSmartAccountGuardianRecoveryStatus({
            account: scope.accountAddress,
            knownOperationId,
          });
        },
        deliver: (fact) => notificationManager.notifyActivity(fact, isCurrent),
      });
    })()
      .catch(() => undefined)
      .finally(() => {
        if (this.guardianNotificationScan === scan)
          this.guardianNotificationScan = undefined;
      });
    this.guardianNotificationScan = scan;
  }

  public updateUserTransactionsState({
    isBitcoinBased,
    activeNetwork,
    isPolling = false,
    isRapidPolling = false,
    forceRefresh = false,
    bypassCompletedCache = false,
    retainHistoryStatus = false,
  }: {
    activeNetwork: INetwork;
    bypassCompletedCache?: boolean;
    forceRefresh?: boolean;
    isBitcoinBased: boolean;
    isPolling?: boolean;
    isRapidPolling?: boolean;
    retainHistoryStatus?: boolean;
  }) {
    if (this.clearingActivity) return;
    if (isPolling && !isRapidPolling && !isBitcoinBased)
      this.scheduleGuardianActivityNotifications(activeNetwork);
    // For polling, we don't need keyring access - we're just fetching public transaction data
    // Only check if unlocked for non-polling operations
    if (!isPolling) {
      const keyring = this.getActiveKeyring();
      if (!keyring.isUnlocked()) {
        console.log(
          '[MainController] Wallet is locked, skipping non-polling transaction updates'
        );
        // Return a resolved promise to maintain API consistency
        return Promise.resolve();
      }
    }

    const requestId = ++this.transactionUpdateRequestId;
    const session = this.walletSessionGeneration;
    const networkRequest = this.networkRequestGeneration;
    const { accounts, activeAccount, accountTransactions } =
      store.getState().vault;
    const currentAccount = accounts[activeAccount.type]?.[activeAccount.id];
    // Imports can reuse an inactive account id without a session change.
    // UTXO receiving addresses may rotate, but their xpub stays the owner.
    const identityOf = (account?: IKeyringAccountState) =>
      isBitcoinBased ? account?.xpub : account?.address?.toLowerCase();
    const accountIdentity = identityOf(currentAccount);
    const scope = getWalletNavigationScope();
    const historyAbort = new AbortController();
    let cancelled = false;
    const isCurrentRead = () => {
      const latest = store.getState().vault;
      const network = latest.activeNetwork;
      const account = latest.accounts[activeAccount.type]?.[activeAccount.id];
      return (
        !cancelled &&
        !this.clearingActivity &&
        Boolean(accountIdentity) &&
        accountIdentity === identityOf(account) &&
        session === this.walletSessionGeneration &&
        networkRequest === this.networkRequestGeneration &&
        network.chainId === activeNetwork.chainId &&
        network.kind === activeNetwork.kind &&
        network.url === activeNetwork.url &&
        (isBitcoinBased || network.apiUrl === activeNetwork.apiUrl)
      );
    };
    const currentAccountTxs =
      accountTransactions[activeAccount.type]?.[activeAccount.id];
    const setHistoryStatus = (
      state: 'pending' | 'ready' | 'error',
      explorerHasMore?: boolean
    ) => {
      if (!isBitcoinBased && !activeNetwork.apiUrl) return;
      const status = store.getState().vaultGlobal.transactionHistoryStatus;
      const sameScope =
        status?.scope.account === scope.account &&
        status?.scope.network === scope.network;
      const hasMore =
        state === 'pending' && sameScope
          ? status?.explorerHasMore
          : explorerHasMore;
      const currentScope = getWalletNavigationScope();
      if (
        isCurrentRead() &&
        currentScope.account === scope.account &&
        currentScope.network === scope.network &&
        (state === 'pending' || status?.requestId === requestId)
      )
        store.dispatch(
          setTransactionHistoryStatus({
            scope,
            requestId,
            ...(hasMore !== undefined && { explorerHasMore: hasMore }),
            ...(!isBitcoinBased && {
              checkedAt:
                state === 'pending'
                  ? sameScope
                    ? status.checkedAt
                    : undefined
                  : Date.now(),
            }),
            // Passive reads keep the current presentation until they settle.
            state:
              state === 'pending' &&
              sameScope &&
              (retainHistoryStatus || (isPolling && status.state === 'ready'))
                ? status.state
                : state,
          })
        );
    };
    setHistoryStatus('pending');
    const { currentPromise: transactionPromise, cancel } =
      this.cancellablePromises.createCancellablePromise<void>(
        async (resolve, reject) => {
          try {
            // For background transaction updates, do not toggle UI loading flags

            let txs;
            try {
              txs =
                await this.transactionsManager.utils.updateTransactionsFromCurrentAccount(
                  currentAccount,
                  isBitcoinBased,
                  activeNetwork.url,
                  currentAccountTxs,
                  isPolling,
                  isRapidPolling,
                  forceRefresh,
                  `${session}:${networkRequest}`,
                  isCurrentRead,
                  bypassCompletedCache,
                  historyAbort.signal,
                  retainHistoryStatus && !activeNetwork.apiUrl
                );
            } catch (error) {
              // Locally acknowledged Smart Account transactions can settle
              // through RPC even when the explorer history is unavailable.
              if (!isBitcoinBased && isCurrentRead())
                await this.reconcileLocalPendingEvmSmartAccountTransactions(
                  activeAccount,
                  activeNetwork.chainId,
                  forceRefresh || bypassCompletedCache
                ).catch(() => undefined);
              throw error;
            }

            const latestVault = store.getState().vault;
            if (
              requestId < this.transactionUpdateCommitId ||
              !isCurrentRead() ||
              latestVault.activeAccount.id !== activeAccount.id ||
              latestVault.activeAccount.type !== activeAccount.type
            ) {
              console.log('[MainController] Skipping stale transaction update');
              resolve();
              return;
            }

            if (isBitcoinBased && !Array.isArray(txs))
              throw new Error('Invalid transaction history');

            const previousTxs =
              latestVault.accountTransactions[activeAccount.type]?.[
                activeAccount.id
              ]?.[isBitcoinBased ? 'syscoin' : 'ethereum']?.[
                activeNetwork.chainId
              ] || [];
            // Only an explicitly verified pending snapshot can retire an empty
            // EVM bucket. Generic empty results keep the previous history.
            if (
              Array.isArray(txs) &&
              (isBitcoinBased ||
                txs.length > 0 ||
                didExpireAllExplorerPending(txs, previousTxs))
            ) {
              const account = accounts[activeAccount.type]?.[activeAccount.id];

              // Create a map of previous transactions by hash/txid for easy lookup
              const previousTxMap = new Map();
              previousTxs.forEach((tx: any) => {
                const txId = tx.hash || tx.txid;
                if (txId) {
                  previousTxMap.set(txId, tx);
                }
              });
              // SYSCOIN: Explorer/AA history rows replace pending entries but
              // do not carry the local execution targets needed for refresh.
              const updatedTxs = isBitcoinBased
                ? txs
                : txs.map((tx: any) => {
                    const previous = previousTxMap.get(tx.hash || tx.txid);
                    if (!previous) return tx;
                    return {
                      ...tx,
                      smartAccountExecutionFrom:
                        previous.smartAccountExecutionFrom ??
                        tx.smartAccountExecutionFrom,
                      balanceRefreshTokenAddresses:
                        previous.balanceRefreshTokenAddresses ??
                        tx.balanceRefreshTokenAddresses,
                      balanceRefreshNativeAddresses:
                        previous.balanceRefreshNativeAddresses ??
                        tx.balanceRefreshNativeAddresses,
                    };
                  });

              if (account) {
                const notificationScope = this.activityNotificationScope(
                  activeAccount,
                  account,
                  activeNetwork,
                  isBitcoinBased
                );
                const observedFacts =
                  this.activityNotificationObserver().history({
                    scope: notificationScope,
                    namespace: this.walletStateGeneration ?? 0,
                    previousTransactions: previousTxs,
                    transactions: updatedTxs,
                    historyReadSucceeded: !isEvmHistoryIncomplete(txs),
                    isCurrent: isCurrentRead,
                    deliver: (fact) =>
                      this.deliverActivityNotification(
                        fact,
                        updatedTxs,
                        account,
                        activeNetwork,
                        isBitcoinBased,
                        isCurrentRead
                      ),
                  });
                // Initial historical sync is not a new confirmation. Preserve
                // the normal refresh policy, including the first transaction
                // after an observed empty baseline.
                if (
                  !isBitcoinBased &&
                  (previousTxs.length > 0 ||
                    observedFacts.some(
                      (fact) => fact.kind === 'transaction-confirmed'
                    ))
                )
                  for (const tx of updatedTxs) {
                    const before = previousTxMap.get(tx.hash || tx.txid);
                    if (
                      isTransactionInBlock(tx) &&
                      !isTransactionInBlock(before)
                    )
                      this.refreshBalancesAfterHistory(tx);
                  }
              }

              store.dispatch(
                setAccountTransactions({
                  chainId: activeNetwork.chainId,
                  networkType: isBitcoinBased
                    ? TransactionsType.Syscoin
                    : TransactionsType.Ethereum,
                  transactions: updatedTxs,
                })
              );
              this.transactionUpdateCommitId = requestId;
              setHistoryStatus(
                isEvmHistoryIncomplete(txs) ? 'error' : 'ready',
                isBitcoinBased
                  ? getBlockbookHistoryHasMore(txs)
                  : getEvmExplorerHasMore(txs)
              );

              const historySave = this.postSwitchHistorySave;
              if (historySave && !isBitcoinBased) {
                if (!historySave()) {
                  this.postSwitchHistorySave = undefined;
                } else {
                  const committed =
                    store.getState().vault.accountTransactions[
                      activeAccount.type
                    ]?.[activeAccount.id]?.ethereum?.[activeNetwork.chainId] ||
                    [];
                  if (!isEqual(previousTxs, committed))
                    this.schedulePostSwitchHistorySave(historySave);
                }
              }

              // Update pending transaction badge
              notificationManager.updatePendingTransactionBadge(updatedTxs);
            } else if (Array.isArray(txs)) {
              const account =
                latestVault.accounts[activeAccount.type]?.[activeAccount.id];
              if (account)
                this.activityNotificationObserver().history({
                  scope: this.activityNotificationScope(
                    activeAccount,
                    account,
                    activeNetwork,
                    isBitcoinBased
                  ),
                  namespace: this.walletStateGeneration ?? 0,
                  previousTransactions:
                    latestVault.accountTransactions[activeAccount.type]?.[
                      activeAccount.id
                    ]?.ethereum?.[activeNetwork.chainId] || [],
                  transactions: [],
                  historyReadSucceeded: !isEvmHistoryIncomplete(txs),
                  isCurrent: isCurrentRead,
                  deliver: (fact) =>
                    this.deliverActivityNotification(
                      fact,
                      [],
                      account,
                      activeNetwork,
                      isBitcoinBased,
                      isCurrentRead
                    ),
                });
              // An empty EVM read retains local history, but the badge must
              // still belong to the current account after a context switch.
              notificationManager.updatePendingTransactionBadge(
                latestVault.accountTransactions[activeAccount.type]?.[
                  activeAccount.id
                ]?.ethereum?.[activeNetwork.chainId] || []
              );
              setHistoryStatus(
                isEvmHistoryIncomplete(txs) ? 'error' : 'ready',
                getEvmExplorerHasMore(txs)
              );
            }

            if (!isBitcoinBased) {
              await this.reconcileLocalPendingEvmSmartAccountTransactions(
                activeAccount,
                activeNetwork.chainId,
                forceRefresh || bypassCompletedCache
              );
            } else if (!isRapidPolling) {
              // The bounded saved-record pass does not delay public history or
              // change its result. Its captured wallet scope outlives same-scope
              // rapid polls, while the shared helper coalesces concurrent passes.
              void this.reconcileRetainedUtxoTransfers().catch(() => undefined);
            }

            // No-op for loading flags; transactions update fully in background
            resolve();
          } catch (error) {
            setHistoryStatus('error');
            reject(error);
            // Don't clear loading state on error - let it stay until successful update
          }
        }
      );

    this.cancellablePromises.setPromise(PromiseTargets.TRANSACTION, {
      transactionPromise,
      cancel: () => {
        const status =
          isBitcoinBased || activeNetwork.apiUrl
            ? store.getState().vaultGlobal.transactionHistoryStatus
            : undefined;
        if (
          status?.requestId === requestId &&
          status.scope.account === scope.account &&
          status.scope.network === scope.network
        )
          store.dispatch(setTransactionHistoryStatus(undefined));
        cancelled = true;
        historyAbort.abort();
        cancel();
      },
    });

    this.cancellablePromises.runPromise(PromiseTargets.TRANSACTION);
    return transactionPromise;
  }

  private async sendAndSaveTransaction(
    tx: IEvmTransactionResponse | ISysTransaction | ITxid,
    targetAccount?: { id: number; type: KeyringAccountType },
    options: {
      clearNavigation?: boolean;
      isCurrentContext?: () => boolean;
      localAcknowledgedInputs?: UtxoAcknowledgedInputs;
      persist?: boolean;
      skipRapidPolling?: boolean;
      transactionAccounts?: Array<{ id: number; type: KeyringAccountType }>;
    } = {}
  ) {
    const {
      clearNavigation = true,
      persist = true,
      skipRapidPolling = false,
      transactionAccounts = [],
    } = options;
    const { isBitcoinBased, activeNetwork } = store.getState().vault;
    const transactionOwners = (
      transactionAccounts.length
        ? transactionAccounts
        : targetAccount
        ? [targetAccount]
        : []
    ).filter(
      (account, index, accountsToSave) =>
        accountsToSave.findIndex(
          (candidate) =>
            candidate.id === account.id && candidate.type === account.type
        ) === index
    );

    // Handle ITxid type for UTXO transactions (returned by sendTransaction)
    if ('txid' in tx && Object.keys(tx).length === 1) {
      // This is an ITxid, create a minimal transaction object
      const minimalTx: Partial<ISysTransaction> = {
        txid: tx.txid,
        blockTime: Math.floor(Date.now() / 1000),
        confirmations: 0,
        blockHash: '',
        blockHeight: 0,
        fees: '0',
        hex: '',
        value: '0',
        valueIn: '0',
        version: 0,
        vin: [],
        vout: [] as any,
      };

      store.dispatch(
        setSingleTransactionToState({
          accountId: targetAccount?.id,
          accountType: targetAccount?.type,
          chainId: activeNetwork.chainId,
          networkType: TransactionsType.Syscoin,
          transaction: minimalTx as ISysTransaction,
          localAcknowledgedInputs: options.localAcknowledgedInputs,
        })
      );

      // Notify about new pending transaction
      const { accounts, activeAccount } = store.getState().vault;
      const accountInfo = targetAccount ?? activeAccount;
      const account = accounts[accountInfo.type]?.[accountInfo.id];
      if (account) {
        notificationManager.notifyTransaction({
          transaction: minimalTx,
          type: 'pending',
          account: {
            address: account.address,
            label: account.label,
          },
          network: activeNetwork,
          isEvm: false,
        });
      }

      if (persist) {
        try {
          await this.saveWalletState('send-and-save-transaction', true, true);
        } catch (error) {
          console.error(
            '[MainController] Failed to persist sent transaction:',
            error
          );
        }
      }

      // Discard transaction drafts while retaining a public caller such as Settings.
      if (clearNavigation) {
        try {
          await clearTransactionNavigationState();
          console.log(
            '[MainController] Transaction navigation cleaned after transaction'
          );
        } catch (e) {
          console.error(
            '[MainController] Failed to clear navigation state:',
            e
          );
        }
      }

      if (!skipRapidPolling) {
        try {
          console.log(
            `[MainController] Scheduling rapid polling for transaction ${tx.txid}`
          );
          this.startRapidTransactionPolling(
            tx.txid,
            activeNetwork.chainId,
            true,
            targetAccount
          );
        } catch (error) {
          console.error(
            '[MainController] Failed to schedule rapid transaction polling:',
            error
          );
        }
      }

      return;
    }

    // Original logic for full transaction objects
    const txWithTimestamp = {
      ...tx,
      [`${isBitcoinBased ? 'blockTime' : 'timestamp'}`]: Math.floor(
        Date.now() / 1000
      ),
    } as IEvmTransactionResponse & ISysTransaction;

    if (transactionOwners.length) {
      transactionOwners.forEach((owner) => {
        store.dispatch(
          setSingleTransactionToState({
            accountId: owner.id,
            accountType: owner.type,
            chainId: activeNetwork.chainId,
            networkType: isBitcoinBased
              ? TransactionsType.Syscoin
              : TransactionsType.Ethereum,
            transaction: txWithTimestamp,
          })
        );
      });
    } else {
      store.dispatch(
        setSingleTransactionToState({
          chainId: activeNetwork.chainId,
          networkType: isBitcoinBased
            ? TransactionsType.Syscoin
            : TransactionsType.Ethereum,
          transaction: txWithTimestamp,
        })
      );
    }

    // Notify about new pending transaction
    const { accounts, activeAccount } = store.getState().vault;
    const accountInfo = transactionOwners[0] ?? activeAccount;
    const account = accounts[accountInfo.type]?.[accountInfo.id];
    if (account) {
      notificationManager.notifyTransaction({
        transaction: txWithTimestamp,
        type: 'pending',
        account: {
          address: account.address,
          label: account.label,
        },
        network: activeNetwork,
        isEvm: !isBitcoinBased,
      });
    }

    if (persist) {
      try {
        await this.saveWalletState('send-and-save-transaction', true, true);
      } catch (error) {
        console.error(
          '[MainController] Failed to persist sent transaction:',
          error
        );
      }
    }

    if (options.isCurrentContext && !options.isCurrentContext()) return;

    // Discard transaction drafts while retaining a public caller such as Settings.
    if (clearNavigation) {
      try {
        await clearTransactionNavigationState();
        console.log(
          '[MainController] Transaction navigation cleaned after transaction'
        );
      } catch (e) {
        console.error('[MainController] Failed to clear navigation state:', e);
      }
    }

    if (options.isCurrentContext && !options.isCurrentContext()) return;

    // Schedule rapid polling only after the pending tx is persisted and the UI
    // can receive the send response. The first actual poll is still delayed.
    if (!skipRapidPolling) {
      try {
        const txHash = isBitcoinBased
          ? (tx as ISysTransaction).txid
          : (tx as IEvmTransactionResponse).hash;

        console.log(
          `[MainController] Scheduling rapid polling for transaction ${txHash}`
        );

        this.startRapidTransactionPolling(
          txHash,
          activeNetwork.chainId,
          isBitcoinBased,
          transactionOwners[0]
        );
      } catch (error) {
        console.error(
          '[MainController] Failed to schedule rapid transaction polling:',
          error
        );
      }
    }
  }

  /**
   * Sign, retain, submit and save within the captured approval lifetime.
   * Retained signed bytes preserve recovery if the caller closes after submission.
   */
  public async signSendAndSaveTransaction(
    params: {
      isLedger?: boolean; // For UTXO transactions
      isTrezor?: boolean;
      psbt?: any;
    } & (
      | {
          expectedContext?: never;
          ordinaryWalletSend: true;
          utxoFeeReview: UtxoWalletFeeReview;
        }
      | {
          expectedContext?: IUtxoSigningContext;
          ordinaryWalletSend?: false;
          utxoFeeReview?: never;
        }
    ),
    dappAuthority?: UtxoDappSigningAuthority
  ): Promise<any> {
    const submission = createUtxoSubmissionDisposition();
    let resumePolling: (() => void) | undefined;
    try {
      this.assertWalletReadyForSigning();
      const { isBitcoinBased, activeNetwork } = store.getState().vault;
      if (isBitcoinBased && params.psbt) {
        // UTXO flow: sign -> send -> save
        if (params.ordinaryWalletSend !== true && !dappAuthority)
          throw new Error('Explicit PSBT submission approval is required');
        const signing = this.captureUtxoSigningContext(
          params.expectedContext,
          dappAuthority
        );
        resumePolling = this.yieldUtxoPolling(
          signing.context.rpcUrl,
          dappAuthority?.signal
        );
        const ordinary = params.ordinaryWalletSend === true;
        const assertCurrent = ordinary
          ? signing.assertWalletReviewCurrent
          : signing.assertCurrent;
        const review =
          ordinary && isUtxoWalletFeeReview(params.utxoFeeReview)
            ? Object.freeze({
                feeSatoshis: params.utxoFeeReview.feeSatoshis,
                unsignedHash: params.utxoFeeReview.unsignedHash,
                approvalTag: params.utxoFeeReview.approvalTag,
              })
            : undefined;
        const envelope = ordinary
          ? capturePsbtEnvelope(params.psbt)
          : params.psbt;
        if (ordinary) {
          await this.assertUtxoWalletReview(
            signing.walletReviewScope,
            review,
            envelope
          );
          assertCurrent();
        }
        const approvedPsbt = PsbtUtils.fromPali(envelope, activeNetwork);
        // Reject a different unsigned envelope before resolving its inputs.
        // The actual fee is checked separately against verified prevouts.
        if (review)
          assertUtxoFeeReview(approvedPsbt, review.feeSatoshis, review);
        const transactionBinding = ordinary
          ? createUtxoTransactionBinding(
              approvedPsbt,
              review!.feeSatoshis,
              assertCurrent
            )
          : undefined;
        if (syscoinTransactionTypes.isPoDATx(approvedPsbt.version))
          throw new Error(
            'This wallet can sign PoDA PSBTs for external submission'
          );
        const owner = this.utxoRecordOwner(
          activeNetwork,
          signing.context.account
        );
        if (ordinary) {
          this.assertOrdinaryUtxoInputsCurrent(approvedPsbt, signing.context);
        }

        // The wallet HMAC binds the exact witness data checked against the parents at review.
        // Confirm still reads the selected outpoints immediately before signing.
        const verifiedWitnessPsbt =
          review &&
          !approvedPsbt.txOutputs.some(({ script }) => isP2MRScript(script)) &&
          approvedPsbt.data.inputs.every(
            (input) =>
              input.witnessUtxo && !isP2MRScript(input.witnessUtxo.script)
          )
            ? {
                psbt: approvedPsbt,
                summary: {
                  feeSatoshis: review.feeSatoshis,
                  inputScripts: approvedPsbt.data.inputs.map(
                    (input) => input.witnessUtxo!.script
                  ),
                },
              }
            : undefined;
        const signedPsbt = await this.signReviewedSyscoinPsbt(
          {
            psbt: envelope,
            isTrezor: params.isTrezor,
            isLedger: params.isLedger,
            ...(review && { utxoFeeReview: review }),
            verifyAvailableInputs: ordinary,
          },
          signing,
          undefined,
          verifiedWitnessPsbt
        );
        assertCurrent();

        // Reject incomplete or excessive-fee signatures before the sender can
        // publish anything. Keep the normal PSBT fee safety check enabled.
        const verifiedSignedPsbt = PsbtUtils.fromPali(
          signedPsbt,
          activeNetwork
        );
        let signedTransaction: ReturnType<
          ReturnType<typeof createUtxoTransactionBinding>['bindSigned']
        >;
        if (transactionBinding) {
          signedTransaction = transactionBinding.bindSigned(verifiedSignedPsbt);
        } else {
          const { transaction, feeSatoshis } =
            extractUtxoSignedTransaction(verifiedSignedPsbt);
          signedTransaction = Object.freeze({
            txid: transaction.getId(),
            rawTransaction: transaction.toHex(),
            outpoints: Object.freeze(utxoInputOutpoints(transaction.ins)),
            feeSatoshis,
            virtualSize: transaction.virtualSize(),
          });
        }
        assertCurrent();

        if (ordinary) {
          this.assertOrdinaryUtxoInputsCurrent(
            verifiedSignedPsbt,
            signing.context
          );
        }

        // Step 2: Send the transaction
        const sentryScope = this.getSentryCollateralScope();
        const record = Object.freeze({
          owner,
          operation: ordinary ? ('wallet' as const) : ('external' as const),
          url: utxoSubmissionUrl(signing.context.rpcUrl),
          ...signedTransaction,
        });
        const submit = async (markInvoked: () => void) => {
          await this.assertNoSentryCollateralInputs(verifiedSignedPsbt);
          assertCurrent();
          return withWalletBackend(signing.context.rpcUrl, () =>
            submitReviewedUtxo({
              record,
              sender: signing.transactions,
              session: {
                keyring: signing.keyring,
                assertCurrent,
              },
              records: this.getRetainedUtxoRecords(),
              fetch: submission.trackPost(record, (input, init) => {
                markInvoked();
                return globalThis.fetch(input, init);
              }),
            })
          );
        };
        const txResult = sentryScope
          ? await withSentryCollateralBroadcast(sentryScope, submit)
          : await submit(() => undefined);
        // Broadcast acknowledgement is authoritative even if the user changes
        // context or local history persistence fails afterward.
        try {
          assertCurrent();
          await this.sendAndSaveTransaction(txResult, signing.context.account, {
            clearNavigation: false,
            localAcknowledgedInputs: createUtxoAcknowledgedInputs(
              verifiedSignedPsbt.txInputs,
              {
                accountXpub: signing.context.account.xpub,
                networkUrl: signing.context.rpcUrl,
              }
            ),
          });
        } catch (error) {
          console.warn(
            '[MainController] Transaction broadcast succeeded; local history update was skipped or failed:',
            error
          );
        }

        return txResult;
      } else {
        throw new Error('Unsupported transaction type for this wrapper');
      }
    } catch (error) {
      const disposition = submission.read();
      throw Object.assign(
        new Error(
          error instanceof Error
            ? error.message
            : typeof error?.message === 'string'
            ? error.message
            : 'Failed to submit transaction.'
        ),
        error && typeof error === 'object' ? error : {},
        disposition
      );
    } finally {
      resumePolling?.();
    }
  }

  /**
   * Atomic wrapper for EVM transactions
   * Combines send and save operations to ensure completion
   */
  public async sendAndSaveEthTransaction(
    params: any,
    isLegacy?: boolean,
    targetAccount?: { id: number; type: KeyringAccountType },
    transactionMetadata?: Record<string, unknown>,
    saveOptions?: {
      assertAssetState?: (provider?: any) => Promise<void>;
      assertBeforeSign?: () => void;
      assertCurrentContext?: () => void;
      assertPendingState?: (
        provider?: any,
        currentSignedHash?: string,
        admission?: EvmAutoNonceSnapshot,
        signedRaw?: string
      ) => Promise<void>;
      assertPendingStateIncludesAssets?: true;
      authorizeDapp?: () => void;
      beforeDispatch?: () => Promise<void>;
      clearNavigation?: boolean;
      confirmFee?: SmartAccountControllerAuthority['confirmFee'];
      dappApprovalOwner?: object;
      dappNonceApproval?: ExtensionReviewedNonce;
      expectedContext?: IEvmTransactionContext;
      feeDisplayBlock?: EvmDappFeeDisplayBlock;
      feeFunding?: EvmFeeFunding;
      genericDispatchId?: string;
      genericReviewId?: string;
      hardwareScope?: IWalletNavigationScope;
      nativeReview?: { id: string; scope: IWalletNavigationScope };
      onBroadcast?: (response: IEvmTransactionResponse) => Promise<void>;
      persist?: boolean;
      prepareReadPhase?: (
        provider: any,
        currentSignedHash?: string,
        admission?: EvmAutoNonceSnapshot
      ) => Promise<void>;
      selectedContext?: IEvmTransactionContext;
      skipRapidPolling?: boolean;
      smartAccountCancellation?: SmartAccountCancellationDispatch;
      submission?: import('../../../shared/evmDappReview').EvmDappSubmission;
      transactionAccounts?: Array<{ id: number; type: KeyringAccountType }>;
    }
  ): Promise<IEvmTransactionResponse> {
    let txResponse: IEvmTransactionResponse | undefined;
    let submissionStarted = false;
    const expectedContext = saveOptions?.expectedContext;
    const selectedContext = saveOptions?.selectedContext ?? expectedContext;
    const nativeReview = saveOptions?.nativeReview;
    const hardwareScope = saveOptions?.hardwareScope && {
      ...saveOptions.hardwareScope,
    };
    const authorizeDapp = saveOptions?.authorizeDapp;
    const internal = typeof saveOptions?.assertCurrentContext === 'function';
    let assertNativeReviewCurrent: (() => void) | undefined;
    let walletNonce: ExtensionReviewedNonce | undefined;
    let prepareNativeReview:
      | (() => ReturnType<typeof recheckReviewedNativeEvmTransfer>)
      | undefined;
    const sessionGeneration = this.walletSessionGeneration;
    const assertExpectedContext = (beforeSubmission = true) => {
      if (beforeSubmission && !expectedContext) {
        this.assertWalletReadyForSigning();
        this.assertCurrentWalletSession(sessionGeneration);
      }
      if (!expectedContext) return;
      const { vault, vaultGlobal } = store.getState();
      const currentAccount =
        vault.accounts?.[vault.activeAccount.type]?.[vault.activeAccount.id];
      if (
        (beforeSubmission && this.getWalletSetupStatus()) ||
        this.walletSessionGeneration !== sessionGeneration ||
        (expectedContext.sessionGeneration !== undefined &&
          this.walletSessionGeneration !== expectedContext.sessionGeneration) ||
        this.isResettingWallet ||
        vault.isBitcoinBased ||
        vault.activeNetwork.chainId !== expectedContext.chainId ||
        vault.activeNetwork.url !== expectedContext.rpcUrl ||
        vaultGlobal.activeSlip44 !== expectedContext.slip44 ||
        vault.activeAccount.id !== selectedContext!.account.id ||
        vault.activeAccount.type !== selectedContext!.account.type ||
        currentAccount?.address?.toLowerCase() !==
          selectedContext!.account.address.toLowerCase() ||
        (params.chainId !== undefined &&
          params.chainId !== null &&
          Number(params.chainId) !== expectedContext.chainId) ||
        (params.from &&
          params.from.toLowerCase() !==
            expectedContext.account.address.toLowerCase()) ||
        (targetAccount &&
          (targetAccount.id !== expectedContext.account.id ||
            targetAccount.type !== expectedContext.account.type))
      )
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    };
    const assertSynchronous = (guard?: () => void) => {
      const result: unknown = guard?.();
      if (result !== undefined) {
        void Promise.resolve(result).catch(() => undefined);
        throw new Error('Transaction approval must be synchronous');
      }
    };
    const assertAuthority = () => {
      assertSynchronous(saveOptions?.assertCurrentContext);
      assertExpectedContext();
      if (hardwareScope) {
        this.assertAssetMutationContext(hardwareScope);
        const { vault } = store.getState();
        const selected = vault.activeAccount;
        const account = vault.accounts[selected.type]?.[selected.id];
        if (
          targetAccount ||
          vault.isBitcoinBased ||
          !account?.address ||
          ![KeyringAccountType.Ledger, KeyringAccountType.Trezor].includes(
            selected.type
          )
        )
          throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
      }
      assertSynchronous(authorizeDapp);
      assertNativeReviewCurrent?.();
    };
    if (
      [
        Boolean(nativeReview),
        Boolean(hardwareScope),
        typeof authorizeDapp === 'function',
        internal,
      ].filter(Boolean).length !== 1 ||
      (authorizeDapp &&
        !Number.isSafeInteger(expectedContext?.sessionGeneration))
    )
      throw Object.assign(
        new Error('Explicit transaction approval is required'),
        {
          transactionNotBroadcast: true,
        }
      );
    if (
      (authorizeDapp || hardwareScope) &&
      saveOptions?.genericReviewId === undefined &&
      saveOptions?.genericDispatchId === undefined
    )
      throw Object.assign(new Error('Reviewed transaction fees are required'), {
        transactionNotBroadcast: true,
      });
    if (
      saveOptions?.genericDispatchId !== undefined &&
      (typeof saveOptions.genericDispatchId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(saveOptions.genericDispatchId))
    )
      throw Object.assign(new Error('Invalid generic fee review dispatch'), {
        transactionNotBroadcast: true,
      });
    const smartPayer =
      transactionMetadata?.smartAccountExecution === true ||
      transactionMetadata?.smartAccountDeploymentPrefund === true;
    const settingsOperation = isSettingsEvmFeeOperation(transactionMetadata);
    if (
      saveOptions?.smartAccountCancellation &&
      (!smartPayer || settingsOperation || !internal)
    )
      throw Object.assign(
        new Error('Invalid Smart account cancellation authority'),
        {
          transactionNotBroadcast: true,
        }
      );
    if (
      settingsOperation &&
      (!internal ||
        (saveOptions?.genericReviewId === undefined &&
          saveOptions?.genericDispatchId === undefined))
    )
      throw Object.assign(new Error('Reviewed transaction fees are required'), {
        transactionNotBroadcast: true,
      });
    if (
      smartPayer &&
      !settingsOperation &&
      saveOptions?.genericDispatchId === undefined
    ) {
      try {
        assertAuthority();
        if (
          !internal ||
          !targetAccount ||
          !saveOptions?.feeFunding ||
          typeof saveOptions.assertBeforeSign !== 'function' ||
          typeof saveOptions.assertPendingState !== 'function' ||
          typeof saveOptions.assertAssetState !== 'function'
        )
          throw new Error('Smart account payer approval is required');
        const scope = getWalletNavigationScope();
        const read = this.captureFreshEvmRead(scope);
        const { vault, vaultGlobal } = store.getState();
        const selected =
          vault.accounts[vault.activeAccount.type]?.[vault.activeAccount.id];
        const payer = vault.accounts[targetAccount.type]?.[targetAccount.id];
        if (
          !selected?.address ||
          !payer?.address ||
          vault.isBitcoinBased ||
          targetAccount.type === KeyringAccountType.SmartAccount ||
          payer.isSmartAccount
        )
          throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
        const selectedOwner: IEvmTransactionContext = Object.freeze({
          account: Object.freeze({
            ...vault.activeAccount,
            address: selected.address,
          }),
          chainId: read.network.chainId,
          rpcUrl: read.network.url,
          slip44: vaultGlobal.activeSlip44,
          sessionGeneration,
        });
        const payerOwner: IEvmTransactionContext = Object.freeze({
          ...selectedOwner,
          account: Object.freeze({ ...targetAccount, address: payer.address }),
        });
        const check = () => {
          assertAuthority();
          assertSynchronousEvmFeeGuard(saveOptions.assertBeforeSign!);
          read.assertCurrent();
          const live = store.getState().vault;
          if (
            live.activeAccount.id !== selectedOwner.account.id ||
            live.activeAccount.type !== selectedOwner.account.type ||
            live.accounts[selectedOwner.account.type]?.[
              selectedOwner.account.id
            ]?.address?.toLowerCase() !==
              selectedOwner.account.address.toLowerCase() ||
            live.accounts[payerOwner.account.type]?.[
              payerOwner.account.id
            ]?.address?.toLowerCase() !==
              payerOwner.account.address.toLowerCase()
          )
            throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
        };
        check();
        let request = normalizeDappTransaction(params);
        if (
          request.from.toLowerCase() !== payer.address.toLowerCase() ||
          (request.chainId !== undefined &&
            BigInt(request.chainId) !== BigInt(read.network.chainId))
        )
          throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
        let cancellation: SmartAccountCancellationDispatch | undefined;
        if (saveOptions.smartAccountCancellation) {
          const source = saveOptions.smartAccountCancellation;
          assertSmartAccountCancellation(source.cancellation);
          const operation = captureSignedSmartAccountOperation(
            source.userOperation
          );
          assertSmartAccountCancellationOperation(
            source.cancellation,
            operation,
            source.cancellation.validator
          );
          const descriptor = source.cancellation;
          if (
            typeof source.replaceOuter !== 'boolean' ||
            descriptor.chainId !== read.network.chainId ||
            descriptor.account.toLowerCase() !==
              selected.address.toLowerCase() ||
            request.to?.toLowerCase() !==
              getPaliEntryPointAddress(descriptor.chainId).toLowerCase() ||
            BigInt(request.value ?? '0') !== BigInt(0) ||
            request.data.toLowerCase() !==
              paliEntryPointInterface
                .encodeFunctionData('handleOps', [[operation], payer.address])
                .toLowerCase() ||
            !isEqual(
              transactionMetadata?.smartAccountOperationCancellation,
              smartAccountCancellationMetadata(
                descriptor,
                getSmartAccountUserOpHash(operation, descriptor.chainId)
              )
            )
          )
            throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
          if (source.replaceOuter) {
            const outer = descriptor.outer;
            if (
              !outer ||
              outer.from.toLowerCase() !== payer.address.toLowerCase() ||
              (request.nonce !== undefined &&
                BigInt(request.nonce) !== BigInt(outer.nonce))
            )
              throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
            request = Object.freeze({
              ...request,
              nonce: `0x${outer.nonce.toString(16)}`,
            });
          }
          cancellation = Object.freeze({
            cancellation: descriptor,
            replaceOuter: source.replaceOuter,
            userOperation: operation,
          });
          saveOptions = {
            ...saveOptions,
            smartAccountCancellation: cancellation,
          };
        }
        const explicit =
          request.nonce === undefined
            ? undefined
            : reviewedExtensionNonce(request.nonce, 'manual');
        return await this.prepareGenericEvmFeeReview(
          request,
          payerOwner,
          explicit,
          check,
          { assertCurrentContext: check },
          {
            kind: 'smart-payer',
            checkPendingState: saveOptions.assertPendingState ?? null,
            request,
            metadata: Object.freeze({ ...transactionMetadata }),
            ...(cancellation ? { cancellation } : {}),
          },
          {
            funding: saveOptions.feeFunding,
            selectedContext: selectedOwner,
            targetAccount,
            transactionMetadata,
            saveOptions,
          }
        );
      } catch (error) {
        if (error instanceof PrivateSubmissionError)
          throw Object.assign(error, error.failure);
        throw Object.assign(
          error instanceof Error ? error : new Error(String(error)),
          {
            transactionNotBroadcast: true,
          }
        );
      }
    }
    if (saveOptions?.genericReviewId !== undefined) {
      let owned: ReturnType<typeof consumeGenericEvmFeeReview> | undefined;
      try {
        let reviewedContext = expectedContext;
        const settings = settingsOperation
          ? this.captureSettingsEvmFeeContext(
              params,
              targetAccount!,
              transactionMetadata!,
              saveOptions!
            )
          : undefined;
        if (settings) reviewedContext = settings.payerContext;
        if (!reviewedContext && hardwareScope) {
          const { vault, vaultGlobal } = store.getState();
          const account =
            vault.accounts[vault.activeAccount.type]?.[vault.activeAccount.id];
          if (!account?.address)
            throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
          reviewedContext = {
            account: { ...vault.activeAccount, address: account.address },
            chainId: vault.activeNetwork.chainId,
            rpcUrl: vault.activeNetwork.url,
            slip44: vaultGlobal.activeSlip44,
            sessionGeneration: this.walletSessionGeneration,
          };
        }
        if (!reviewedContext) throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
        let reviewAuthority: import('./nativeEvmFeeReviews').GenericEvmFeeAuthority;
        if (settings) reviewAuthority = settings.authority;
        else if (authorizeDapp && saveOptions.dappApprovalOwner)
          reviewAuthority = {
            kind: 'dapp',
            request: saveOptions.dappApprovalOwner,
          };
        else if (hardwareScope) reviewAuthority = { kind: 'wallet' };
        else throw new Error('Missing fee review authority');
        owned = consumeGenericEvmFeeReview(
          this,
          saveOptions.genericReviewId,
          reviewedContext,
          assertAuthority,
          Math.floor(performance.now()),
          reviewAuthority
        );
        const expected = serializePreparedEvmTransaction(
          owned.review.transaction
        );
        if (
          !settings &&
          serializePreparedEvmTransaction(
            snapshotPreparedEvmTransaction(params)
          ) !== expected
        )
          throw new Error('Generic fee review transaction changed');
        return await owned.review.submit(
          assertAuthority,
          (hash) => {
            // The SDK response remains available to the existing saved-history path.
            if (saveOptions.onBroadcast)
              return saveOptions.onBroadcast({
                hash,
                nonce: owned!.walletNonce.nonce,
              } as IEvmTransactionResponse);
          },
          settings ? { kind: 'transaction' } : saveOptions.submission!
        );
      } catch (error) {
        if (typeof error?.transactionNotBroadcast === 'boolean') throw error;
        throw Object.assign(
          error instanceof Error ? error : new Error(String(error)),
          { transactionNotBroadcast: true }
        );
      } finally {
        owned?.close();
      }
    }
    try {
      assertAuthority();
      assertSupportedEvmFees(params, isLegacy);
      const controller = getController();

      if (nativeReview) {
        const stored = consumeNativeEvmFeeReview(
          this,
          nativeReview.id,
          Math.floor(performance.now())
        );
        const read = this.captureFreshEvmRead(nativeReview.scope);
        const { accounts, activeAccount, isBitcoinBased } =
          store.getState().vault;
        const account = accounts[activeAccount.type]?.[activeAccount.id];
        if (
          targetAccount ||
          isBitcoinBased ||
          read.network.kind !== INetworkType.Ethereum ||
          (activeAccount.type !== KeyringAccountType.HDAccount &&
            activeAccount.type !== KeyringAccountType.Imported) ||
          !account?.address ||
          account.isSmartAccount ||
          account.isLedgerWallet ||
          account.isTrezorWallet
        )
          throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
        walletNonce = stored.review.walletNonce;
        if (
          params.nonce !== undefined &&
          params.nonce !== null &&
          reviewedExtensionNonce(params.nonce, walletNonce.source).nonce !==
            walletNonce.nonce
        )
          throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
        const reviewedNonce = walletNonce;
        const review = captureReviewedNativeEvmTransfer(
          { ...params, nonce: reviewedNonce.nonce },
          Boolean(isLegacy),
          stored.review.approval.maximumFeeUnits,
          account.address,
          read.network.chainId,
          read.overrides,
          JSON.stringify([nativeReview.scope, read.network.url])
        );
        assertEvmFeeRefreshApproved(
          stored.review.approval,
          review.approval,
          Math.floor(performance.now())
        );
        assertNativeReviewCurrent = () => {
          stored.assertCurrent();
          read.assertCurrent();
          assertEvmFeeApprovalCurrent(
            stored.review.approval,
            Math.floor(performance.now())
          );
        };
        prepareNativeReview = () =>
          read.run((provider) =>
            withEvmReadPhase(
              provider,
              assertNativeReviewCurrent!,
              async (phase) => {
                const block = await readNativeEvmReviewBlock(
                  phase,
                  assertNativeReviewCurrent!
                );
                const noncePlan = await this.inspectOrdinaryEvmNonce(
                  read,
                  account.address,
                  {
                    reviewed: reviewedNonce,
                    assertCurrent: assertNativeReviewCurrent,
                    quotePhase: { provider: phase, block },
                  }
                );
                return recheckReviewedNativeEvmTransfer(
                  stored.review,
                  phase,
                  assertNativeReviewCurrent!,
                  noncePlan
                );
              }
            )
          );
      }

      // Check the call target and obvious calldata recipients/spenders.
      for (const target of await getBlacklistTargetsForEvmCallWithContractType({
        controller: controller.wallet,
        data: params.data || params.input,
        to: params.to,
        web3Provider: controller.wallet.ethereumTransaction.web3Provider,
      })) {
        const blacklistResult = await blacklistService.checkAddress(
          target.address
        );
        if (
          blacklistResult.isBlacklisted &&
          (blacklistResult.severity === 'critical' ||
            blacklistResult.severity === 'high')
        ) {
          const fallbackReason =
            target.type === 'approval'
              ? 'Spender address is blacklisted'
              : target.type === 'token-recipient'
              ? 'Recipient address is blacklisted'
              : 'Recipient address is blacklisted';
          throw Object.assign(
            new Error(
              `Transaction blocked: ${
                blacklistResult.reason || fallbackReason
              }. Severity: ${blacklistResult.severity}`
            ),
            { transactionNotBroadcast: true }
          );
        }
      }

      const nativeTransaction = prepareNativeReview
        ? await prepareNativeReview()
        : undefined;
      if (
        hardwareScope &&
        params.data === '0x' &&
        !saveOptions?.genericDispatchId
      ) {
        const read = this.captureFreshEvmRead(hardwareScope);
        const { activeAccount, accounts } = store.getState().vault;
        const account = accounts[activeAccount.type]?.[activeAccount.id];
        if (
          read.network.kind !== INetworkType.Ethereum ||
          typeof params.from !== 'string' ||
          params.from.toLowerCase() !== account?.address?.toLowerCase() ||
          Number(params.chainId) !== read.network.chainId
        )
          throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
        const approval = saveOptions?.dappNonceApproval;
        if (!approval || params.nonce === undefined || params.nonce === null)
          throw new Error('Hardware nonce approval is required');
        const reviewed = reviewedExtensionNonce(params.nonce, approval.source);
        if (reviewed.nonce !== approval.nonce)
          throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
        await this.inspectOrdinaryEvmNonce(read, account.address, {
          reviewed,
          assertCurrent: assertAuthority,
        });
        walletNonce = reviewed;
      }
      if (authorizeDapp && !saveOptions?.genericDispatchId) {
        const approval = saveOptions?.dappNonceApproval;
        if (
          !approval ||
          !expectedContext ||
          params.nonce === undefined ||
          params.nonce === null
        )
          throw Object.assign(new Error('Dapp nonce approval is required'), {
            transactionNotBroadcast: true,
          });
        const approvedNonce = reviewedExtensionNonce(
          params.nonce,
          approval.source
        );
        if (approvedNonce.nonce !== approval.nonce)
          throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
        const read = this.captureFreshEvmRead(getWalletNavigationScope());
        await this.inspectOrdinaryEvmNonce(
          read,
          expectedContext.account.address,
          {
            reviewed: approvedNonce,
            assertCurrent: assertAuthority,
          }
        );
        walletNonce = approvedNonce;
      }
      if (saveOptions?.genericDispatchId !== undefined) {
        const approved = saveOptions.dappNonceApproval;
        if (!approved || params.nonce === undefined || params.nonce === null)
          throw new Error('Generic nonce approval is required');
        const reviewed = reviewedExtensionNonce(params.nonce, approved.source);
        if (reviewed.nonce !== approved.nonce)
          throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
        walletNonce = reviewed;
      }
      assertAuthority();
      const { accounts, activeAccount } = store.getState().vault;
      const selectedAccount = accounts[activeAccount.type]?.[activeAccount.id];
      const target = targetAccount ?? activeAccount;
      const targetAccountExists = accounts[target.type]?.[target.id];
      if (!selectedAccount || !targetAccountExists)
        throw new Error('EVM signing account is unavailable');
      const selectedIdentity = {
        id: activeAccount.id,
        type: activeAccount.type,
        expectedAddress: selectedAccount.address,
      };
      const targetIdentity = {
        id: target.id,
        type: target.type,
        expectedAddress: targetAccountExists.address,
      };
      if (
        transactionMetadata?.smartAccountExecution === true &&
        !saveOptions?.genericDispatchId
      ) {
        if (
          typeof saveOptions?.assertPendingState !== 'function' ||
          typeof saveOptions.assertAssetState !== 'function'
        )
          throw new Error('Smart account spendability approval is required');
        await saveOptions.assertPendingState();
        assertAuthority();
        await saveOptions.assertAssetState();
        assertAuthority();
      }
      const keyring = this.getActiveKeyring();
      // No asynchronous work may intervene between this check and the
      // keyring's synchronous capture of the account and network.
      const assertBeforeSign = () => {
        assertAuthority();
        assertSynchronous(saveOptions?.assertBeforeSign);
      };
      const genericTransaction =
        saveOptions?.genericDispatchId === undefined
          ? undefined
          : snapshotPreparedEvmTransaction(params);
      if (saveOptions?.beforeDispatch) await saveOptions.beforeDispatch();
      assertBeforeSign();
      if (saveOptions?.genericDispatchId !== undefined)
        markGenericEvmFeeSdkEntered(this, saveOptions.genericDispatchId);
      submissionStarted = true;
      const ethereum = keyring.ethereumTransaction;
      const sending =
        saveOptions?.genericDispatchId !== undefined
          ? ethereum.sendFormattedTransaction(genericTransaction!, isLegacy, {
              assertCurrent: assertBeforeSign,
              selectedAccount: selectedIdentity,
              targetAccount: targetIdentity,
              mode: 'reviewed-generic',
              reviewId: saveOptions.genericDispatchId,
              walletNonce: walletNonce!,
            })
          : nativeTransaction
          ? ethereum.sendFormattedTransaction(nativeTransaction, isLegacy, {
              assertCurrent: assertBeforeSign,
              selectedAccount: selectedIdentity,
              targetAccount: targetIdentity,
              mode: 'reviewed-native',
              walletNonce,
            })
          : ethereum.sendFormattedTransaction(
              expectedContext
                ? {
                    ...params,
                    chainId: expectedContext.chainId,
                    from: expectedContext.account.address,
                  }
                : walletNonce
                ? { ...params, nonce: walletNonce.nonce }
                : params,
              isLegacy,
              {
                assertCurrent: assertBeforeSign,
                selectedAccount: selectedIdentity,
                targetAccount: targetIdentity,
                mode: 'specialized',
                ...(walletNonce && { walletNonce }),
              }
            );
      txResponse = (await sending) as unknown as IEvmTransactionResponse;

      // Preserve a deployment's acknowledged hash independently of whichever
      // wallet/network the UI selects while the broadcast is in flight.
      if (saveOptions?.onBroadcast) await saveOptions.onBroadcast(txResponse);
      saveOptions?.assertCurrentContext?.();
      assertExpectedContext(false);

      // Save the transaction and discard its draft while retaining public browsing.
      const txToSave = transactionMetadata
        ? ({ ...txResponse, ...transactionMetadata } as IEvmTransactionResponse)
        : txResponse;
      // An acknowledged broadcast remains authoritative. A generic caller
      // must not persist it into a wallet being replaced or another session.
      if (
        !expectedContext &&
        (this.getWalletSetupStatus() ||
          this.walletSessionGeneration !== sessionGeneration)
      )
        return txToSave;
      await this.sendAndSaveTransaction(txToSave, targetAccount, saveOptions);

      return txToSave;
    } catch (error) {
      // Honor callers that retain browsing state (for example guardian settings).
      try {
        if (saveOptions?.clearNavigation !== false)
          await clearTransactionNavigationState();
      } catch (e) {
        console.error(
          '[MainController] Failed to clear navigation state on error:',
          e
        );
      }
      if (
        (transactionMetadata?.smartAccountInfrastructureDeployment ||
          transactionMetadata?.smartAccountExecution ||
          expectedContext) &&
        txResponse?.hash
      ) {
        throw Object.assign(
          new Error(
            error?.message || 'Deployment submission persistence failed'
          ),
          {
            transactionHash: txResponse.hash,
            ...(expectedContext || transactionMetadata?.smartAccountExecution
              ? { transactionNotBroadcast: false }
              : {}),
            transactionNonce:
              Number.isSafeInteger(txResponse.nonce) && txResponse.nonce >= 0
                ? txResponse.nonce
                : undefined,
          }
        );
      }
      if (
        (transactionMetadata?.smartAccountInfrastructureDeployment ||
          transactionMetadata?.smartAccountExecution ||
          expectedContext ||
          nativeReview ||
          hardwareScope ||
          authorizeDapp ||
          internal) &&
        !submissionStarted
      ) {
        throw Object.assign(
          error instanceof Error
            ? error
            : new Error(
                error?.message || 'Transaction rejected before submission'
              ),
          { transactionNotBroadcast: true }
        );
      }
      if (
        saveOptions?.genericDispatchId &&
        submissionStarted &&
        typeof error?.transactionNotBroadcast !== 'boolean'
      )
        throw Object.assign(
          error instanceof Error ? error : new Error(String(error)),
          {
            transactionNotBroadcast: false,
          }
        );
      throw error;
    }
  }

  /** Approve only the worker-issued EntryPoint cap for this prepared operation. */
  public approveSmartAccountExecutionFeeQuote(
    executionContextId: string,
    quote: Parameters<
      typeof this.smartAccount.approveSmartAccountExecutionFeeQuote
    >[1],
    authority: SmartAccountControllerAuthority
  ): void {
    this.assertWalletReadyForSigning();
    if (authority?.kind !== 'document' || !authority.signal)
      throw new Error('Owned document authority is required');
    assertSynchronousEvmFeeGuard(authority.assertCurrent);
    if (
      authority.signal.aborted ||
      (quote?.payerBudget && authority.allowInlinePayerBudget !== true)
    )
      throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    this.smartAccount.approveSmartAccountExecutionFeeQuote(
      executionContextId,
      quote
    );
  }

  public getSmartAccountCompositePossession(executionContextId: string) {
    this.assertWalletReadyForSigning();
    return this.smartAccount.getSmartAccountCompositePossession(
      executionContextId
    );
  }

  public async signSmartAccountCompositeOwner(
    executionContextId: string,
    targetAccount: { id: number; type: KeyringAccountType },
    sourceAuthority: SmartAccountControllerAuthority
  ): Promise<string> {
    this.assertWalletReadyForSigning();
    if (sourceAuthority?.kind !== 'document' || !sourceAuthority.signal)
      throw new Error('Owned document authority is required');
    targetAccount = Object.freeze({ ...targetAccount });
    const owner =
      store.getState().vault.accounts[targetAccount.type]?.[targetAccount.id];
    if (!owner) throw new Error('Smart account owner is unavailable');
    const ownerAddress = owner.address,
      ownerXpub = owner.xpub;
    const captured = this.smartAccount.captureCompositeOwnerSigningIntent(
      executionContextId,
      ownerAddress
    );
    const check = () => {
      assertSynchronousEvmFeeGuard(sourceAuthority.assertCurrent);
      if (sourceAuthority.signal.aborted)
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
      const current = this.smartAccount.captureCompositeOwnerSigningIntent(
        executionContextId,
        ownerAddress
      );
      const currentOwner =
        store.getState().vault.accounts[targetAccount.type]?.[targetAccount.id];
      if (
        current.intent.actionHash !== captured.intent.actionHash ||
        currentOwner?.address !== ownerAddress ||
        currentOwner?.xpub !== ownerXpub
      )
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    };
    check();
    return this.signSmartAccountOwnerIntentInternal(
      captured.intent,
      targetAccount,
      { assertCurrent: check, signal: sourceAuthority.signal },
      captured.expiresAt
    );
  }

  public async verifySmartAccountCompositePossession(
    executionContextId: string,
    signatures: readonly string[],
    authority: SmartAccountControllerAuthority
  ) {
    this.assertWalletReadyForSigning();
    if (authority?.kind !== 'document' || !authority.signal)
      throw new Error('Owned document authority is required');
    const generation = this.walletSessionGeneration;
    const check = () => {
      this.assertWalletReadyForSigning();
      this.assertCurrentWalletSession(generation);
      assertSynchronousEvmFeeGuard(authority.assertCurrent);
      if (authority.signal.aborted)
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    };
    check();
    return this.smartAccount.verifySmartAccountCompositePossession(
      executionContextId,
      signatures,
      check
    );
  }

  public async signSmartAccountPreparedOwner(
    executionContextId: string,
    targetAccount: { id: number; type: KeyringAccountType },
    sourceAuthority: SmartAccountControllerAuthority
  ): Promise<string> {
    this.assertWalletReadyForSigning();
    if (sourceAuthority?.kind !== 'document' || !sourceAuthority.signal)
      throw new Error('Owned document authority is required');
    assertSynchronousEvmFeeGuard(sourceAuthority.assertCurrent);
    if (sourceAuthority.signal.aborted)
      throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    targetAccount = Object.freeze({ ...targetAccount });
    const captured =
      this.smartAccount.captureOwnerSigningIntent(executionContextId);
    const check = () => {
      assertSynchronousEvmFeeGuard(sourceAuthority.assertCurrent);
      if (sourceAuthority.signal.aborted)
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
      this.assertSmartAccountExecutionContext(
        executionContextId,
        captured.intent.actionHash
      );
    };
    if (
      captured.intent.purpose === 'recovery' &&
      captured.intent.representation === 'raw-only'
    )
      return this.signSmartAccountRecoveryOwnerInternal(
        executionContextId,
        targetAccount,
        check,
        sourceAuthority.signal
      );
    if (
      captured.intent.purpose === 'user-operation' &&
      captured.intent.representation === 'eip712'
    )
      return this.signSmartAccountOperationOwnerInternal(
        executionContextId,
        targetAccount,
        check,
        sourceAuthority.signal
      );
    throw new Error('Unknown prepared Smart account signing purpose');
  }

  private async signSmartAccountOperationOwnerInternal(
    executionContextId: string,
    targetAccount: { id: number; type: KeyringAccountType },
    assertApprovalCurrent: () => void,
    parentSignal: AbortSignal | null
  ): Promise<string> {
    this.assertWalletReadyForSigning();
    assertSynchronousEvmFeeGuard(assertApprovalCurrent);
    targetAccount = Object.freeze({ ...targetAccount });
    const captured =
      this.smartAccount.captureOwnerSigningIntent(executionContextId);
    if (
      captured.intent.purpose !== 'user-operation' ||
      captured.intent.representation !== 'eip712'
    )
      throw new Error('Prepared Smart account operation is required');
    const owner =
      store.getState().vault.accounts[targetAccount.type]?.[targetAccount.id];
    if (!owner) throw new Error('Smart account owner is unavailable');
    const ownerAddress = owner.address,
      ownerXpub = owner.xpub;
    const check = () => {
      this.assertSmartAccountExecutionContext(
        executionContextId,
        captured.intent.actionHash
      );
      assertSynchronousEvmFeeGuard(assertApprovalCurrent);
      const current =
        store.getState().vault.accounts[targetAccount.type]?.[targetAccount.id];
      if (current?.address !== ownerAddress || current.xpub !== ownerXpub)
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    };
    check();
    await this.smartAccount.assertSmartAccountPreparedNonce(executionContextId);
    check();
    return this.signSmartAccountOwnerIntentInternal(
      captured.intent,
      targetAccount,
      { assertCurrent: check, signal: parentSignal },
      captured.expiresAt
    );
  }

  /** Only the bound original message approval can reach this worker-owned method. */
  private async signSmartAccountMessageOwnerInternal(
    intent: SmartAccountOwnerSigningIntent,
    targetAccount: { id: number; type: KeyringAccountType },
    approval: { assertCurrent(): void; signal: AbortSignal }
  ): Promise<string> {
    if (
      !approval ||
      typeof approval.assertCurrent !== 'function' ||
      !approval.signal
    )
      throw new Error('Smart account message approval is required');
    return this.signSmartAccountOwnerIntentInternal(
      intent,
      targetAccount,
      approval
    );
  }

  private async signSmartAccountOwnerIntentInternal(
    intent: SmartAccountOwnerSigningIntent,
    targetAccount: { id: number; type: KeyringAccountType },
    source: { assertCurrent(): void; signal: AbortSignal | null },
    expiresAt?: number
  ): Promise<string> {
    const generation = this.walletSessionGeneration;
    const keyring = this.getActiveKeyring();
    const { accounts, activeAccount, activeNetwork } = store.getState().vault;
    const selected = accounts[activeAccount.type]?.[activeAccount.id];
    const owner = accounts[targetAccount.type]?.[targetAccount.id];
    if (
      !selected ||
      activeAccount.type !== KeyringAccountType.SmartAccount ||
      !owner
    )
      throw new Error('Smart account owner is unavailable');
    const selectedAddress = selected.address,
      ownerAddress = owner.address,
      ownerXpub = owner.xpub;
    const network = JSON.stringify(activeNetwork);
    const assertContext = () => {
      this.assertWalletReadyForSigning();
      this.assertCurrentWalletSession(generation, keyring);
      assertSynchronousEvmFeeGuard(source.assertCurrent);
      const current = store.getState().vault,
        currentOwner = current.accounts[targetAccount.type]?.[targetAccount.id];
      if (
        current.activeAccount.type !== activeAccount.type ||
        current.activeAccount.id !== activeAccount.id ||
        current.accounts[activeAccount.type]?.[activeAccount.id]?.address !==
          selectedAddress ||
        currentOwner?.address !== ownerAddress ||
        currentOwner.xpub !== ownerXpub ||
        JSON.stringify(current.activeNetwork) !== network ||
        (expiresAt !== undefined && expiresAt <= Date.now())
      )
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    };
    assertContext();
    const lifetime = this.captureSmartOwnerLifetime(
      assertContext,
      source.signal,
      expiresAt
    );
    const check = lifetime.assertCurrent;
    try {
      check();
      return await signSmartAccountOwnerIntent({
        intent,
        selectedSmart: {
          id: activeAccount.id,
          type: activeAccount.type,
          expectedAddress: selectedAddress,
        },
        owner: {
          id: targetAccount.id,
          type: targetAccount.type,
          address: ownerAddress,
        },
        authority: { assertCurrent: check, signal: lifetime.signal },
        sdk: {
          rawSign: (params, options) =>
            keyring.ethereumTransaction.ethSign(params, options),
          ledger: {
            signTypedData: (request, authority) =>
              keyring.ledgerSigner.evm.signTypedData(request, authority),
          },
          trezor: {
            signTypedData: (request, authority) =>
              keyring.trezorSigner.signTypedData(request, authority),
          },
        },
      });
    } finally {
      lifetime.dispose();
    }
  }

  private captureSmartOwnerLifetime(
    assertContext: () => void,
    parentSignal: AbortSignal | null,
    expiresAt?: number
  ) {
    assertSynchronousEvmFeeGuard(assertContext);
    const lifetime = createDappApprovalLifetime(() => {
      try {
        assertSynchronousEvmFeeGuard(assertContext);
        return true;
      } catch {
        return false;
      }
    }, parentSignal ?? undefined);
    const assertCurrent = () => {
      assertSynchronousEvmFeeGuard(assertContext);
      if (!lifetime.isCurrent())
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    };
    const unsubscribe = store.subscribe(lifetime.isCurrent);
    const invalidators = (this.smartOwnerInvalidators ??= new Set());
    invalidators.add(lifetime.retire);
    const expiry =
      expiresAt === undefined
        ? undefined
        : setTimeout(lifetime.retire, Math.max(0, expiresAt - Date.now()));
    return {
      assertCurrent,
      signal: lifetime.signal,
      dispose: () => {
        clearTimeout(expiry);
        unsubscribe();
        invalidators.delete(lifetime.retire);
        lifetime.dispose();
      },
    };
  }

  /** Recovery digests have no EIP-712 preimage in this slice and are software-only. */
  private async signSmartAccountRecoveryOwnerInternal(
    executionContextId: string,
    targetAccount: { id: number; type: KeyringAccountType },
    assertApprovalCurrent: () => void,
    parentSignal: AbortSignal | null
  ): Promise<string> {
    this.assertWalletReadyForSigning();
    assertSynchronousEvmFeeGuard(assertApprovalCurrent);
    targetAccount = Object.freeze({ ...targetAccount });
    const captured =
      this.smartAccount.captureOwnerSigningIntent(executionContextId);
    if (
      captured.intent.purpose !== 'recovery' ||
      captured.intent.representation !== 'raw-only' ||
      ![KeyringAccountType.HDAccount, KeyringAccountType.Imported].includes(
        targetAccount.type
      )
    )
      throw new Error('Recovery requires a software owner');
    const generation = this.walletSessionGeneration,
      keyring = this.getActiveKeyring();
    const { accounts, activeAccount } = store.getState().vault;
    const selected = accounts[activeAccount.type]?.[activeAccount.id],
      owner = accounts[targetAccount.type]?.[targetAccount.id];
    if (!selected || !owner) throw new Error('Recovery owner is unavailable');
    const ownerAddress = owner.address,
      ownerXpub = owner.xpub;
    const check = () => {
      this.assertWalletReadyForSigning();
      this.assertCurrentWalletSession(generation, keyring);
      this.assertSmartAccountExecutionContext(
        executionContextId,
        captured.intent.actionHash
      );
      assertSynchronousEvmFeeGuard(assertApprovalCurrent);
      const current =
        store.getState().vault.accounts[targetAccount.type]?.[targetAccount.id];
      if (current?.address !== ownerAddress || current.xpub !== ownerXpub)
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    };
    check();
    const lifetime = this.captureSmartOwnerLifetime(
      check,
      parentSignal,
      captured.expiresAt
    );
    try {
      const signature = await keyring.ethereumTransaction.ethSign(
        [ownerAddress, captured.intent.actionHash],
        {
          selectedAccount: {
            id: activeAccount.id,
            type: activeAccount.type,
            expectedAddress: selected.address,
          },
          targetAccount: {
            id: targetAccount.id,
            type: targetAccount.type,
            expectedAddress: ownerAddress,
          },
          assertCurrent: lifetime.assertCurrent,
          signal: lifetime.signal,
        }
      );
      lifetime.assertCurrent();
      return signature;
    } finally {
      lifetime.dispose();
    }
  }

  public getWalletSessionGeneration(): number {
    return this.walletSessionGeneration;
  }

  public getWalletStateGeneration(): number {
    return this.walletStateGeneration;
  }

  public assertSmartAccountExecutionContext(
    executionContextId: string,
    actionHash?: string
  ): void {
    this.assertWalletReadyForSigning();
    this.smartAccount.assertSmartAccountExecutionContext(
      executionContextId,
      actionHash
    );
  }

  public reuseSmartAccountExecutions(
    ...args: Parameters<typeof this.smartAccount.reuseSmartAccountExecutions>
  ) {
    this.assertWalletReadyForSigning();
    return this.smartAccount.reuseSmartAccountExecutions(...args);
  }

  public async assertSmartAccountPreparedNonce(
    executionContextId: string,
    actionHash?: string
  ): Promise<void> {
    this.assertWalletReadyForSigning();
    this.smartAccount.assertSmartAccountExecutionContext(
      executionContextId,
      actionHash
    );
    await this.smartAccount.assertSmartAccountPreparedNonce(executionContextId);
    this.smartAccount.assertSmartAccountExecutionContext(
      executionContextId,
      actionHash
    );
  }

  public async getSLHDSASmartAccountSetupStatus(params: {
    accountId: number;
  }): Promise<SLHDSASmartAccountSetupStatus | null> {
    return getSLHDSASmartAccountSetupStatus(params);
  }

  public async getSLHDSAPreparedSmartAccountSigner(params: {
    accountId: number;
  }): Promise<SLHDSAPreparedSmartAccountSigner | null> {
    return getSLHDSAPreparedSmartAccountSigner(params);
  }

  public async clearSLHDSASmartAccountSetupStatus(params: {
    accountId: number;
  }) {
    await clearSLHDSASmartAccountSetupStatus(params);
  }

  public async hasSLHDSALocalSignerState(params: {
    keyId: string;
    pkRoot?: string;
    pkSeed?: string;
  }) {
    this.configureSLHDSASessionStateCrypto();
    const generation = getSLHDSASessionGeneration();
    try {
      const state = await loadEncryptedSLHDSAState({
        crypto: this.getSLHDSASessionStateCrypto(),
        keyId: params.keyId,
        assertOwner: () => assertSLHDSASessionGeneration(generation),
      });
      const hasState =
        Boolean(state?.secretKeyHex) &&
        (!params.pkRoot ||
          state?.pkRoot.toLowerCase() === params.pkRoot.toLowerCase()) &&
        (!params.pkSeed ||
          state?.pkSeed.toLowerCase() === params.pkSeed.toLowerCase());
      return hasState;
    } catch {
      return false;
    }
  }

  private getSLHDSASmartAccountDerivationContext(accountId: number) {
    const smartAccount =
      store.getState().vault.accounts[KeyringAccountType.SmartAccount]?.[
        accountId
      ];
    if (!smartAccount?.isSmartAccount || !smartAccount.smartAccount) {
      throw new Error('Smart account not found');
    }

    const accountIndex =
      smartAccount.smartAccount.descriptor?.accountIndex ?? smartAccount.id;
    return { accountIndex };
  }

  private async deriveSLHDSASetupSecretForAccount(params: {
    accountIndex: number;
  }): Promise<{
    derivationLabel: string;
    setupSecretHex: string;
  }> {
    this.assertWalletReadyForSigning();
    const keyring = this.getActiveKeyring() as any;
    const generation = this.walletSessionGeneration;
    if (typeof keyring.deriveSLHDSASetupSecretForAccount !== 'function') {
      throw new Error(
        'Current sysweb3-keyring build does not support SLH-DSA key derivation'
      );
    }
    const secret = await keyring.deriveSLHDSASetupSecretForAccount(params);
    this.assertWalletReadyForSigning();
    this.assertCurrentWalletSession(generation, keyring);
    return secret;
  }

  private getSLHDSASessionStateCrypto() {
    this.assertWalletReadyForSigning();
    const keyring = this.getActiveKeyring();
    const generation = this.walletSessionGeneration;
    return createSlhDsaProfileStateCrypto(keyring, () => {
      this.assertWalletReadyForSigning();
      this.assertCurrentWalletSession(generation, keyring);
    });
  }

  private configureSLHDSASessionStateCrypto() {
    configureSLHDSASessionStateCrypto(this.getSLHDSASessionStateCrypto());
  }

  public async startSLHDSASmartAccountValidatorSetup(params: {
    accountId: number;
    expectedContext?: IEvmTransactionContext;
    force?: boolean;
  }): Promise<SLHDSASmartAccountSetupStatus> {
    this.assertWalletReadyForSigning();
    const generation = this.walletSessionGeneration;
    const keyring = this.getActiveKeyring();
    const assertCurrent = () => {
      this.assertWalletReadyForSigning();
      if (params.expectedContext) {
        this.smartAccount.assertExpectedExecutionContext(
          params.expectedContext,
          params.accountId
        );
      }
      this.assertCurrentWalletSession(generation, keyring);
    };
    assertCurrent();
    this.configureSLHDSASessionStateCrypto();
    const { accountIndex } = this.getSLHDSASmartAccountDerivationContext(
      params.accountId
    );
    return startSLHDSASmartAccountValidatorSetup({
      accountId: params.accountId,
      accountIndex,
      assertCurrent,
      force: params.force,
      getSetupSecret: async () => {
        assertCurrent();
        const secret = await this.deriveSLHDSASetupSecretForAccount({
          accountIndex,
        });
        assertCurrent();
        return secret;
      },
    });
  }

  public async provisionSLHDSASmartAccountValidator(params: {
    accountId: number;
  }): Promise<SLHDSASmartAccountSetupStatus['config']> {
    this.assertWalletReadyForSigning();
    this.configureSLHDSASessionStateCrypto();
    const { accountIndex } = this.getSLHDSASmartAccountDerivationContext(
      params.accountId
    );
    return provisionSLHDSASmartAccountValidator({
      accountId: params.accountId,
      accountIndex,
      getSetupSecret: () =>
        this.deriveSLHDSASetupSecretForAccount({
          accountIndex,
        }),
    });
  }

  private async hydrateActiveSLHDSAStateForSigning(
    params: SLHDSASignActionHashParams,
    sessionGeneration: number,
    possessionMetadata?: ISmartAccountMetadata
  ): Promise<void> {
    const { activeAccount, accounts } = store.getState().vault;
    const targetAccountId = params.accountId ?? activeAccount.id;
    if (
      typeof params.accountId !== 'number' &&
      activeAccount.type !== KeyringAccountType.SmartAccount
    ) {
      throw new Error('SLH-DSA signing requires the active smart account');
    }

    const smartAccount = accounts[KeyringAccountType.SmartAccount]?.[
      targetAccountId
    ] as any;
    const metadata = possessionMetadata ?? smartAccount?.smartAccount;
    const activeAuth = metadata?.auth;
    const activeValidator = metadata?.installedModules?.find(
      (module: any) =>
        module?.type === 'validator' &&
        module?.address?.toLowerCase() === activeAuth?.validator?.toLowerCase()
    );
    const activeSLHDSAValidator = metadata?.installedModules?.find(
      (module: any) =>
        module?.type === 'validator' &&
        module?.id === 'slh-dsa' &&
        module?.config?.keyId === params.keyId &&
        (module?.address?.toLowerCase() ===
          activeAuth?.validator?.toLowerCase() ||
          ((activeAuth?.module || activeAuth?.scheme) === 'composite' &&
            activeValidator?.id === 'composite' &&
            activeValidator?.config?.childValidators?.some(
              (child: string) =>
                child?.toLowerCase() === module?.address?.toLowerCase()
            )))
    );
    if (
      !smartAccount?.isSmartAccount ||
      !['slh-dsa', 'composite'].includes(
        activeAuth?.module || activeAuth?.scheme
      ) ||
      activeSLHDSAValidator?.config?.keyId !== params.keyId
    ) {
      throw new Error(
        'Active smart account SLH-DSA metadata does not match the signing request'
      );
    }

    const state = await loadEncryptedSLHDSAState({
      crypto: this.getSLHDSASessionStateCrypto(),
      keyId: params.keyId,
      assertOwner: () => assertSLHDSASessionGeneration(sessionGeneration),
    });
    if (!state) {
      const setupStatus = await getSLHDSASmartAccountSetupStatus({
        accountId: targetAccountId,
      });
      if (
        setupStatus?.config?.keyId &&
        setupStatus.config.keyId !== params.keyId
      ) {
        throw new Error(
          `The local post-quantum signer does not match the active validator. Local signer key: ${setupStatus.config.keyId}. Active validator key: ${params.keyId}. Use another approval method to rotate the validator to the local signer key, or restore the original local signer state for the active validator key.`
        );
      }
      throw Object.assign(
        new Error(
          `SLH-DSA encrypted local signer state was not found at ${getSLHDSAStateStorageKey(
            params.keyId
          )}. Regenerate the local signer.`
        ),
        possessionMetadata ||
          ((activeAuth?.module || activeAuth?.scheme) === 'composite' &&
            activeValidator?.id === 'composite')
          ? {
              code: 'COMPOSITE_CHILD_UNAVAILABLE',
              transactionNotBroadcast: true,
            }
          : {}
      );
    }

    putRuntimeSLHDSAState(state, sessionGeneration);
  }

  public async signSLHDSAActionHash(
    params: SLHDSASignActionHashParams & { executionContextId?: string },
    approval?: SLHDSADispatchApproval
  ): Promise<string> {
    const generation = this.walletSessionGeneration;
    const possessionMetadata = params.executionContextId
      ? this.smartAccount.captureCompositeSlhSigningMetadata(
          params.executionContextId,
          params.actionHash,
          params.keyId
        )
      : undefined;
    const assertContext = () => {
      this.assertWalletReadyForSigning();
      this.assertCurrentWalletSession(generation);
      if (params.executionContextId) {
        const currentMetadata =
          this.smartAccount.captureCompositeSlhSigningMetadata(
            params.executionContextId,
            params.actionHash,
            params.keyId
          );
        if (currentMetadata !== possessionMetadata)
          throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
      }
      approval?.assertCurrent();
    };
    assertContext();
    if (params.executionContextId && !possessionMetadata)
      await this.smartAccount.assertSmartAccountPreparedNonce(
        params.executionContextId
      );
    assertContext();
    this.configureSLHDSASessionStateCrypto();
    const sessionGeneration = getSLHDSASessionGeneration();
    try {
      const signature = await signSLHDSAActionHashLocal(
        params,
        sessionGeneration,
        approval
      );
      assertContext();
      return signature;
    } catch (error: any) {
      const message = error?.message || String(error);
      if (!message.includes(SIGNER_SESSION_UNAVAILABLE)) {
        throw error;
      }
      await this.hydrateActiveSLHDSAStateForSigning(
        params,
        sessionGeneration,
        possessionMetadata
      );
      if (params.executionContextId && !possessionMetadata)
        await this.smartAccount.assertSmartAccountPreparedNonce(
          params.executionContextId
        );
      assertContext();
      try {
        const signature = await signSLHDSAActionHashLocal(
          params,
          sessionGeneration,
          approval
        );
        assertContext();
        return signature;
      } catch (retryError: any) {
        if (
          String(retryError?.message || retryError).includes(
            SIGNER_SESSION_UNAVAILABLE
          )
        ) {
          throw new Error(
            'SLH-DSA local signer state could not be hydrated from storage. Regenerate the local signer.'
          );
        }
        throw retryError;
      }
    }
  }

  private async signSLHDSARecoveryTargetActionHash(
    params: SLHDSASignActionHashParams & { executionContextId?: string }
  ): Promise<string> {
    const generation = this.walletSessionGeneration;
    const assertCurrent = () => {
      this.assertWalletReadyForSigning();
      this.assertCurrentWalletSession(generation);
      if (params.executionContextId)
        this.assertSmartAccountExecutionContext(
          params.executionContextId,
          params.actionHash
        );
    };
    assertCurrent();
    this.configureSLHDSASessionStateCrypto();
    const sessionGeneration = getSLHDSASessionGeneration();
    try {
      const signature = await signSLHDSAActionHashLocal(
        params,
        sessionGeneration
      );
      assertCurrent();
      return signature;
    } catch (error: any) {
      const message = error?.message || String(error);
      if (!message.includes(SIGNER_SESSION_UNAVAILABLE)) {
        throw error;
      }
      const state = await loadEncryptedSLHDSAState({
        crypto: this.getSLHDSASessionStateCrypto(),
        keyId: params.keyId,
        assertOwner: assertCurrent,
      });
      assertCurrent();
      if (!state) {
        throw new Error(
          `SLH-DSA encrypted local signer state was not found at ${getSLHDSAStateStorageKey(
            params.keyId
          )}. Regenerate the local signer before using it as a recovery target.`
        );
      }
      putRuntimeSLHDSAState(state, sessionGeneration);
      try {
        const signature = await signSLHDSAActionHashLocal(
          params,
          sessionGeneration
        );
        assertCurrent();
        return signature;
      } catch (retryError: any) {
        if (
          String(retryError?.message || retryError).includes(
            SIGNER_SESSION_UNAVAILABLE
          )
        ) {
          throw new Error(
            'SLH-DSA local signer state could not be hydrated from storage. Regenerate the local signer before using it as a recovery target.'
          );
        }
        throw retryError;
      }
    }
  }

  private async inspectOrdinaryEvmNonce(
    read: ReturnType<MainController['captureFreshEvmRead']>,
    from: string,
    options: Readonly<{
      assertCurrent?: () => void;
      asset?: WorkerAsset;
      currentSignedHash?: string;
      minimumBalance?: bigint;
      quotePhase?: Readonly<{
        block: EvmDappBlock;
        provider: CustomJsonRpcProvider;
      }>;
      reviewed?: ExtensionReviewedNonce;
      signal?: AbortSignal;
      snapshot?: EvmAutoNonceSnapshot;
    }> = {}
  ) {
    const assertCurrent = () => {
      read.assertCurrent();
      options.assertCurrent?.();
    };
    const chainId = String(read.network.chainId);
    const records = this.getRetainedEvmRecords();
    assertCurrent();
    const snapshot =
      options.snapshot ??
      (await records.captureAutoNonceSnapshot(
        { keyring: read.keyring, assertCurrent },
        chainId,
        from
      ));
    assertCurrent();
    const inspect = async (provider: CustomJsonRpcProvider) => {
      const scope = { chainId, endpoint: read.network.url, from };
      if (
        options.asset &&
        options.asset.transaction.networkUrl !== read.network.url
      )
        throw walletTokenReviewError();
      const basis = options.asset
        ? await inspectWorkerAssetState(
            provider,
            options.asset,
            Number(chainId),
            from,
            assertCurrent
          )
        : undefined;
      const verifyLegacy = async (nonce: number) => {
        if (options.reviewed?.source === 'manual') return;
        assertCurrent();
        const { accounts, accountTransactions } = store.getState().vault;
        const hashes = Object.entries(accounts).flatMap(([type, members]) =>
          Object.entries(members).flatMap(([id, account]) =>
            account?.address?.toLowerCase() === from.toLowerCase()
              ? (
                  accountTransactions?.[type as keyof typeof accounts]?.[
                    Number(id)
                  ]?.ethereum?.[read.network.chainId] || []
                )
                  .filter(
                    (tx: any) =>
                      getEoaNonceFromHistoryTransaction(tx, from) === nonce &&
                      typeof tx.hash === 'string' &&
                      /^0x[0-9a-fA-F]{64}$/.test(tx.hash) &&
                      tx.hash.toLowerCase() !==
                        options.currentSignedHash?.toLowerCase()
                  )
                  .map((tx: any) => tx.hash as string)
              : []
          )
        );
        await assertNoObservedLegacyPending({
          provider,
          scope,
          nonce: nonce,
          hashes,
          assertCurrent,
        });
      };
      const input = {
        ...options,
        ...(basis
          ? {
              assetBasis: basis,
              // The planner performs the final basis and fresh-chain check
              // after this legacy observation, before returning.
              beforeAssetFinal: verifyLegacy,
            }
          : {}),
        provider,
        scope,
        snapshot,
        acceptance: records.autoNonceAcceptance,
        assertCurrent,
      };
      if (options.quotePhase && (basis || options.minimumBalance !== undefined))
        throw new Error('Invalid quote nonce phase');
      const plan = options.quotePhase
        ? await planExtensionEvmNonceForQuote(input, options.quotePhase.block)
        : await planExtensionEvmNonce(input);
      if (!basis) await verifyLegacy(plan.nonce);
      return plan;
    };
    return options.quotePhase
      ? inspect(options.quotePhase.provider)
      : read.run(
          (provider) => withEvmReadPhase(provider, assertCurrent, inspect),
          options.signal
        );
  }

  public async getRecommendedEvmNonce(address: string): Promise<number> {
    const read = this.captureFreshEvmRead(getWalletNavigationScope());
    const { nonce } = await this.inspectOrdinaryEvmNonce(read, address);
    read.assertCurrent();
    return nonce;
  }

  /**
   * Get recommended nonce for batch transactions
   * Safely calls the ethereum transaction method to get the next nonce
   */
  public async getRecommendedNonceForBatch(address: string): Promise<number> {
    return this.getRecommendedEvmNonce(address);
  }

  public async reviewDappEvmFee(
    params: unknown,
    context: IEvmTransactionContext,
    walletNonce: ExtensionReviewedNonce | undefined,
    authorizeDapp: () => void,
    requestOwner: object
  ) {
    if (
      typeof authorizeDapp !== 'function' ||
      !Number.isSafeInteger(context?.sessionGeneration)
    )
      throw new Error('Dapp transaction approval is required');
    const check = () => {
      assertSynchronousEvmFeeGuard(authorizeDapp);
      this.smartAccount.assertExpectedExecutionContext(
        context,
        undefined,
        false
      );
    };
    check();
    try {
      return (
        await this.prepareGenericEvmFeeReview(
          params,
          context,
          walletNonce,
          check,
          { authorizeDapp, dappApprovalOwner: requestOwner },
          { kind: 'dapp', request: requestOwner }
        )
      ).token;
    } catch (error) {
      check();
      if (
        !(error instanceof DappFeeReviewError) &&
        !(error instanceof EvmFeeBalanceError) &&
        (error?.transactionNotBroadcast === true ||
          error?.message === EVM_TRANSACTION_CONTEXT_CHANGED)
      )
        throw error;
      // This display-only summary carries no gas or signing authority.
      const request = normalizeDappTransaction(params);
      if (
        request.from?.toLowerCase() !== context.account.address.toLowerCase() ||
        (request.chainId !== undefined &&
          Number(request.chainId) !== context.chainId)
      )
        throw error;
      throw new DappFeeReviewError(
        error instanceof DappFeeReviewError
          ? error.code
          : error instanceof EvmFeeBalanceError
          ? 'DAPP_FEE_INSUFFICIENT_FUNDS'
          : 'DAPP_FEE_FAILED',
        {
          from: request.from,
          to:
            request.to === undefined || request.to === null
              ? null
              : getAddress(request.to),
          value: BigInt(request.value ?? 0).toString(),
        }
      );
    }
  }

  public async reviewWalletEvmFee(
    input: unknown,
    scope: IWalletNavigationScope
  ) {
    const read = this.captureFreshEvmRead(scope);
    const { activeAccount, accounts } = store.getState().vault;
    const account = accounts[activeAccount.type]?.[activeAccount.id];
    if (
      !account?.address ||
      ![KeyringAccountType.Ledger, KeyringAccountType.Trezor].includes(
        activeAccount.type
      ) ||
      read.network.kind !== INetworkType.Ethereum
    )
      throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    const request = normalizeDappTransaction(input);
    if (request.from.toLowerCase() !== account.address.toLowerCase())
      throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    const explicit =
      request.nonce === undefined
        ? undefined
        : reviewedExtensionNonce(request.nonce, 'manual');
    const context: IEvmTransactionContext = {
      account: {
        id: activeAccount.id,
        type: activeAccount.type,
        address: account.address,
      },
      chainId: read.network.chainId,
      rpcUrl: read.network.url,
      slip44: read.network.slip44,
      sessionGeneration: this.walletSessionGeneration,
    };
    return (
      await this.prepareGenericEvmFeeReview(
        request,
        context,
        explicit,
        read.assertCurrent,
        { hardwareScope: { ...scope } },
        { kind: 'wallet' }
      )
    ).token;
  }

  private captureSettingsEvmFeeContext(
    params: unknown,
    targetAccount: { id: number; type: KeyringAccountType },
    metadata: Record<string, unknown>,
    options: NonNullable<
      Parameters<MainController['sendAndSaveEthTransaction']>[4]
    >
  ) {
    if (
      !targetAccount ||
      targetAccount.type === KeyringAccountType.SmartAccount ||
      typeof options.assertCurrentContext !== 'function' ||
      typeof options.assertBeforeSign !== 'function'
    )
      throw new Error('Settings transaction approval is required');
    const read = this.captureFreshEvmRead(getWalletNavigationScope());
    const { vault, vaultGlobal } = store.getState();
    const selected =
      vault.accounts[vault.activeAccount.type]?.[vault.activeAccount.id];
    const payer = vault.accounts[targetAccount.type]?.[targetAccount.id];
    if (
      !selected?.address ||
      !payer?.address ||
      payer.isSmartAccount ||
      vault.isBitcoinBased
    )
      throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    const generation = this.walletSessionGeneration;
    const selectedContext: IEvmTransactionContext = Object.freeze({
      account: Object.freeze({
        ...vault.activeAccount,
        address: selected.address,
      }),
      chainId: read.network.chainId,
      rpcUrl: read.network.url,
      slip44: vaultGlobal.activeSlip44,
      sessionGeneration: generation,
    });
    const payerContext: IEvmTransactionContext = Object.freeze({
      ...selectedContext,
      account: Object.freeze({ ...targetAccount, address: payer.address }),
    });
    const assertCurrent = () => {
      this.assertWalletReadyForSigning();
      this.assertCurrentWalletSession(generation);
      read.assertCurrent();
      assertSynchronousEvmFeeGuard(options.assertCurrentContext!);
      assertSynchronousEvmFeeGuard(options.assertBeforeSign!);
      const live = store.getState().vault;
      if (
        live.activeAccount.id !== selectedContext.account.id ||
        live.activeAccount.type !== selectedContext.account.type ||
        live.accounts[selectedContext.account.type]?.[
          selectedContext.account.id
        ]?.address?.toLowerCase() !==
          selectedContext.account.address.toLowerCase() ||
        live.accounts[payerContext.account.type]?.[
          payerContext.account.id
        ]?.address?.toLowerCase() !== payerContext.account.address.toLowerCase()
      )
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    };
    assertCurrent();
    const request = normalizeDappTransaction({
      ...(params as any),
      from: payer.address,
    });
    if (
      ((params as any)?.from !== undefined &&
        getAddress((params as any).from) !== getAddress(payer.address)) ||
      (request.chainId !== undefined &&
        BigInt(request.chainId) !== BigInt(read.network.chainId))
    )
      throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    const authority = Object.freeze({
      kind: 'settings' as const,
      intent: settingsEvmFeeIntent(request, metadata),
      metadata: Object.freeze({ ...metadata }),
    });
    return { request, payerContext, selectedContext, assertCurrent, authority };
  }

  private async reviewSettingsEvmFee(
    params: unknown,
    targetAccount: { id: number; type: KeyringAccountType },
    metadata: Record<string, unknown>,
    options: NonNullable<
      Parameters<MainController['sendAndSaveEthTransaction']>[4]
    >
  ) {
    const captured = this.captureSettingsEvmFeeContext(
      params,
      targetAccount,
      metadata,
      options
    );
    const explicit =
      captured.request.nonce === undefined
        ? undefined
        : reviewedExtensionNonce(captured.request.nonce, 'manual');
    return (
      await this.prepareGenericEvmFeeReview(
        captured.request,
        captured.payerContext,
        explicit,
        captured.assertCurrent,
        { assertCurrentContext: captured.assertCurrent },
        captured.authority,
        {
          reviewOnly: true,
          funding: NATIVE_EVM_FEE_FUNDING,
          selectedContext: captured.selectedContext,
          targetAccount: Object.freeze({ ...targetAccount }),
          transactionMetadata: captured.authority.metadata,
          saveOptions: options,
        }
      )
    ).token;
  }

  private prepareGenericEvmFeeReview(
    params: unknown,
    context: IEvmTransactionContext,
    walletNonce: ExtensionReviewedNonce | undefined,
    assertAuthority: () => void,
    authority:
      | { authorizeDapp: () => void; dappApprovalOwner: object }
      | { hardwareScope: IWalletNavigationScope }
      | { assertCurrentContext: () => void },
    feeAuthority: import('./nativeEvmFeeReviews').GenericEvmFeeAuthority
  ): Promise<
    Readonly<{
      submit(
        assertBeforeSign: () => void,
        onBroadcast: (response: IEvmTransactionResponse) => Promise<void>,
        dispatch?: () => Promise<void>
      ): Promise<IEvmTransactionResponse>;
      token: ReturnType<typeof issueGenericEvmFeeReview>;
    }>
  >;
  private prepareGenericEvmFeeReview(
    params: unknown,
    context: IEvmTransactionContext,
    walletNonce: ExtensionReviewedNonce | undefined,
    assertAuthority: () => void,
    authority:
      | { authorizeDapp: () => void; dappApprovalOwner: object }
      | { hardwareScope: IWalletNavigationScope }
      | { assertCurrentContext: () => void },
    feeAuthority: import('./nativeEvmFeeReviews').GenericEvmFeeAuthority,
    payerDispatch: Readonly<{
      funding: EvmFeeFunding;
      reviewOnly: true;
      saveOptions: NonNullable<
        Parameters<MainController['sendAndSaveEthTransaction']>[4]
      >;
      selectedContext: IEvmTransactionContext;
      targetAccount: { id: number; type: KeyringAccountType };
      transactionMetadata: Record<string, unknown>;
    }>
  ): Promise<
    Readonly<{
      submit(
        assertBeforeSign: () => void,
        onBroadcast: (response: IEvmTransactionResponse) => Promise<void>,
        dispatch?: () => Promise<void>
      ): Promise<IEvmTransactionResponse>;
      token: ReturnType<typeof issueGenericEvmFeeReview>;
    }>
  >;
  private prepareGenericEvmFeeReview(
    params: unknown,
    context: IEvmTransactionContext,
    walletNonce: ExtensionReviewedNonce | undefined,
    assertAuthority: () => void,
    authority:
      | { authorizeDapp: () => void; dappApprovalOwner: object }
      | { hardwareScope: IWalletNavigationScope }
      | { assertCurrentContext: () => void },
    feeAuthority: import('./nativeEvmFeeReviews').GenericEvmFeeAuthority,
    payerDispatch: Readonly<{
      funding: EvmFeeFunding;
      reviewOnly?: false;
      saveOptions: NonNullable<
        Parameters<MainController['sendAndSaveEthTransaction']>[4]
      >;
      selectedContext: IEvmTransactionContext;
      targetAccount: { id: number; type: KeyringAccountType };
      transactionMetadata: Record<string, unknown>;
    }>
  ): Promise<IEvmTransactionResponse>;
  private async prepareGenericEvmFeeReview(
    params: unknown,
    context: IEvmTransactionContext,
    walletNonce: ExtensionReviewedNonce | undefined,
    assertAuthority: () => void,
    authority:
      | { authorizeDapp: () => void; dappApprovalOwner: object }
      | { hardwareScope: IWalletNavigationScope }
      | { assertCurrentContext: () => void },
    feeAuthority: import('./nativeEvmFeeReviews').GenericEvmFeeAuthority,
    payerDispatch?: Readonly<{
      funding: EvmFeeFunding;
      reviewOnly?: boolean;
      saveOptions: NonNullable<
        Parameters<MainController['sendAndSaveEthTransaction']>[4]
      >;
      selectedContext: IEvmTransactionContext;
      targetAccount: { id: number; type: KeyringAccountType };
      transactionMetadata: Record<string, unknown>;
    }>
  ) {
    if (
      (feeAuthority.kind === 'smart-payer' &&
        (!payerDispatch || payerDispatch.reviewOnly)) ||
      (feeAuthority.kind === 'settings' && !payerDispatch?.reviewOnly) ||
      (payerDispatch &&
        feeAuthority.kind !== 'smart-payer' &&
        feeAuthority.kind !== 'settings')
    )
      throw new Error('Invalid internal payer fee review');
    const cancellation =
      feeAuthority.kind === 'smart-payer'
        ? feeAuthority.cancellation
        : undefined;
    if (cancellation !== payerDispatch?.saveOptions.smartAccountCancellation)
      throw new Error('Invalid Smart account cancellation fee authority');
    const cancellationOuter = cancellation?.cancellation.outer;
    const replacementOuter = cancellation?.replaceOuter
      ? cancellationOuter
      : undefined;
    if (cancellation?.replaceOuter && !replacementOuter)
      throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    const read = this.captureFreshEvmRead(getWalletNavigationScope());
    const expected = Object.freeze({
      ...context,
      account: Object.freeze({ ...context.account }),
    });
    const check = () => {
      assertSynchronousEvmFeeGuard(assertAuthority);
      read.assertCurrent();
    };
    type Admission =
      | { kind: 'review' }
      | {
          hash: string;
          kind: 'dispatch';
          signedRaw: string;
          snapshot: EvmAutoNonceSnapshot;
        };
    const initial: Admission = { kind: 'review' };
    let reviewId = '';
    let beforeDispatch: (() => Promise<void>) | undefined;
    type Prepare = EvmDappReviewPorts<
      Admission,
      IEvmTransactionResponse
    >['prepare'];
    const prepare = (
      request: Parameters<Prepare>[0],
      assertCurrent: Parameters<Prepare>[1],
      admission: Parameters<Prepare>[2],
      approved: Parameters<Prepare>[3],
      displayOnly = false
    ) =>
      read.run((rawProvider) => {
        const work = async (provider: any) => {
          if (!displayOnly && payerDispatch?.saveOptions.prepareReadPhase) {
            await payerDispatch.saveOptions.prepareReadPhase(
              provider,
              admission.kind === 'dispatch' ? admission.hash : undefined,
              admission.kind === 'dispatch' ? admission.snapshot : undefined
            );
            assertCurrent();
          }
          let replacementSnapshot: EvmAutoNonceSnapshot | undefined;
          const captureReplacementSnapshot = async () => {
            replacementSnapshot ??=
              admission.kind === 'dispatch'
                ? admission.snapshot
                : await this.getRetainedEvmRecords().captureAutoNonceSnapshot(
                    { keyring: read.keyring, assertCurrent },
                    String(context.chainId),
                    request.from
                  );
            assertCurrent();
            return replacementSnapshot;
          };
          // Independent reads share this bounded phase. Both must finish before
          // the quote can authorize signing or release the retained broadcast.
          const pendingState = (async () => {
            // Once our exact signed row is persisted, the broad Smart-account
            // pending gate includes it. Dispatch checks its envelope and payer
            // nonce below; only pre-sign reviews use the no-predecessor gate.
            if (!displayOnly && payerDispatch?.saveOptions.assertPendingState) {
              await payerDispatch.saveOptions.assertPendingState(
                provider,
                admission.kind === 'dispatch' ? admission.hash : undefined,
                admission.kind === 'dispatch' ? admission.snapshot : undefined,
                admission.kind === 'dispatch' ? admission.signedRaw : undefined
              );
              assertCurrent();
            }
            // Full Smart admission already checks assets in this same phase.
            if (
              !displayOnly &&
              !(
                payerDispatch?.saveOptions.assertPendingState &&
                payerDispatch.saveOptions.assertPendingStateIncludesAssets
              ) &&
              payerDispatch?.saveOptions.assertAssetState
            ) {
              await payerDispatch.saveOptions.assertAssetState(provider);
              assertCurrent();
            }
          })();
          // The displayed exact gas cap remains fixed before payer signing.
          // Final signed dispatch still estimates it after durable storage.
          const approvedGasBound =
            feeAuthority.kind === 'smart-payer' &&
            payerDispatch?.funding === NATIVE_EVM_FEE_FUNDING &&
            approved &&
            admission.kind === 'review'
              ? approved.transaction.gasLimit
              : undefined;
          const preparation: EvmDappPreparationPorts<{
            nonce: bigint;
            state: 'latest' | 'pending';
          }> = {
            chainId: String(context.chainId),
            scope: JSON.stringify(expected),
            funding: payerDispatch?.funding ?? NATIVE_EVM_FEE_FUNDING,
            fundingProvider: provider,
            ...(payerDispatch &&
            (request.gasPrice !== undefined ||
              (request.maxFeePerGas !== undefined &&
                request.maxPriorityFeePerGas !== undefined))
              ? { feePolicy: 'fixed' as const }
              : {}),
            gasPolicy:
              feeAuthority.kind === 'private-withdrawal'
                ? { kind: 'fixed', gasLimit: '650000' }
                : feeAuthority.kind === 'private-deposit' && !approved
                ? { kind: 'fixed', gasLimit: PRIVACY_DEPOSIT_GAS_LIMIT }
                : approvedGasBound !== undefined
                ? { kind: 'fixed', gasLimit: approvedGasBound }
                : { kind: 'estimate' },
            assertCurrent,
            now: () => Math.floor(performance.now()),
            read: (method: string, values: readonly unknown[]) => {
              const response = provider.send(method, [...values]);
              if (
                feeAuthority.kind !== 'dapp' ||
                admission.kind !== 'review' ||
                method !== 'eth_estimateGas'
              )
                return response;
              return response.catch((error: unknown) => {
                assertCurrent();
                throw classifyDappGasEstimateError(error) ?? error;
              });
            },
            verifyChain: async () => {
              await provider.verifyConfiguredChainId(true);
              assertCurrent();
            },
            verifyBlock: (block: EvmDappBlock) =>
              verifyEvmCanonicalBlock(
                provider,
                block,
                assertCurrent,
                () => new Error(EVM_TRANSACTION_CONTEXT_CHANGED)
              ),
            nonce: async (sampled: EvmDappBlock) => {
              if (replacementOuter) {
                const receipt = await readFreshEvmState(
                  provider,
                  'eth_getTransactionReceipt',
                  [replacementOuter.hash]
                );
                assertCurrent();
                if (receipt !== null)
                  throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
              } else if (cancellationOuter) {
                const latest = readEvmRpcQuantity(
                  await provider.send('eth_getTransactionCount', [
                    getAddress(cancellationOuter.from),
                    `0x${BigInt(sampled.number).toString(16)}`,
                  ])
                );
                assertCurrent();
                if (latest <= BigInt(cancellationOuter.nonce))
                  throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
              }
              if (displayOnly) {
                const observed = readEvmRpcQuantity(
                  await provider.send('eth_getTransactionCount', [
                    request.from,
                    replacementOuter
                      ? `0x${BigInt(sampled.number).toString(16)}`
                      : 'pending',
                  ])
                );
                assertCurrent();
                if (
                  replacementOuter &&
                  observed !== BigInt(replacementOuter.nonce)
                )
                  throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
                const selected = reviewedExtensionNonce(
                  replacementOuter?.nonce ??
                    request.nonce ??
                    observed.toString(),
                  replacementOuter || request.nonce !== undefined
                    ? 'manual'
                    : 'automatic'
                );
                walletNonce = selected;
                return {
                  nonce: BigInt(selected.nonce),
                  state: replacementOuter
                    ? ('latest' as const)
                    : ('pending' as const),
                };
              }
              const snapshot = replacementOuter
                ? await captureReplacementSnapshot()
                : undefined;
              const plannerSnapshot =
                snapshot &&
                Object.freeze({
                  ...snapshot,
                  retained: Object.freeze(
                    snapshot.retained.filter(
                      (entry) =>
                        !(
                          entry.chainId === String(context.chainId) &&
                          entry.from.toLowerCase() ===
                            request.from.toLowerCase() &&
                          entry.nonce === replacementOuter!.nonce
                        )
                    )
                  ),
                });
              const plan = await this.inspectOrdinaryEvmNonce(
                read,
                request.from,
                {
                  reviewed: walletNonce,
                  assertCurrent,
                  quotePhase: { provider, block: sampled },
                  ...(admission.kind === 'dispatch'
                    ? {
                        snapshot: admission.snapshot,
                        currentSignedHash: admission.hash,
                      }
                    : {}),
                  ...(plannerSnapshot ? { snapshot: plannerSnapshot } : {}),
                }
              );
              if (
                (walletNonce && plan.nonce !== walletNonce.nonce) ||
                plan.canonicalBlock.hash !== sampled.hash ||
                BigInt(plan.canonicalBlock.number).toString() !== sampled.number
              )
                throw new Error(
                  'EVM nonce changed. Review this transaction again.'
                );
              walletNonce ??= reviewedExtensionNonce(plan.nonce, 'automatic');
              if (replacementOuter) {
                const latest = readEvmRpcQuantity(
                  await provider.send('eth_getTransactionCount', [
                    request.from,
                    `0x${BigInt(sampled.number).toString(16)}`,
                  ])
                );
                assertCurrent();
                if (latest !== BigInt(replacementOuter.nonce))
                  throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
                return {
                  ...plan,
                  nonce: BigInt(plan.nonce),
                  state: 'latest' as const,
                  balanceState: 'latest' as const,
                };
              }
              return { ...plan, nonce: BigInt(plan.nonce) };
            },
            balance: async (
              sampled: EvmDappBlock,
              nonceState: Promise<any>
            ) => {
              const [plan, canonical, pending] = await Promise.all([
                nonceState,
                provider.send('eth_getBalance', [
                  request.from,
                  `0x${BigInt(sampled.number).toString(16)}`,
                ]),
                provider.send('eth_getBalance', [request.from, 'pending']),
              ]);
              assertCurrent();
              if (replacementOuter) {
                const pendingNonce = readEvmRpcQuantity(
                  await provider.send('eth_getTransactionCount', [
                    request.from,
                    'pending',
                  ])
                );
                assertCurrent();
                return availableEvmReplacementBalance(
                  await captureReplacementSnapshot(),
                  String(context.chainId),
                  request.from,
                  replacementOuter.nonce,
                  Number(pendingNonce),
                  replacementOuter.nonce,
                  BigInt(0),
                  {
                    canonical: parseEvmFeeQuantity(canonical),
                    pending: parseEvmFeeQuantity(pending),
                  },
                  assertCurrent,
                  'cancellation'
                );
              }
              return availableEvmNativeBalance(
                {
                  canonical: parseEvmFeeQuantity(canonical),
                  pending: parseEvmFeeQuantity(pending),
                },
                plan.nativeReservations,
                plan.balanceState
              );
            },
            fees: (sampled: EvmDappBlock) =>
              getEvmFeeData(
                {
                  getGasPrice: () => provider.getGasPrice(),
                  getBlock: async () => ({
                    baseFeePerGas: sampled.baseFee,
                  }),
                  send: (method, values) => provider.send(method, values),
                },
                {
                  ...read.overrides,
                  signal: provider.signal,
                  assertCurrent,
                }
              ),
          };
          const quote = displayOnly
            ? prepareEvmDappDisplayQuote(
                request,
                preparation,
                payerDispatch?.saveOptions.feeDisplayBlock
              )
            : prepareEvmDappQuote(
                approvedGasBound === undefined
                  ? request
                  : {
                      ...request,
                      gasLimit: approvedGasBound,
                    },
                preparation,
                approved
              );
          const [prepared] = await Promise.all([quote, pendingState]);
          assertCurrent();
          return prepared;
        };
        return displayOnly
          ? work(rawProvider)
          : withEvmReadPhase(rawProvider, assertCurrent, work);
      });
    const ports: EvmDappReviewPorts<Admission, IEvmTransactionResponse> = {
      chainId: String(context.chainId),
      scope: JSON.stringify(expected),
      signal: this.ethereumTransaction.web3Provider.signal,
      nonceContext: initial,
      assertCurrent: check,
      now: () => Math.floor(performance.now()),
      prepare,
      ...(payerDispatch && !payerDispatch.reviewOnly
        ? {
            prepareDisplay: (request, assertCurrent, admission) =>
              prepare(request, assertCurrent, admission, undefined, true),
          }
        : {}),
      send: async (
        transaction,
        assertCurrent,
        refresh,
        onBroadcast,
        submission
      ) => {
        assertCurrent();
        const callsMetadata =
          submission.kind === 'eoa-calls'
            ? await captureEoaCallsSignedMetadata(
                submission.attempt,
                transaction
              )
            : null;
        assertCurrent();
        bindGenericEvmFeeDispatch(
          this,
          reviewId,
          expected,
          (record, guard, snapshot) =>
            refresh(
              {
                kind: 'dispatch',
                snapshot,
                hash: record.hash,
                signedRaw: record.rawTransaction,
              },
              guard
            ),
          callsMetadata
        );
        const work = this.sendAndSaveEthTransaction(
          transaction,
          transaction.type === 0,
          payerDispatch?.targetAccount,
          payerDispatch?.transactionMetadata,
          {
            ...payerDispatch?.saveOptions,
            ...authority,
            ...(beforeDispatch ? { beforeDispatch } : {}),
            assertBeforeSign: payerDispatch
              ? () => {
                  assertCurrent();
                  assertSynchronousEvmFeeGuard(
                    payerDispatch.saveOptions.assertBeforeSign!
                  );
                }
              : assertCurrent,
            expectedContext: expected,
            ...(payerDispatch
              ? { selectedContext: payerDispatch.selectedContext }
              : {}),
            genericDispatchId: reviewId,
            clearNavigation:
              payerDispatch?.saveOptions.clearNavigation ?? false,
            dappNonceApproval: walletNonce,
            onBroadcast: async (response) => {
              await onBroadcast(response.hash);
            },
          }
        );
        return submission.kind === 'eoa-calls'
          ? settleEoaCallsSignedSubmission(work, submission.attempt)
          : work;
      },
    };
    const admit = (
      review: import('../../../shared/evmDappReview').EvmDappReview<IEvmTransactionResponse>
    ) => {
      check();
      if (payerDispatch) {
        // Preserve the operation's reviewed rates while preparing its separate
        // payer envelope. Fee increases require a fresh operation review.
        const request = normalizeDappTransaction(params);
        for (const key of [
          'gasLimit',
          'gasPrice',
          'maxFeePerGas',
          'maxPriorityFeePerGas',
        ] as const) {
          const supplied =
            request[key] ?? (key === 'gasLimit' ? request.gas : undefined);
          const quoted = review.transaction[key];
          if (
            supplied !== undefined &&
            quoted !== undefined &&
            BigInt(quoted) > BigInt(supplied)
          )
            throw new Error('REVIEW_REQUIRED');
        }
      }
      const token = issueGenericEvmFeeReview(
        this,
        review,
        expected,
        walletNonce,
        check,
        Math.floor(performance.now()),
        feeAuthority
      );
      reviewId = token.id;
      return token;
    };
    const confirmPayerFee =
      payerDispatch && !payerDispatch.reviewOnly
        ? payerDispatch.saveOptions.confirmFee
        : undefined;
    if (
      payerDispatch &&
      !payerDispatch.reviewOnly &&
      typeof confirmPayerFee !== 'function'
    )
      throw new PrivateSubmissionError(
        { transactionNotBroadcast: true },
        new Error('Explicit payer fee approval is required')
      );
    const review = await prepareEvmDappReview(params, ports);
    const token = admit(review);
    const sdkEntered = captureGenericEvmFeeSdkEntryState(this, token.id);
    const preparedReview = Object.freeze({
      token,
      submit: async (
        assertBeforeSign: () => void,
        onBroadcast: (response: IEvmTransactionResponse) => Promise<void>,
        dispatch?: () => Promise<void>
      ) => {
        if (feeAuthority.kind === 'private-withdrawal' && !dispatch)
          throw new PrivateSubmissionError({ transactionNotBroadcast: true });
        const assertCurrent = () => {
          check();
          assertSynchronousEvmFeeGuard(assertBeforeSign);
        };
        let consumed: ReturnType<typeof consumeGenericEvmFeeReview> | undefined;
        try {
          consumed = consumeGenericEvmFeeReview(
            this,
            token.id,
            expected,
            assertCurrent,
            Math.floor(performance.now()),
            feeAuthority
          );
          beforeDispatch = dispatch;
          return await consumed.review.submit(
            assertCurrent,
            (hash) =>
              onBroadcast({
                hash,
                nonce: walletNonce.nonce,
              } as IEvmTransactionResponse),
            { kind: 'transaction' }
          );
        } catch (error) {
          const failure = evmSubmissionFailure(error);
          const signedTransactionHash = failure?.signedTransactionHash;
          throw new PrivateSubmissionError(
            {
              transactionNotBroadcast:
                !sdkEntered() || failure?.transactionNotBroadcast === true,
              ...(signedTransactionHash ? { signedTransactionHash } : {}),
            },
            error
          );
        } finally {
          consumed?.close();
        }
      },
    });
    if (!payerDispatch || payerDispatch.reviewOnly) return preparedReview;
    try {
      check();
      const id = await confirmPayerFee!({
        ...token,
        coveredFeeUnits: review.coveredFeeUnits,
        validForMs: Math.floor(token.validForMs),
      });
      check();
      if (id !== token.id)
        throw Object.assign(
          new Error('Transaction fee approval was cancelled'),
          {
            code: 4001,
            transactionNotBroadcast: true,
          }
        );
      return await preparedReview.submit(check, async (response) => {
        await payerDispatch.saveOptions.onBroadcast?.(response);
      });
    } finally {
      discardNativeEvmFeeReview(this, token.id);
    }
  }

  /**
   * Persist an EIP-5792 bundle record for a dapp-provided wallet_sendCalls id
   * so wallet_getCallsStatus / wallet_showCallsStatus can resolve it later.
   * Called by the SendCalls popup before submission and as hashes arrive.
   */
  public async recordSendCallsBundle(
    host: string,
    id: string,
    bundle: {
      atomic: boolean;
      chainId: number;
      previousSubmissionId?: string;
      reservationId: string;
      smartAccount: boolean;
      smartAccountExecutionContextId?: string;
      submissionCompleted?: boolean;
      submissionId?: string;
      submissionNotBroadcast?: boolean;
      submissionStarted?: boolean;
      txHashes: string[];
    }
  ): Promise<void> {
    const { smartAccountExecutionContextId, ...record } = bundle;
    const smartAccountIdentity =
      record.submissionStarted && record.smartAccount
        ? this.smartAccount.getPreparedCallsIdentity(
            smartAccountExecutionContextId!
          )
        : undefined;
    return recordSendCallsBundle(host, id, {
      ...record,
      smartAccountIdentity,
    });
  }

  public async recordStoppedEoaCalls(
    host: string,
    id: string,
    reservationId: string,
    submissionId: string,
    input: EoaCallsStopped,
    assertCurrent: () => void
  ): Promise<void> {
    const transaction = snapshotPreparedEvmTransaction(input.transaction);
    const attempt = Object.freeze({ ...input, transaction });
    const keyring = this.getActiveKeyring();
    const assertUnlocked = keyring.captureUnlockedSessionGuard();
    const check = () => {
      assertSynchronousEvmFeeGuard(assertCurrent);
      assertUnlocked();
      if (this.getActiveKeyring() !== keyring)
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    };
    check();
    const records = this.getRetainedEvmRecords();
    const session = records.captureSession({ keyring, assertCurrent: check });
    await recordStoppedEoaAttempt(
      host,
      id,
      reservationId,
      submissionId,
      attempt,
      () => readRetainedEoaCall(records, session, attempt)
    );
  }

  /** Restore only a consent sequence which the background no longer owns. */
  public async recoverStoppedEoaCalls(
    host: string,
    id: string,
    assertStopped: () => void
  ): Promise<void> {
    const keyring = this.getActiveKeyring();
    // Public status remains readable while locked; encrypted recovery waits for unlock.
    if (!keyring.isUnlocked()) return;
    const assertUnlocked = keyring.captureUnlockedSessionGuard();
    const check = () => {
      assertSynchronousEvmFeeGuard(assertStopped);
      assertUnlocked();
      if (this.getActiveKeyring() !== keyring)
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    };
    check();
    const records = this.getRetainedEvmRecords();
    await recoverStoppedEoaCalls(
      records,
      records.captureSession({ keyring, assertCurrent: check }),
      host,
      id,
      check
    );
  }

  /** Capture token and collectible intent and the host-owned nonce before submission. */
  public async captureWalletTokenReview(
    request: unknown,
    persistentTab: boolean,
    signal: AbortSignal
  ) {
    const input = request as Partial<WalletTokenReviewRequest> | null;
    const reviewed = input?.transaction;
    if (
      !input ||
      !reviewed ||
      !input.walletScope ||
      !Number.isSafeInteger(input.chainId) ||
      input.chainId! <= 0 ||
      typeof reviewed.networkUrl !== 'string' ||
      typeof reviewed.isLegacy !== 'boolean' ||
      (reviewed.isLegacy
        ? reviewed.maxFeePerGas !== undefined ||
          reviewed.maxPriorityFeePerGas !== undefined
        : reviewed.gasPrice !== undefined)
    )
      throw walletTokenReviewError();
    const scope = { ...input.walletScope };
    const chainId = input.chainId!;
    const { networkUrl } = reviewed;
    this.assertWalletReadyForSigning();
    const session = this.walletSessionGeneration;
    const networkRequest = this.networkRequestGeneration;
    const keyring = this.getActiveKeyring();
    const { activeAccount, accounts } = store.getState().vault;
    if (
      !persistentTab &&
      [KeyringAccountType.Ledger, KeyringAccountType.Trezor].includes(
        activeAccount.type
      )
    )
      throw walletTokenReviewError();
    const from = accounts[activeAccount.type]?.[activeAccount.id]?.address;
    if (!from) throw walletTokenReviewError();
    const receiver = getAddress(reviewed.receiver);
    const tokenAddress = getAddress(reviewed.tokenAddress);
    if (/^0x0{40}$/i.test(tokenAddress)) throw walletTokenReviewError();
    const gasLimit = parseErc20Units(reviewed.gasLimit);
    if (gasLimit === '0') throw walletTokenReviewError();
    let fees: IReviewedEvmTokenFees;
    if (reviewed.isLegacy) {
      const gasPrice = parseErc20Units(reviewed.gasPrice);
      if (gasPrice === '0') throw walletTokenReviewError();
      fees = { gasLimit, isLegacy: true, gasPrice };
    } else {
      const maxFeePerGas = parseErc20Units(reviewed.maxFeePerGas);
      const maxPriorityFeePerGas = parseErc20Units(
        reviewed.maxPriorityFeePerGas
      );
      if (
        maxFeePerGas === '0' ||
        BigInt(maxPriorityFeePerGas) > BigInt(maxFeePerGas)
      )
        throw walletTokenReviewError();
      fees = { gasLimit, isLegacy: false, maxFeePerGas, maxPriorityFeePerGas };
    }
    const common = { networkUrl, receiver, tokenAddress, ...fees };
    let payload: WalletTokenReviewPayload;
    if (input.type === 'ERC20') {
      if (
        'tokenAmount' in input.transaction! ||
        'decimals' in input.transaction! ||
        'tokenId' in input.transaction!
      )
        throw walletTokenReviewError();
      const tokenAmountUnits = parseErc20Units(
        input.transaction!.tokenAmountUnits
      );
      if (tokenAmountUnits === '0') throw walletTokenReviewError();
      encodeErc20Transfer(receiver, tokenAmountUnits);
      payload = Object.freeze({
        type: 'ERC20',
        transaction: Object.freeze({ ...common, tokenAmountUnits }),
      });
    } else if (input.type === 'ERC721' || input.type === 'ERC1155') {
      if (
        'tokenAmountUnits' in input.transaction! ||
        (input.type === 'ERC721' && 'tokenAmount' in input.transaction!)
      )
        throw walletTokenReviewError();
      const intent = snapshotNftTransferIntent({
        kind: 'nft-transfer',
        chainId: String(chainId),
        from,
        recipient: receiver,
        contractAddress: tokenAddress,
        tokenStandard: input.type === 'ERC721' ? 'ERC-721' : 'ERC-1155',
        tokenId: input.transaction!.tokenId,
        amountUnits:
          input.type === 'ERC1155' ? input.transaction!.tokenAmount : '1',
      });
      const nft = { ...common, tokenId: intent.tokenId };
      payload =
        input.type === 'ERC721'
          ? Object.freeze({ type: 'ERC721', transaction: Object.freeze(nft) })
          : Object.freeze({
              type: 'ERC1155',
              transaction: Object.freeze({
                ...nft,
                tokenAmount: intent.amountUnits,
              }),
            });
    } else {
      throw walletTokenReviewError();
    }
    const assertCurrent = () => {
      if (signal.aborted) throw walletTokenReviewError();
      try {
        this.assertWalletReadyForSigning();
        this.assertCurrentWalletSession(session, keyring);
        this.assertAssetMutationContext(scope);
      } catch {
        throw walletTokenReviewError();
      }
      const { vault } = store.getState();
      if (
        networkRequest !== this.networkRequestGeneration ||
        vault.isBitcoinBased ||
        vault.activeAccount.type === KeyringAccountType.SmartAccount ||
        vault.activeNetwork.kind !== INetworkType.Ethereum ||
        vault.activeNetwork.chainId !== chainId ||
        vault.activeNetwork.url !== networkUrl
      )
        throw walletTokenReviewError();
    };
    assertCurrent();
    const read = this.captureFreshEvmRead(scope);
    const { nonce } = await this.inspectOrdinaryEvmNonce(read, from, {
      assertCurrent,
      asset: payload,
      signal,
    });
    assertCurrent();
    return { payload, nonce, assertCurrent };
  }

  /**
   * Atomic wrapper for token transactions (ERC20, ERC721, ERC1155)
   * Combines send and save operations to ensure completion
   */
  public async sendAndSaveTokenTransaction(
    approval: WalletTokenReviewPayload,
    authority: IReviewedEvmTokenApproval
  ): Promise<IEvmTransactionResponse> {
    this.assertWalletReadyForSigning();
    if (!authority || typeof authority.assertCurrent !== 'function')
      throw walletTokenReviewError();
    authority.assertCurrent();
    const { transaction: params } = approval;
    if (approval.type === 'ERC20') {
      try {
        if (
          'tokenAmount' in params ||
          'decimals' in params ||
          typeof approval.transaction.tokenAmountUnits !== 'string' ||
          parseErc20Units(approval.transaction.tokenAmountUnits) === '0'
        )
          throw new Error('Invalid ERC20 amount');
      } catch {
        throw Object.assign(new Error('Invalid ERC20 amount'), {
          transactionNotBroadcast: true,
        });
      }
    }
    const sessionGeneration = this.walletSessionGeneration;
    const { vault, vaultGlobal } = store.getState();
    const targetAccount = { ...vault.activeAccount };
    const sourceAddress =
      vault.accounts[targetAccount.type]?.[targetAccount.id]?.address;
    const sourceNetwork = { ...vault.activeNetwork };
    const sourceSlip44 = vaultGlobal.activeSlip44;
    const isCurrentSubmission = () => {
      const current = store.getState();
      return (
        !this.getWalletSetupStatus() &&
        this.walletSessionGeneration === sessionGeneration &&
        !current.vault.isBitcoinBased &&
        Boolean(sourceAddress) &&
        current.vault.activeAccount.id === targetAccount.id &&
        current.vault.activeAccount.type === targetAccount.type &&
        current.vault.accounts[targetAccount.type]?.[
          targetAccount.id
        ]?.address?.toLowerCase() === sourceAddress?.toLowerCase() &&
        current.vault.activeNetwork.kind === sourceNetwork.kind &&
        current.vault.activeNetwork.chainId === sourceNetwork.chainId &&
        current.vault.activeNetwork.url === sourceNetwork.url &&
        current.vaultGlobal.activeSlip44 === sourceSlip44
      );
    };
    let txResponse: IEvmTransactionResponse | undefined;
    try {
      const controller = getController();

      // Check token recipient address against blacklist
      if (params.receiver) {
        const blacklistResult = await blacklistService.checkAddress(
          params.receiver
        );
        if (
          blacklistResult.isBlacklisted &&
          (blacklistResult.severity === 'critical' ||
            blacklistResult.severity === 'high')
        ) {
          throw Object.assign(
            new Error(
              `Token transfer blocked: ${
                blacklistResult.reason || 'The recipient address is blacklisted'
              }. Severity: ${
                blacklistResult.severity
              }. Please verify the token recipient address before proceeding.`
            ),
            {
              code: 'PALI_TOKEN_RECIPIENT_BLOCKED',
              recipientBlockReason: blacklistResult.reason,
              recipientBlockSeverity: blacklistResult.severity,
              transactionNotBroadcast: true,
            }
          );
        }
      }

      // Blacklist I/O may outlive the approval's account or wallet session.
      // The SDK must capture the same context, not the newly selected account.
      if (!isCurrentSubmission())
        throw Object.assign(new Error(EVM_TRANSACTION_CONTEXT_CHANGED), {
          transactionNotBroadcast: true,
        });

      // The enrolled approval owns the exact intent. The SDK lifecycle checks
      // fresh asset state and nonce under the journal's dispatch admission.
      authority.assertCurrent();
      switch (approval.type) {
        case 'ERC20':
          txResponse =
            (await controller.wallet.ethereumTransaction.sendSignedErc20Transaction(
              approval.transaction,
              authority
            )) as unknown as IEvmTransactionResponse;
          break;
        case 'ERC721':
          txResponse =
            (await controller.wallet.ethereumTransaction.sendSignedErc721Transaction(
              approval.transaction,
              authority
            )) as unknown as IEvmTransactionResponse;
          break;
        case 'ERC1155':
          txResponse =
            (await controller.wallet.ethereumTransaction.sendSignedErc1155Transaction(
              approval.transaction,
              authority
            )) as unknown as IEvmTransactionResponse;
          break;
      }

      // A published hash remains authoritative after a context switch. Do not
      // file it into a newly selected chain/account or a replacement seed.
      if (!isCurrentSubmission()) return txResponse;
      const txToSave = {
        ...txResponse,
        // SYSCOIN: Retain the affected contract before receipt logs exist.
        balanceRefreshTokenAddresses: [params.tokenAddress],
      };
      await this.sendAndSaveTransaction(txToSave, targetAccount, {
        isCurrentContext: isCurrentSubmission,
      });

      return txResponse;
    } catch (error) {
      if (txResponse?.hash) {
        console.error(
          '[MainController] Failed to save acknowledged token transaction:',
          error
        );
        return txResponse;
      }
      // Only a private held-admission marker can imply a saved record. Check
      // the original port authority again so abort/expiry wins over guidance.
      let reportedError = error;
      const retained = retainedEvmAssetPreflightConflict(error);
      if (retained) {
        authority.assertCurrent();
        if (!isCurrentSubmission())
          throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
        reportedError = retained;
      }
      // A failed attempt must not erase the public screen that requested it.
      try {
        if (isCurrentSubmission()) await clearTransactionNavigationState();
        console.error(
          '[MainController] Transaction navigation cleaned on error'
        );
      } catch (e) {
        console.error(
          '[MainController] Failed to clear navigation state on error:',
          e
        );
      }
      throw reportedError;
    }
  }

  public async getState() {
    const state = store.getState();
    return state;
  }

  public updateAssetsFromCurrentAccount({
    isBitcoinBased,
    activeNetwork,
    activeAccount,
    isPolling = false,
  }: {
    activeAccount: {
      id: number;
      type: KeyringAccountType;
    };
    activeNetwork: INetwork;
    isBitcoinBased: boolean;
    isPolling?: boolean;
  }) {
    // Background assets update: do not toggle loading flags

    // For polling, we don't need keyring access - we're just fetching public asset balances
    // Only check if unlocked for non-polling operations
    if (!isPolling) {
      const keyring = this.getActiveKeyring();
      if (!keyring.isUnlocked()) {
        console.log(
          '[MainController] Wallet is locked, skipping non-polling asset updates'
        );
        // Return early without toggling UI flags
        return Promise.resolve();
      }
    }

    const requestId = ++this.assetUpdateRequestId;
    const generation = this.walletSessionGeneration;
    const networkGeneration = this.networkRequestGeneration;
    const navigation = getWalletNavigationScope();
    const lifetime = new AbortController();
    if (isBitcoinBased) (this.activeUtxoReads ??= new Set()).add(lifetime);
    let capturedProvider: CustomJsonRpcProvider | undefined;
    const assertCurrent = () => {
      const latest = store.getState().vault;
      const currentNavigation = getWalletNavigationScope();
      const target = latest.accounts[activeAccount.type]?.[activeAccount.id];
      if (
        lifetime.signal.aborted ||
        generation !== this.walletSessionGeneration ||
        networkGeneration !== this.networkRequestGeneration ||
        requestId !== this.assetUpdateRequestId ||
        navigation.account !== currentNavigation.account ||
        navigation.network !== currentNavigation.network ||
        target?.address !== currentAccount.address ||
        target?.xpub !== currentAccount.xpub ||
        (capturedProvider &&
          this.ethereumTransaction?.web3Provider !== capturedProvider)
      ) {
        lifetime.abort();
        throw new Error('Asset context changed');
      }
    };
    const successfulBalanceReads = new Map<string, ITokenEthProps>();
    const { accounts, accountAssets } = store.getState().vault;

    const currentAccount = accounts[activeAccount.type]?.[activeAccount.id];
    const currentAssets = accountAssets[activeAccount.type]?.[
      activeAccount.id
    ] || { ethereum: [], syscoin: [] };

    // Check if account exists before proceeding
    if (!currentAccount) {
      console.warn('[updateAssetsFromCurrentAccount] Active account not found');
      this.activeUtxoReads?.delete(lifetime);
      lifetime.abort();
      return Promise.resolve();
    }

    const balanceKeyPrefix = this.accountBalanceKeyPrefix(
      activeNetwork,
      activeAccount,
      currentAccount.address
    );
    // SYSCOIN: Snapshot only current-chain keys without inserting markers for
    // every token. A queued/retried target invalidates its key, not this poll.
    const balanceReadVersions = new Map(
      (isBitcoinBased ? [] : currentAssets.ethereum)
        .filter((token) => token.chainId === activeNetwork.chainId)
        .map((token) => {
          const key = tokenBalanceKey(token);
          return [
            key,
            this.captureBalanceReadVersion(`${balanceKeyPrefix}${key}`),
          ];
        })
    );

    const { currentPromise: assetsPromise, cancel } =
      this.cancellablePromises.createCancellablePromise<void>(
        async (resolve, reject) => {
          try {
            // Safe access to transaction objects with error handling
            const web3Provider = this.ethereumTransaction?.web3Provider;
            if (!isBitcoinBased) {
              capturedProvider = web3Provider;
              assertCurrent();
            }

            let updatedAssets =
              await this.assetsManager.utils.updateAssetsFromCurrentAccount(
                currentAccount,
                isBitcoinBased,
                activeNetwork.url,
                activeNetwork.chainId,
                web3Provider,
                currentAssets,
                (token) =>
                  successfulBalanceReads.set(tokenBalanceKey(token), token),
                {
                  signal: lifetime.signal,
                  assertCurrent,
                  identityContext: String(this.walletSessionGeneration),
                }
              );
            const latestVault = store.getState().vault;
            const latestAccount =
              latestVault.accounts[activeAccount.type]?.[activeAccount.id];
            const latestAssets =
              latestVault.accountAssets[activeAccount.type]?.[activeAccount.id];
            if (
              !canCommitAssetUpdate({
                account: currentAccount,
                allowBalanceChanges: !isBitcoinBased,
                assets: currentAssets,
                latestAccount,
                latestAssets,
                latestNetwork: latestVault.activeNetwork,
                latestRequestId: this.assetUpdateRequestId,
                network: activeNetwork,
                requestId,
              })
            ) {
              console.log(
                '[MainController] Skipping stale asset update after account, network, or imported-asset change'
              );
              resolve();
              return;
            }

            // Determine every eligible result before advancing markers: this
            // commit itself may evict entries when a wallet has >512 tokens.
            let supersededReads = false;
            successfulBalanceReads.forEach((_token, key) => {
              if (!balanceReadVersions.get(key)?.()) {
                successfulBalanceReads.delete(key);
                supersededReads = true;
              }
            });
            // SYSCOIN: Even an unchanged successful normal read supersedes an
            // older target of that key, never a target started after this poll.
            successfulBalanceReads.forEach((_token, key) => {
              this.beginTargetedBalanceRead(`${balanceKeyPrefix}${key}`);
            });

            if (
              !isBitcoinBased &&
              (latestAssets !== currentAssets || supersededReads)
            ) {
              // SYSCOIN: The guard allows only balance-only changes here. Merge
              // actual successful reads, including unchanged results, without
              // restoring failed/unread keys from the older poll snapshot.
              updatedAssets = {
                ...updatedAssets,
                syscoin: latestAssets!.syscoin,
                ethereum: latestAssets!.ethereum.map((token) => {
                  const read =
                    token.chainId === activeNetwork.chainId
                      ? successfulBalanceReads.get(tokenBalanceKey(token))
                      : undefined;
                  return read
                    ? {
                        ...token,
                        balance: read.balance,
                        rawBalance: read.rawBalance,
                      }
                    : token;
                }),
              };
            }

            const validateUpdatedAndPreviousAssetsLength =
              updatedAssets.ethereum.length < currentAssets.ethereum.length ||
              updatedAssets.syscoin.length < currentAssets.syscoin.length;

            const validateIfUpdatedAssetsStayEmpty =
              (currentAssets.ethereum.length > 0 &&
                isEmpty(updatedAssets.ethereum)) ||
              (currentAssets.syscoin.length > 0 &&
                isEmpty(updatedAssets.syscoin));

            const validateIfBothUpdatedIsEmpty =
              isEmpty(updatedAssets.ethereum) && isEmpty(updatedAssets.syscoin);

            const validateIfNotNullEthValues = updatedAssets.ethereum.some(
              (value) => isNil(value)
            );

            const validateIfIsInvalidDispatch =
              validateUpdatedAndPreviousAssetsLength ||
              validateIfUpdatedAssetsStayEmpty ||
              validateIfBothUpdatedIsEmpty ||
              validateIfNotNullEthValues;

            if (validateIfIsInvalidDispatch) {
              // Skip dispatch but still resolve - empty data might be valid
              resolve();
              return;
            }

            if (isEqual(updatedAssets, latestAssets)) {
              resolve();
              return;
            }

            store.dispatch(
              setAccountAssets({
                accountId: activeAccount.id,
                accountType: activeAccount.type,
                assets: updatedAssets,
              })
            );

            // Background: no loading flags
            resolve();
          } catch (error) {
            reject(error);
            // Don't clear loading state on error - let it stay until successful update
          }
        }
      );

    this.cancellablePromises.setPromise(PromiseTargets.ASSETS, {
      assetsPromise,
      cancel: () => {
        lifetime.abort();
        cancel();
      },
    });
    this.cancellablePromises.runPromise(PromiseTargets.ASSETS);

    // Return the promise so callers can wait for it to complete
    return assetsPromise.finally(() => {
      lifetime.abort();
      this.activeUtxoReads?.delete(lifetime);
    });
  }

  public updateUserNativeBalance({
    isBitcoinBased,
    activeNetwork,
    activeAccount,
    isPolling = false,
    showLoading = true,
    callerIsCurrent = () => true,
  }: {
    activeAccount: {
      id: number;
      type: KeyringAccountType;
    };
    activeNetwork: INetwork;
    callerIsCurrent?: () => boolean;
    isBitcoinBased: boolean;
    isPolling?: boolean;
    showLoading?: boolean;
  }): Promise<NativeBalanceUpdate> {
    // Presentation is independent of polling: a silent foreground refresh
    // still requires the normal unlocked keyring. Only visible foreground
    // requests own a generation so a silent refresh cannot clear or orphan
    // the flag belonging to another foreground balance request.
    const ownsLoading = !isPolling && showLoading;
    const loadingRequestId = ownsLoading
      ? ++this.balanceLoadingRequestId
      : null;
    const clearBalanceLoadingIfOwned = () => {
      if (
        loadingRequestId !== null &&
        loadingRequestId === this.balanceLoadingRequestId
      ) {
        store.dispatch(setIsLoadingBalances(false));
      }
    };

    // Publish visible loading before any async work starts.
    if (ownsLoading) {
      store.dispatch(setIsLoadingBalances(true));
    }

    // For polling, we don't need keyring access - we're just fetching public balance data
    // Only check if unlocked for non-polling operations
    if (!isPolling) {
      const keyring = this.getActiveKeyring();
      if (!keyring.isUnlocked()) {
        console.log(
          '[MainController] Wallet is locked, skipping non-polling balance updates'
        );
        // Clear loading state and return
        clearBalanceLoadingIfOwned();
        return Promise.resolve({ status: 'skipped' });
      }
    }

    const { accounts } = store.getState().vault;
    const currentAccount = accounts[activeAccount.type]?.[activeAccount.id];
    const nativeRevision = this.nativeBalanceRevision;
    const networkRequest = this.networkRequestGeneration;

    // Check if account exists before proceeding
    if (!currentAccount) {
      console.warn(
        '[updateBalancesFromCurrentAccount] Active account not found'
      );
      clearBalanceLoadingIfOwned();
      return Promise.resolve({ status: 'skipped' });
    }

    const nativeKey = `${this.accountBalanceKeyPrefix(
      activeNetwork,
      activeAccount,
      isBitcoinBased
        ? currentAccount.xpub || currentAccount.address
        : currentAccount.address
    )}native`;
    // UTXO polls and foreground refreshes can overlap for the same account.
    // Its xpub stays stable when receiving addresses rotate. Only the latest
    // read owns that snapshot. EVM ordering with receipt reads stays unchanged.
    const nativeReadIsCurrent = isBitcoinBased
      ? this.beginTargetedBalanceRead(nativeKey)
      : this.captureBalanceReadVersion(nativeKey);
    const isCurrent = () => {
      const latestNetwork = store.getState().vault.activeNetwork;
      return (
        callerIsCurrent() &&
        nativeRevision === this.nativeBalanceRevision &&
        networkRequest === this.networkRequestGeneration &&
        nativeReadIsCurrent() &&
        latestNetwork.chainId === activeNetwork.chainId &&
        latestNetwork.kind === activeNetwork.kind &&
        latestNetwork.url === activeNetwork.url
      );
    };

    const lifetime = new AbortController();
    if (isBitcoinBased) (this.activeUtxoReads ??= new Set()).add(lifetime);
    (this.activeSelectedBalanceReads ??= new Set()).add(lifetime);
    const assertCurrent = () => {
      const latest = store.getState().vault;
      if (
        lifetime.signal.aborted ||
        !isCurrent() ||
        (isBitcoinBased
          ? latest.accounts[activeAccount.type]?.[activeAccount.id]?.xpub !==
            currentAccount.xpub
          : latest.accounts[activeAccount.type]?.[activeAccount.id]?.address !==
            currentAccount.address)
      ) {
        lifetime.abort();
        throw new Error('Balance context changed');
      }
    };

    const { currentPromise: balancePromise, cancel } =
      this.cancellablePromises.createCancellablePromise<NativeBalanceUpdate>(
        async (resolve, reject) => {
          // Track start time for latency measurement
          const startTime = Date.now();

          try {
            const updatedBalance =
              await this.balancesManager.utils.getBalanceUpdatedForAccount(
                currentAccount,
                isBitcoinBased,
                activeNetwork.url,
                {
                  signal: lifetime.signal,
                  assertCurrent,
                  identityContext: String(this.walletSessionGeneration),
                }
              );

            if (!isCurrent()) {
              resolve({ status: 'superseded' });
              return;
            }

            // Calculate latency
            const latency = Date.now() - startTime;

            // Update network quality state with latency info
            // The state will persist until the next balance update naturally occurs
            store.dispatch(
              updateNetworkQualityLatency({
                latency,
                minAcceptableLatency: 1000,
                criticalThreshold: 10000,
              })
            );

            // Record successful reads even when the numeric value did not
            // change, so the per-network cache freshness reflects this RPC.
            if (!isBitcoinBased) {
              this.beginTargetedBalanceRead(nativeKey);
            }
            store.dispatch(
              setAccountBalanceForNetwork({
                balance: updatedBalance,
                id: activeAccount.id,
                network: activeNetwork,
                type: activeAccount.type,
              })
            );

            resolve({ status: 'updated' });
          } catch (error) {
            if (!isCurrent()) {
              resolve({ status: 'superseded', error });
              return;
            }
            // Mark network quality as slow/poor on error
            const latency = Date.now() - startTime;
            store.dispatch(
              updateNetworkQualityLatency({
                latency: latency > 0 ? latency : 10000, // Use actual latency or 10s if immediate failure
                minAcceptableLatency: 1000,
                criticalThreshold: 10000,
              })
            );

            reject(error);
          } finally {
            // Every outcome releases only the loading flag owned by this read.
            clearBalanceLoadingIfOwned();
          }
        }
      );

    this.cancellablePromises.setPromise(PromiseTargets.BALANCE, {
      balancePromise,
      cancel: () => {
        lifetime.abort();
        cancel();
      },
    });

    // Return the promise so callers can wait for it to complete
    return balancePromise.finally(() => {
      lifetime.abort();
      this.activeUtxoReads?.delete(lifetime);
      this.activeSelectedBalanceReads?.delete(lifetime);
    });
  }

  private cancelActiveBalanceUpdate(): void {
    // Retire the subscriber before another request can own its loading state.
    this.balanceLoadingRequestId += 1;
    this.activeSelectedBalanceReads?.forEach((owner) => owner.abort());
    this.cancellablePromises.balancePromise?.cancel();
    this.cancellablePromises.balancePromise = null;

    if (store.getState().vaultGlobal.loadingStates.isLoadingBalances) {
      store.dispatch(setIsLoadingBalances(false));
    }
  }

  public async refreshActiveAccountBalances({
    includeAssets = false,
    isPolling = false,
    showLoading = true,
    targetEvmTokenContractAddress,
  }: {
    includeAssets?: boolean;
    isPolling?: boolean;
    showLoading?: boolean;
    targetEvmTokenContractAddress?: string;
  } = {}): Promise<{ assetsUpdated: boolean; nativeBalance: string }> {
    const { accounts, activeAccount, isBitcoinBased, activeNetwork } =
      store.getState().vault;
    const currentAccount = accounts[activeAccount.type]?.[activeAccount.id];

    if (!currentAccount) {
      throw new Error('Active account not found');
    }

    const balance = await this.updateUserNativeBalance({
      activeAccount,
      activeNetwork,
      isBitcoinBased,
      isPolling,
      showLoading,
    });
    if (balance.status === 'superseded' && balance.error !== undefined) {
      throw balance.error;
    }

    let assetsUpdated = false;
    if (balance.status !== 'superseded' && includeAssets) {
      try {
        await this.updateAssetsFromCurrentAccount({
          activeAccount,
          activeNetwork,
          isBitcoinBased,
          isPolling,
        });
        assetsUpdated = true;
      } catch (error) {
        console.warn(
          '[MainController] Asset refresh failed during balance preflight:',
          error
        );
      }
    }

    if (
      balance.status !== 'superseded' &&
      !isBitcoinBased &&
      targetEvmTokenContractAddress
    ) {
      try {
        await this.refreshActiveEvmTokenBalance(targetEvmTokenContractAddress);
        assetsUpdated = true;
      } catch (error) {
        console.warn(
          '[MainController] Target token refresh failed during balance preflight:',
          error
        );
      }
    }

    const latestState = store.getState().vault;
    const latestAccount =
      latestState.accounts[activeAccount.type]?.[activeAccount.id];
    const networkType = isBitcoinBased
      ? INetworkType.Syscoin
      : INetworkType.Ethereum;

    return {
      assetsUpdated,
      nativeBalance: String(latestAccount?.balances?.[networkType] ?? '0'),
    };
  }

  public async getLatestUpdateForCurrentAccount(
    isPolling = false,
    forceUpdate = false, // Force update even if just unlocked
    isRapidPolling = false, // Skip expensive operations for rapid polling
    skipHeavyUpdates = false,
    bypassHistoryCache = false
  ): Promise<boolean> {
    const {
      accounts,
      activeAccount,
      isBitcoinBased,
      activeNetwork,
      accountTransactions,
    } = store.getState().vault;
    // Let a foreground spend use Blockbook through its one authorized broadcast.
    if (isPolling && !forceUpdate && isBitcoinBased && this.activeUtxoSpends) {
      for (const { signal, url } of this.activeUtxoSpends) {
        if (!signal?.aborted && url === activeNetwork.url) return false;
      }
    }
    const session = this.walletSessionGeneration;
    const networkRequest = this.networkRequestGeneration;
    const update = (this.latestUpdate = {});
    const finishPolling = () => {
      if (this.latestUpdate === update)
        store.dispatch(setIsPollingUpdate(false));
    };
    // Set polling state early so getActiveKeyring knows it's a polling call
    store.dispatch(setIsPollingUpdate(isPolling));

    // For polling, we don't need the wallet to be unlocked - we're just fetching public data
    // Only check if unlocked for non-polling operations that might need private keys
    if (!isPolling) {
      const keyring = this.getActiveKeyring();
      if (!keyring.isUnlocked()) {
        console.log(
          '[MainController] Wallet is locked, skipping non-polling account updates'
        );
        finishPolling();
        return false;
      }
    }

    const activeAccountValues =
      accounts[activeAccount.type]?.[activeAccount.id];
    if (!activeAccountValues) {
      console.warn(
        '[getLatestUpdateForCurrentAccount] Active account not found in accounts map',
        activeAccount
      );
      finishPolling();
      return false;
    }
    const currentAccountTransactions =
      accountTransactions[activeAccount.type][activeAccount.id];

    // Skip if we just unlocked and this is not a polling call or forced update
    // This prevents duplicate calls on startup - let polling handle it
    if (this.justUnlocked && !isPolling && !forceUpdate) {
      console.log(
        '[MainController] Skipping non-polling update right after unlock - polling will handle it'
      );
      finishPolling();
      return false;
    }

    // Guard: Skip EVM operations if web3Provider isn't ready (during keyring switches)
    // For polling when locked, we might not have access to ethereumTransaction
    try {
      if (!isBitcoinBased) {
        // Try to access the provider, but don't fail if locked during polling
        const provider =
          isPolling && !this.isUnlocked()
            ? null // Will be handled by the transaction/balance managers
            : this.ethereumTransaction?.web3Provider;

        if (!provider && !isPolling) {
          console.log(
            '[MainController] Skipping EVM update - web3Provider not ready (keyring may be switching)'
          );
          finishPolling();
          return false;
        }
      }
    } catch (error) {
      // During polling, this error is expected if wallet is locked
      if (!isPolling) {
        console.log(
          '[MainController] Cannot access ethereumTransaction - wallet may be locked or keyring switching'
        );
      }
      finishPolling();
      return false;
    }

    // Store initial state for change detection - latest tx object + balances
    const getLatestTx = (transactions: any) => {
      const networkType = isBitcoinBased ? 'syscoin' : 'ethereum';
      const chainTxs = transactions?.[networkType]?.[activeNetwork.chainId];

      if (!Array.isArray(chainTxs)) {
        return null;
      }

      // Get the first transaction (should be latest due to desc sort)
      const latestTx = chainTxs[0];

      if (!latestTx) return null;

      // Create a normalized version that excludes confirmation changes after initial confirmation
      // We want to detect all changes EXCEPT confirmation increases after first confirmation
      // Shallow copy is safe since confirmations is a primitive number
      const normalizedTx = { ...latestTx };

      // If transaction has been confirmed (confirmations > 0), normalize confirmations to 1
      // This prevents hasChanges from being triggered by confirmation count increases
      // but still allows detection of 0 -> 1+ confirmation transitions
      // Works for both UTXO (blockbook) and EVM (web3) transaction formats
      if (
        typeof normalizedTx.confirmations === 'number' &&
        normalizedTx.confirmations > 0
      ) {
        normalizedTx.confirmations = 1; // Normalize to 1 to indicate "confirmed" (does not modify original)
      }

      return normalizedTx;
    };

    const initialStateSnapshot = JSON.stringify({
      balances: activeAccountValues.balances,
      latestTx: getLatestTx(currentAccountTransactions),
    });

    // Fire-and-forget heavy updates (assets + transactions) in background with polling mode
    // so they do not toggle loading flags or block UI. Account switches skip these
    // immediate scans; polling and explicit panel pagination can refresh them later.
    if (!skipHeavyUpdates) {
      try {
        void this.updateAssetsFromCurrentAccount({
          isBitcoinBased,
          activeNetwork,
          activeAccount,
          isPolling: true, // background
        });
      } catch {}

      try {
        void this.updateUserTransactionsState({
          isBitcoinBased,
          activeNetwork,
          isPolling: true, // background
          isRapidPolling,
          bypassCompletedCache: bypassHistoryCache,
        }).catch((error) =>
          console.error(
            '[MainController] Background transaction refresh failed:',
            error
          )
        );
      } catch {}
    }

    // Await only native balance to drive latency/status indicator
    let balanceFailed = false;
    let balanceSuperseded = false;
    try {
      const balance = await this.updateUserNativeBalance({
        isBitcoinBased,
        activeNetwork,
        activeAccount,
        isPolling,
        callerIsCurrent: () => this.latestUpdate === update,
      });
      balanceSuperseded = balance?.status === 'superseded';
      // Clear balance loading state if we set it earlier
      // Balance loading flag is managed by caller; no change here
    } catch (_err) {
      balanceFailed = true;
    }

    const latest = store.getState().vault;
    if (
      balanceSuperseded ||
      this.latestUpdate !== update ||
      session !== this.walletSessionGeneration ||
      networkRequest !== this.networkRequestGeneration ||
      latest.activeAccount.id !== activeAccount.id ||
      latest.activeAccount.type !== activeAccount.type ||
      latest.accounts[activeAccount.type]?.[activeAccount.id]?.address !==
        activeAccountValues.address
    ) {
      finishPolling();
      return false;
    }

    // If a user-blocking balance load fails, surface the network error. Polling
    // and startup/background refreshes should not push the UI to the slow network
    // screen; they can retry on the next refresh.
    if (balanceFailed) {
      console.error('[MainController] Account update failed', {
        balanceFailed,
        isPolling,
      });
      if (!isPolling) {
        store.dispatch(switchNetworkError());
      }
    } else {
      // Balance succeeded - check if we need to clear connecting, switching, or error state
      const currentNetworkStatus = store.getState().vaultGlobal.networkStatus;
      if (currentNetworkStatus !== 'idle') {
        store.dispatch(switchNetworkSuccess()); // This sets networkStatus to 'idle'
      }
    }

    // Clear the post-network-switch loading flag now that initial load is complete
    // This allows UI elements (like faucet modals) to appear if needed
    store.dispatch(setPostNetworkSwitchLoading(false));

    // Always clear polling state when done
    finishPolling();

    // Check if anything changed by comparing initial and final state
    const {
      accounts: finalAccounts,
      accountTransactions: finalAccountTransactions,
    } = store.getState().vault;
    const finalAccountTxs =
      finalAccountTransactions[activeAccount.type]?.[activeAccount.id];
    const finalStateSnapshot = JSON.stringify({
      balances: finalAccounts[activeAccount.type]?.[activeAccount.id]?.balances,
      latestTx: getLatestTx(finalAccountTxs),
    });

    const hasChanges = initialStateSnapshot !== finalStateSnapshot;

    // Clear caches if changes were detected (balance/transaction activity)
    // This ensures fresh data on next call after activity occurs
    if (hasChanges && !isPolling) {
      if (this.transactionsManager) {
        this.transactionsManager.utils.clearCache();
        clearRpcCaches();
      }
      clearProviderCache();
      clearFetchBackendAccountCache(true);
    }

    return hasChanges;
  }

  public async setFaucetModalState({
    chainId,
    isOpen,
  }: {
    chainId: number;
    isOpen: boolean;
  }) {
    store.dispatch(setFaucetModalState({ chainId, isOpen }));
  }

  // Rapid transaction polling methods
  private startRapidTransactionPolling(
    txHash: string,
    chainId: number,
    isBitcoinBased: boolean,
    targetAccount?: { id: number; type: KeyringAccountType },
    contextIsCurrent?: () => boolean
  ) {
    const generation = this.walletSessionGeneration;
    const pollKey = `${txHash}_${chainId}`;
    // Keep the same request budget while allowing slower EVM blocks to land
    // before the last check. Intervals stay below the worker idle timeout.
    const delays = isBitcoinBased
      ? [4000, 4000, 4000, 4000]
      : [4000, 4000, 12000, 28000];

    // Cancel any existing poll for this transaction
    if (this.activeRapidPolls.has(pollKey)) {
      clearTimeout(this.activeRapidPolls.get(pollKey)!);
      this.activeRapidPolls.delete(pollKey);
    }

    console.log(
      `[RapidPoll] Starting rapid polling for transaction ${txHash} on chain ${chainId}`
    );

    let pollCount = 0;

    const poll = async () => {
      const owner = this.activeRapidPolls.get(pollKey);
      const ownsPoll = () =>
        owner !== undefined && this.activeRapidPolls.get(pollKey) === owner;
      const stop = () => {
        if (ownsPoll()) this.activeRapidPolls.delete(pollKey);
      };
      if (!ownsPoll()) return;
      pollCount++;
      console.log(
        `[RapidPoll] Poll ${pollCount}/${delays.length} for transaction ${txHash}`
      );

      try {
        const { activeAccount, activeNetwork } = store.getState().vault;

        if (
          !activeAccount ||
          activeNetwork.chainId !== chainId ||
          generation !== this.walletSessionGeneration ||
          this.clearingActivity ||
          contextIsCurrent?.() === false
        ) {
          console.log(
            '[RapidPoll] Network or account changed, stopping rapid poll'
          );
          stop();
          return;
        }

        if (!isBitcoinBased) {
          const directTx = await this.getEvmTransactionFromProvider(txHash);
          const {
            activeAccount: postLookupActiveAccount,
            activeNetwork: postLookupActiveNetwork,
          } = store.getState().vault;

          if (
            !ownsPoll() ||
            generation !== this.walletSessionGeneration ||
            this.clearingActivity ||
            contextIsCurrent?.() === false ||
            postLookupActiveNetwork.chainId !== chainId ||
            (!targetAccount &&
              (postLookupActiveAccount.id !== activeAccount.id ||
                postLookupActiveAccount.type !== activeAccount.type))
          ) {
            console.log(
              '[RapidPoll] Account or network changed during direct lookup, stopping rapid poll'
            );
            stop();
            return;
          }

          if (directTx) {
            const unresolvedSmart =
              await this.updateTrackedEvmTransactionCopies(
                txHash,
                chainId,
                directTx
              );

            if (isTransactionInBlock(directTx) && !unresolvedSmart) {
              // Targeted receipt reads are independently retried/coalesced.
              const blockInfo = getTransactionBlockInfo(directTx);
              console.log(
                `[RapidPoll] Transaction ${txHash} confirmed by direct lookup! In block: ${blockInfo}. Stopping rapid poll.`
              );
              stop();

              return;
            }
          }
        } else {
          // UTXO confirmation status comes from Blockbook account state.
          await checkForUpdates(true, true);
        }

        const {
          accountTransactions,
          activeAccount: latestActiveAccount,
          activeNetwork: latestActiveNetwork,
        } = store.getState().vault;

        if (
          !ownsPoll() ||
          generation !== this.walletSessionGeneration ||
          this.clearingActivity ||
          contextIsCurrent?.() === false ||
          latestActiveNetwork.chainId !== chainId ||
          (!targetAccount &&
            (latestActiveAccount.id !== activeAccount.id ||
              latestActiveAccount.type !== activeAccount.type))
        ) {
          console.log(
            '[RapidPoll] Account or network changed during poll, stopping rapid poll'
          );
          stop();
          return;
        }

        const accountInfo = targetAccount ?? latestActiveAccount;
        const txs = accountTransactions[accountInfo.type]?.[accountInfo.id];
        const networkType = isBitcoinBased ? 'syscoin' : 'ethereum';
        const chainTxs = txs?.[networkType]?.[chainId];

        // Check if we have transactions array
        if (Array.isArray(chainTxs)) {
          // Find the specific transaction
          const tx = isBitcoinBased
            ? (chainTxs as ISysTransaction[]).find((t) => t.txid === txHash)
            : (chainTxs as IEvmTransactionResponse[]).find(
                (t) => t.hash === txHash
              );

          // Check if transaction is already confirmed
          if (tx && isTransactionInBlock(tx)) {
            if (
              isBitcoinBased &&
              accountInfo.id === latestActiveAccount.id &&
              accountInfo.type === latestActiveAccount.type
            )
              void this.reconcileRetainedUtxoTransfers(txHash).catch(
                () => undefined
              );
            const blockInfo = getTransactionBlockInfo(tx);
            console.log(
              `[RapidPoll] Transaction ${txHash} confirmed! In block: ${blockInfo}. Stopping rapid poll.`
            );
            stop();

            return;
          }
        }
      } catch (error) {
        console.error('[RapidPoll] Error during rapid polling:', error);
        if (isBitcoinBased) {
          stop();
          return;
        }
        // A transient EVM RPC failure still leaves the remaining checks.
      }

      if (!ownsPoll()) return;
      if (pollCount < delays.length) {
        this.activeRapidPolls.set(pollKey, setTimeout(poll, delays[pollCount]));
      } else {
        stop();
      }
    };

    this.activeRapidPolls.set(pollKey, setTimeout(poll, delays[0]));
  }

  private async updateTrackedEvmTransactionCopies(
    txHash: string,
    chainId: number,
    txUpdate: IEvmTransactionResponse | any
  ): Promise<boolean> {
    const { accountTransactions, accounts, activeNetwork, activeAccount } =
      store.getState().vault;
    const generation = this.walletSessionGeneration;
    const networkGeneration = this.networkRequestGeneration;
    const check = () => {
      const current = store.getState().vault;
      if (
        this.walletSessionGeneration !== generation ||
        this.networkRequestGeneration !== networkGeneration ||
        this.clearingActivity ||
        current.activeNetwork.chainId !== chainId ||
        current.activeNetwork.url !== activeNetwork.url ||
        current.activeAccount.id !== activeAccount.id ||
        current.activeAccount.type !== activeAccount.type
      )
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    };
    const identities = decodeSmartAccountOperations({
      chainId: String(txUpdate.chainId),
      hash: txHash,
      payer: txUpdate.from,
      nonce: Number(txUpdate.nonce),
      to: txUpdate.to,
      value: String(txUpdate.value),
      data: txUpdate.input ?? txUpdate.data,
    });
    const sharedReads = new Map<string, Promise<unknown>>();
    let provider: Pick<CustomJsonRpcProvider, 'send' | 'readMany'> | undefined;
    const isHandleOps = (transaction: any) => {
      try {
        return (
          transaction.to?.toLowerCase() ===
            getPaliEntryPointAddress(chainId).toLowerCase() &&
          (transaction.input ?? transaction.data)
            ?.slice(0, 10)
            .toLowerCase() ===
            paliEntryPointInterface.getFunction('handleOps')!.selector
        );
      } catch {
        return false;
      }
    };
    const read = (method: any, params: readonly unknown[]) => {
      check();
      provider ??= this.ethereumTransaction.web3Provider;
      if (method === 'eth_chainId') return readLiveEvmChainId(provider!, check);
      // Receipt/block data is shared only within this one reconciliation.
      // Chain checks remain fresh before and after canonical observation.
      const key = JSON.stringify([method, params]);
      const reusable =
        method === 'eth_getTransactionReceipt' ||
        method === 'eth_getBlockByNumber';
      let result = reusable ? sharedReads.get(key) : undefined;
      if (!result) {
        result = provider!.send(method, [...params]);
        if (reusable) sharedReads.set(key, result!);
      }
      return result!;
    };
    const notifiedAccounts = new Set<string>();
    let unresolvedSmart = false;
    for (const accountType of Object.values(KeyringAccountType)) {
      for (const [accountId, transactionsByNetwork] of Object.entries(
        accountTransactions[accountType] || {}
      )) {
        const chainTxs = transactionsByNetwork?.ethereum?.[chainId];
        if (!Array.isArray(chainTxs)) continue;
        const existingTx = chainTxs.find(
          (candidate: IEvmTransactionResponse) =>
            candidate.hash?.toLowerCase() === txHash.toLowerCase()
        );
        if (!existingTx) continue;
        check();
        const account = accounts[accountType]?.[Number(accountId)];
        const knownCalldata = isHandleOps(existingTx)
          ? (existingTx as any).input ?? (existingTx as any).data
          : undefined;
        const originatingAccount = (existingTx as any)
          .smartAccountExecutionFrom;
        const isOuterPayer =
          account?.address?.toLowerCase() === existingTx.from?.toLowerCase();
        const roleIdentities =
          !isOuterPayer || knownCalldata === undefined
            ? identities
            : decodeSmartAccountOperations({
                chainId: String(chainId),
                hash: txHash,
                payer: existingTx.from,
                nonce: Number(existingTx.nonce),
                to: existingTx.to,
                value: String(existingTx.value),
                data: knownCalldata,
              });
        // A payer may also receive the native execution. That row follows the
        // inner result; a payer-only copy continues to describe the outer fee.
        const receivesNative =
          isOuterPayer &&
          typeof originatingAccount === 'string' &&
          roleIdentities.some(
            (identity) =>
              identity.account.toLowerCase() ===
                originatingAccount?.toLowerCase() &&
              isSmartAccountNativeRecipient(
                identity.callData,
                account?.address || ''
              )
          );
        let update = txUpdate;
        if (
          (accountType === KeyringAccountType.SmartAccount ||
            (originatingAccount !== undefined &&
              (!isOuterPayer || receivesNative))) &&
          (isHandleOps(txUpdate) || knownCalldata !== undefined)
        ) {
          const sameCalldata =
            knownCalldata === undefined ||
            (txUpdate.input ?? txUpdate.data)?.toLowerCase() ===
              knownCalldata.toLowerCase();
          // Native recipient copies retain the executing account's identity.
          // The recipient did not execute its own UserOperation; authenticate
          // the originating group from this exact outer envelope instead.
          const operationAccount = originatingAccount ?? account?.address;
          const relevant =
            sameCalldata && typeof operationAccount === 'string'
              ? filterSmartAccountNativeRecipientOperations(
                  identities.filter(
                    (identity) =>
                      identity.account.toLowerCase() ===
                      operationAccount.toLowerCase()
                  ),
                  account?.address || ''
                )
              : [];
          let outcome: 'confirmed' | 'reverted' | undefined;
          if (isTransactionInBlock(txUpdate) && relevant.length) {
            try {
              const observation = await observeSmartAccountOperations(
                {
                  account: relevant[0].account,
                  chainId: relevant[0].chainId,
                  hash: relevant[0].hash,
                  payer: relevant[0].payer,
                  nonce: relevant[0].payerNonce,
                  operations: relevant.map(
                    ({ operationHash, operationNonce }) => ({
                      operationHash,
                      operationNonce,
                    })
                  ),
                },
                read,
                check
              );
              check();
              if (
                observation.status === 'mined' &&
                Number(observation.block.number) ===
                  Number(txUpdate.blockNumber) &&
                observation.block.hash === txUpdate.blockHash?.toLowerCase()
              )
                outcome = observation.outcome;
            } catch {
              // Missing, ambiguous or noncanonical inner results stay pending.
              check();
            }
          }
          update = {
            ...txUpdate,
            ...(outcome === undefined
              ? { blockNumber: null, blockHash: null, confirmations: 0 }
              : {}),
            status:
              outcome === undefined
                ? 'pending'
                : outcome === 'confirmed'
                ? 'success'
                : 'failed',
            success: outcome === undefined ? null : outcome === 'confirmed',
            isError:
              outcome === undefined
                ? null
                : outcome === 'confirmed'
                ? '0'
                : '1',
            // eslint-disable-next-line camelcase
            txreceipt_status:
              outcome === undefined
                ? null
                : outcome === 'confirmed'
                ? '1'
                : '0',
          };
        }
        check();
        if (
          store.getState().vault.accounts[accountType]?.[Number(accountId)]
            ?.address !== account?.address
        )
          throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
        const currentTx = store
          .getState()
          .vault.accountTransactions[accountType]?.[
            Number(accountId)
          ]?.ethereum?.[chainId]?.find(
            (candidate) =>
              candidate.hash?.toLowerCase() === txHash.toLowerCase()
          );
        // A newer concurrent receipt/history update owns this row. A later
        // reconciliation can still apply a genuine reorg to that new state.
        if (!isEqual(currentTx, existingTx)) {
          unresolvedSmart ||=
            accountType === KeyringAccountType.SmartAccount &&
            !isTransactionInBlock(currentTx);
          continue;
        }
        unresolvedSmart ||=
          accountType === KeyringAccountType.SmartAccount &&
          !isTransactionInBlock(update);
        if (
          isTransactionInBlock(txUpdate) &&
          !isTransactionInBlock(existingTx)
        ) {
          // A mined outer receipt can affect balances even if the inner
          // operation outcome is not yet available.
          this.refreshBalancesAfterReceipt({
            ...existingTx,
            ...txUpdate,
            balanceRefreshTokenAddresses: (existingTx as any)
              .balanceRefreshTokenAddresses,
            balanceRefreshNativeAddresses: (existingTx as any)
              .balanceRefreshNativeAddresses,
            smartAccountExecutionFrom: (existingTx as any)
              .smartAccountExecutionFrom,
          });
          const notificationKey = `${accountType}:${accountId}`;
          if (
            isTransactionInBlock(update) &&
            account &&
            !notifiedAccounts.has(notificationKey)
          ) {
            notificationManager.notifyTransaction({
              transaction: update,
              type: this.getEvmMinedTransactionNotificationType(update),
              account: { address: account.address, label: account.label },
              network: activeNetwork,
              isEvm: true,
            });
            notifiedAccounts.add(notificationKey);
          }
        }
        store.dispatch(
          setSingleTransactionToState({
            accountId: Number(accountId),
            accountType,
            chainId,
            networkType: TransactionsType.Ethereum,
            transaction: {
              ...update,
              // Hash-bound calldata cannot change or disappear on later reads.
              data: knownCalldata ?? update.data ?? (existingTx as any).data,
              input: knownCalldata ?? update.input ?? (existingTx as any).input,
              to:
                knownCalldata === undefined
                  ? update.to
                  : (existingTx as any).to,
              smartAccountExecutionFrom: (existingTx as any)
                .smartAccountExecutionFrom,
              balanceRefreshTokenAddresses: (existingTx as any)
                .balanceRefreshTokenAddresses,
              balanceRefreshNativeAddresses: (existingTx as any)
                .balanceRefreshNativeAddresses,
              timestamp: (existingTx as any).timestamp,
            } as IEvmTransactionResponse,
          })
        );
      }
    }
    const latestVault = store.getState().vault;
    if (latestVault.activeNetwork.chainId === chainId) {
      const activeAccountTxs =
        latestVault.accountTransactions[latestVault.activeAccount.type]?.[
          latestVault.activeAccount.id
        ]?.ethereum?.[chainId];
      if (Array.isArray(activeAccountTxs))
        notificationManager.updatePendingTransactionBadge(activeAccountTxs);
    }
    return unresolvedSmart;
  }

  // SYSCOIN: History may confirm a router/AA transaction after rapid polling
  // ends. Fetch only its receipt on the existing bounded, abortable queue;
  // already-enriched rows need no extra request or persistent polling.
  private refreshBalancesAfterHistory(tx: any) {
    if (Array.isArray(tx.logs) || Array.isArray(tx.receipt?.logs)) {
      this.refreshBalancesAfterReceipt(tx);
      return;
    }
    const {
      activeNetwork: network,
      activeAccount,
      accounts,
    } = store.getState().vault;
    const block = Number(tx.balanceRefreshBlockNumber || tx.blockNumber);
    const hash = String(tx.hash || '').toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(hash)) return;
    if (!Number.isSafeInteger(block) || block <= 0) return;
    if (tx.chainId && Number(tx.chainId) !== network.chainId) return;
    const owner =
      accounts[activeAccount.type]?.[activeAccount.id]?.address?.toLowerCase();
    if (!owner) return;
    const contextIsCurrent = () => {
      const vault = store.getState().vault;
      return (
        vault.activeNetwork.chainId === network.chainId &&
        vault.activeNetwork.url === network.url &&
        vault.activeNetwork.kind === network.kind &&
        vault.activeNetwork.slip44 === network.slip44 &&
        vault.activeAccount.id === activeAccount.id &&
        vault.activeAccount.type === activeAccount.type &&
        vault.accounts[activeAccount.type]?.[
          activeAccount.id
        ]?.address?.toLowerCase() === owner
      );
    };
    this.receiptBalanceRefresh.schedule(
      `${network.chainId}:${network.url}:${activeAccount.type}:${activeAccount.id}:${owner}:history:${hash}`,
      block,
      (current, signal) =>
        this.withReceiptReadProvider(signal, network, async (readProvider) => {
          if (!current() || !contextIsCurrent()) return;
          const receipt = await readProvider.getTransactionReceipt(hash);
          if (!current() || !contextIsCurrent()) return;
          const receiptBlock = Number(receipt?.blockNumber);
          if (
            !receipt ||
            receipt.hash?.toLowerCase() !== hash ||
            !Number.isSafeInteger(receiptBlock) ||
            receiptBlock <= 0
          )
            throw new Error('Confirmed history receipt not available');
          this.refreshBalancesAfterReceipt({
            ...tx,
            from: receipt.from || tx.from,
            to: receipt.to ?? tx.to,
            blockNumber: receiptBlock,
            balanceRefreshBlockNumber: Math.max(block, receiptBlock),
            blockHash: receipt.blockHash,
            logs: receipt.logs || [],
          });
        })
    );
  }

  // SYSCOIN: Refresh only receipt-affected tracked keys, not every token in the
  // wallet. The API has no indexed-height watermark and cannot authoritatively
  // replace these balances; regular tracked-token polling also uses RPC.
  private refreshBalancesAfterReceipt(tx: any) {
    const {
      activeNetwork: network,
      activeAccount,
      accounts,
      accountAssets,
    } = store.getState().vault;
    const block = Number(tx.balanceRefreshBlockNumber || tx.blockNumber);
    if (!Number.isSafeInteger(block) || block <= 0) return;
    if (tx.chainId && Number(tx.chainId) !== network.chainId) return;
    const targets = receiptBalanceTargets(tx);
    const provider = this.ethereumTransaction?.web3Provider;
    if (!provider) return;
    // One shared, uncached head read per receipt, not one per affected token.
    // Pin reads to that current head, never an old history receipt's block.
    let headRead: Promise<number> | undefined;
    const currentBlock = (
      readProvider: CustomJsonRpcProvider,
      signal: AbortSignal
    ) => {
      if (!headRead) {
        const pending = readProvider
          .send('eth_blockNumber', [])
          .then((value: string) => {
            const head = Number(value);
            if (!Number.isSafeInteger(head) || head < block)
              throw new Error('RPC is behind receipt');
            return head;
          });
        headRead = pending;
        const clearPending = () => {
          if (headRead === pending) headRead = undefined;
        };
        signal.addEventListener('abort', clearPending, { once: true });
        void pending.then(
          () => signal.removeEventListener('abort', clearPending),
          () => {
            clearPending();
            signal.removeEventListener('abort', clearPending);
          }
        );
      }
      return headRead;
    };
    const contextIsCurrent = () => {
      const vault = store.getState().vault;
      return (
        vault.activeNetwork.chainId === network.chainId &&
        vault.activeNetwork.url === network.url &&
        vault.activeNetwork.kind === network.kind &&
        vault.activeNetwork.slip44 === network.slip44 &&
        vault.activeAccount.id === activeAccount.id &&
        vault.activeAccount.type === activeAccount.type
      );
    };

    Object.values(KeyringAccountType).forEach((type) => {
      Object.entries(accounts[type] || {}).forEach(([id, account]) => {
        const owner = account.address?.toLowerCase();
        if (!owner) return;
        const accountId = Number(id);
        const keyPrefix = this.accountBalanceKeyPrefix(
          network,
          { type, id: accountId },
          owner
        );
        const isCurrentRead = (
          current: () => boolean,
          token?: ITokenEthProps
        ) =>
          current() &&
          contextIsCurrent() &&
          store
            .getState()
            .vault.accounts[type]?.[accountId]?.address?.toLowerCase() ===
            owner &&
          (!token ||
            store
              .getState()
              .vault.accountAssets[type]?.[accountId]?.ethereum?.includes(
                token
              ));
        if (targets.native.has(owner)) {
          this.receiptBalanceRefresh.schedule(
            `${keyPrefix}native`,
            block,
            async (current, signal) =>
              this.withReceiptReadProvider(
                signal,
                network,
                async (readProvider) => {
                  if (!isCurrentRead(current)) return;
                  const latestRead = this.beginTargetedBalanceRead(
                    `${keyPrefix}native`
                  );
                  let raw;
                  try {
                    const head = await currentBlock(readProvider, signal);
                    if (!isCurrentRead(current)) return;
                    raw = await readProvider.getBalance(account.address, head);
                  } catch (error) {
                    headRead = undefined;
                    throw error;
                  }
                  if (!isCurrentRead(current) || !latestRead()) return;
                  store.dispatch(
                    setAccountBalanceForNetwork({
                      balance: formatUnits(raw, 18),
                      id: accountId,
                      network,
                      type,
                    })
                  );
                }
              )
          );
        }
        if (!targets.owners.has(owner)) return;
        const assets = accountAssets[type]?.[accountId]?.ethereum || [];
        assets
          .filter(
            (token) =>
              token.chainId === network.chainId &&
              targets.tokens.has(token.contractAddress?.toLowerCase())
          )
          .forEach((token) => {
            const tokenKey = tokenBalanceKey(token);
            this.receiptBalanceRefresh.schedule(
              `${keyPrefix}${tokenKey}`,
              block,
              async (current, signal) =>
                this.withReceiptReadProvider(
                  signal,
                  network,
                  async (readProvider) => {
                    if (!isCurrentRead(current, token)) return;
                    const latestRead = this.beginTargetedBalanceRead(
                      `${keyPrefix}${tokenKey}`
                    );
                    let balance;
                    try {
                      const head = await currentBlock(readProvider, signal);
                      if (!isCurrentRead(current, token)) return;
                      balance = await readTrackedTokenBalance(
                        readProvider,
                        account.address,
                        token,
                        head
                      );
                    } catch (error) {
                      headRead = undefined;
                      throw error;
                    }
                    if (!isCurrentRead(current, token) || !latestRead()) return;
                    const latest =
                      store.getState().vault.accountAssets[type]?.[accountId]
                        ?.ethereum || [];
                    store.dispatch(
                      setAccountAssets({
                        accountId,
                        accountType: type,
                        property: 'ethereum',
                        // Merge against latest state: never restore removed tokens or
                        // another concurrent token's old balance/metadata.
                        value: latest.map((asset) =>
                          asset === token ? { ...asset, ...balance } : asset
                        ),
                      })
                    );
                  }
                )
            );
          });
      });
    });
  }

  private async withReceiptReadProvider<T>(
    signal: AbortSignal,
    network: INetwork,
    read: (provider: CustomJsonRpcProvider) => Promise<T>,
    capabilityProvider?: CustomJsonRpcProvider
  ): Promise<T> {
    const selected = store.getState().vault.activeNetwork;
    const shared = (
      capabilityProvider as
        | (CustomJsonRpcProvider & {
            readonly readCapabilities?: ReturnType<
              typeof this.rpcReadCapabilities.get
            >;
          })
        | undefined
    )?.readCapabilities;
    const capabilities =
      shared?.url === network.url &&
      capabilityProvider?._getConnection().url === network.url &&
      selected.chainId === network.chainId &&
      selected.url === network.url &&
      selected.kind === network.kind &&
      selected.slip44 === network.slip44
        ? shared
        : this.rpcReadCapabilities.get(String(network.chainId), network.url);
    const provider = new CustomJsonRpcProvider(
      signal,
      network.url,
      network.chainId,
      {
        capabilities,
      }
    );
    let disposed = false;
    const dispose = () => {
      if (!disposed) {
        disposed = true;
        provider.destroy();
      }
    };
    signal.addEventListener('abort', dispose, { once: true });
    try {
      return await read(provider);
    } finally {
      signal.removeEventListener('abort', dispose);
      dispose();
    }
  }

  private async reconcileLocalPendingEvmSmartAccountTransactions(
    accountInfo: { id: number; type: KeyringAccountType },
    chainId: number,
    forceRefresh = false
  ) {
    const generation = this.walletSessionGeneration;
    const networkGeneration = this.networkRequestGeneration;
    const scope = getWalletNavigationScope();
    const isCurrent = () => {
      const currentScope = getWalletNavigationScope();
      return (
        generation === this.walletSessionGeneration &&
        networkGeneration === this.networkRequestGeneration &&
        !this.clearingActivity &&
        currentScope.account === scope.account &&
        currentScope.network === scope.network
      );
    };
    const chainTxs =
      store.getState().vault.accountTransactions[accountInfo.type]?.[
        accountInfo.id
      ]?.ethereum?.[chainId];
    if (!Array.isArray(chainTxs)) {
      return;
    }

    const now = Date.now();
    const lastCheck = (tx: { hash?: string }) =>
      this.pendingEvmReceiptChecks.get(
        `${chainId}:${tx.hash!.toLowerCase()}`
      ) || 0;
    const pendingSmartAccountTxs = chainTxs
      .filter(
        (tx: IEvmTransactionResponse | any) =>
          tx?.hash && tx?.smartAccountExecutionFrom && !isTransactionInBlock(tx)
      )
      .filter((tx) => forceRefresh || now - lastCheck(tx) >= 30_000)
      .sort((a, b) => lastCheck(a) - lastCheck(b))
      .slice(0, 5);

    for (const tx of pendingSmartAccountTxs) {
      if (!isCurrent()) return;
      const txHash = tx.hash.toLowerCase();
      const checkKey = `${chainId}:${txHash}`;
      const lastCheckedAt = this.pendingEvmReceiptChecks.get(checkKey) || 0;
      if (!forceRefresh && now - lastCheckedAt < 30_000) {
        continue;
      }
      this.pendingEvmReceiptChecks.set(checkKey, now);

      const directTx = await this.getEvmTransactionFromProvider(tx.hash);
      if (!isCurrent()) return;
      if (directTx && isTransactionInBlock(directTx)) {
        await this.updateTrackedEvmTransactionCopies(
          tx.hash,
          chainId,
          directTx
        );
      }
    }
  }

  // Clean up all active polls (called when wallet locks)
  private stopAllRapidPolling() {
    this.receiptBalanceRefresh.cancel();
    this.targetedBalanceVersions.clear();
    this.targetedBalanceEvictions += 1;
    this.nativeBalanceRevision += 1;
    this.activeRapidPolls.forEach((timeoutId) => clearTimeout(timeoutId));
    this.activeRapidPolls.clear();
    console.log('[RapidPoll] Stopped all rapid polling');
  }

  private handleStateChange(
    events: { method: PaliEvents | PaliSyscoinEvents; params: any }[]
  ) {
    const controller = getController();
    events.forEach((event: { method: PaliEvents; params: any }) => {
      controller.dapp.handleStateChange(event.method, event);
    });
  }
  private handleNetworkChangeError = (reason: any) => {
    const { activeNetwork } = store.getState().vault;
    const { networkTarget } = store.getState().vaultGlobal;

    console.error('Network change error:', reason);
    console.error('Error type:', typeof reason);
    if (reason) {
      console.error('Error structure:', {
        hasResponse: !!reason.response,
        hasData: !!reason.data,
        hasMessage: !!reason.message,
        hasError: !!reason.error,
        responseData: reason.response?.data,
        errorMessage: reason.message,
      });
    }

    // Check if this is a cancellation error - if so, ignore it
    if (
      reason === NETWORK_CHANGE_CANCELLED_ERROR ||
      (reason && reason.message === NETWORK_CHANGE_CANCELLED_ERROR) ||
      (reason && typeof reason === 'string' && reason.includes('cancelled')) ||
      (reason &&
        reason.message &&
        reason.message.includes('Cancel by network changing'))
    ) {
      console.log('Network change was cancelled, ignoring error');
      // Don't set error state or dispatch error action
      return;
    }

    let errorMessage = `Failed to switch to ${
      networkTarget?.label || activeNetwork.label
    }`;

    // Try to extract the actual error message from various error structures
    if (reason) {
      // Check for API response error (like from Infura)
      if (reason.response?.data?.message) {
        errorMessage = reason.response.data.message;
      } else if (reason.response?.data?.error?.message) {
        errorMessage = reason.response.data.error.message;
      } else if (
        reason.response?.data &&
        typeof reason.response?.data === 'string'
      ) {
        // Handle plain text responses (like "project ID does not have access to this network")
        errorMessage = reason.response.data;
      } else if (reason.data?.message) {
        errorMessage = reason.data.message;
      } else if (reason.error?.message) {
        errorMessage = reason.error.message;
      } else if (reason.message) {
        // Standard Error object - extract the meaningful part
        const msg = reason.message;

        // Look for JSON parsing errors that might contain the actual message
        // Match patterns like: Unexpected token 'p', "project ID..." is not valid JSON
        const jsonErrorMatch = msg.match(
          /Unexpected token\s*'.*?',\s*"([^"]+)"\s*.*?is not valid JSON/i
        );
        if (jsonErrorMatch && jsonErrorMatch[1]) {
          errorMessage = jsonErrorMatch[1];
        } else {
          // Also try to match simpler patterns
          const simpleMatch = msg.match(/"([^"]+)"\s*is not valid JSON/i);
          if (simpleMatch && simpleMatch[1]) {
            errorMessage = simpleMatch[1];
          } else {
            // Remove error prefixes
            errorMessage = msg
              .replace(/^Error:\s*/i, '')
              .replace(/^Error\s+/i, '')
              .trim();
          }
        }
      } else if (typeof reason === 'string') {
        errorMessage = reason;
      }
    }

    console.log('Final error message to display:', errorMessage);

    store.dispatch(setStoreError(errorMessage));
    store.dispatch(switchNetworkError());

    // Don't automatically reset network status for polling errors
    // Keep the error state so the status indicator stays red
    // Users can click on it to go to the error page and retry manually
  };

  private async configureNetwork(
    network: INetwork,
    isCurrent: () => boolean = () => true
  ): Promise<{
    error?: any;
    success: boolean;
  }> {
    try {
      // setSignerNetwork will validate the network when setting up the provider
      const { success } = await this.setSignerNetwork(network, isCurrent);
      if (!isCurrent()) throw new Error(NETWORK_CHANGE_CANCELLED_ERROR);

      if (success) {
        return { success, error: null };
      }

      return {
        success: false,
        error: new Error('Failed to configure network'),
      };
    } catch (error) {
      console.error('configureNetwork error:', error);
      return { success: false, error };
    }
  }

  private bindMethods() {
    const proto = Object.getPrototypeOf(this);
    for (const key of Object.getOwnPropertyNames(proto)) {
      // Skip constructor and getters to avoid evaluating them during binding
      if (key === 'constructor') continue;

      // Get property descriptor to check if it's a getter
      const descriptor = Object.getOwnPropertyDescriptor(proto, key);
      if (descriptor && descriptor.get) {
        // Skip getters - they should not be bound
        continue;
      }

      // Only bind actual methods
      if (typeof this[key] === 'function') {
        this[key] = this[key].bind(this);
      }
    }
  }

  private createCancellablePromise<T>(
    executor: (
      resolve: (value: T) => void,
      reject: (reason?: any) => void
    ) => void
  ): { cancel: () => void; promise: Promise<T> } {
    let cancel = () => {
      // no-op
    };
    const promise: Promise<T> = new Promise((resolve, reject) => {
      cancel = () => {
        reject(NETWORK_CHANGE_CANCELLED_ERROR);
      };
      executor(resolve, reject);
    });

    return { promise, cancel };
  }
  private setActiveNetworkLogic = async (
    network: INetwork,
    resolve: (value: {
      chainId: string;
      isBitcoinBased: boolean;
      network: INetwork;
      networkVersion: number;
    }) => void,
    reject: (reason?: any) => void,
    isCurrent: () => boolean = () => true
  ) => {
    if (!isCurrent()) {
      reject(new Error(NETWORK_CHANGE_CANCELLED_ERROR));
      return;
    }
    // Always dispatch startSwitchNetwork to ensure we're in the correct state
    store.dispatch(startSwitchNetwork(network));

    // Quality measurements belong to the provider and vault that produced them.
    const currentNetwork = store.getState().vault.activeNetwork;
    if (
      currentNetwork &&
      (currentNetwork.kind !== network.kind ||
        currentNetwork.chainId !== network.chainId ||
        currentNetwork.url !== network.url ||
        currentNetwork.slip44 !== network.slip44)
    ) {
      store.dispatch(resetNetworkQualityForNewNetwork());
    } else {
      // Same provider - preserve recent quality across reconnects or metadata edits.
      store.dispatch(clearNetworkQualityIfStale());
    }

    const isBitcoinBased = network.kind === INetworkType.Syscoin;
    try {
      const { success, error } = await this.configureNetwork(
        network,
        isCurrent
      );
      if (!isCurrent()) throw new Error(NETWORK_CHANGE_CANCELLED_ERROR);
      const chainId = network.chainId.toString(16);
      const networkVersion = network.chainId;

      if (success) {
        resolve({
          chainId,
          isBitcoinBased,
          network,
          networkVersion,
        });
      } else {
        // If there's an error from configureNetwork, use it; otherwise use a generic message
        const errorToReject =
          error ||
          new Error(
            'Failed to configure network - please check your connection'
          );
        reject(errorToReject);
      }
    } catch (error) {
      // Propagate the actual error instead of replacing it
      reject(error);
    }
  };
  private async handleNetworkChangeSuccess(
    network: INetwork,
    syncUpdates = false,
    previousSlip44: number | null = null,
    isCurrent: () => boolean = () => true
  ) {
    const assertCurrent = () => {
      if (!isCurrent()) throw new Error(NETWORK_CHANGE_CANCELLED_ERROR);
    };
    assertCurrent();
    const isBitcoinBased = network.kind === INetworkType.Syscoin;

    const { activeAccount } = store.getState().vault;
    const activeSlip44 = store.getState().vaultGlobal.activeSlip44;
    console.log(
      '[MainController] Network switch success - replacing vault state from keyring:',
      {
        slip44: activeSlip44,
        networkChainId: network.chainId,
        activeAccount: {
          id: activeAccount.id,
          type: activeAccount.type,
        },
      }
    );

    // Complete state replacement from keyring - this syncs everything automatically:
    // - activeAccount (id + type)
    // - activeNetwork
    // - all accounts
    // - network configuration
    // - isBitcoinBased (derived from activeChain)
    if (store.getState().vault.activeNetwork !== network) {
      store.dispatch(setNetworkChange({ activeNetwork: network }));
    }

    // Invalidate network-dependent provider responses before reconciliation or
    // notifications can trigger dapp reads against the newly active network.
    clearProviderCache();
    const dappStateChanged =
      await this.ensureActiveAccountCompatibleWithNetwork(network);
    assertCurrent();

    const historySaveScope = isBitcoinBased
      ? undefined
      : this.capturePostSwitchHistoryScope(isCurrent);
    // Dispatch success immediately to prevent getting stuck in "switching" state
    store.dispatch(switchNetworkSuccess());

    // External approvals need a persistence barrier, but not a full sequential
    // wallet save. Commit the active vault and only include global state when
    // activeSlip44 or dapp connections changed, using one storage operation.
    if (!syncUpdates) {
      const hadPendingWalletSave = Boolean(this.saveTimeout);
      this.clearWalletSaveTimeout();
      this.isNetworkSwitchMainStateDirty =
        this.isNetworkSwitchMainStateDirty ||
        previousSlip44 !== activeSlip44 ||
        dappStateChanged ||
        hadPendingWalletSave;
      // The persistence guard first runs under the mutex immediately before
      // the vault snapshot. Capture once so the post-ACK guard cannot replace it.
      const isCurrentAtSnapshot = () => {
        if (!isCurrent()) return false;
        historySaveScope?.captureSubmittedHistory();
        return true;
      };
      try {
        await persistCommittedWalletState(
          this.isNetworkSwitchMainStateDirty,
          false,
          isCurrentAtSnapshot
        );
        assertCurrent();
        this.isNetworkSwitchMainStateDirty = false;
      } catch (error) {
        // Keep the main state dirty across retries. This is necessary when an
        // earlier attempt removed incompatible dapps in memory but failed to
        // persist them; a later retry must still include the main state.
        if (isCurrent()) this.isNetworkSwitchMainStateDirty = true;
        throw error;
      }
    }

    // A same-scope read can commit after the switch snapshot is submitted
    // and before storage acknowledges it. Cover that change now, or leave
    // one obligation for the first changed history commit after the barrier.
    if (historySaveScope?.isCurrent()) {
      const { isCurrent: isCurrentHistory, historyChanged } = historySaveScope;
      if (historyChanged())
        this.schedulePostSwitchHistorySave(isCurrentHistory);
      else this.postSwitchHistorySave = isCurrentHistory;
    }

    // Notify about network change (notification manager handles validation)
    notificationManager.notifyNetworkChange(network);

    // Execute updates synchronously if requested, otherwise with a small delay
    if (syncUpdates) {
      try {
        await this.setFiat();
        assertCurrent();
        await this.getLatestUpdateForCurrentAccount(false);
        assertCurrent();
      } finally {
        if (isCurrent())
          await this.saveWalletState(NETWORK_SWITCH_AFTER_UPDATES, false, true);
      }
      // Don't throw error here - let the UI handle the network status
    } else {
      // Use Promise to ensure these operations complete even if popup closes
      Promise.resolve().then(async () => {
        if (!isCurrent()) return;
        try {
          await this.setFiat();
          if (!isCurrent()) return;
          await this.getLatestUpdateForCurrentAccount(false, true);
        } catch (error) {
          console.error(
            '[MainController] Failed to update after network change:',
            error
          );
          // Don't change network status here - it's already set to success
          // The error is just for balance updates, not the network switch itself
        } finally {
          if (isCurrent()) this.saveWalletState(NETWORK_SWITCH_AFTER_UPDATES);
        }
      });
    }

    assertCurrent();
    // Skip dapp notifications during startup
    if (this.isStartingUp) {
      console.log(
        '[MainController] Skipping network change dapp notifications during startup'
      );
      return;
    }
    // Re-read after setNetworkChange/keyring activation. Slip44 switches can replace
    // the vault state, so the pre-switch activeAccount reference may no longer exist.
    const { accounts, activeAccount: currentActiveAccount } =
      store.getState().vault;
    const activeAccountData =
      accounts[currentActiveAccount.type]?.[currentActiveAccount.id];
    this.handleStateChange([
      {
        method: PaliEvents.chainChanged,
        params: {
          chainId: `0x${network.chainId.toString(16)}`,
          networkVersion: network.chainId,
          isBitcoinBased,
        },
      },
      {
        method: PaliEvents.isBitcoinBased,
        params: { isBitcoinBased },
      },
      {
        method: PaliSyscoinEvents.blockExplorerChanged,
        params: isBitcoinBased ? network.url : null,
      },
    ]);

    if (!activeAccountData?.address) {
      console.warn(
        '[MainController] Skipping account change notification after network switch because active account data is missing',
        currentActiveAccount
      );
      return;
    }

    if (isBitcoinBased) {
      this.handleStateChange([
        {
          method: PaliEvents.xpubChanged,
          params: activeAccountData.xpub ?? null,
        },
        {
          method: PaliEvents.accountsChanged,
          params: [activeAccountData.address],
        },
      ]);
    } else {
      this.handleStateChange([
        {
          method: PaliEvents.xpubChanged,
          params: null,
        },
        {
          method: PaliEvents.accountsChanged,
          params: [activeAccountData.address],
        },
      ]);
    }
    // Don't dispatch success here - let getLatestUpdateForCurrentAccount handle it
    // after verifying the network actually works
  }
  // Transaction utilities from sysweb3-utils (previously from ControllerUtils)
  private txUtils = txUtils();

  private async verifySyscoinPsbt(
    psbtData: any,
    read: ReturnType<typeof createOwnedUtxoBlockbookRead>,
    onFundingProgress?: (completed: number, total: number) => void
  ) {
    read.assertCurrent();
    const activeNetwork = store.getState().vault.activeNetwork;
    const verified = await verifyPsbtEnvelope(
      activeNetwork,
      psbtData,
      read,
      read.assertCurrent,
      onFundingProgress,
      async (transactionHex) => {
        const id = psbtData?.sentryFeeAuthorization;
        if (!id) throw new Error('SENTRY_FEE_AUTHORIZATION_REQUIRED');
        const sentry = await this.getSentryController();
        read.assertCurrent();
        return sentry.getFeeParents(id, transactionHex);
      }
    );
    return verified;
  }

  public async prepareSentryFeePsbt(
    psbtData: any,
    origin: string,
    signOnly = true
  ) {
    const psbt = PsbtUtils.fromPali(
      psbtData,
      store.getState().vault.activeNetwork
    );
    if (!isSentryTransactionVersion(psbt.version)) return undefined;
    if (!signOnly)
      throw new Error(
        'Sentry operations require sys_sign for fee inputs and submission through the node-management service.'
      );
    const transactionHex = Buffer.from(
      psbt.data.globalMap.unsignedTx.toBuffer()
    ).toString('hex');
    return (await this.getSentryController()).prepareFeePsbt(
      transactionHex,
      origin
    );
  }

  private async verifySentryFeePsbt(
    psbt: any,
    authorizationId: string | undefined,
    lifetime: SentryRequestLifetime
  ) {
    if (!isSentryTransactionVersion(psbt.version)) return undefined;
    if (!authorizationId)
      throw new Error(
        'SENTRY_FEE_AUTHORIZATION_REQUIRED: Authorize this Sentry operation in Pali before signing its network fee.'
      );
    const transactionHex = Buffer.from(
      psbt.data.globalMap.unsignedTx.toBuffer()
    ).toString('hex');
    return (await this.getSentryController()).reviewFeePsbt(
      authorizationId,
      transactionHex,
      lifetime
    );
  }

  private getSentryCollateralScope() {
    const { vault } = store.getState();
    if (
      !vault.isBitcoinBased ||
      vault.activeNetwork.kind !== INetworkType.Syscoin
    )
      return undefined;
    if (
      !Object.values(SENTRY_NETWORKS).some(
        (network) => network.chainId === vault.activeNetwork.chainId
      )
    )
      return undefined;
    const rootPublicIdentity = vault.accounts.HDAccount?.[0]?.xpub;
    if (!rootPublicIdentity) return undefined;
    const network = getSentryNetwork(vault.activeNetwork);
    return {
      walletIdentity: rootPublicIdentity,
      genesisHash: SENTRY_NETWORKS[network].genesisHash,
    };
  }

  private async getProtectedSentryOutpoints() {
    const scope = this.getSentryCollateralScope();
    return scope ? getSentryCollateralReservations(scope) : [];
  }

  private async assertNoSentryCollateralInputs(
    psbtOrResolve:
      | { txInputs: { hash: Uint8Array; index: number }[] }
      | (() => { txInputs: { hash: Uint8Array; index: number }[] }),
    authorizedCollateralInput?: { txid: string; vout: number }
  ) {
    const reservations = await this.getProtectedSentryOutpoints();
    const protectedIds = new Set(
      reservations
        .filter(
          ({ txid, vout }) =>
            txid !== authorizedCollateralInput?.txid ||
            vout !== authorizedCollateralInput.vout
        )
        .map(({ txid, vout }) => `${txid}:${vout}`)
    );
    if (!protectedIds.size) return;
    const psbt =
      typeof psbtOrResolve === 'function' ? psbtOrResolve() : psbtOrResolve;
    if (
      psbt.txInputs.some(({ hash, index }) =>
        protectedIds.has(
          `${Buffer.from(hash).reverse().toString('hex')}:${index}`
        )
      )
    )
      throw new Error(
        'This transaction spends protected Sentry Node collateral. Unlock it explicitly in Sentry settings only if you intend to stop the node.'
      );
  }

  private async findSentryWalletAuthority(
    address: string,
    scope: SentryWalletScope
  ) {
    const signing = this.captureUtxoSigningContext();
    const assertCurrent = () => {
      signing.assertCurrent();
      if (this.captureSentryWalletScope().identity !== scope.identity)
        throw new Error('Sentry wallet context changed');
    };
    assertCurrent();
    const { vault } = store.getState();
    const selectedAccount =
      vault.accounts[signing.context.account.type]?.[
        signing.context.account.id
      ];
    const hasPrivateMaterial =
      [KeyringAccountType.HDAccount, KeyringAccountType.Imported].includes(
        signing.context.account.type
      ) &&
      typeof selectedAccount?.xprv === 'string' &&
      selectedAccount.xprv.length > 0;
    const activeNetwork = { ...vault.activeNetwork };
    const config = getNetworkConfig(
      activeNetwork.slip44,
      activeNetwork.currency
    );
    const network =
      activeNetwork.slip44 === 1
        ? config.networks.testnet
        : config.networks.mainnet;
    const imported =
      signing.context.account.type === KeyringAccountType.Imported;
    const singleAddress =
      imported &&
      signing.context.account.xpub === signing.context.account.address;
    const response = singleAddress
      ? undefined
      : await syscoinjs.utils.fetchBackendAccount(
          activeNetwork.url,
          signing.context.account.xpub,
          'tokens=derived&details=tokens',
          true
        );
    assertCurrent();
    if (!singleAddress && (!response || !Array.isArray(response.tokens)))
      throw new Error('Cannot verify the wallet address paths');
    const addressScope = {
      account: signing.context.account,
      accountId: signing.context.account.id,
      imported,
      slip44: signing.context.slip44,
      network,
    };
    const { findSentryWalletPath } = await import(
      /* webpackChunkName: "sentry-wallet-authority" */ 'utils/sentry/walletAuthority'
    );
    assertCurrent();
    const path = findSentryWalletPath(
      address,
      response?.tokens?.map((token: any) => token.path) || [],
      addressScope
    );
    return { path, addressScope, signing, assertCurrent, hasPrivateMaterial };
  }

  private async canSignSentryWalletAuthority(
    address: string,
    scope: SentryWalletScope
  ) {
    const resolved = await this.findSentryWalletAuthority(address, scope);
    if (!resolved.hasPrivateMaterial) return false;
    if (resolved.path !== undefined) return true;
    const { canDeferSentryWifMatch } = await import(
      /* webpackChunkName: "sentry-wallet-authority" */ 'utils/sentry/walletAuthority'
    );
    resolved.assertCurrent();
    return canDeferSentryWifMatch(address, resolved.addressScope);
  }

  private async ownsSentryCollateral(
    outpoint: { txid: string; vout: number },
    scope: SentryWalletScope
  ) {
    const activeNetwork = store.getState().vault.activeNetwork;
    const raw = await this.txUtils.getRawTransaction(
      activeNetwork.url,
      outpoint.txid
    );
    const transaction = syscoinjs.utils.bitcoinjs.Transaction.fromHex(
      typeof raw === 'string' ? raw : raw?.hex
    );
    if (
      transaction.getId() !== outpoint.txid ||
      !transaction.outs[outpoint.vout]
    )
      throw new Error('Cannot verify registered collateral transaction');
    const config = getNetworkConfig(
      activeNetwork.slip44,
      activeNetwork.currency
    );
    const network =
      activeNetwork.slip44 === 1
        ? config.networks.testnet
        : config.networks.mainnet;
    let address: string;
    try {
      address = syscoinjs.utils.bitcoinjs.address.fromOutputScript(
        transaction.outs[outpoint.vout].script,
        network
      );
    } catch {
      return false;
    }
    const resolved = await this.findSentryWalletAuthority(address, scope);
    resolved.assertCurrent();
    return resolved.path !== undefined;
  }

  private async resolveSentryWalletAuthority(
    params: { address: string; password: string },
    scope: SentryWalletScope,
    purpose: 'management' | 'voting' = 'management'
  ) {
    const resolved = await this.findSentryWalletAuthority(
      params.address,
      scope
    );
    const { canDeferSentryWifMatch, deriveSentryWalletAuthority } =
      await import(
        /* webpackChunkName: "sentry-wallet-authority" */ 'utils/sentry/walletAuthority'
      );
    resolved.assertCurrent();
    if (!resolved.hasPrivateMaterial)
      throw new Error('Selected wallet has no private Sentry authority key');
    if (
      resolved.path === undefined &&
      !canDeferSentryWifMatch(params.address, resolved.addressScope)
    )
      throw new Error('Selected wallet does not own this Sentry authority');
    const account = resolved.signing.context.account;
    if (
      ![KeyringAccountType.HDAccount, KeyringAccountType.Imported].includes(
        account.type
      )
    )
      throw new Error(
        'Sentry authority signing with hardware accounts is not supported'
      );
    const privateKey = await this.getPrivateKeyByAccountId(
      account.id,
      account.type,
      params.password
    );
    resolved.assertCurrent();
    return deriveSentryWalletAuthority(
      params.address,
      resolved.path ?? null,
      privateKey,
      resolved.addressScope,
      purpose
    );
  }

  private assertOrdinaryUtxoInputsCurrent(
    psbt: { txInputs: Parameters<typeof createUtxoAcknowledgedInputs>[0] },
    context: IUtxoSigningContext
  ) {
    const { vault, vaultGlobal } = store.getState();
    if (vaultGlobal.activeSlip44 !== context.slip44)
      throw new Error(UTXO_SIGNING_CONTEXT_CHANGED);
    const history =
      vault.accountTransactions?.[context.account.type]?.[context.account.id];
    assertNoRecentAcknowledgedInputOverlap(
      psbt.txInputs,
      history?.syscoin,
      {
        accountXpub: context.account.xpub,
        chainId: context.chainId,
        networkUrl: context.rpcUrl,
      },
      Date.now(),
      history?.utxoActivityReset?.[context.chainId]?.acknowledgements
    );
  }

  private async withOwnedUtxoRead<T>(
    scope: UtxoBlockbookReadScope,
    assertCurrent: () => void,
    operation: (
      read: ReturnType<typeof createOwnedUtxoBlockbookRead>
    ) => Promise<T>,
    approvalSignal?: AbortSignal
  ): Promise<T> {
    return this.withUtxoReadOwner(
      assertCurrent,
      (signal) =>
        withWalletBackend(scope.url, async () => {
          const read = createOwnedUtxoBlockbookRead(
            scope,
            signal,
            assertCurrent,
            globalThis.fetch.bind(globalThis)
          );
          const result = await operation(read);
          read.assertCurrent();
          return result;
        }),
      approvalSignal,
      scope.kind === 'wallet' ? scope.url : undefined
    );
  }

  private yieldUtxoPolling(url: string, signal?: AbortSignal): () => void {
    const operation = { url, signal };
    const spends = (this.activeUtxoSpends ??= new Set());
    spends.add(operation);
    return () => spends.delete(operation);
  }

  private async withUtxoReadOwner<T>(
    assertCurrent: () => void,
    operation: (signal: AbortSignal) => Promise<T>,
    approvalSignal?: AbortSignal,
    spendUrl?: string
  ): Promise<T> {
    assertCurrent();
    const controller = new AbortController();
    const abort = () => controller.abort();
    approvalSignal?.addEventListener('abort', abort, { once: true });
    if (approvalSignal?.aborted) abort();
    (this.activeUtxoReads ??= new Set()).add(controller);
    const resumePolling = spendUrl
      ? this.yieldUtxoPolling(spendUrl, controller.signal)
      : undefined;
    try {
      const result = await operation(controller.signal);
      assertCurrent();
      return result;
    } catch (error) {
      assertCurrent();
      throw error;
    } finally {
      resumePolling?.();
      this.activeUtxoReads.delete(controller);
      approvalSignal?.removeEventListener('abort', abort);
      controller.abort();
    }
  }

  private utxoRecordOwner(
    network: INetwork,
    account: IUtxoSigningContext['account']
  ) {
    const coin = coins.find(
      (entry) =>
        (entry.chainId ?? entry.slip44) === network.chainId &&
        entry.slip44 === network.slip44 &&
        entry.coinShortcut.toLowerCase() === network.currency?.toLowerCase()
    );
    const registered =
      store.getState().vaultGlobal.networks?.syscoin?.[network.chainId];
    if (
      !coin?.hashGenesisBlock ||
      !resolvePinnedUtxoBackendChain(network, registered)
    )
      throw new Error(
        'Verify this UTXO network before submitting a transaction'
      );
    return Object.freeze({
      chainId: network.chainId,
      slip44: network.slip44,
      genesisHash: coin.hashGenesisBlock,
      account: Object.freeze({
        id: account.id,
        type: account.type,
        xpub: account.xpub,
      }),
    });
  }

  private captureUtxoSigningContext(
    expected?: IUtxoSigningContext,
    authority?: UtxoDappSigningAuthority
  ) {
    this.assertWalletReadyForSigning();
    const generation = this.walletSessionGeneration;
    const networkGeneration = this.networkRequestGeneration;
    const keyring = this.getActiveKeyring();
    const { vault, vaultGlobal } = store.getState();
    const { currency } = vault.activeNetwork;
    const pin = resolvePinnedUtxoBackendChain(
      vault.activeNetwork,
      vaultGlobal.networks?.syscoin?.[vault.activeNetwork.chainId]
    );
    const selected = { ...vault.activeAccount };
    const account = vault.accounts[selected.type]?.[selected.id];
    if (!vault.isBitcoinBased || !account)
      throw new Error(UTXO_SIGNING_CONTEXT_CHANGED);
    const context: IUtxoSigningContext = {
      account: {
        id: selected.id,
        type: selected.type,
        address: account.address,
        xpub: account.xpub,
      },
      chainId: vault.activeNetwork.chainId,
      kind: vault.activeNetwork.kind,
      rpcUrl: vault.activeNetwork.url,
      slip44: vaultGlobal.activeSlip44,
    };
    const matches = (value: IUtxoSigningContext) =>
      value &&
      value.account?.id === context.account.id &&
      value.account?.type === context.account.type &&
      value.account?.address === context.account.address &&
      value.account?.xpub === context.account.xpub &&
      value.chainId === context.chainId &&
      value.kind === context.kind &&
      value.rpcUrl === context.rpcUrl &&
      value.slip44 === context.slip44;
    if (expected && !matches(expected))
      throw new Error(UTXO_SIGNING_CONTEXT_CHANGED);
    const { assertCurrent: authorize, signal: approvalSignal } =
      authority ?? {};
    if (
      authority &&
      (typeof authorize !== 'function' ||
        typeof approvalSignal?.aborted !== 'boolean' ||
        typeof approvalSignal.addEventListener !== 'function' ||
        typeof approvalSignal.removeEventListener !== 'function')
    )
      throw new Error(UTXO_SIGNING_CONTEXT_CHANGED);
    const assertCurrent = () => {
      const result: unknown = authorize?.();
      if (result !== undefined) {
        void Promise.resolve(result).catch(() => undefined);
        throw new Error(UTXO_SIGNING_CONTEXT_CHANGED);
      }
      try {
        this.assertWalletReadyForSigning();
        this.assertCurrentWalletSession(generation, keyring);
      } catch {
        throw new Error(UTXO_SIGNING_CONTEXT_CHANGED);
      }
      const current = store.getState();
      const currentAccount =
        current.vault.accounts[selected.type]?.[selected.id];
      if (
        approvalSignal?.aborted ||
        !current.vault.isBitcoinBased ||
        current.vault.activeAccount.id !== selected.id ||
        current.vault.activeAccount.type !== selected.type ||
        currentAccount?.address !== context.account.address ||
        currentAccount?.xpub !== context.account.xpub ||
        current.vault.activeNetwork.chainId !== context.chainId ||
        current.vault.activeNetwork.kind !== context.kind ||
        current.vault.activeNetwork.url !== context.rpcUrl ||
        current.vault.activeNetwork.currency !== currency ||
        resolvePinnedUtxoBackendChain(
          current.vault.activeNetwork,
          current.vaultGlobal.networks?.syscoin?.[context.chainId]
        ) !== pin ||
        current.vaultGlobal.activeSlip44 !== context.slip44
      )
        throw new Error(UTXO_SIGNING_CONTEXT_CHANGED);
    };
    const walletReviewScope = JSON.stringify([
      generation,
      networkGeneration,
      pin,
      currency,
      context,
    ]);
    const assertWalletReviewCurrent = () => {
      assertCurrent();
      if (networkGeneration !== this.networkRequestGeneration)
        throw new Error(UTXO_SIGNING_CONTEXT_CHANGED);
    };
    const assertSoftwareSpend = (
      inputScripts: readonly Uint8Array[],
      outputs: readonly { script: Uint8Array }[] = []
    ) => {
      assertWalletReviewCurrent();
      const current = store.getState().vault;
      if (current.activeNetwork.slip44 !== context.slip44)
        throw new Error(UTXO_SIGNING_CONTEXT_CHANGED);
      const selectedAccount = current.accounts[selected.type]?.[selected.id];
      // Match the SDK's actual device route, never the submitted device flags.
      if (
        selected.type !== KeyringAccountType.Ledger &&
        selected.type !== KeyringAccountType.Trezor &&
        selectedAccount?.isLedgerWallet !== true &&
        selectedAccount?.isTrezorWallet !== true
      ) {
        const paymentNetwork = p2mrPaymentNetwork(context);
        const ordinaryInputs = inputScripts.filter((script) => {
          if (
            !paymentNetwork ||
            !isP2MRScript(script) ||
            selected.type !== KeyringAccountType.Imported ||
            !selectedAccount?.address ||
            (paymentNetwork === 'regtest' &&
              selectedAccount.paymentSuite !== 'regtest-shrincs')
          )
            return true;
          const decoded = syscoinjs.utils.bitcoinjs.address.fromBech32(
            selectedAccount.address
          );
          return (
            decoded.version !== 2 ||
            decoded.prefix !==
              p2mrPaymentParameters(paymentNetwork).encoding.bech32Hrp ||
            !Buffer.from(decoded.data).equals(Buffer.from(script.subarray(2)))
          );
        });
        assertUtxoSoftwareSpend(context, [
          ...ordinaryInputs,
          ...outputs
            .map(({ script }) => script)
            .filter((script) => !paymentNetwork || !isP2MRScript(script)),
        ]);
      }
    };
    assertCurrent();
    return {
      context,
      assertCurrent,
      walletReviewScope,
      assertWalletReviewCurrent,
      assertSoftwareSpend,
      keyring,
      transactions: keyring.syscoinTransaction,
      withRead: <T>(
        operation: (
          read: ReturnType<typeof createOwnedUtxoBlockbookRead>
        ) => Promise<T>,
        readSignal?: AbortSignal
      ) =>
        this.withOwnedUtxoRead(
          {
            kind: 'wallet',
            url: context.rpcUrl,
            xpub: context.account.xpub,
            address: context.account.address,
          },
          assertWalletReviewCurrent,
          (read) =>
            operation(
              Object.freeze({
                ...read,
                allocateUtxoAddress: (
                  select: Parameters<
                    ReturnType<
                      UtxoSignedRecords['addressDiscovery']
                    >['allocateUtxoAddress']
                  >[0]
                ) => {
                  read.assertCurrent();
                  const owner = this.utxoRecordOwner(
                    vault.activeNetwork,
                    context.account
                  );
                  return this.getRetainedUtxoRecords()
                    .addressDiscovery(
                      { keyring, assertCurrent: read.assertCurrent },
                      owner
                    )
                    .allocateUtxoAddress(select);
                },
              })
            ),
          approvalSignal ?? readSignal
        ),
    };
  }

  public async signSyscoinPsbt(
    params: {
      expectedContext?: IUtxoSigningContext;
      isLedger?: boolean;
      isTrezor?: boolean;
      psbt: any;
      utxoFeeReview?: UtxoFeeReview;
    },
    dappAuthority?: UtxoDappSigningAuthority
  ) {
    const signing = this.captureUtxoSigningContext(
      params.expectedContext,
      dappAuthority
    );
    return this.signReviewedSyscoinPsbt(params, signing);
  }

  private async signReviewedSyscoinPsbt(
    params: Omit<
      Parameters<MainController['signSyscoinPsbt']>[0],
      'expectedContext'
    > & { verifyAvailableInputs?: boolean },
    signing: ReturnType<MainController['captureUtxoSigningContext']>,
    sdk: PsbtSigningPorts['sdk'] = signing.transactions,
    verifiedWitnessPsbt?: VerifiedSigningPsbt
  ) {
    const assertCurrent = signing.assertWalletReviewCurrent;
    const network = Object.freeze({ ...store.getState().vault.activeNetwork });
    const sentryScope = this.getSentryCollateralScope();
    let sentryController: Awaited<
      ReturnType<MainController['getSentryController']>
    >;
    const host: PsbtSigningPorts = {
      ledger: signing.context.account.type === KeyringAccountType.Ledger,
      network,
      sdk,
      assertCurrent,
      assertSoftwareSpend: signing.assertSoftwareSpend,
      assertUnprotected: async (resolve, check, authorizedCollateralInput) => {
        check();
        await this.assertNoSentryCollateralInputs(
          resolve,
          authorizedCollateralInput
        );
        check();
      },
      withSignatureRelease: (operation) =>
        sentryScope
          ? withSentryCollateralSignatureRelease(sentryScope, operation)
          : operation(() => undefined),
      fee: {
        verify: async (psbt, capability, check, signal) => {
          check();
          const fee = await this.verifySentryFeePsbt(
            psbt,
            capability as string,
            { assertCurrent: check, signal }
          );
          check();
          if (fee) {
            sentryController = await this.getSentryController();
            check();
          }
          return fee ?? null;
        },
        acquire: (psbt, capability, check) => {
          check();
          if (!sentryController)
            throw new Error('SENTRY_FEE_AUTHORIZATION_REQUIRED');
          return sentryController.beginFeeSigning(
            capability as string,
            Buffer.from(psbt.data.globalMap.unsignedTx.toBuffer()).toString(
              'hex'
            )
          );
        },
      },
    };
    signing.assertSoftwareSpend([]);
    return signing.withRead(async (read) => {
      const verified =
        verifiedWitnessPsbt ??
        (await this.verifySyscoinPsbt(params.psbt, read));
      assertCurrent();
      const confirmedHost = params.verifyAvailableInputs
        ? {
            ...host,
            sdk: {
              async signPSBT(input, signingRead) {
                await read.assertReviewedInputsAvailable(
                  utxoInputOutpoints(verified.psbt.txInputs)
                );
                return sdk.signPSBT(input, signingRead);
              },
            } satisfies PsbtSigningPorts['sdk'],
          }
        : host;
      return signVerifiedPsbt(confirmedHost, {
        psbt: PsbtUtils.toPali(verified.psbt),
        verified,
        review: params.utxoFeeReview ?? null,
        feeAuthorization: params.psbt?.sentryFeeAuthorization ?? null,
        read,
        signal: read.signal,
        assertCurrent,
      });
    });
  }

  // Add decodeRawTransaction method for PSBT/transaction details display
  public decodeRawTransaction = async (psbtOrHex: any, isRawHex = false) => {
    try {
      if (isRawHex) {
        this.assertWalletReadyForSigning();
        return this.getActiveKeyring().syscoinTransaction.decodeRawTransaction(
          psbtOrHex,
          true
        );
      }
      const signing = this.captureUtxoSigningContext();
      const decoded = signing.transactions.decodeRawTransaction(psbtOrHex);

      const {
        psbt: verifiedPsbt,
        summary,
        sentry,
      } = await signing.withRead(async (read) => {
        const verified = await this.verifySyscoinPsbt(psbtOrHex, read);
        const feeReview = await this.verifySentryFeePsbt(
          verified.psbt,
          psbtOrHex?.sentryFeeAuthorization,
          { assertCurrent: read.assertCurrent, signal: read.signal }
        );
        return { ...verified, sentry: feeReview };
      });
      if (
        !Array.isArray(decoded.vout) ||
        decoded.vout.length !== summary.outputValuesSatoshis.length
      ) {
        throw new Error('Decoded outputs do not match the PSBT');
      }
      const burn = bindVerifiedSyscoinBurn(
        verifiedPsbt.version,
        decoded.syscoin?.burn,
        summary.burnDestination
      );
      decoded.feeSatoshis = summary.feeSatoshis;
      signing.assertCurrent();
      if (sentry) decoded.sentry = sentry;
      decoded.vout.forEach((output: any, index: number) => {
        output.valueSatoshis = summary.outputValuesSatoshis[index];
      });
      if (decoded.syscoin) {
        if (burn) decoded.syscoin.burn = burn;
        decoded.syscoin.allocations = summary.assetAllocations.length
          ? { assets: summary.assetAllocations }
          : null;
        decoded.syscoin.inputAssets = summary.inputAssets;
      }

      return decoded;
    } catch (error) {
      console.error('Error decoding raw transaction:', error);
      throw new Error(`Failed to decode raw transaction: ${error.message}`);
    }
  };

  // Network status management
  public resetNetworkStatus(): void {
    store.dispatch(resetNetworkStatus());
  }

  // Initialize startup state when wallet is already unlocked
  public initializeStartupState(): void {
    if (this.isUnlocked()) {
      this.isStartingUp = true;
      setTimeout(() => {
        this.isStartingUp = false;
      }, 2000);
    }
  }

  // Wrapper methods for UI components to access provider functionality
  public getProviderStatus(): {
    errorMessage: string;
    isInCooldown: boolean;
    serverHasAnError: boolean;
  } {
    const provider = this.ethereumTransaction?.web3Provider;
    if (!provider) {
      return {
        isInCooldown: false,
        serverHasAnError: false,
        errorMessage: '',
      };
    }
    return {
      isInCooldown: provider.isInCooldown || false,
      serverHasAnError: provider.serverHasAnError || false,
      errorMessage: provider.errorMessage || '',
    };
  }

  // Native EOA quotes use one bounded read-only estimate for initial load and Retry.
  public async getFreshNativeEvmGasLimit(
    input: { data: string; from: string; to: string; value: string },
    expectedScope: IWalletNavigationScope
  ) {
    this.assertAssetMutationContext(expectedScope);
    const state = store.getState();
    const network = { ...state.vault.activeNetwork };
    const ref = { ...state.vault.activeAccount };
    const account = state.vault.accounts[ref.type]?.[ref.id];
    const transaction = {
      data: input?.data,
      from: input?.from,
      to: input?.to,
      value: input?.value,
    };
    if (
      state.vault.isBitcoinBased ||
      network.kind !== INetworkType.Ethereum ||
      account?.isSmartAccount ||
      transaction.data !== '0x' ||
      typeof transaction.from !== 'string' ||
      transaction.from.toLowerCase() !== account?.address?.toLowerCase() ||
      typeof transaction.to !== 'string' ||
      !/^0x[\da-f]{40}$/i.test(transaction.to) ||
      typeof transaction.value !== 'string' ||
      !/^0x[\da-f]{1,64}$/i.test(transaction.value)
    )
      throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    const read = this.captureFreshEvmRead(expectedScope);
    return read.run((provider) =>
      freshSdkGasEstimate(
        read.overrides,
        read.network,
        transaction,
        provider,
        read.assertCurrent
      )
    );
  }

  private async captureNativeEvmFeeReview(
    params: Record<string, unknown>,
    isLegacy: boolean,
    maximumFee: string,
    scope: IWalletNavigationScope,
    recheck = false
  ) {
    const read = this.captureFreshEvmRead(scope);
    const { vault } = store.getState();
    const account =
      vault.accounts[vault.activeAccount.type]?.[vault.activeAccount.id];
    if (
      vault.isBitcoinBased ||
      read.network.kind !== INetworkType.Ethereum ||
      ![KeyringAccountType.HDAccount, KeyringAccountType.Imported].includes(
        vault.activeAccount.type
      ) ||
      !account?.address ||
      account.isSmartAccount ||
      account.isLedgerWallet ||
      account.isTrezorWallet
    )
      throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    const now = Math.floor(performance.now());
    const review = captureReviewedNativeEvmTransfer(
      params,
      isLegacy,
      maximumFee,
      account.address,
      read.network.chainId,
      read.overrides,
      JSON.stringify([scope, read.network.url]),
      now
    );
    const explicit =
      review.nonce === undefined
        ? undefined
        : reviewedExtensionNonce(review.nonce, 'manual');
    return read.run((provider) =>
      withEvmReadPhase(provider, read.assertCurrent, async (phase) => {
        const block = await readNativeEvmReviewBlock(phase, read.assertCurrent);
        const noncePlan = await this.inspectOrdinaryEvmNonce(
          read,
          account.address,
          {
            reviewed: explicit,
            quotePhase: { provider: phase, block },
          }
        );
        const walletNonce =
          explicit ?? reviewedExtensionNonce(noncePlan.nonce, 'automatic');
        const owned = captureReviewedNativeEvmTransfer(
          { ...review.transaction, nonce: walletNonce.nonce },
          isLegacy,
          maximumFee,
          account.address,
          read.network.chainId,
          read.overrides,
          review.approval.scope,
          now
        );
        if (recheck) {
          await recheckReviewedNativeEvmTransfer(
            owned,
            phase,
            read.assertCurrent,
            noncePlan
          );
        } else {
          const current = await readFreshEvmState(
            phase,
            'eth_getBlockByNumber',
            [noncePlan.canonicalBlock.number, false]
          );
          if (readEvmRpcHash(current?.hash) !== block.hash)
            throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
        }
        return {
          read,
          review: Object.freeze({ ...owned, walletNonce }),
          noncePlan,
        };
      })
    );
  }

  public async reviewNativeEvmFee(
    params: Record<string, unknown>,
    isLegacy: boolean,
    maximumFee: string,
    scope: IWalletNavigationScope
  ) {
    const { read, review } = await this.captureNativeEvmFeeReview(
      params,
      isLegacy,
      maximumFee,
      scope
    );
    return issueNativeEvmFeeReview(
      this,
      review,
      read.assertCurrent,
      Math.floor(performance.now())
    );
  }

  public async refreshNativeEvmFeeReview(
    params: Record<string, unknown>,
    isLegacy: boolean,
    maximumFee: string,
    scope: IWalletNavigationScope
  ) {
    const { read, review } = await this.captureNativeEvmFeeReview(
      params,
      isLegacy,
      maximumFee,
      scope,
      true
    );
    return issueNativeEvmFeeReview(
      this,
      review,
      read.assertCurrent,
      Math.floor(performance.now())
    );
  }

  public discardNativeEvmFeeReview(id: string) {
    discardNativeEvmFeeReview(this, id);
  }

  private captureFreshEvmRead(
    expectedScope: IWalletNavigationScope,
    configuredNetwork?: INetwork
  ) {
    this.assertAssetMutationContext(expectedScope);
    const scope = { ...expectedScope };
    const network = {
      ...(configuredNetwork ?? store.getState().vault.activeNetwork),
    };
    const keyring = this.getActiveKeyring();
    const session = this.walletSessionGeneration;
    const generation = this.walletStateGeneration;
    const sdk = this.ethereumTransaction;
    const originalProvider = sdk.web3Provider;
    const overrides = getSdkGasOverrides(sdk);
    const gasPolicy = JSON.stringify(overrides);
    const assertCurrent = () => {
      this.assertCurrentWalletSession(session, keyring);
      this.assertAssetMutationContext(scope);
      const currentNetwork = configuredNetwork
        ? store.getState().vaultGlobal.networks?.ethereum?.[network.chainId]
        : undefined;
      if (
        (configuredNetwork &&
          (!currentNetwork ||
            currentNetwork.chainId !== network.chainId ||
            currentNetwork.url !== network.url ||
            currentNetwork.kind !== network.kind ||
            currentNetwork.slip44 !== network.slip44)) ||
        this.isResettingWallet ||
        generation !== this.walletStateGeneration ||
        this.ethereumTransaction !== sdk ||
        sdk.web3Provider !== originalProvider ||
        originalProvider.signal.aborted ||
        JSON.stringify(getSdkGasOverrides(sdk)) !== gasPolicy
      )
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    };
    assertCurrent();
    const run = async <T>(
      read: (provider: CustomJsonRpcProvider) => Promise<T>,
      authoritySignal?: AbortSignal
    ) => {
      assertCurrent();
      const abort = new AbortController();
      const invalidate = () =>
        abort.abort(new Error(EVM_TRANSACTION_CONTEXT_CHANGED));
      const cancel = () => abort.abort(authoritySignal?.reason);
      authoritySignal?.addEventListener('abort', cancel, { once: true });
      originalProvider.signal.addEventListener('abort', invalidate, {
        once: true,
      });
      const unsubscribe = store.subscribe(() => {
        if (abort.signal.aborted) return;
        try {
          assertCurrent();
        } catch {
          invalidate();
        }
      });
      // Match the existing controllerEmitter deadline.
      const timeout = setTimeout(
        () =>
          abort.abort(
            new DOMException('Network request timed out', 'AbortError')
          ),
        10000
      );
      try {
        if (originalProvider.signal.aborted) invalidate();
        if (authoritySignal?.aborted) cancel();
        if (abort.signal.aborted) throw abort.signal.reason;
        return await this.withReceiptReadProvider(
          abort.signal,
          network,
          read,
          originalProvider
        );
      } catch (error) {
        if (abort.signal.aborted) throw abort.signal.reason;
        throw error;
      } finally {
        clearTimeout(timeout);
        unsubscribe();
        originalProvider.signal.removeEventListener('abort', invalidate);
        authoritySignal?.removeEventListener('abort', cancel);
        abort.abort();
      }
    };
    return { keyring, network, overrides, assertCurrent, run };
  }

  // Get current block with latest data
  public async getCurrentBlock(): Promise<any> {
    const { isBitcoinBased } = store.getState().vault;

    if (isBitcoinBased) {
      throw new Error('getCurrentBlock is not available on Bitcoin networks');
    }

    if (!this.ethereumTransaction?.web3Provider) {
      throw new Error(PROVIDER_UNAVAILABLE_ERROR);
    }

    return await this.ethereumTransaction.web3Provider.send(
      'eth_getBlockByNumber',
      ['latest', false]
    );
  }

  // Create EVM controller once (no provider stored)
  private evmAssetsController = EvmAssetsController();
  private evmTransactionsController = EvmTransactionsController();

  // Direct EVM methods for cleaner UI access

  public async checkContractType(
    contractAddress: string,
    accountAddress: string,
    expectedContext: IEvmTransactionContext
  ) {
    if (typeof accountAddress !== 'string' || !expectedContext)
      throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    const context = this.captureApprovalMetadataContext(
      accountAddress,
      expectedContext
    );
    context.assertCurrent();
    try {
      return await this.evmAssetsController.checkContractType(
        contractAddress,
        context.provider
      );
    } finally {
      context.assertCurrent();
    }
  }

  private captureApprovalMetadataContext(
    accountAddress: string,
    expectedContext?: IEvmTransactionContext
  ) {
    const expected = expectedContext
      ? {
          ...expectedContext,
          account: { ...expectedContext.account },
          sessionGeneration:
            expectedContext.sessionGeneration ?? this.walletSessionGeneration,
        }
      : undefined;
    const assertExpected = () => {
      if (!expected) return;
      // The existing EVM context assertion also supports ordinary accounts.
      this.smartAccount.assertExpectedExecutionContext(
        expected,
        undefined,
        false
      );
      if (
        accountAddress.toLowerCase() !== expected.account.address.toLowerCase()
      )
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    };
    // Reject stale approval messages before selecting a keyring/provider.
    assertExpected();
    const provider = this.ethereumTransaction.web3Provider;
    const assertCurrent = () => {
      assertExpected();
      if (expected && this.ethereumTransaction.web3Provider !== provider)
        throw new Error(EVM_TRANSACTION_CONTEXT_CHANGED);
    };
    return { assertCurrent, provider };
  }

  public async getERC20TokenInfo(
    contractAddress: string,
    accountAddress: string,
    expectedContext?: IEvmTransactionContext
  ) {
    const context = this.captureApprovalMetadataContext(
      accountAddress,
      expectedContext
    );
    context.assertCurrent();
    try {
      return await this.evmAssetsController.getERC20TokenInfo(
        contractAddress,
        accountAddress,
        context.provider
      );
    } finally {
      context.assertCurrent();
    }
  }

  public async refreshActiveEvmTokenBalance(contractAddress: string) {
    const { accounts, accountAssets, activeAccount, activeNetwork } =
      store.getState().vault;
    const currentAccount = accounts[activeAccount.type]?.[activeAccount.id];

    if (!currentAccount?.address || !contractAddress) {
      throw new Error('Active account or token contract not found');
    }

    const assertCurrentContext = () => {
      const latest = store.getState().vault;
      if (
        latest.activeNetwork.chainId !== activeNetwork.chainId ||
        latest.activeNetwork.url !== activeNetwork.url ||
        latest.activeAccount.id !== activeAccount.id ||
        latest.activeAccount.type !== activeAccount.type ||
        latest.accounts[activeAccount.type]?.[activeAccount.id]?.address !==
          currentAccount.address
      ) {
        throw new Error(TOKEN_BALANCE_CONTEXT_CHANGED_ERROR);
      }
      return latest;
    };

    const currentAssets = accountAssets[activeAccount.type]?.[
      activeAccount.id
    ] || {
      ethereum: [],
      syscoin: [],
    };
    const contractLower = contractAddress.toLowerCase();
    const existingAsset = currentAssets.ethereum.find(
      (asset) =>
        !asset.isNft &&
        asset.contractAddress?.toLowerCase() === contractLower &&
        asset.chainId === activeNetwork.chainId
    );

    if (!existingAsset) {
      // External dapps may transfer/approve an unimported ERC20. Preserve that
      // one-off preflight without importing it or adding polling work.
      const info = await this.getERC20TokenInfo(
        contractAddress,
        currentAccount.address
      );
      assertCurrentContext();
      return {
        chainId: activeNetwork.chainId,
        contractAddress,
        isNft: false,
        tokenStandard: 'ERC-20',
        ...formatErc20Balance(info.balance, info.decimals),
        decimals: info.decimals,
        name: info.name,
        tokenSymbol: info.symbol,
      } as ITokenEthProps;
    }
    // SYSCOIN: One balanceOf, not four metadata calls; merge only this key into
    // the latest state after checking the initiating account/chain context.
    const latestRead = this.beginTargetedBalanceRead(
      `${this.accountBalanceKeyPrefix(
        activeNetwork,
        activeAccount,
        currentAccount.address
      )}${tokenBalanceKey(existingAsset)}`
    );
    const balance = await readTrackedTokenBalance(
      this.ethereumTransaction.web3Provider,
      currentAccount.address,
      existingAsset
    );
    const latest = assertCurrentContext();
    const latestAssets =
      latest.accountAssets[activeAccount.type]?.[activeAccount.id]?.ethereum ||
      [];
    if (!latestRead() || !latestAssets.includes(existingAsset))
      throw new Error(TOKEN_BALANCE_CONTEXT_CHANGED_ERROR);
    const refreshedAsset = { ...existingAsset, ...balance };
    const ethereumAssets = latestAssets.map((asset) =>
      asset === existingAsset ? { ...asset, ...balance } : asset
    );

    store.dispatch(
      setAccountAssets({
        accountId: activeAccount.id,
        accountType: activeAccount.type,
        property: 'ethereum',
        value: ethereumAssets,
      })
    );

    return refreshedAsset;
  }

  // Direct transaction EVM method for UI access
  public async testExplorerApi(apiUrl: string) {
    // The evmTransactionsController.testExplorerApi doesn't need a web3Provider
    // It just makes HTTP requests to test the API endpoint
    return withWalletBackend(apiUrl, () =>
      this.evmTransactionsController.testExplorerApi(apiUrl)
    );
  }

  /**
   * Fetch individual EVM transaction details from API (efficient, like getRawTransaction for UTXO)
   */
  public async getEvmTransactionFromAPI(hash: string, apiUrl: string) {
    return this.evmTransactionsController.fetchTransactionDetailsFromAPI(
      hash,
      apiUrl
    );
  }

  /**
   * Paged fetch for EVM transactions via explorer API (Etherscan/Blockscout-compatible)
   */
  public async getEvmTransactionsPage(
    address: string,
    chainId: number,
    apiUrl: string,
    page: number,
    offset: number = 30
  ) {
    return this.evmTransactionsController.fetchTransactionsPageFromAPI(
      address,
      chainId,
      apiUrl,
      page,
      offset
    );
  }

  /**
   * Paged fetch for UTXO (Blockbook) transactions by xpub
   */
  public async getSysTransactionsPage(
    xpub: string,
    url: string,
    page: number,
    pageSize: number = 30,
    includePageStatus = false
  ) {
    const rows =
      await this.transactionsManager.sys.fetchTransactionsPageFromBlockbook(
        xpub,
        url,
        page,
        pageSize
      );
    return includePageStatus
      ? {
          rows,
          hasMore: getBlockbookHistoryHasMore(rows) ?? rows.length >= pageSize,
        }
      : rows;
  }

  /**
   * Fetch individual UTXO transaction details from Blockbook by txid.
   */
  public async getSysTransactionFromBlockbook(
    txid: string,
    url: string,
    request: Readonly<{
      compact: (UtxoActivityParticipants & { txid: string }) | null;
      scope: IWalletNavigationScope;
    }>
  ): Promise<UtxoActivityDetailsReply> {
    if (typeof txid !== 'string' || !/^[a-f0-9]{64}$/i.test(txid))
      throw new Error('Invalid transaction ID');
    const { activeNetwork } = store.getState().vault;
    const walletGeneration = this.walletSessionGeneration;
    const networkGeneration = this.networkRequestGeneration;
    const assertCurrent = () => {
      const current = getWalletNavigationScope();
      if (
        !this.isUnlocked() ||
        !store.getState().vault.isBitcoinBased ||
        activeNetwork.url !== url ||
        request?.scope?.account !== current.account ||
        request?.scope?.network !== current.network ||
        walletGeneration !== this.walletSessionGeneration ||
        networkGeneration !== this.networkRequestGeneration
      )
        throw new Error('Transaction details changed');
    };
    assertCurrent();
    const hash = txid.toLowerCase();
    const projection = createUtxoActivityParticipantProjection(activeNetwork);
    const compact = projection.compact(
      request.compact?.txid === hash
        ? boundUtxoActivityParticipants({
            from: request.compact.from,
            to: request.compact.to,
          })
        : null
    );
    const transaction = await this.withOwnedUtxoRead(
      { kind: 'detail', url, txid: hash },
      assertCurrent,
      (read) =>
        this.transactionsManager.sys.fetchTransactionDetailsFromBlockbook(
          hash,
          url,
          read
        )
    ).catch(() => null);
    assertCurrent();
    return {
      txid: hash,
      compact,
      transaction:
        typeof transaction?.txid === 'string' &&
        transaction.txid.toLowerCase() === hash
          ? projection.full(transaction)
          : null,
    };
  }

  /**
   * Helper function to safely convert hex values and BigNumber objects to numbers or strings
   */
  private convertHexValue(
    hexValue: any,
    returnType: 'number' | 'string' = 'string'
  ): any {
    if (hexValue === null || hexValue === undefined) return null;

    if (typeof hexValue === 'bigint') {
      return returnType === 'number' ? Number(hexValue) : hexValue.toString();
    }

    // Handle BigNumber objects from web3 provider
    if (hexValue && typeof hexValue === 'object') {
      // Check for different BigNumber structures
      let hexString = null;

      if (hexValue.hex) {
        hexString = hexValue.hex;
      } else if (hexValue._hex) {
        hexString = hexValue._hex;
      } else if (hexValue.type === 'BigNumber' && hexValue.toHexString) {
        // Try calling toHexString method if available
        try {
          hexString = hexValue.toHexString();
        } catch (e) {
          console.warn('Failed to call toHexString on BigNumber:', e);
        }
      }

      if (hexString && hexString.startsWith('0x')) {
        try {
          const parsed = BigInt(hexString);
          return returnType === 'number' ? Number(parsed) : parsed.toString();
        } catch (error) {
          console.warn(`Failed to convert BigNumber ${hexString}:`, error);
          return hexValue;
        }
      }
    }

    // Handle hex strings
    const hexStr = hexValue.toString();
    if (!hexStr.startsWith('0x')) return hexValue; // Already converted or not hex

    try {
      const parsed = BigInt(hexStr);
      return returnType === 'number' ? Number(parsed) : parsed.toString();
    } catch (error) {
      console.warn(`Failed to convert hex value ${hexStr}:`, error);
      return hexValue;
    }
  }

  /**
   * Fetch individual EVM transaction details from blockchain (for networks without API).
   * Detail views opt into unavailable errors; existing generic callers remain nullable.
   */
  public async getEvmTransactionFromProvider(
    hash: string,
    reportUnavailable = false
  ) {
    try {
      // Keep every read on the provider that started this lookup, even if the
      // active network changes while the transaction request is in flight.
      const provider = this.ethereumTransaction.web3Provider;
      const { chainId, url } = store.getState().vault.activeNetwork;
      const session = this.walletSessionGeneration;
      const generation = this.walletStateGeneration;
      const check = () => {
        const current = store.getState().vault.activeNetwork;
        if (
          this.ethereumTransaction.web3Provider !== provider ||
          this.walletSessionGeneration !== session ||
          this.walletStateGeneration !== generation ||
          current.chainId !== chainId ||
          current.url !== url
        )
          throw new Error('History context changed');
      };
      const verify = async () => {
        check();
        await ensureEvmDisplayIdentity(
          provider,
          chainId,
          provider.signal,
          String(session)
        );
        check();
      };
      await verify();
      const tx = await getHistoryTransaction(
        provider,
        hash,
        BigInt(chainId),
        check
      );
      check();
      if (!tx) return null;
      if (tx.hash?.toLowerCase() !== hash.toLowerCase()) {
        if (reportUnavailable === true)
          throw new Error('Transaction identity unavailable');
        return null;
      }

      let receipt = null;
      try {
        receipt = await provider.getTransactionReceipt(hash);
      } catch (error) {
        if (reportUnavailable === true) throw error;
        console.log(
          `Transaction ${hash} receipt not available (likely pending)`
        );
      }

      check();
      if (
        reportUnavailable === true &&
        !receipt &&
        tx.blockNumber !== null &&
        tx.blockNumber !== undefined
      )
        throw new Error('Mined transaction receipt unavailable');
      // Pending transactions have zero confirmations without a head lookup.
      const latestBlock = receipt ? await provider.getBlockNumber() : 0;
      check();
      const blockNumber = receipt
        ? this.convertHexValue(receipt.blockNumber, 'number')
        : null;
      const confirmations = blockNumber
        ? Math.max(1, latestBlock - blockNumber + 1)
        : 0;

      // Get block timestamp for accurate timestamp (better than Date.now())
      let timestamp = Math.floor(Date.now() / 1000);
      if (receipt) {
        try {
          const block = await provider.getBlock(receipt.blockNumber);
          check();
          const identity = {
            hash,
            from: tx.from,
            to: tx.to,
            blockHash: tx.blockHash,
            blockNumber: tx.blockNumber,
          };
          if (reportUnavailable === true && receipt.status == null) {
            readHistoricalEvmReceiptRoot(receipt, String(chainId));
            if (tx.type !== 0 || tx.blockHash == null || tx.blockNumber == null)
              throw new Error('Historical transaction placement unavailable');
            assertEvmReceiptPlacement(identity, receipt, block);
          } else {
            assertEvmReceiptCoherence(identity, receipt, block);
          }
          timestamp = block ? block.timestamp : timestamp;
        } catch (blockError) {
          if (reportUnavailable === true) throw blockError;
          console.log(
            `Could not fetch block ${receipt.blockNumber} for timestamp`
          );
          return null;
        }
      }

      // Convert status from hex to boolean for proper comparison
      const isSuccess =
        receipt && receipt.status != null
          ? this.convertHexValue(receipt.status, 'number') === 1
          : null;

      await verify();
      if (
        (tx.chainId && BigInt(tx.chainId) !== BigInt(chainId)) ||
        (tx.signature?.legacyChainId &&
          tx.signature.legacyChainId !== BigInt(chainId))
      )
        throw new Error('History transaction network changed');
      // Return transaction in the same format as API (normalize for Enhanced component)
      return {
        hash: tx.hash,
        from: tx.from,
        to: tx.to,
        value: this.convertHexValue(tx.value) || '0',
        blockNumber: blockNumber,
        // SYSCOIN: A different RPC backend may report a head behind this receipt.
        balanceRefreshBlockNumber: receipt
          ? Math.max(latestBlock, Number(blockNumber))
          : null,
        blockHash: receipt ? receipt.blockHash : null,
        timestamp: timestamp,
        confirmations,
        chainId,
        data: tx.data,
        input: tx.data,
        gasPrice: this.convertHexValue(tx.gasPrice),
        gas: this.convertHexValue(tx.gasLimit),
        gasLimit: this.convertHexValue(tx.gasLimit), // Enhanced component expects gasLimit
        nonce: this.convertHexValue(tx.nonce, 'number'),
        gasUsed: receipt ? this.convertHexValue(receipt.gasUsed) : null,
        // Use effectiveGasPrice from receipt if available (more accurate for EIP-1559)
        effectiveGasPrice: receipt
          ? this.convertHexValue(receipt.effectiveGasPrice ?? receipt.gasPrice)
          : null,
        status:
          isSuccess === null
            ? receipt
              ? 'unknown'
              : 'pending'
            : isSuccess
            ? 'success'
            : 'failed',
        // Normalize to match Enhanced component expectations
        success: isSuccess,
        isError: isSuccess === null ? null : isSuccess ? '0' : '1',
        // eslint-disable-next-line camelcase
        txreceipt_status: isSuccess === null ? null : isSuccess ? '1' : '0',
        logs: receipt ? receipt.logs || [] : [], // Actual logs from receipt
        revertReason: null, // Not available from provider
        maxFeePerGas: this.convertHexValue(tx.maxFeePerGas),
        maxPriorityFeePerGas: this.convertHexValue(tx.maxPriorityFeePerGas),
        // Add other fields that Enhanced component might expect
        contractAddress: receipt ? receipt.contractAddress : null,
        cumulativeGasUsed: receipt
          ? this.convertHexValue(receipt.cumulativeGasUsed)
          : null,
        transactionIndex: receipt
          ? this.convertHexValue(
              receipt.transactionIndex ?? receipt.index,
              'number'
            )
          : null,
        // Method detection for enhanced display
        method: tx.data && tx.data !== '0x' ? 'Contract Interaction' : null,
        // Add type for EIP-1559 vs legacy transactions
        type: this.convertHexValue(tx.type),
        // Add any L1 fee info if available (for L2 chains like Optimism)
        l1Fee:
          receipt && receipt.l1Fee ? this.convertHexValue(receipt.l1Fee) : null,
        l1GasPrice:
          receipt && receipt.l1GasPrice
            ? this.convertHexValue(receipt.l1GasPrice)
            : null,
        l1GasUsed:
          receipt && receipt.l1GasUsed
            ? this.convertHexValue(receipt.l1GasUsed)
            : null,
        l1FeeScalar:
          receipt && receipt.l1FeeScalar ? receipt.l1FeeScalar : null, // This might be a decimal string
      };
    } catch (error) {
      console.error('Error fetching EVM transaction from provider:', error);
      if (reportUnavailable === true)
        throw new Error('EVM_TRANSACTION_LOOKUP_UNAVAILABLE');
      return null;
    }
  }

  // Direct Syscoin methods for consistency
  public async getSysAssetsByXpub(xpub: string, url: string, chainId: number) {
    return this.assetsManager.sys.getSysAssetsByXpub(xpub, url, chainId);
  }

  public async addSysDefaultToken(assetGuid: string, networkUrl: string) {
    return this.assetsManager.sys.addSysDefaultToken(assetGuid, networkUrl);
  }

  public async getSysAssetMetadata(
    assetGuid: string,
    networkUrl: string
  ): Promise<ISysAssetMetadata | null> {
    return this.assetsManager.sys.getAssetCached(networkUrl, assetGuid);
  }

  private assertAssetMutationContext(expectedScope: IWalletNavigationScope) {
    const scope = getWalletNavigationScope();
    const { vaultGlobal } = store.getState();
    if (
      !expectedScope?.account ||
      !expectedScope?.network ||
      expectedScope.account !== scope.account ||
      expectedScope.network !== scope.network ||
      this.getWalletSetupStatus() ||
      !this.isUnlocked() ||
      vaultGlobal.isSwitchingAccount ||
      vaultGlobal.networkStatus === 'switching' ||
      vaultGlobal.networkStatus === 'connecting'
    )
      throw new Error('Asset context changed. Please try again.');
  }

  private async persistTokenMutation(
    expectedScope: IWalletNavigationScope,
    prepare: (
      signal: AbortSignal,
      assertCurrent: () => void
    ) =>
      | (() => ReturnType<typeof setAccountAssets>)
      | Promise<() => ReturnType<typeof setAccountAssets>>
  ) {
    const session = this.walletSessionGeneration;
    const generation = this.walletStateGeneration;
    const keyring = this.getActiveKeyring();
    const assertCurrent = () => {
      if (
        session !== this.walletSessionGeneration ||
        generation !== this.walletStateGeneration ||
        keyring !== this.getActiveKeyring()
      )
        throw new Error('Asset context changed. Please try again.');
      this.assertAssetMutationContext(expectedScope);
    };
    assertCurrent();
    const lifetime = this.captureSmartOwnerLifetime(assertCurrent, null);
    try {
      const mutation = await prepare(lifetime.signal, lifetime.assertCurrent);
      lifetime.assertCurrent();
      this.resetAutoLockTimer();
      await persistAssetMutation(
        mutation,
        lifetime.assertCurrent,
        () => generation === this.walletStateGeneration
      );
    } finally {
      lifetime.dispose();
    }
  }

  public async saveTokenInfo(
    token: any,
    expectedScope: IWalletNavigationScope
  ) {
    this.assertAssetMutationContext(expectedScope);
    const { isBitcoinBased, activeNetwork } = store.getState().vault;
    if (token?.chainId !== activeNetwork.chainId)
      throw new Error('Asset network changed. Please try again.');
    return this.persistTokenMutation(expectedScope, (signal, assertCurrent) =>
      !isBitcoinBased || token.contractAddress
        ? this.account.eth.prepareTokenAddition(token)
        : this.account.sys.prepareTokenAddition(token, {
            signal,
            assertCurrent,
          })
    );
  }

  public async deleteTokenInfo(
    tokenToDelete: any,
    chainId: number,
    tokenId: string | undefined,
    expectedScope: IWalletNavigationScope
  ) {
    this.assertAssetMutationContext(expectedScope);
    const { isBitcoinBased, activeNetwork } = store.getState().vault;
    if (chainId !== activeNetwork.chainId)
      throw new Error('Asset network changed. Please try again.');
    return this.persistTokenMutation(expectedScope, () =>
      !isBitcoinBased ||
      (typeof tokenToDelete === 'string' && tokenToDelete.startsWith('0x'))
        ? this.account.eth.prepareTokenRemoval(tokenToDelete, chainId, tokenId)
        : this.account.sys.prepareTokenRemoval(tokenToDelete)
    );
  }

  // Clean up persistent providers
  private cleanupPersistentProviders(): void {
    console.log('[MainController] Cleaning up persistent providers');

    this.persistentProviders.forEach((provider, url) => {
      try {
        // Remove all listeners if the provider has that method
        if (typeof provider.removeAllListeners === 'function') {
          provider.removeAllListeners();
        }

        // Abort any in-flight requests
        const controller = this.persistentProviderAbortControllers.get(url);
        if (controller) {
          try {
            controller.abort();
          } catch (e) {
            // ignore
          }
        }

        // Attempt to destroy/cleanup provider internals if supported
        if (typeof (provider as any).destroy === 'function') {
          try {
            (provider as any).destroy();
          } catch (e) {
            // ignore
          }
        }
      } catch (error) {
        console.warn(
          `[MainController] Error cleaning up provider for ${url}:`,
          error
        );
      }
    });

    // Clear the map
    this.persistentProviders.clear();
    this.persistentProviderAbortControllers.clear();
    this.rpcReadCapabilities.clear();
  }
  /**
   * Get current network platform - delegates to EvmAssetsController
   */
  public getCurrentNetworkPlatform(): string | null {
    return this.evmAssetsController.getCurrentNetworkPlatform();
  }

  /**
   * Get fiat price data for network native token - delegates to EvmAssetsController
   */
  public async getTokenPriceData(
    chainId: number,
    currency?: string,
    signal?: AbortSignal
  ) {
    return await this.evmAssetsController.getTokenPriceData(
      chainId,
      currency,
      signal
    );
  }

  /**
   * Cached UTXO price data fetching (same pattern as EVM)
   */
  private async getUtxoPriceData(
    networkUrl: string,
    currency = 'usd',
    signal: AbortSignal = new AbortController().signal
  ): Promise<{
    available: boolean;
    price: number;
    priceChange24h?: number;
  }> {
    // Check cache first
    const cacheKey = `${networkUrl}-${currency}`;
    const cached = this.utxoPriceDataCache.get(cacheKey);
    const now = Date.now();

    if (cached && now - cached.timestamp < this.UTXO_PRICE_CACHE_DURATION) {
      console.log(
        `[MainController] Using cached UTXO price data for ${networkUrl}`
      );
      return cached.data;
    }

    try {
      const activeNetworkURL = ensureTrailingSlash(networkUrl);
      const body = await readPublicJson(
        fetch,
        `${activeNetworkURL}${BLOCKBOOK_TICKER_PATH}`,
        16 * 1024,
        signal
      );
      if (signal.aborted) throw new Error('Quote context changed');
      const result = readBlockbookNativeQuote(body, currency);
      if (result) {
        // Preserve the existing zero-quote noncache policy.
        if (result.price !== 0)
          this.utxoPriceDataCache.set(cacheKey, {
            data: result,
            timestamp: now,
          });

        console.log(
          `[MainController] Fetched UTXO price data for ${networkUrl}`
        );
        return result;
      }

      console.warn(
        `[MainController] Failed to fetch UTXO price for currency ${currency} from ${networkUrl}`
      );
      return { available: false, price: 0 };
    } catch (error) {
      if (signal.aborted) throw error;
      console.error(
        `[MainController] Error fetching UTXO price from ${networkUrl}:`,
        error
      );
      return { available: false, price: 0 };
    }
  }

  /**
   * Get basic token details from blockchain - delegates to EvmAssetsController
   */
  public async getTokenDetails(
    contractAddress: string,
    walletAddress: string,
    expectedContext?: IEvmTransactionContext
  ) {
    const context = this.captureApprovalMetadataContext(
      walletAddress,
      expectedContext
    );
    context.assertCurrent();
    try {
      return await this.evmAssetsController.getTokenDetails(
        contractAddress,
        walletAddress,
        context.provider
      );
    } finally {
      context.assertCurrent();
    }
  }

  /**
   * PATH 1: Get tokens user actually owns via Blockscout API - delegates to EvmAssetsController
   */
  public async getUserOwnedTokens(walletAddress: string) {
    const {
      isBitcoinBased,
      accounts,
      activeAccount: activeAccountMeta,
    } = store.getState().vault;

    if (isBitcoinBased) {
      // For UTXO networks, use xpub to get SPT tokens
      const account = accounts[activeAccountMeta.type][activeAccountMeta.id];
      if (!account?.xpub) {
        throw new Error('No xpub found for active account');
      }
      return this.assetsManager.sys.getUserOwnedTokens(account.xpub);
    } else {
      // For EVM networks, use existing implementation
      return this.evmAssetsController.getUserOwnedTokens(walletAddress);
    }
  }

  /**
   * PATH 2: Validate and get basic fungible token info (for import forms) - delegates to EvmAssetsController
   */

  public async validateERC20Only(
    contractAddress: string,
    walletAddress: string
  ): Promise<ITokenDetails | null> {
    return this.evmAssetsController.validateERC20Only(
      contractAddress,
      walletAddress,
      this.ethereumTransaction.web3Provider
    );
  }

  /**
   * Get full token details with market data (for details screens) - delegates to EvmAssetsController
   */
  public async getTokenDetailsWithMarketData(
    contractAddress: string,
    walletAddress: string
  ) {
    return this.evmAssetsController.getTokenDetailsWithMarketData(
      contractAddress,
      walletAddress,
      this.ethereumTransaction.web3Provider
    );
  }

  /**
   * Get only market data from CoinGecko without any blockchain calls - delegates to EvmAssetsController
   */
  public async getOnlyMarketData(contractAddress: string) {
    return this.evmAssetsController.getOnlyMarketData(contractAddress);
  }

  /**
   * Fetch specific NFT token IDs for a collection
   */
  public async fetchNftTokenIds(
    contractAddress: string,
    ownerAddress: string,
    tokenStandard: 'ERC-721' | 'ERC-1155'
  ): Promise<INftTokenIdsResult> {
    const result = await this.evmAssetsController.fetchNftTokenIds(
      contractAddress,
      ownerAddress,
      tokenStandard
    );
    // Chrome's JSON messaging drops custom properties attached to arrays.
    return {
      tokens: result,
      hasMore: result.hasMore === true,
      requiresManualEntry: result.requiresManualEntry === true,
    };
  }

  /**
   * Verify ownership of ERC-721 token IDs
   */
  public async verifyERC721Ownership(
    contractAddress: string,
    ownerAddress: string,
    tokenIds: string[]
  ): Promise<{ balance: number; tokenId: string; verified: boolean }[]> {
    return this.evmAssetsController.verifyERC721Ownership(
      contractAddress,
      ownerAddress,
      tokenIds,
      this.ethereumTransaction.web3Provider
    );
  }

  /**
   * Verify ownership of ERC-1155 token IDs
   */
  public async verifyERC1155Ownership(
    contractAddress: string,
    ownerAddress: string,
    tokenIds: string[]
  ): Promise<
    {
      balance: number;
      rawBalance?: string;
      tokenId: string;
      verified: boolean;
    }[]
  > {
    return this.evmAssetsController.verifyERC1155Ownership(
      contractAddress,
      ownerAddress,
      tokenIds,
      this.ethereumTransaction.web3Provider
    );
  }

  public async validateSPTOnly(assetGuid: string, xpub: string) {
    const { activeNetwork } = store.getState().vault;
    // This method is for UTXO only
    return this.assetsManager.sys.validateSPTOnly(
      assetGuid,
      xpub,
      activeNetwork.url
    );
  }

  /**
   * Validate NFT contract for custom import - detects type and conditionally fetches balance
   */
  public async validateNftContract(
    contractAddress: string,
    walletAddress: string
  ) {
    const state = await this.getState();
    const { activeNetwork } = state.vault;

    if (activeNetwork.slip44 !== 60) {
      throw new Error('NFT validation only supported on EVM networks');
    }

    return this.evmAssetsController.validateNftContract(
      contractAddress,
      walletAddress,
      this.ethereumTransaction.web3Provider
    );
  }

  /**
   * Validate Syscoin address for the given network
   */
  public validateSysAddress(address: string, chainId: number): boolean {
    // Accept any valid UTXO address type for this network (bech32 and legacy base58)
    if (isValidSYSAddress(address, chainId)) return true;

    try {
      const { activeNetwork: network } = store.getState().vault;
      const { networks } = getNetworkConfig(network.slip44, network.currency);
      const isTestnet = network.slip44 === 1;
      const bitcoinjsNetwork = isTestnet ? networks.testnet : networks.mainnet;
      // Try parsing as base58 legacy toOutputScript; will throw if invalid or wrong network
      syscoinjs.utils.bitcoinjs.address.toOutputScript(
        address,
        bitcoinjsNetwork
      );
      return true;
    } catch (_) {
      return false;
    }
  }

  /**
   * Get ERC20 ABI from sysweb3-utils
   */
  public getErc20Abi(): any[] {
    return getErc20Abi();
  }

  public getErc721Abi(): any[] {
    return getErc21Abi(); // Note: getErc21Abi returns ERC721 ABI
  }

  public getErc1155Abi(): any[] {
    return getErc55Abi(); // Note: getErc55Abi returns ERC1155 ABI
  }

  /**
   * Resolve ENS name on Ethereum mainnet and persist in global ENS cache.
   * Returns the resolved 0x address or null if not resolvable.
   */
  public async resolveEns(name: string): Promise<string | null> {
    if (!isEnsRecipientName(name)) {
      return null;
    }

    const provider = this.getEnsMainnetProvider();
    if (!provider) {
      throw new Error(
        'Ethereum mainnet RPC not configured. Cannot resolve ENS.'
      );
    }

    const key = name.toLowerCase();
    const request = {};
    const generation = this.walletStateGeneration;
    this.ensResolutionRequests.set(key, request);
    try {
      let resolved: string | null = null;
      try {
        resolved = await resolveEnsRecipientName(name, {
          resolveName: (value) => provider.resolveName(value),
          readChainId: async () => {
            await provider.verifyConfiguredChainId(true);
            return provider.send('eth_chainId', []);
          },
        });
      } catch (_) {
        // Unresolvable names do not publish a cache entry.
      }

      // Reset invalidates the caller as well as cache publication. Independent
      // same-wallet callers still receive their own successful RPC results.
      if (generation !== this.walletStateGeneration) return null;
      if (
        resolved &&
        typeof resolved === 'string' &&
        resolved.startsWith('0x')
      ) {
        // Only the newest same-name request may update the shared cache.
        if (this.ensResolutionRequests.get(key) === request) {
          const addressLower = resolved.toLowerCase();
          store.dispatch(setEnsName({ address: addressLower, name }));
        }
        return resolved;
      }
      return null;
    } finally {
      if (this.ensResolutionRequests.get(key) === request)
        this.ensResolutionRequests.delete(key);
    }
  }

  /**
   * Reverse-resolve an Ethereum address to an ENS name on mainnet.
   * Returns the ENS name or null if not resolvable. Persists into ENS cache.
   */
  public async reverseResolveEns(address: string): Promise<string | null> {
    if (!address || typeof address !== 'string' || !address.startsWith('0x')) {
      return null;
    }

    const provider = this.getEnsMainnetProvider();
    if (!provider) {
      throw new Error(
        'Ethereum mainnet RPC not configured. Cannot reverse-resolve ENS.'
      );
    }

    const generation = this.walletStateGeneration;
    let name: string | null = null;
    try {
      name = await (provider as any).lookupAddress(address);
    } catch (_e) {
      name = null;
    }

    if (
      !name ||
      typeof name !== 'string' ||
      generation !== this.walletStateGeneration
    )
      return null;

    // A reverse result may have been verified by the provider before a newer
    // forward lookup completed. Publish only through a fresh guarded forward
    // resolution; reverse metadata must never overwrite a name's destination.
    try {
      const resolved = await this.resolveEns(name);
      return generation === this.walletStateGeneration &&
        resolved?.toLowerCase() === address.toLowerCase()
        ? name
        : null;
    } catch (_e) {
      return null;
    }
  }

  /**
   * Validate Ethereum EOA address
   */
  public async validateEOAAddress(
    address: string,
    provider: CustomJsonRpcProvider
  ): Promise<{
    contract: boolean | undefined;
    wallet: boolean | undefined;
  }> {
    const result = await validateEOAAddress(address, provider);
    return result;
  }

  /** Probe EVM availability. UTXO endpoints go through previewUtxoRpc. */
  public async testRpcConnection(
    url: string,
    networkType: INetworkType.Ethereum,
    chainId: number,
    maxLatency: number = 5000,
    minLatency: number = 500
  ): Promise<RpcConnectionResult> {
    if (networkType !== INetworkType.Ethereum)
      return { success: false, error: 'Use explicit UTXO registration' };
    try {
      const result = await withWalletBackend(url, () =>
        validateEvmRpcBatch(url, chainId, maxLatency, minLatency)
      );
      return result;
    } catch (error: any) {
      return { success: false, error: error.message || 'Connection failed' };
    }
  }

  /**
   * Decode EVM transaction data to determine transaction type and method
   * Used by transaction detail components to properly categorize transactions
   */
  public async decodeEvmTransactionData(
    transaction: any
  ): Promise<IDecodedTx | null> {
    try {
      // Validate the destination address to determine if it's a contract or wallet
      if (!transaction.to) {
        // No destination address - likely a contract deployment
        return {
          method: 'Contract Deployment',
          types: [],
          inputs: [],
          names: [],
        };
      }

      // Normalize transaction data - decodeTransactionData expects 'data' field
      const normalizedTransaction = {
        ...transaction,
        data: transaction.data || transaction.input, // Use 'data' field if available, otherwise use 'input'
      };

      // Use the existing decodeTransactionData function with web3Provider
      const decodedTx = await decodeTransactionData(
        normalizedTransaction,
        this.ethereumTransaction.web3Provider,
        this
      );

      return decodedTx as IDecodedTx;
    } catch (error) {
      console.error('Error decoding EVM transaction data:', error);
      return null;
    }
  }

  /**
   * Check if an address is a contract address for EVM networks
   * @param address - The address to check
   * @returns true if the address is a contract, false otherwise
   */
  public async isContractAddress(address: string): Promise<boolean> {
    try {
      // Check if we're on an EVM network
      const { isBitcoinBased } = store.getState().vault;
      if (isBitcoinBased) {
        throw new Error('isContractAddress is only available for EVM networks');
      }

      // Get the web3Provider from ethereumTransaction
      const web3Provider = this.ethereumTransaction?.web3Provider;
      if (!web3Provider) {
        throw new Error(PROVIDER_UNAVAILABLE_ERROR);
      }

      // Check if the address has code
      const code = await web3Provider.getCode(address);
      return code && code !== '0x';
    } catch (error) {
      console.error('Error checking if address is contract:', error);
      return false;
    }
  }

  // Manual cleanup utility for vault data in main state
  public async cleanupMainStateVault() {
    try {
      const generation = this.walletStateGeneration;
      return await walletPersistenceMutex.runExclusive(async () => {
        assertWalletPersistenceAllowed();
        // Load current main state
        const currentState = await chromeStorage.getItem('state');
        assertWalletPersistenceAllowed();
        if (generation !== this.walletStateGeneration) return false;

        if (currentState && currentState.vault) {
          console.log(
            '[MainController] Found vault data in main state, cleaning up...'
          );

          // Remove vault data from state
          const { vault: _vault, ...cleanState } = currentState;
          void _vault; // Mark as intentionally unused

          // Save cleaned state
          await chromeStorage.setItem('state', cleanState);

          console.log(
            '[MainController] Successfully cleaned vault data from main state'
          );
          return true;
        }

        console.log('[MainController] No vault data found in main state');
        return false;
      });
    } catch (error) {
      console.error('[MainController] Error cleaning up main state:', error);
      return false;
    }
  }

  public async getBalanceForAccount(
    account: IKeyringAccountState,
    accountType: KeyringAccountType | string,
    requestedNetwork: INetwork
  ): Promise<string> {
    const { accounts, activeAccount, activeNetwork } = store.getState().vault;
    if (!isSameBalanceNetwork(activeNetwork, requestedNetwork)) {
      throw new Error('Network changed before balance request started');
    }

    const requestedAccountType = Object.values(KeyringAccountType).includes(
      accountType as KeyringAccountType
    )
      ? (accountType as KeyringAccountType)
      : activeAccount.id === account.id
      ? activeAccount.type
      : null;
    const resolvedType = requestedAccountType;
    const storedAccount = resolvedType
      ? accounts[resolvedType]?.[account.id]
      : null;

    const isSameAccount =
      storedAccount && account.xpub && storedAccount.xpub
        ? storedAccount.xpub === account.xpub
        : storedAccount?.address?.toLowerCase() ===
          account.address?.toLowerCase();
    if (!resolvedType || !storedAccount || !isSameAccount) {
      throw new Error('Balance account is no longer available');
    }

    const cachedBalance = getFreshNativeBalance(storedAccount, activeNetwork);
    if (cachedBalance) {
      if (
        String(storedAccount.balances?.[activeNetwork.kind]) !==
        String(cachedBalance.balance)
      ) {
        store.dispatch(
          setAccountBalanceForNetwork({
            balance: cachedBalance.balance,
            id: storedAccount.id,
            network: activeNetwork,
            type: resolvedType,
            updatedAt: cachedBalance.updatedAt,
          })
        );
      }
      return String(cachedBalance.balance);
    }

    const nativeRevision = this.nativeBalanceRevision;
    const networkRequest = this.networkRequestGeneration;
    const nativeKey = `${this.accountBalanceKeyPrefix(
      activeNetwork,
      { id: storedAccount.id, type: resolvedType },
      activeNetwork.kind === INetworkType.Syscoin
        ? storedAccount.xpub || storedAccount.address
        : storedAccount.address
    )}native`;
    // A card read is newer work, not an observer of whichever poll finishes first.
    const readIsCurrent = this.beginTargetedBalanceRead(nativeKey);
    const assertReadCurrent = () => {
      const latest = store.getState().vault;
      if (
        !isSameBalanceNetwork(latest.activeNetwork, activeNetwork) ||
        latest.activeNetwork.url !== activeNetwork.url ||
        nativeRevision !== this.nativeBalanceRevision ||
        networkRequest !== this.networkRequestGeneration ||
        (storedAccount.xpub
          ? latest.accounts[resolvedType]?.[account.id]?.xpub !==
            storedAccount.xpub
          : latest.accounts[resolvedType]?.[account.id]?.address !==
            storedAccount.address)
      )
        throw new Error('Balance context changed');
    };
    const balance = await this.withUtxoReadOwner(assertReadCurrent, (signal) =>
      this.balancesManager.utils.getBalanceUpdatedForAccount(
        storedAccount,
        activeNetwork.kind === INetworkType.Syscoin,
        activeNetwork.url,
        {
          signal,
          assertCurrent: assertReadCurrent,
          identityContext: String(this.walletSessionGeneration),
        }
      )
    );

    const latestState = store.getState().vault;
    if (
      !isSameBalanceNetwork(latestState.activeNetwork, requestedNetwork) ||
      latestState.activeNetwork.url !== activeNetwork.url ||
      nativeRevision !== this.nativeBalanceRevision ||
      networkRequest !== this.networkRequestGeneration
    ) {
      throw new Error('Network changed while balance request was in flight');
    }
    const latestAccount = latestState.accounts[resolvedType]?.[account.id];
    if (
      !latestAccount ||
      (account.xpub && latestAccount.xpub
        ? latestAccount.xpub !== account.xpub
        : latestAccount.address?.toLowerCase() !==
          account.address?.toLowerCase())
    ) {
      throw new Error('Balance account changed while request was in flight');
    }

    if (!readIsCurrent()) {
      const latestBalance = getFreshNativeBalance(
        latestAccount,
        latestState.activeNetwork
      );
      if (latestBalance) return String(latestBalance.balance);
      throw new Error('Balance request was superseded');
    }
    store.dispatch(
      setAccountBalanceForNetwork({
        balance,
        id: latestAccount.id,
        network: latestState.activeNetwork,
        type: resolvedType,
      })
    );
    return balance;
  }

  // Chain info methods for frontend access
  public async getChainById(
    chainId: number,
    networkType?: INetworkType
  ): Promise<any> {
    try {
      const chainListService = ChainListService.getInstance();
      return await chainListService.getChainById(chainId, networkType);
    } catch (error) {
      console.error('[MainController] Error getting chain by ID:', error);
      return null;
    }
  }

  public async getChainData(networkType?: INetworkType): Promise<any[]> {
    try {
      const chainListService = ChainListService.getInstance();
      return await chainListService.getChainData(networkType);
    } catch (error) {
      console.error('[MainController] Error getting chain data:', error);
      return [];
    }
  }

  /**
   * Check if an address is blacklisted
   * @param address The address to check
   * @returns Blacklist check result with severity and reason
   */
  public async checkAddressBlacklist(
    address: string
  ): Promise<IBlacklistCheckResult> {
    try {
      return await blacklistService.checkAddress(address);
    } catch (error) {
      console.error('Error checking address blacklist:', error);
      // Return safe default on error
      return {
        isBlacklisted: false,
        severity: 'low',
      };
    }
  }
}

export default MainController;
