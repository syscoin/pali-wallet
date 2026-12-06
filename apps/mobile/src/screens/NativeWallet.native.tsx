import { SecretQrReveal } from './SecretQr';
import { WalletBackHandler as BackHandler } from '../ui/WalletBackHandler';
import { NativeAccountChangeReview } from './NativeAccountChangeReview';
import type { NativePrivateAuthenticationScope } from '../custody/privateAuthentication';
import { allowsPrivateAuthenticationInterruption } from './privateAuthenticationLifecycle';
import { NativeInfrastructure as NativeInfrastructureScreen } from './NativeInfrastructure';
import { PALI_RECOVERY_ALERTS_URL } from '../../../../source/shared/smartAccountLinks.ts';
import { DEFAULT_GENERATED_PHRASE_WORD_COUNT, GENERATED_PHRASE_WORD_COUNTS, type GeneratedPhraseWordCount } from '../../../../source/shared/recoveryPhrase';
import { getNativeGuardianRecoveryChoices } from '../smartAccount/guardianRecovery';
import { NativeNoteMaintenance } from './NativeNoteMaintenance';
import { NativePrivacyControls } from './NativePrivacyControls';
import { NativeEncryptionReviewScreen } from './NativeEncryptionReview';
import { NativeSlhDsaManagementScreen } from './NativeSlhDsaManagement';
import { NativeSmartAccountModulesScreen } from './NativeSmartAccountModules';
import { NativeSentryHub } from './NativeSentryHub';
import { NativeSentryReview } from './NativeSentryReview';
import { NativeSmartPreparationReview } from './NativeSmartPreparationReview';
import { NativePsbtReview } from './NativePsbtReview';
import { NativeSmartAccountSend } from './NativeSmartAccountSend';
import { NativeSmartTransactionReviewScreen } from './NativeSmartTransactionReview';
import { NativeSmartAccountOperationRoute } from './NativeSmartAccountOperation';
import { NativeSmartAccountAuthenticator } from './NativeSmartAccountAuthenticator';
import { findUtxoNetwork, supportsUtxoSoftwareCustody } from '../core/utxoNetworks';
import { p2mrPaymentNetwork } from '../../../../source/utils/syscoinPsbtReview';
import { isP2MRPaymentAddress, findWifAddressType, UTXO_IMPORT_LABELS, UTXO_IMPORT_TYPES, type UtxoImportAddressType } from '../core/utxoAddresses';
import { walletFetch } from '../platform/http';
import { custodyIdle, publicViewLock, securityPreferences } from '../platform/security';
import { authorizePublicView, isNativeCredentialPromptActive } from '../platform/credential';
import { isCameraPermissionPromptActive } from '../platform/cameraPermission';
import { OrphanedStorageRecovery } from './OrphanedStorageRecovery';
import { nativeI18n, useNativeTranslation } from '../platform/localization';
import { NotificationPermissionReturn, type NotificationReturnContext, type NotificationReturn } from '../notifications/permissionReturn';
import { AutoLockSettings, type IdlePreferenceSave } from './AutoLockSettings';
import { BackupVerification } from './BackupVerification';
import { nativeAccountSelection } from '../core/accountDirectory';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, AppState, Keyboard, KeyboardAvoidingView, Linking, Platform, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { createNativeRecoveryCoordinator, createNativeWalletControllers } from '../platform/nativeFactory';
import { NativeControllerLifecycle } from '../custody/nativeControllerLifecycle';
import { NativeRecoveryFlow, type RecoveryOutcome } from '../custody/recoveryFlow';
import { recoveryOutcomeText } from './recoveryCopy';
import { NativeRecovery } from './NativeRecovery';
import { NativeNoteRestore, NoteRestoreUnconfirmedNotice } from './NativeNoteRestore';
import { NativeNoteCapacity } from './NativeNoteCapacity';
import { NativeNoteExport, NativeNoteFilesMenu } from './NativeNoteExport';
import { NativeNoteInventory } from './NativeNoteInventory';
import { NativeNoteImport } from './NativeNoteImport';
import { NativePrivateDeposit, type NativePrivateDepositTask } from './NativePrivateDeposit';
import { useNativeNoteBackup } from './useNativeNoteBackup';
import { ensurePrivacyShield } from '../platform/privacyShield.native';
import type { CustodySnapshot } from '../custody/types';
import type { SeedBackupPresentation } from '../custody/seedBackup';
import { NativeSeedPhraseCopy } from './NativeSeedPhraseCopy';
import { Button, Card, colors, Header, Icon, Notice, PaliMark, Row, Screen, SegmentedControl, styles, Text } from '../ui';
import { type NativeReceiveContinuation } from './NativePortfolio';
import { NativePortfolioRoute, type NativeAccountDetail } from './NativeAccountOverview';
import { AccountPortfolioController } from '../portfolio/accountPortfolio';
import { AccountActivityController, type AccountActivityRow } from '../activity/accountActivity';
import { portfolioFilter } from '../platform/portfolioFilter';
import { createNativeCoinQuoteReader, nativeCoinQuoteSource } from '../portfolio/nativeCoinQuote';
import { nativeAssetMarketReaders, nativeAssetMarketSource, rememberNativeAssetMarketIcon } from '../portfolio/nativeAssetMarket';
import type { NotificationChoice } from '../notifications/choices';
import { sendDraftForNetwork, NETWORK_CHANGED_DRAFT_NOTICE, type NativeUnsignedSendDraft } from './sendNetworkDraft';
import { publicSendContext, type PublicSendContext } from './publicSendDraft';
import type { NativeNetworkSelectionReceipt } from '../custody/accounts';
import { NativeSend, type NativeRecipientPicker } from './NativeSend';
import { NativeUtxoSendScreen } from './NativeUtxoSend';
import { NativeSecurity } from './NativeSecurity';
import { NativeWalletRemovalScreen, type RemovalScreenOutcome } from './NativeWalletRemoval';
import { WalletRemovalError, type WalletRemovalTicket } from '../custody/walletRemoval';
import { NativeImport } from './NativeImport';
import { NativeImportWallet } from './NativeImportWallet';
import { BackupIntroduction } from './BackupIntroduction';
import type { NativeImportView } from '../custody/importedAccounts';
import { sptBalanceTotalUnits, supportsSptUtxoChain } from '../../../../source/shared/sptInventory';
import { formatBaseUnits } from '../core/amounts';
import { PRIVACY_CHAIN_ID } from '../../../../source/utils/privacy/registry';
import { NativeCustodyFeedback } from './NativeCustodyFeedback';
import { NativeNetworks } from './NativeNetworks';
import { createNativeNetworkView, type NativeNetworkView } from '../custody/networkView';
import { getNativeNetwork, getNativeSendContext, nativeSigningEnabled, type EvmNetworkId } from '../custody/networkContext';
import { NativeAccounts } from './NativeAccounts';
import { NativeLedger } from './NativeLedger';
import { NativeTrezor, NativeTrezorResumeNotice } from './NativeTrezor';
import { trezorResumeDraft } from './trezorResumeDraft';
import type { NativeTrezorView, NativeTrezorResumeIntent } from '../custody/trezorAccounts';
import type { NativeUtxoAsset, NativeUtxoReplacement } from '../custody/utxoSend';
import type { NativeLedgerConnectionView, NativeLedgerImportView } from '../custody/ledgerAccounts';
import { WalletAccounts, type WatchWalletBridge } from './WalletAccounts';
import { NativeActivityScreen } from './NativeActivity';
import { AllNetworksActivity, type AccountActivityAction } from './AllNetworksActivity';
import type { SmartAccountCancellationRequest } from '../../../../source/wallet/smartAccountCancellation';
import { UtxoActivityScreen } from './UtxoActivityScreen';
import type { NativeWalletCatalogueSnapshot } from '../custody/walletCatalogue';
import { NativePortfolioController, sameNativePortfolioAccount, type PublicCustodySource } from '../portfolio/nativePortfolio';
import type { Erc20Metadata } from '../../../../source/shared/erc20';
import type { SavedCollectible } from '../portfolio/tokenRegistry';
import { RealAppShell, UnavailableActivity, type RealTab } from './RealAppShell';
import { RealTools } from './RealTools';
import { NativeConnections, NativeCallsStatus } from './NativeConnections';
import type { NativePairingEntry } from '../connections/pairingLinks';
import { NativeMessageReviewScreen } from './NativeMessageReview';
import { NativeDappControlReview } from './NativeDappControlReview';
import { NativeTransactionReviewScreen } from './NativeTransactionReview';
import type { NativeConnectionsSnapshot, NativeSigningReview } from '../connections/types';
import { RealSettings } from './RealSettings';
import { useRealShell } from './useRealShell';
import { nativeActivityNotifications, isNotificationPermissionPromptActive } from '../notifications/service';
import { LockedWalletUpdate, WalletUpdateScreen } from './WalletUpdatePanel';
const t = nativeI18n.t.bind(nativeI18n);

type Controllers = ReturnType<typeof createNativeWalletControllers>;
const nativeLifecycle = new NativeControllerLifecycle({ create: createNativeWalletControllers, protect: ensurePrivacyShield, recovery: createNativeRecoveryCoordinator });
// Nonsecret operation outcome survives route departure while cleanup is pending.
let savedRecoveryOutcome: RecoveryOutcome | null = null;
type RootOrigin = Readonly<{ tab: RealTab; stage: Stage; context: string; identity: string; epoch: number; publicDraft?: PublicSendContext }>;
type SendTarget = Readonly<
  { kind: 'native' } | { kind: 'utxo-replacement'; replacement: NativeUtxoReplacement } | { kind: 'spt'; asset: NativeUtxoAsset; maximumAmount: string } | { kind: 'utxo'; asset?: NativeUtxoAsset } | { kind: 'token'; token: Erc20Metadata } |
  { kind: 'collectible'; collectible: SavedCollectible } | { kind: 'cancel' | 'cancel-saved' | 'speed-up'; hash: string; reference?: SmartAccountCancellationRequest }
>;
type PublicSendTarget = Extract<SendTarget, { kind: 'native' | 'spt' | 'utxo' | 'token' | 'collectible' }>;
const isPublicSendTarget = (target: SendTarget): target is PublicSendTarget =>
  target.kind === 'native' || target.kind === 'token' || target.kind === 'collectible' || target.kind === 'spt' || target.kind === 'utxo';
type NetworkReturn = Readonly<{ local: Controllers; origin: RootOrigin; sourceRevision: number; sourceCatalogueRevision: number } & (
  { kind: 'send'; target: SendTarget; form: NativeUnsignedSendDraft } |
  { kind: 'receive'; continuation: NativeReceiveContinuation }
)>;
type AccountNavigation = Readonly<{ local: Controllers; origin: RootOrigin; choice: NotificationChoice; sourceRevision: number; sourceCatalogueRevision: number }>;
type RemovalScope = { local: Controllers; authority: CustodySnapshot; epoch: number; phase: 'reviewing' | 'working' | 'settled'; outcome?: RemovalScreenOutcome };
type Stage = 'choose' | 'create' | 'import' | 'import-security' | 'backup-intro' | 'backup-auth' | 'words' | 'backup-complete' | 'backup-verify' | 'send' | 'accounts' | 'manage-hd' | 'networks' | 'security' | 'remove-wallet' | 'import-key' | 'recovery' | 'auto-lock' | 'private-notes' | 'note-inventory' | 'note-import' | 'note-deposit' | 'note-capacity' | 'note-maintenance' | 'privacy-settings' | 'restore-notes' | 'backup-notes' | 'connections' | 'ledger' | 'trezor' | 'smart-deploy' | 'smart-resume' | 'smart-authenticator' | 'slh-dsa' | 'smart-modules' | 'sentry-keys' | 'smart-infrastructure';
const INITIAL: CustodySnapshot = { phase: 'opening', revision: 0, presence: 'unknown', backup: 'unknown', account: null, error: null };
const noBalanceSubscribe = () => () => undefined;
const noBalanceSnapshot = () => null;

function custodyContext(state?: CustodySnapshot, catalogue?: NativeWalletCatalogueSnapshot | null) {
  if (state?.phase !== 'ready' || !state.account || !catalogue) return null;
  const identity = `${catalogue.active.accountId}:${state.account.network}`;
  return { context: `${state.revision}:${identity}`, identity };
}

function message(error: unknown, initialImport = false): string {
  const code = error instanceof Error ? error.message : '';
  if (code === 'INVALID_CREDENTIAL') return t("mobile.accounts.invalidCredential");
  if (code === 'DEVICE_UNLOCK_UNAVAILABLE') return t("mobile.walletViews.confirmWithYourDeviceToContinue");
  if (code === 'AUTH_THROTTLED') return t("mobile.accounts.throttled");
  if (code === 'BACKUP_WORDS_MISMATCH') return t("mobile.walletViews.theWordsAreNotInTheRightOrderCheckYourWrittenBackupAndTryAgain");
  if (code === 'INVALID_INPUT') return t("mobile.walletViews.checkYourRecoveryPhrase");
  if (code === 'CANCELLED') return t('mobile.recoveryCopy.requestCancelled');
  if (code === 'BACKUP_EXPIRED') return t('mobile.recoveryCopy.backupExpired');
  if (initialImport) return t('mobile.walletViews.walletSetupWasNotCompleted');
  return t("mobile.walletViews.thisOperationCouldNotBeCompletedYourSavedWalletHasBeenPreserved");
}

export type NativeWalletProps = { onExit(): void; accounts?: WatchWalletBridge; initialAccountId?: string; initialSetup?: 'create' | 'import'; onSelectedNative?(id: string): void; onWalletRemoved?(): void;
  incomingPairing?: NativePairingEntry | null; onPairingHandled?(id: string): void;
  onExplicitNavigation?(): void;
  registerNotificationNavigationGuard?(isBlocked: () => boolean, subscribe: (listener: () => void) => () => void): () => void;
};

function connectionsBlockNotificationNavigation(connections: NativeConnectionsSnapshot) {
  return (connections.status !== 'ready' && connections.status !== 'unavailable') || connections.proposals.length > 0 ||
    !!connections.accountChangeReview || !!connections.preparationReview || !!connections.controlReview ||
    !!connections.sentryReview || !!connections.psbtReview || !!connections.signingReview || !!connections.callsStatus;
}

export function NativeWalletScreen(props: NativeWalletProps) {
  const controllerRef = useRef<Controllers | null>(null);
  return <NativeWalletContent {...props} controllerRef={controllerRef} />;
}

export function NativeWalletContent({ onExit, accounts, initialAccountId, initialSetup, onSelectedNative, onWalletRemoved, incomingPairing, onPairingHandled, onExplicitNavigation, registerNotificationNavigationGuard, controllerRef: controllersRef }: NativeWalletProps & { controllerRef: React.MutableRefObject<Controllers | null> }) {
  useNativeTranslation();
  const viewLock = useSyncExternalStore(publicViewLock.subscribe, publicViewLock.getSnapshot, publicViewLock.getSnapshot);
  useEffect(() => { void publicViewLock.load().catch(() => undefined); }, []);
  const bridge = useRef(accounts);
  const selectedNative = useRef(onSelectedNative);
  useLayoutEffect(() => { bridge.current = accounts; selectedNative.current = onSelectedNative; }, [accounts, onSelectedNative]);
  const requestedAccount = useRef(initialAccountId);
  const lastRequestedAccount = useRef(initialAccountId);
  const finishPublicOpen = useRef<(local: Controllers) => Promise<void>>(async () => undefined);
  const requestedSetup = useRef(initialSetup);
  useLayoutEffect(() => { if (incomingPairing) requestedAccount.current = undefined; }, [incomingPairing]);
  const screenToken = useRef<object>({});
  const pausedIdle = useRef<(() => boolean) | null>(null);
  const detachSubscriptions = useRef<() => void>(() => undefined);
  const recoveryRef = useRef<NativeRecoveryFlow | null>(null);
  const removalRef = useRef<RemovalScope | null>(null);
  const [removalScope, setRemovalScope] = useState<RemovalScope | null>(null);
  const [canRemoveWallet, setCanRemoveWallet] = useState(false);
  const [recoveryFlow, setRecoveryFlow] = useState<NativeRecoveryFlow | null>(null);
  const [recoveryOutcome, setRecoveryOutcome] = useState<RecoveryOutcome | null>(savedRecoveryOutcome);
  const updateSession = useRef<{ close: Promise<void>; leaving: boolean } | null>(null);
  const [updatePhase, setUpdatePhase] = useState<'closing' | 'ready' | 'failed' | null>(null);
  const viewUnlocking = useRef(false);
  const [publicSource, setPublicSource] = useState<PublicCustodySource | null>(null);
  const [controllerOwner, setControllerOwner] = useState<Controllers | null>(null);
  const [recipientResolver, setRecipientResolver] = useState<Controllers['recipientResolver'] | undefined>(undefined);
  const [balanceReader, setBalanceReader] = useState<Controllers['balanceReader'] | null>(null);
  const [sentry, setSentry] = useState<Controllers['sentry'] | null>(null);
  const [sentryScope, setSentryScope] = useState<RootOrigin | null>(null);
  const [guardianEpoch, setGuardianEpoch] = useState(0);
  const [readGuardianRecovery, setReadGuardianRecovery] = useState<Controllers['readGuardianRecovery'] | null>(null);
  const [openGuardianPolicy, setOpenGuardianPolicy] = useState<Controllers['openGuardianPolicy'] | null>(null);
  const [inspectGuardianRemoval, setInspectGuardianRemoval] = useState<Controllers['inspectGuardianRemoval'] | null>(null);
  const [guardianRecoveryController, setGuardianRecoveryController] = useState<Controllers['guardianRecovery'] | null>(null);
  const [recoveryActivity, setRecoveryActivity] = useState<{
    local: Controllers; epoch: number; context: string; targetId: string; payerId: string; chainId: number;
  } | null>(null);
  const guardianActivityHandoff = useRef<{ tab: 'activity' | 'tools'; destination: ReturnType<typeof custodyContext> } | null>(null);
  const [resumeGuardianScope, setResumeGuardianScope] = useState<string | null>(null);
  const [trezorView, setTrezorView] = useState<NativeTrezorView | null>(null);
  const [ledgerView, setLedgerView] = useState<NativeLedgerImportView | null>(null);
  const [ledgerConnection, setLedgerConnection] = useState<NativeLedgerConnectionView | null>(null);
  const [accountView, setAccountView] = useState<Controllers['accounts'] | null>(null);
  const [connectionView, setConnectionView] = useState<Controllers['connections'] | null>(null);
  const [connectionSnapshot, setConnectionSnapshot] = useState<NativeConnectionsSnapshot | null>(null);
  const [signingReview, setSigningReview] = useState<NativeSigningReview | null>(null);
  const [scanIntentExpiresAt, setScanIntentExpiresAt] = useState<number | null>(null);
  const scanStarted = useCallback(() => setScanIntentExpiresAt((previous) => previous && previous > Date.now() ? previous : Date.now() + 5 * 60_000), []);
  const scanFinished = useCallback(() => setScanIntentExpiresAt(null), []);
  useEffect(() => {
    if (scanIntentExpiresAt === null) return;
    const timer = setTimeout(scanFinished, Math.max(0, scanIntentExpiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [scanIntentExpiresAt, scanFinished]);
  const [networkView, setNetworkView] = useState<NativeNetworkView<EvmNetworkId> | null>(null);
  const [catalogue, setCatalogue] = useState<NativeWalletCatalogueSnapshot | null>(null);
  const [transferView, setTransferView] = useState<Controllers['transfers'] | null>(null);
  const [openSmartSend, setOpenSmartSend] = useState<Controllers['openSmartAccountSend'] | null>(null);
  const [openSmartCancellation, setOpenSmartCancellation] = useState<Controllers['openSmartAccountCancellation'] | null>(null);
  const [canSignSmart, setCanSignSmart] = useState(false);
  const [canManageSlh, setCanManageSlh] = useState(false);
  const [canManageModules, setCanManageModules] = useState(false);
  const [openSmartAccountModules, setOpenSmartAccountModules] = useState<Controllers['openSmartAccountModules'] | null>(null);
  const [openSmartInfrastructure, setOpenSmartInfrastructure] = useState<Controllers['openSmartInfrastructure'] | null>(null);
  const [openSlhDsaManagement, setOpenSlhDsaManagement] = useState<Controllers['openSlhDsaManagement'] | null>(null);
  const [canUseWalletAuthenticator, setCanUseWalletAuthenticator] = useState(false);
  const [openWalletAuthenticator, setOpenWalletAuthenticator] = useState<Controllers['openWalletAuthenticator'] | null>(null);
  const [openSmartDeployment, setOpenSmartDeployment] = useState<Controllers['openSmartAccountDeployment'] | null>(null);
  const [smartResumeId, setSmartResumeId] = useState<string | null>(null);
  const [infrastructureResumeId, setInfrastructureResumeId] = useState<string | null>(null);
  const [infrastructureReviewNext, setInfrastructureReviewNext] = useState(false);
  const [openUtxoSend, setOpenUtxoSend] = useState<Controllers['openUtxoSend'] | null>(null);
  const [tokenView, setTokenView] = useState<Controllers['tokens'] | null>(null);
  const [keyExportView, setKeyExportView] = useState<Controllers['keyExport'] | null>(null);
  const [saveIdle, setSaveIdle] = useState<IdlePreferenceSave | null>(null);
  const [openNoteMaintenance, setOpenNoteMaintenance] = useState<Controllers['openNoteMaintenance'] | null>(null);
  const [openPrivacyControls, setOpenPrivacyControls] = useState<Controllers['openPrivacyControls'] | null>(null);
  const [openNoteCapacity, setOpenNoteCapacity] = useState<Controllers['openNoteCapacity'] | null>(null);
  const [readNoteInventory, setReadNoteInventory] = useState<Controllers['readNoteInventory'] | null>(null);
  const [openNoteImport, setOpenNoteImport] = useState<Controllers['openNoteImport'] | null>(null);
  const [openPrivateDeposit, setOpenPrivateDeposit] = useState<Controllers['openPrivateDeposit'] | null>(null);
  const [depositTask, setDepositTask] = useState<NativePrivateDepositTask | null>(null);
  const depositBackupReturn = useRef<{ owner: Controllers; identity: string; task: NativePrivateDepositTask } | null>(null);
  const [depositBackupRoute, setDepositBackupRoute] = useState<{ owner: Controllers; identity: string; task: NativePrivateDepositTask } | null>(null);
  const [transactionActivity, setTransactionActivity] = useState<{ context: string; hash: string } | null>(null);
  const [activityView, setActivityView] = useState<Controllers['activity'] | null>(null);
  const [accountActivity, setAccountActivity] = useState<AccountActivityController | null>(null);
  const [utxoActivityView, setUtxoActivityView] = useState<Controllers['utxoActivity'] | null>(null);
  const [importScope, setImportScope] = useState<{ contextRevision: number; catalogueRevision: number; networkLabel: string; utxo: boolean; utxoAddressTypes?: readonly UtxoImportAddressType[]; token: number; imports: NativeImportView } | null>(null);
  const importRequest = useRef({ token: 0, active: false });
  const [importActiveToken, setImportActiveToken] = useState<number | null>(null);
  const [sendDraft, setSendDraft] = useState<Readonly<{ origin: RootOrigin; target: SendTarget; recipientPicker?: NativeRecipientPicker; resume?: ReturnType<typeof trezorResumeDraft>; resumeId?: string; form?: NativeUnsignedSendDraft; notice?: string }> | null>(null);
  const [portfolioSend, setPortfolioSend] = useState<{ choice: NotificationChoice; target: SendTarget; epoch: number; assertCurrent(): void; release(): void } | null>(null);
  const accountNavigation = useRef<AccountNavigation | null>(null);
  const [portfolioDetail, setPortfolioDetail] = useState<{ owner: Controllers; context: string; detail: NativeAccountDetail } | null>(null);
  const [networkReturn, setNetworkReturn] = useState<NetworkReturn | null>(null);
  const networkReturnOwner = useRef<NetworkReturn | null>(null);
  const [receiveContinuation, setReceiveContinuation] = useState<NativeReceiveContinuation | undefined>(undefined);
  const mounted = useRef(false);
  const abandonedEmptySetup = useRef(false);
  const finishAbandonedSetup = useRef<() => boolean>(() => false);
  const epoch = useRef(0);
  const submitting = useRef(false);
  const feedbackRequest = useRef(0);
  const [snapshot, setSnapshot] = useState(INITIAL);
  const [protectedScreen, setProtectedScreen] = useState(false);
  const [stage, setStage] = useState<Stage>('choose');
  const trezorVisit = useRef<object | null>(null);
  const notificationSnapshot = useSyncExternalStore(nativeActivityNotifications.subscribe, nativeActivityNotifications.getSnapshot, nativeActivityNotifications.getSnapshot);
  const notificationTransition = useRef<{ eventId: string; tapRevision: number } | null>(null);
  const [notificationWake, setNotificationWake] = useState(0);
  const lastNotificationAttempt = useRef('');
  const notificationGuardListener = useRef<(() => void) | null>(null);
  const sourceNavigationActive = useRef(false);
  const onSourceNavigationChange = useCallback((active: boolean) => {
    sourceNavigationActive.current = active;
    notificationGuardListener.current?.();
  }, []);
  const receiveWarningActive = useRef(false);
  const onReceiveWarningChange = useCallback((active: boolean) => {
    receiveWarningActive.current = active;
    notificationGuardListener.current?.();
  }, []);
  const notificationView = useRef({ stage, busy: false, immersive: false });
  const sendBalanceModel = useMemo(() => publicSource && balanceReader ? new NativePortfolioController(publicSource, balanceReader) : null, [publicSource, balanceReader]);
  const accountPortfolio = useMemo(() => {
    const local = controllerOwner;
    if (!publicSource || !balanceReader || !local?.getNotificationChoices || !local.readPortfolioAssets) return null;
    const readQuote = createNativeCoinQuoteReader(walletFetch), readMarket = nativeAssetMarketReaders(walletFetch).price;
    const pendingQuotes = new Map<string, Promise<number | null>>();
    return new AccountPortfolioController({ source: publicSource, reader: balanceReader, choices: () => local.getNotificationChoices(), filter: portfolioFilter,
      assets: (scope, signal, check) => local.readPortfolioAssets(scope, signal, check),
      async nativePrice(choice, currency, signal) {
        const registration = 'kind' in choice.scope.network && choice.scope.network.kind === 'evm' ? choice.scope.network : null;
        const source = nativeCoinQuoteSource(registration);
        if (!source) return null;
        const key = JSON.stringify([source, currency]);
        let pending = pendingQuotes.get(key);
        if (!pending) { pending = readQuote(source, currency, signal).then(value => value?.price ?? null).finally(() => pendingQuotes.delete(key)); pendingQuotes.set(key, pending); }
        return pending;
      },
      async tokenPrice(choice, token, currency, signal) {
        const registration = 'kind' in choice.scope.network && choice.scope.network.kind === 'evm' ? choice.scope.network : null;
        const asset = { kind: 'token' as const, networkId: choice.scope.network.id, registration, contractAddress: token.contractAddress };
        const source = nativeAssetMarketSource(asset);
        const result = source ? await readMarket(source, currency, signal) : null;
        const data = result?.data;
        if (data && !signal.aborted) rememberNativeAssetMarketIcon(asset, data);
        return data?.price ?? null;
      },
    });
  }, [publicSource, balanceReader, controllerOwner]);
  const sendBalance = useSyncExternalStore(sendBalanceModel?.subscribe ?? noBalanceSubscribe, sendBalanceModel?.getSnapshot ?? noBalanceSnapshot, noBalanceSnapshot);
  const showSendBalance = stage === 'send' || stage === 'networks' && networkReturn !== null;
  useEffect(() => showSendBalance ? sendBalanceModel?.connect() : undefined, [showSendBalance, sendBalanceModel]);
  useEffect(() => {
    // Welcome can request a setup screen, but only the real empty-vault result
    // admits it. Never carry that request into an existing or later-reset wallet.
    if (snapshot.presence === 'existing') { requestedSetup.current = undefined; return; }
    if (snapshot.phase !== 'empty' || stage !== 'choose' || !requestedSetup.current) return;
    const target = requestedSetup.current;
    requestedSetup.current = undefined;
    setStage(target);
  }, [snapshot.phase, snapshot.presence, stage]);
  const closePrivateLeaf = useCallback(() => setStage('private-notes'), []);
  const [authenticationStatus, setAuthenticationStatus] = useState<'ready' | 'missing' | 'unsupported' | null>(null);
  const [credentialPresent, setCredentialPresent] = useState<boolean | null>(null);
  const [creationWordCount, setCreationWordCount] = useState<GeneratedPhraseWordCount>(DEFAULT_GENERATED_PHRASE_WORD_COUNT);
  const [phrase, setPhrase] = useState('');
  const [presentation, setPresentation] = useState<SeedBackupPresentation | null>(null);
  const backupCopyOwner = useRef<{ local: Controllers; epoch: number; presentation: SeedBackupPresentation } | null>(null);
  useLayoutEffect(() => {
    const local = controllersRef.current;
    backupCopyOwner.current = stage === 'words' && presentation && local ? { local, epoch: epoch.current, presentation } : null;
  }, [stage, presentation, controllerOwner, controllersRef]);
  const isBackupCopyCurrent = useCallback((shown: SeedBackupPresentation) => {
    const owned = backupCopyOwner.current;
    return !!owned && owned.presentation === shown && mounted.current && AppState.currentState === 'active' &&
      controllersRef.current === owned.local && nativeLifecycle.current(screenToken.current) === owned.local &&
      epoch.current === owned.epoch && owned.local.backup.isCurrent(shown.id);
  }, [controllersRef]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [orphanedStorage, setOrphanedStorage] = useState(false);
  const storageResetOwner = useRef<AbortSignal | null>(null);
  const setStorageResetOwner = useCallback((signal: AbortSignal, active: boolean) => {
    if (active) storageResetOwner.current = signal;
    else if (storageResetOwner.current === signal) storageResetOwner.current = null;
    notificationGuardListener.current?.();
  }, []);
  const rootOrigin = useRef<RootOrigin | null>(null);
  const noteRestore = useNativeNoteBackup(() => {
    const local = controllersRef.current;
    return mounted.current && local && !recoveryRef.current &&
      nativeLifecycle.current(screenToken.current) === local && !nativeLifecycle.hasRecovery(screenToken.current) ? local : null;
  }, mode => setStage(mode === 'restore' ? 'restore-notes' : 'backup-notes'));
  const { cancel: cancelNoteRestore, lock: lockNoteRestore } = noteRestore;

  const clearSecrets = useCallback(() => {
    backupCopyOwner.current = null;
    setPhrase(''); setPresentation(null);
  }, []);
  const [notificationReturnWake, wakeNotificationReturn] = useState(0);
  const [permissionReturn] = useState(() => new NotificationPermissionReturn(() => wakeNotificationReturn(value => value + 1)));
  const [notificationReturn, setNotificationReturn] = useState<NotificationReturn | null>(null);
  const permissionReturnContext = useRef<() => NotificationReturnContext | null>(() => null);
  const cancelNotificationReturn = useCallback(() => { permissionReturn.discard(); setNotificationReturn(null); }, [permissionReturn]);
  const revoke = useCallback((background = false, preserveBackupOutcome = background) => {
    // The AppState owner records exact Suite suspension before authority.lock
    // synchronously revalidates and removes the old request consent.
    const local = controllersRef.current;
    if (background) permissionReturn.pause(permissionReturnContext.current()); else permissionReturn.discard();
    setNotificationReturn(null);
    if (viewUnlocking.current) publicViewLock.cancelUnlock();
    if (background === true) {
      local?.trezor.background();
      local?.connections.backgroundSigning();
    } else {
      void local?.trezor.cancel().catch(() => undefined);
      void local?.connections.cancelSigningHandoff().catch(() => undefined);
    }
    if (background) pausedIdle.current ??= custodyIdle.pause(screenToken.current);
    else { pausedIdle.current = null; custodyIdle.stop(screenToken.current); }
    epoch.current++;
    recoveryRef.current?.cancel();
    const removal = removalRef.current;
    removal?.local.removal.cancel();
    const retainRemoval = removal && removal.phase !== 'reviewing';
    if (removal && !retainRemoval) { removalRef.current = null; setRemovalScope(null); }
    lockNoteRestore(preserveBackupOutcome);
    rootOrigin.current = null;
    accountNavigation.current = null; setPortfolioSend(null); setPortfolioDetail(null);
    networkReturnOwner.current = null; setNetworkReturn(null); setReceiveContinuation(undefined);
    setSentryScope(null);
    importRequest.current.active = false; setImportActiveToken(null); setImportScope(null);
    controllersRef.current?.authentication?.cancel();
    guardianActivityHandoff.current = null;
    setRecoveryActivity(null); setResumeGuardianScope(null); setTransactionActivity(null);
    controllersRef.current?.keyExport.cancel(); controllersRef.current?.backup.cancel(); controllersRef.current?.authority.lock();
    Keyboard.dismiss(); clearSecrets(); setSendDraft(null); setSmartResumeId(null); setInfrastructureResumeId(null); setInfrastructureReviewNext(false); if (!recoveryRef.current && !retainRemoval) setStage('choose'); setError('');
  }, [clearSecrets, lockNoteRestore, controllersRef, permissionReturn]);
  const lockWallet = useCallback((reason?: 'idle') => {
    // Deliberate and idle locks survive reopening; background retirement does not.
    try { void publicViewLock.lock().catch(() => undefined); } finally { revoke(false, reason === 'idle'); }
  }, [revoke]);
  const lockIdleWallet = useCallback(() => lockWallet('idle'), [lockWallet]);
  useLayoutEffect(() => {
    if (!pausedIdle.current && !updateSession.current && mounted.current && AppState.currentState === 'active' && securityPreferences.getSnapshot().status === 'ready') custodyIdle.begin(screenToken.current, lockIdleWallet);
  });
  useLayoutEffect(() => { const owner = screenToken.current; if (!pausedIdle.current) custodyIdle.begin(owner, lockIdleWallet); return () => custodyIdle.stop(owner); }, [lockIdleWallet]);
  const exit = useCallback(() => { abandonedEmptySetup.current = false; cancelNoteRestore(); revoke(); onExit(); }, [cancelNoteRestore, onExit, revoke]);
  useLayoutEffect(() => {
    finishAbandonedSetup.current = () => {
      if (!abandonedEmptySetup.current) return false;
      const local = controllersRef.current, current = local?.authority.getSnapshot();
      if (current?.presence === 'existing') { abandonedEmptySetup.current = false; return false; }
      if (!mounted.current || AppState.currentState !== 'active' || !local ||
          nativeLifecycle.current(screenToken.current) !== local || current?.phase !== 'empty' || current.presence !== 'empty' ||
          submitting.current || busy || recoveryRef.current || removalRef.current || storageResetOwner.current || orphanedStorage || updateSession.current) return false;
      abandonedEmptySetup.current = false;
      exit();
      return true;
    };
  });
  useLayoutEffect(() => { finishAbandonedSetup.current(); });

  const readyContext = useCallback(() => {
    const local = controllersRef.current;
    return custodyContext(local?.authority.getSnapshot(), local?.authority.getCatalogue());
  }, [controllersRef]);
  const draftContext = () => {
    const local = controllersRef.current;
    if (!mounted.current || !protectedScreen || !local || AppState.currentState !== 'active' ||
        updateSession.current || recoveryRef.current || removalRef.current ||
        nativeLifecycle.current(screenToken.current) !== local || publicViewLock.getSnapshot().phase !== 'unlocked') return null;
    return publicSendContext(local.authority.getSnapshot(), local.authority.getCatalogue());
  };
  const sendContext = (origin: RootOrigin) => origin.publicDraft ? draftContext() : readyContext();
  const openResumedSmartOperation = useCallback(async (assertView: () => void, signal: AbortSignal, authentication: NativePrivateAuthenticationScope) => {
    if (AppState.currentState !== 'active') throw new Error('CANCELLED');
    const local = controllersRef.current, origin = rootOrigin.current, id = smartResumeId;
    const check = () => {
      assertView();
      if (!local || !id || !origin || origin.stage !== 'smart-resume' || signal.aborted ||
          !mounted.current || controllersRef.current !== local || rootOrigin.current !== origin ||
          epoch.current !== origin.epoch || (AppState.currentState !== 'active' && !allowsPrivateAuthenticationInterruption(authentication, AppState.currentState)) || readyContext()?.identity !== origin.identity)
        throw new Error('CANCELLED');
    };
    check();
    const operation = await local!.openResumedSmartAccountOperation(id!, signal, check, authentication);
    try { check(); return operation; } catch (error) { await operation.dispose(); throw error; }
  }, [readyContext, smartResumeId, controllersRef]);
  const openResumedInfrastructure = useCallback(async (signal: AbortSignal, assertView: () => void, authentication: NativePrivateAuthenticationScope) => {
    if (AppState.currentState !== 'active') throw new Error('CANCELLED');
    const local = controllersRef.current, origin = rootOrigin.current, id = infrastructureResumeId;
    const check = () => {
      assertView();
      if (!local || !id || !origin || origin.stage !== 'smart-infrastructure' || signal.aborted ||
          !mounted.current || controllersRef.current !== local || rootOrigin.current !== origin ||
          epoch.current !== origin.epoch || (AppState.currentState !== 'active' && !allowsPrivateAuthenticationInterruption(authentication, AppState.currentState)) || readyContext()?.identity !== origin.identity)
        throw new Error('CANCELLED');
    };
    check();
    const controller = await local!.openResumedSmartInfrastructure(id!, signal, check, authentication);
    try { check(); return controller; } catch (error) { controller.dispose(); throw error; }
  }, [readyContext, infrastructureResumeId, controllersRef]);
  const currentShellScope = () => {
    if (stage !== 'choose') return null;
    const local = controllersRef.current, state = local?.authority.getSnapshot(), saved = local?.authority.getCatalogue();
    if (!state || !saved || !state.account || state.phase !== 'ready') return null;
    return `${state.revision}:${saved.active.accountId}:${state.account.network}`;
  };
  const utxo = findUtxoNetwork(snapshot.account?.network, catalogue?.utxoNetworks);
  const sendAvailable = sendBalance?.status === 'available' && sendBalance.units !== null && snapshot.account &&
    sameNativePortfolioAccount(sendBalance.account, { ...snapshot.account, revision: snapshot.revision })
    ? formatBaseUnits(sendBalance.units, utxo?.decimals ?? 18) : undefined;
  const selectedCatalogueAccount = catalogue?.accounts.find(account => account.id === catalogue.active.accountId);
  const publicPortfolioContext = snapshot.account && catalogue && snapshot.phase === 'ready'
    ? `${snapshot.revision}:${catalogue.active.accountId}:${snapshot.account.network}` : null;
  const visiblePortfolioDetail = portfolioDetail?.owner === controllerOwner && portfolioDetail.context === publicPortfolioContext ? portfolioDetail.detail : undefined;
  const selectedAccountType = selectedCatalogueAccount?.type;
  const guardianContext = custodyContext(snapshot, catalogue)?.context;
  const activityTarget = transactionActivity?.context === guardianContext ? transactionActivity : null;
  const consumeActivityTarget = useCallback(() => {
    setTransactionActivity(current => current === activityTarget ? null : current);
  }, [activityTarget]);
  const guardianRecovery = selectedAccountType === 'SmartAccount' && snapshot.account && readGuardianRecovery && guardianContext ? {
    scope: `${guardianEpoch}:${guardianContext}`,
    address: snapshot.account.address,
    manage: openGuardianPolicy && inspectGuardianRemoval ? {
      ledgerConnection: ledgerConnection ?? undefined,
      chainId: Number(getNativeNetwork(snapshot.account.network, catalogue?.networks).chainId),
      inspectRemoval: (signal: AbortSignal, assertView: () => void) => inspectGuardianRemoval(signal, () => {
        assertView();
        if (!mounted.current || epoch.current !== guardianEpoch || AppState.currentState !== 'active' || readyContext()?.context !== guardianContext)
          throw new Error('CANCELLED');
      }),
      open: (draft: Parameters<Controllers['openGuardianPolicy']>[0], signal: AbortSignal, assertView: () => void, authentication: NativePrivateAuthenticationScope) => openGuardianPolicy(draft, signal, () => {
        assertView();
        if (!mounted.current || epoch.current !== guardianEpoch || (AppState.currentState !== 'active' && !allowsPrivateAuthenticationInterruption(authentication, AppState.currentState)) || readyContext()?.context !== guardianContext)
          throw new Error('CANCELLED');
      }, authentication),
    } : undefined,
    recovery: guardianRecoveryController ? {
      chainId: Number(getNativeNetwork(snapshot.account.network, catalogue?.networks).chainId),
      currency: getNativeNetwork(snapshot.account.network, catalogue?.networks).symbol,
      ...getNativeGuardianRecoveryChoices(catalogue?.accounts ?? [], Number(getNativeNetwork(snapshot.account.network, catalogue?.networks).chainId), guardianRecoveryController.supportsPasskeys()),
      openRecoveryAlerts: async () => {
        if (!mounted.current || epoch.current !== guardianEpoch || AppState.currentState !== 'active' || readyContext()?.context !== guardianContext)
          throw new Error('CANCELLED');
        await Linking.openURL(PALI_RECOVERY_ALERTS_URL);
      },
      hasIntent: guardianRecoveryController.hasIntent(),
      onActivity: (payerId: string, chainId: number, hash: string) => openRecoveryActivity(payerId, chainId, hash),
      open: (draft: Parameters<Controllers['guardianRecovery']['open']>[0], signal: AbortSignal, assertView: () => void, authentication: NativePrivateAuthenticationScope) => guardianRecoveryController.open(draft, signal, () => {
        assertView();
        if (!mounted.current || epoch.current !== guardianEpoch || (AppState.currentState !== 'active' && !allowsPrivateAuthenticationInterruption(authentication, AppState.currentState)) || readyContext()?.context !== guardianContext)
          throw new Error('CANCELLED');
      }, authentication),
    } : undefined,
    read: (signal: AbortSignal, assertView: () => void) => readGuardianRecovery(signal, () => {
      assertView();
      if (!mounted.current || epoch.current !== guardianEpoch || AppState.currentState !== 'active' || readyContext()?.context !== guardianContext)
        throw new Error('CANCELLED');
    }),
  } : undefined;

  const closeGuardian = useCallback(() => {
    const local = controllersRef.current;
    if (!mounted.current || !local || epoch.current !== guardianEpoch || AppState.currentState !== 'active' ||
        readyContext()?.context !== guardianContext) return;
    const next = local.authority.getCatalogue();
    setCatalogue(next); bridge.current?.onNativeCatalogue(next);
  }, [guardianEpoch, guardianContext, readyContext, controllersRef]);

  const hasSigningAccount = selectedAccountType === 'HDAccount' || selectedAccountType === 'Imported' || selectedAccountType === 'Ledger' && !!ledgerConnection || selectedAccountType === 'Trezor' && !!trezorView;
  const canSign = !!snapshot.account && hasSigningAccount && nativeSigningEnabled(snapshot.account.network, catalogue?.networks);
  const canReplaceSelectedSmart = !!snapshot.account && selectedAccountType === 'SmartAccount' && !!transferView &&
    nativeSigningEnabled(snapshot.account.network, catalogue?.networks);
  const canSendSmart = !!snapshot.account && selectedAccountType === 'SmartAccount' && !!openSmartSend && !!publicSource && !!balanceReader &&
    canSignSmart &&
    nativeSigningEnabled(snapshot.account.network, catalogue?.networks);
  const canSendUtxo = hasSigningAccount && !!openUtxoSend && !!utxo && supportsUtxoSoftwareCustody(utxo);
  const canSendSpt = canSendUtxo && !!utxo && supportsSptUtxoChain(utxo.chainId);
  const checkUtxoReplacement = useCallback(async (txid: string, assertCurrent: () => void) => {
    if (!openUtxoSend) return [];
    const send = await openUtxoSend(assertCurrent);
    try {
      return await send.availableReplacements(txid, assertCurrent);
    } finally {
      send.cancel();
    }
  }, [openUtxoSend]);
  const canDeposit = !!openPrivateDeposit && !!snapshot.account && !utxo &&
    (selectedAccountType === 'HDAccount' || selectedAccountType === 'Imported') &&
    Number(getNativeNetwork(snapshot.account.network, catalogue?.networks).chainId) === PRIVACY_CHAIN_ID;
  const shellIdentity = stage === 'choose' && snapshot.phase === 'ready' && snapshot.account && catalogue
    ? `${catalogue.active.accountId}:${snapshot.account.network}` : null;
  const onShellNavigation = useCallback((explicit: boolean) => {
    cancelNotificationReturn();
    if (explicit && guardianActivityHandoff.current) {
      guardianActivityHandoff.current = null;
      notificationGuardListener.current?.();
    }
    if (explicit && onExplicitNavigation) { onExplicitNavigation(); return; }
    const tap = notificationTransition.current;
    if (explicit && tap) nativeActivityNotifications.consumeTap(tap.eventId, tap.tapRevision);
  }, [cancelNotificationReturn, onExplicitNavigation]);
  const shell = useRealShell(shellIdentity, currentShellScope, exit, onShellNavigation);
  const restoreRoot = shell.restoreRoot;
  useLayoutEffect(() => {
    permissionReturnContext.current = () => {
      try {
        const local = controllersRef.current, state = local?.authority.getSnapshot(), saved = local?.authority.getCatalogue();
        const current = custodyContext(state, saved);
        if (!mounted.current || !local || !current || publicViewLock.getSnapshot().phase !== 'unlocked' ||
            nativeLifecycle.current(screenToken.current) !== local || recoveryRef.current || removalRef.current) return null;
        return { owner: local, identity: current.identity, scopes: local.getNotificationChoices().map(choice => choice.scope) };
      } catch { return null; }
    };
    if (AppState.currentState !== 'active' || !shellIdentity) return;
    const returned = permissionReturn.take(permissionReturnContext.current());
    if (returned) { setNotificationReturn(returned); restoreRoot('settings', shellIdentity); }
  }, [notificationReturnWake, shellIdentity, snapshot.revision, permissionReturn, restoreRoot, controllersRef]);
  useLayoutEffect(() => () => permissionReturn.discard(), [permissionReturn]);
  useLayoutEffect(() => {
    notificationView.current = { stage, busy, immersive: shell.immersive };
    const handoff = guardianActivityHandoff.current;
    const destination = handoff?.destination;
    // The Tools pane takes over the hold once its immersive view commits.
    if (handoff && destination && (
      AppState.currentState !== 'active' || readyContext()?.context !== destination.context || stage !== 'choose' ||
      shellIdentity === destination.identity && handoff.tab === shell.tab &&
        (handoff.tab === 'activity' || shell.immersive || guardianRecovery?.scope !== `${epoch.current}:${destination.context}`)
    )) guardianActivityHandoff.current = null;
    notificationGuardListener.current?.();
  });
  const nativeFlowBlocksNavigation = useCallback(() => {
    const view = notificationView.current;
    return view.stage !== 'choose' || submitting.current || view.busy || view.immersive || !!rootOrigin.current ||
      sourceNavigationActive.current || receiveWarningActive.current || !!accountNavigation.current || !!recoveryRef.current || !!removalRef.current ||
      !!guardianActivityHandoff.current || !!updateSession.current || !!storageResetOwner.current ||
      controllersRef.current?.authority.getSnapshot().phase === 'authenticating';
  }, [controllersRef]);
  useLayoutEffect(() => {
    const isBlocked = () => {
      const connections = controllersRef.current?.connections.getSnapshot();
      return nativeFlowBlocksNavigation() ||
        !!connections && connections.status !== 'locked' && connectionsBlockNotificationNavigation(connections);
    };
    let blocked = isBlocked();
    let parentListener: (() => void) | undefined;
    notificationGuardListener.current = () => {
      const next = isBlocked();
      if (next === blocked) return;
      blocked = next;
      parentListener?.();
      if (!blocked && mounted.current && nativeActivityNotifications.getSnapshot().pendingEventId) setNotificationWake(value => value + 1);
    };
    const unregister = registerNotificationNavigationGuard?.(isBlocked, listener => {
      parentListener = listener;
      return () => { parentListener = undefined; };
    });
    return () => { notificationGuardListener.current = null; unregister?.(); };
  }, [controllersRef, nativeFlowBlocksNavigation, registerNotificationNavigationGuard]);
  const notificationOwner = controllerOwner;
  const notificationSettings = notificationOwner && snapshot.account && catalogue && snapshot.phase === 'ready' ? {
    scope: `${guardianEpoch}:${snapshot.revision}:${catalogue.revision}`,
    assertCurrent() {
      const current = notificationOwner.authority.getSnapshot(), saved = notificationOwner.authority.getCatalogue();
      if (!mounted.current || controllersRef.current !== notificationOwner || AppState.currentState !== 'active' ||
          current.revision !== snapshot.revision || saved?.revision !== catalogue.revision ||
          current.phase !== 'ready' || notificationView.current.stage !== 'choose' || rootOrigin.current)
        throw Error('CANCELLED');
    },
    readChoices: () => notificationOwner.getNotificationChoices(),
    onPermissionPresentation: (scope: import('../notifications/types').NativeNotificationScope, result: Promise<import('../notifications/types').NotificationPermissionResult>) => {
      setNotificationReturn(null); permissionReturn.capture(permissionReturnContext.current(), scope, result);
    },
    cancelPermissionReturn: cancelNotificationReturn,
  } : undefined;
  const notificationCatalogueRevision = catalogue?.revision;
  useEffect(() => {
    const local = controllersRef.current;
    if (!local || !protectedScreen || notificationCatalogueRevision === undefined || snapshot.phase !== 'ready') return;
    try {
      const choices = local.getNotificationChoices(), catalogueKey = JSON.stringify(choices);
      const check = () => {
        const current = local.authority.getSnapshot(), saved = local.authority.getCatalogue();
        if (!mounted.current || controllersRef.current !== local || current.phase !== 'ready' ||
            current.revision !== snapshot.revision || saved?.revision !== notificationCatalogueRevision ||
            JSON.stringify(local.getNotificationChoices()) !== catalogueKey) throw Error('CANCELLED');
      };
      check();
      void nativeActivityNotifications.replaceAccountTypes(['HDAccount', 'Imported', 'SmartAccount', 'Ledger', 'Trezor'], choices.map(choice => choice.scope), check).catch(() => undefined);
    } catch { /* A locked or replaced owner keeps its existing enrollment until current data is available. */ }
  }, [snapshot.phase, snapshot.revision, notificationCatalogueRevision, protectedScreen, controllersRef]);
  const sentryAvailable = snapshot.phase === 'ready' && !!utxo && sentry?.available() === true;
  const sentryRoute = stage === 'sentry-keys' && sentryAvailable &&
    sentryScope?.context === custodyContext(snapshot, catalogue)?.context;
  const navigateGuardianActivity = async (local: Controllers, before: NativeWalletCatalogueSnapshot, accountId: string,
    chainId: number, tab: 'activity' | 'tools', complete: (context: NonNullable<ReturnType<typeof readyContext>>, capturedEpoch: number) => void) => {
    if (guardianActivityHandoff.current) throw Error('CANCELLED');
    onShellNavigation(true);
    const capturedEpoch = epoch.current;
    const handoff = { tab, destination: null as ReturnType<typeof custodyContext> };
    guardianActivityHandoff.current = handoff;
    notificationGuardListener.current?.();
    try {
      await local.accounts.execute({ kind: 'select', id: accountId }, local.authority.getSnapshot().revision, before.revision);
      const context = readyContext(), after = local.authority.getCatalogue();
      if (guardianActivityHandoff.current !== handoff || !mounted.current || controllersRef.current !== local || epoch.current !== capturedEpoch ||
          AppState.currentState !== 'active' || !context || !after || after.active.accountId !== accountId ||
          Number(getNativeNetwork(after.active.networkId, after.networks).chainId) !== chainId) throw Error('CANCELLED');
      complete(context, capturedEpoch);
      handoff.destination = context;
      restoreRoot(tab, context.identity);
    } finally {
      if (!handoff.destination && guardianActivityHandoff.current === handoff) {
        guardianActivityHandoff.current = null;
        notificationGuardListener.current?.();
      }
    }
  };
  const openRecoveryActivity = async (payerId: string, chainId: number, hash: string) => {
    const local = controllersRef.current;
    const before = local?.authority.getCatalogue();
    if (!local || !before || !guardianContext || readyContext()?.context !== guardianContext ||
        AppState.currentState !== 'active' || !/^0x[0-9a-f]{64}$/i.test(hash) ||
        Number(getNativeNetwork(before.active.networkId, before.networks).chainId) !== chainId ||
        !before.accounts.some(account => account.id === payerId && (account.type === 'HDAccount' || account.type === 'Imported'))) throw Error('CANCELLED');
    await navigateGuardianActivity(local, before, payerId, chainId, 'activity', (context, capturedEpoch) => {
      setRecoveryActivity({ local, epoch: capturedEpoch, context: context.context, targetId: before.active.accountId, payerId, chainId });
      setTransactionActivity({ context: context.context, hash });
    });
  };
  const returnToRecovery = async () => {
    const saved = recoveryActivity;
    if (!saved || !mounted.current || controllersRef.current !== saved.local || epoch.current !== saved.epoch ||
        AppState.currentState !== 'active' || readyContext()?.context !== saved.context) return;
    const before = saved.local.authority.getCatalogue();
    if (!before || !before.accounts.some(account => account.id === saved.targetId && account.type === 'SmartAccount' &&
        account.smartAccount?.chainId === saved.chainId)) return;
    setRecoveryActivity(null);
    await navigateGuardianActivity(saved.local, before, saved.targetId, saved.chainId, 'tools', context => {
      setResumeGuardianScope(`${saved.epoch}:${context.context}`);
    });
  };
  useEffect(() => {
    if (recoveryActivity && (controllersRef.current !== recoveryActivity.local || epoch.current !== recoveryActivity.epoch ||
        readyContext()?.context !== recoveryActivity.context)) setRecoveryActivity(null);
  }, [recoveryActivity, snapshot.revision, readyContext, controllersRef]);
  const openStage = (next: Stage, sendTarget?: SendTarget, explicit = true) => {
    cancelNotificationReturn();
    const local = controllersRef.current;
    const owner = local?.authority.getSnapshot();
    const capturedCatalogue = local?.authority.getCatalogue();
    const current = custodyContext(owner, capturedCatalogue);
    if (stage !== 'choose' || AppState.currentState !== 'active' || !current) return;
    const origin = { tab: shell.tab, stage: next, ...current, epoch: epoch.current };
    if (next === 'slh-dsa' && !local?.canManageSlhDsa()) return;
    if (next === 'smart-modules' && !local?.canManageSmartAccountModules()) return;
    if (next === 'smart-authenticator' && !local?.canUseWalletAuthenticator()) return;
    if (next === 'sentry-keys') {
      if (!local?.sentry.available()) return;
      setSentryScope(origin);
    }
    if (next === 'send') {
      if (!sendTarget || (sendTarget.kind === 'spt' ? !canSendSpt :
        sendTarget.kind === 'utxo-replacement' ? !canSendUtxo : !canSign && !(canSendUtxo && sendTarget.kind === 'native' || canSendSmart && (sendTarget.kind === 'native' || sendTarget.kind === 'token' || sendTarget.kind === 'collectible') ||
          canReplaceSelectedSmart && (sendTarget.kind === 'speed-up' || sendTarget.kind === 'cancel' || sendTarget.kind === 'cancel-saved')))) return;
      const sender = owner?.account?.address.toLowerCase();
      const recipientPicker = sendTarget.kind === 'native' && canSign && local && sender &&
        capturedCatalogue?.accounts.some(({ address }) => address.toLowerCase() !== sender)
        ? {
          current: () => {
            if (AppState.currentState !== 'active' || controllersRef.current !== local ||
                rootOrigin.current !== origin || epoch.current !== origin.epoch) return false;
            const latest = local.authority.getCatalogue();
            return latest?.revision === capturedCatalogue.revision &&
              custodyContext(local.authority.getSnapshot(), latest)?.context === origin.context;
          },
          accounts: () => capturedCatalogue.accounts.flatMap(({ address, label }) =>
            address.toLowerCase() === sender ? [] : [{ address, label }]),
        } : undefined;
      setSendDraft({ origin, target: sendTarget, recipientPicker });
    }
    if (explicit) onExplicitNavigation?.();
    rootOrigin.current = origin;
    if (next === 'trezor') trezorVisit.current = {};
    setStage(next);
  };
  const installPublicSendDraft = (target: PublicSendTarget, explicit = true) => {
    const local = controllersRef.current, current = draftContext();
    if (!local || !current || (target.kind === 'spt' ? !canSendSpt :
      !canSign && !(canSendUtxo && (target.kind === 'native' || target.kind === 'utxo') ||
        canSendSmart && (target.kind === 'native' || target.kind === 'token' || target.kind === 'collectible')))) return false;
    if (explicit) onExplicitNavigation?.();
    cancelNotificationReturn();
    const origin: RootOrigin = { tab: shell.tab, stage: 'send', ...current, publicDraft: current, epoch: epoch.current };
    const catalogue = local.authority.getCatalogue();
    const recipientPicker = target.kind === 'native' && canSign && catalogue &&
      catalogue.accounts.some(({ address }) => address.toLowerCase() !== current.address.toLowerCase()) ? {
        current: () => rootOrigin.current === origin && controllersRef.current === local &&
          epoch.current === origin.epoch && draftContext()?.context === origin.context &&
          local.authority.getCatalogue()?.revision === catalogue.revision,
        accounts: () => catalogue.accounts.flatMap(({ address, label }) =>
          address.toLowerCase() === current.address.toLowerCase() ? [] : [{ address, label }]),
      } : undefined;
    rootOrigin.current = origin;
    setSendDraft({ origin, target, recipientPicker });
    setStage('send');
    return true;
  };
  const openSendDraft = (target: PublicSendTarget) => {
    if (stage === 'choose') installPublicSendDraft(target);
  };
  const networkRouteCurrent = (route: NetworkReturn) => mounted.current && networkReturnOwner.current === route &&
    controllersRef.current === route.local && epoch.current === route.origin.epoch && rootOrigin.current === route.origin && AppState.currentState === 'active';
  const changeSendAsset = (form: Extract<NativeUnsignedSendDraft, { kind: 'evm' }>, token?: Erc20Metadata) => {
    const local = controllersRef.current, saved = sendDraft, before = saved ? sendContext(saved.origin) : null, captured = epoch.current;
    if (!local || !saved || !before || stage !== 'send' || rootOrigin.current !== saved.origin || before.context !== saved.origin.context ||
        AppState.currentState !== 'active' || (saved.target.kind !== 'native' && saved.target.kind !== 'token')) return;
    local.transfers.cancel();
    const closing = selectedAccountType === 'Trezor' ? local.trezor?.cancel() : Promise.resolve();
    void Promise.resolve(closing).then(() => {
      if (!mounted.current || controllersRef.current !== local || epoch.current !== captured || rootOrigin.current !== saved.origin ||
          AppState.currentState !== 'active' || sendContext(saved.origin)?.context !== before.context) return;
      setSendDraft({ ...saved, target: token ? { kind: 'token', token } : { kind: 'native' },
        form: { kind: 'evm', recipient: form.recipient, amount: '', nonce: '', max: false, advanced: false } });
    }).catch(() => undefined);
  };
  const navigateAccount = async (choice: NotificationChoice, assertView: () => void,
    complete: (context: { context: string; identity: string }, check: () => void, local: Controllers, release: () => void) => void | 'queued', explicit = true) => {
    assertView();
    const local = controllersRef.current, state = local?.authority.getSnapshot(), saved = local?.authority.getCatalogue();
    if (!mounted.current || !local || !state?.account || !saved || stage !== 'choose' || accountNavigation.current || rootOrigin.current ||
        AppState.currentState !== 'active' || state.phase !== 'ready' ||
        saved.active.accountId !== choice.scope.accountId || state.account.address !== choice.scope.accountAddress ||
        !local.getNotificationChoices().some(current => JSON.stringify(current.scope) === JSON.stringify(choice.scope))) throw Error('CANCELLED');
    if (explicit) onExplicitNavigation?.();
    cancelNotificationReturn();
    const origin: RootOrigin = { tab: shell.tab, stage: 'networks', epoch: epoch.current,
      context: `${state.revision}:${saved.active.accountId}:${state.account.network}`, identity: `${saved.active.accountId}:${state.account.network}` };
    const intent: AccountNavigation = { local, origin, choice, sourceRevision: state.revision, sourceCatalogueRevision: saved.revision };
    // From here the wallet owns navigation. Expected authentication may unmount the initiating public view.
    accountNavigation.current = intent; rootOrigin.current = origin;
    notificationGuardListener.current?.();
    let queued = false;
    const release = () => {
      if (accountNavigation.current === intent) accountNavigation.current = null;
      if (rootOrigin.current === origin) rootOrigin.current = null;
      notificationGuardListener.current?.();
    };
    const check = () => {
      const current = local.authority.getSnapshot();
      if (!mounted.current || controllersRef.current !== local || accountNavigation.current !== intent || rootOrigin.current !== origin ||
          epoch.current !== origin.epoch || AppState.currentState !== 'active' ||
          !['ready', 'authenticating'].includes(current.phase) ||
          current.revision < intent.sourceRevision || current.revision > intent.sourceRevision + 1) throw Error('CANCELLED');
    };
    try {
      check();
      if (saved.active.networkId !== choice.scope.network.id) {
        const receipt = await local.authority.selectNetwork(choice.scope.network.id, state.revision, saved.revision, proof => {
          check(); proof.assertCurrent();
          if (proof.sourceCatalogueRevision !== saved.revision || proof.selection.accountId !== choice.scope.accountId ||
              proof.selection.address !== choice.scope.accountAddress || proof.selection.networkId !== choice.scope.network.id ||
              JSON.stringify(proof.target) !== JSON.stringify(choice.scope.network)) throw Error('CANCELLED');
        });
        check(); receipt.assertCurrent();
      }
      const current = local.authority.getSnapshot(), selected = local.authority.getCatalogue();
      check();
      if (!current.account || current.phase !== 'ready' || selected?.active.accountId !== choice.scope.accountId ||
          current.account.address !== choice.scope.accountAddress || current.account.network !== choice.scope.network.id ||
          !local.getNotificationChoices().some(value => JSON.stringify(value.scope) === JSON.stringify(choice.scope))) throw Error('CANCELLED');
      const context = { context: `${current.revision}:${selected.active.accountId}:${current.account.network}`,
        identity: `${selected.active.accountId}:${current.account.network}` };
      const checkDestination = () => {
        check();
        const next = local.authority.getSnapshot(), catalogue = local.authority.getCatalogue();
        if (!mounted.current || controllersRef.current !== local || epoch.current !== origin.epoch || AppState.currentState !== 'active' ||
            !next.account || next.phase !== 'ready' ||
            `${next.revision}:${catalogue?.active.accountId}:${next.account.network}` !== context.context ||
            next.account.address !== choice.scope.accountAddress) throw Error('CANCELLED');
      };
      checkDestination(); queued = complete(context, checkDestination, local, release) === 'queued';
    } finally {
      if (!queued) release();
    }
  };
  const cancelAccountNavigation = () => {
    const intent = accountNavigation.current;
    if (!intent) return;
    accountNavigation.current = null;
    if (rootOrigin.current === intent.origin) rootOrigin.current = null;
    setPortfolioSend(null); intent.local.authority.cancelAccountOperation();
  };
  const selectPortfolioNetwork = (choice: NotificationChoice, assertView: () => void) => navigateAccount(choice, assertView, () => {});
  const sendFromPortfolio = (choice: NotificationChoice, token: Erc20Metadata | undefined, assertView: () => void, fromSourceSheet = false) => {
    return navigateAccount(choice, assertView, (_context, check, _local, release) => {
      setPortfolioSend({ choice, target: token ? { kind: 'token', token } : { kind: 'native' }, epoch: epoch.current, assertCurrent: check, release }); return 'queued';
    }, !fromSourceSheet);
  };
  const openPortfolioDetail = (choice: NotificationChoice, receive: boolean, token: string | undefined, assertView: () => void) =>
    navigateAccount(choice, assertView, (context, _check, local) => {
      setPortfolioDetail({ owner: local, context: context.context, detail: { accountId: choice.scope.accountId, networkId: choice.scope.network.id, receive, token } });
      restoreRoot('wallet', context.identity);
    }, false);
  const consumePortfolioReceiveIntent = () => {
    setPortfolioDetail(current => current?.owner === controllerOwner && current.context === publicPortfolioContext && current.detail === visiblePortfolioDetail
      ? { ...current, detail: { ...current.detail, receive: false } } : current);
    setReceiveContinuation(current => current === receiveContinuation ? undefined : current);
  };
  const openPortfolioActivity = async (choice: NotificationChoice | undefined, assertView: () => void) => {
    if (!choice) { assertView(); shell.select('activity'); return; }
    await navigateAccount(choice, assertView, context => restoreRoot('activity', context.identity));
  };
  const openAccountActivityAction = (entry: AccountActivityRow, action: AccountActivityAction, hash: string, assertView: () => void, reference?: SmartAccountCancellationRequest) => {
    if (reference && (action !== 'cancel' || (entry.row.authorizationOnly
      ? reference.operationHash !== undefined || !entry.row.smartAuthorizations?.some(value => value.instruction.operationHash === reference.originalHash)
      : entry.row.local?.cancellationRetry !== reference)))
      return Promise.reject(Error('CANCELLED'));
    if (!/^0x[0-9a-f]{64}$/i.test(hash) || entry.row.hash !== hash) return Promise.reject(Error('CANCELLED'));
    return navigateAccount(entry.choice, assertView, (_context, check, _local, release) => {
      setPortfolioSend({ choice: entry.choice, target: { kind: action, hash, ...(reference ? { reference } : {}) }, epoch: epoch.current, assertCurrent: check, release }); return 'queued';
    });
  };
  useEffect(() => {
    if (!portfolioSend) return;
    let current = true;
    queueMicrotask(() => {
      if (!current || !mounted.current) return;
      const saved = controllersRef.current?.authority.getCatalogue(), state = controllersRef.current?.authority.getSnapshot();
      setPortfolioSend(pending => pending === portfolioSend ? null : pending);
      try { portfolioSend.assertCurrent(); } catch { portfolioSend.release(); return; }
      if (epoch.current !== portfolioSend.epoch || stage !== 'choose' || !state ||
          state.phase !== 'ready' ||
          saved?.active.accountId !== portfolioSend.choice.scope.accountId || state.account?.network !== portfolioSend.choice.scope.network.id ||
          state.account.address !== portfolioSend.choice.scope.accountAddress) { portfolioSend.release(); return; }
      portfolioSend.release();
      if (isPublicSendTarget(portfolioSend.target)) installPublicSendDraft(portfolioSend.target, false);
      else openStage('send', portfolioSend.target, false);
    });
    return () => { current = false; };
  });
  const openSendNetwork = (form: NativeUnsignedSendDraft) => {
    const local = controllersRef.current, saved = sendDraft, before = saved ? sendContext(saved.origin) : null, captured = epoch.current;
    if (!local || !before || !saved || rootOrigin.current !== saved.origin || before.context !== saved.origin.context ||
        stage !== 'send' || AppState.currentState !== 'active') return;
    if (form.kind === 'evm') local.transfers.cancel();
    const closeHardware = form.kind === 'evm' && selectedAccountType === 'Trezor' ? local.trezor?.cancel() : Promise.resolve();
    void Promise.resolve(closeHardware).then(() => {
      const current = sendContext(saved.origin), catalogue = local.authority.getCatalogue();
      if (!mounted.current || controllersRef.current !== local || epoch.current !== captured || rootOrigin.current !== saved.origin ||
          AppState.currentState !== 'active' || current?.context !== before.context || !catalogue) return;
      const origin: RootOrigin = { ...saved.origin, stage: 'networks' };
      const route: NetworkReturn = { kind: 'send', local, origin, sourceRevision: local.authority.getSnapshot().revision,
        sourceCatalogueRevision: catalogue.revision, target: saved.target, form: Object.freeze({ ...form }) };
      networkReturnOwner.current = route; setNetworkReturn(route); rootOrigin.current = origin;
      setSendDraft(null); setStage('networks');
    }).catch(() => { if (mounted.current && controllersRef.current === local && epoch.current === captured) setError(t("mobile.walletViews.theCurrentRequestIsStillClosingTryAgain")); });
  };
  const openReceiveNetwork = (continuation: NativeReceiveContinuation) => {
    const local = controllersRef.current, current = readyContext(), catalogue = local?.authority.getCatalogue(), account = local?.authority.getSnapshot().account;
    if (!local || !current || !catalogue || !account || stage !== 'choose' || AppState.currentState !== 'active' ||
        continuation.account.revision !== local.authority.getSnapshot().revision || continuation.account.network !== account.network || continuation.account.address !== account.address) return;
    const origin: RootOrigin = { tab: shell.tab, stage: 'networks', ...current, epoch: epoch.current };
    const route: NetworkReturn = { kind: 'receive', local, origin, sourceRevision: local.authority.getSnapshot().revision,
      sourceCatalogueRevision: catalogue.revision, continuation };
    networkReturnOwner.current = route; setNetworkReturn(route); rootOrigin.current = origin; setStage('networks');
  };
  const finishNetworkSelection = (route: NetworkReturn, receipt?: NativeNetworkSelectionReceipt) => {
    if (!networkRouteCurrent(route)) return;
    const current = route.kind === 'send' ? sendContext(route.origin) : readyContext();
    if (receipt) {
      try { receipt.assertCurrent(); } catch { return; }
      if (!current || receipt.sourceContextRevision !== route.sourceRevision || receipt.sourceCatalogueRevision !== route.sourceCatalogueRevision ||
          receipt.selection.networkId !== route.local.authority.getSnapshot().account?.network || receipt.selection.address !== route.local.authority.getSnapshot().account?.address) return;
    }
    networkReturnOwner.current = null; setNetworkReturn(null);
    if (!current || !receipt && current.context !== route.origin.context) { rootOrigin.current = null; setSendDraft(null); setReceiveContinuation(undefined); setStage('choose'); return; }
    if (route.kind === 'send') {
      const origin: RootOrigin = { tab: route.origin.tab, stage: 'send', ...current, epoch: epoch.current,
        ...(route.origin.publicDraft && 'networkIdentity' in current ? { publicDraft: current as PublicSendContext } : {}) };
      rootOrigin.current = origin;
      setSendDraft({ origin, target: receipt ? { kind: 'native' } : route.target,
        form: receipt ? sendDraftForNetwork(route.form, receipt.target) : route.form,
        ...(receipt ? { notice: NETWORK_CHANGED_DRAFT_NOTICE } : {}) });
      setStage('send');
    } else {
      const account = route.local.authority.getSnapshot().account!;
      setReceiveContinuation(receipt ? { account: { ...account, revision: receipt.contextRevision }, backupAcknowledged: false } : route.continuation);
      rootOrigin.current = null; setStage('choose'); shell.restoreRoot(route.origin.tab, current.identity);
    }
  };
  useEffect(() => {
    const eventId = notificationSnapshot.pendingEventId, local = controllersRef.current;
    const tapRevision = notificationSnapshot.tapRevision;
    const capturedEpoch = epoch.current;
    const attemptKey = `${eventId}:${tapRevision}:${capturedEpoch}:${snapshot.revision}`;
    if (!eventId || tapRevision === undefined || !local || !protectedScreen || snapshot.phase !== 'ready' ||
        notificationTransition.current || lastNotificationAttempt.current === attemptKey || AppState.currentState !== 'active') return;
    const navigationBlocked = () => nativeFlowBlocksNavigation() || connectionsBlockNotificationNavigation(local.connections.getSnapshot());
    if (navigationBlocked()) return;
    let deferredForNavigation = false;
    const token = { eventId, tapRevision };
    notificationTransition.current = token; lastNotificationAttempt.current = attemptKey;
    const check = () => {
      const pending = nativeActivityNotifications.getSnapshot();
      if (!mounted.current || controllersRef.current !== local || epoch.current !== capturedEpoch || notificationTransition.current !== token ||
          pending.pendingEventId !== eventId || pending.tapRevision !== tapRevision || AppState.currentState !== 'active') throw Error('CANCELLED');
      if (navigationBlocked()) {
        deferredForNavigation = true;
        throw Error('CANCELLED');
      }
    };
    void (async () => {
      const owner = await nativeActivityNotifications.getPendingOwner();
      check();
      if (!owner || owner.accountType === 'watch') return;
      const choices = local.getNotificationChoices();
      const catalogueKey = JSON.stringify(choices);
      const currentChoice = (id: string) => {
        check();
        const current = local.getNotificationChoices();
        if (JSON.stringify(current) !== catalogueKey) throw Error('CANCELLED');
        return current.find(choice => choice.scope.id === id);
      };
      const route = await nativeActivityNotifications.readTapAfterUnlock(eventId, tapRevision, scope => {
        try { return JSON.stringify(currentChoice(scope.id)?.scope) === JSON.stringify(scope); } catch { return false; }
      });
      if (!route) return;
      const choice = currentChoice(route.scopeId);
      if (!choice || route.accountId !== choice.scope.accountId || route.networkId !== choice.scope.network.id) return;
      let saved = local.authority.getCatalogue();
      if (!saved) return;
      if (saved.active.networkId !== route.networkId) {
        const receipt = await local.authority.selectNetwork(route.networkId, local.authority.getSnapshot().revision, saved.revision, () => {});
        check(); receipt.assertCurrent(); currentChoice(route.scopeId);
      }
      saved = local.authority.getCatalogue();
      if (!saved || !saved.accounts.some(account => account.id === route.accountId && account.address === choice.scope.accountAddress)) return;
      if (saved.active.accountId !== route.accountId) {
        await local.accounts.execute({ kind: 'select', id: route.accountId }, local.authority.getSnapshot().revision, saved.revision);
        check(); currentChoice(route.scopeId);
      }
      const current = readyContext(), selected = local.authority.getCatalogue(), account = local.authority.getSnapshot().account;
      if (!current || selected?.active.accountId !== route.accountId || account?.network !== route.networkId || account.address !== choice.scope.accountAddress) return;
      if (route.kind.startsWith('transaction-')) {
        setTransactionActivity(route.transactionHash ? { context: current.context, hash: route.transactionHash } : null);
        restoreRoot('activity', current.identity);
      } else {
        setResumeGuardianScope(`${capturedEpoch}:${current.context}`);
        restoreRoot('tools', current.identity);
      }
      nativeActivityNotifications.consumeTap(eventId, tapRevision);
    })().catch(() => undefined).finally(() => {
      if (notificationTransition.current !== token) return;
      notificationTransition.current = null;
      if (deferredForNavigation) lastNotificationAttempt.current = '';
      const pending = nativeActivityNotifications.getSnapshot();
      if (mounted.current && pending.pendingEventId && (pending.pendingEventId !== eventId || pending.tapRevision !== tapRevision ||
          epoch.current !== capturedEpoch || deferredForNavigation && !navigationBlocked())) setNotificationWake(value => value + 1);
    });
  }, [notificationSnapshot.pendingEventId, notificationSnapshot.tapRevision, notificationWake, snapshot.phase, snapshot.revision, protectedScreen, stage, busy, shell.immersive, connectionSnapshot, controllersRef, nativeFlowBlocksNavigation, readyContext, restoreRoot]);
  useEffect(() => {
    if (incomingPairing && incomingPairing.expiresAt <= Date.now()) { onPairingHandled?.(incomingPairing.id); return; }
    const pendingLink = incomingPairing && onPairingHandled;
    const resumeScan = scanIntentExpiresAt !== null && scanIntentExpiresAt > Date.now();
    if (!pendingLink && !resumeScan) return;
    if (AppState.currentState !== 'active' || !protectedScreen || busy ||
        snapshot.phase !== 'ready' || stage !== 'choose' || shell.immersive ||
        !connectionView || connectionSnapshot?.status !== 'ready' ||
        connectionSnapshot.proposals.length || connectionSnapshot.accountChangeReview || connectionSnapshot.preparationReview || connectionSnapshot.controlReview || connectionSnapshot.sentryReview || connectionSnapshot.psbtReview || signingReview) return;
    const current = readyContext();
    if (!current) return;
    const capturedEpoch = epoch.current;
    let active = true;
    queueMicrotask(() => {
      const connections = connectionView.getSnapshot();
      const linkCurrent = incomingPairing && incomingPairing.expiresAt > Date.now();
      const scanCurrent = scanIntentExpiresAt !== null && scanIntentExpiresAt > Date.now();
      if ((!linkCurrent && !scanCurrent) || !active || !mounted.current || rootOrigin.current || epoch.current !== capturedEpoch ||
          AppState.currentState !== 'active' || readyContext()?.context !== current.context ||
          connections.status !== 'ready' || connections.proposals.length || connections.accountChangeReview || connections.preparationReview || connections.controlReview || connections.sentryReview || connections.psbtReview || connections.signingReview) return;
      rootOrigin.current = { tab: shell.tab, stage: 'connections', ...current, epoch: capturedEpoch };
      setStage('connections');
    });
    return () => { active = false; };
  }, [incomingPairing, onPairingHandled, protectedScreen, busy, snapshot.phase, snapshot.revision, stage,
    shell.immersive, connectionView, connectionSnapshot, signingReview, scanIntentExpiresAt, readyContext, shell.tab]);
  const clearStage = () => {
    networkReturnOwner.current = null; setNetworkReturn(null); setReceiveContinuation(undefined);
    depositBackupReturn.current = null; setDepositBackupRoute(null); setDepositTask(null);
    rootOrigin.current = null;
    if (stage === 'smart-infrastructure' || stage === 'smart-deploy' || stage === 'smart-resume' || stage === 'smart-authenticator' || stage === 'slh-dsa' || stage === 'smart-modules' || stage === 'send' && selectedAccountType === 'SmartAccount') setCatalogue(controllersRef.current?.authority.getCatalogue() ?? null);
    const local = controllersRef.current;
    setCanSignSmart(local?.canSignSmartAccount() === true); setCanManageSlh(local?.canManageSlhDsa() === true); setCanManageModules(local?.canManageSmartAccountModules() === true);
    setCanUseWalletAuthenticator(local?.canUseWalletAuthenticator() === true);
    setSendDraft(null);
    setSmartResumeId(null); setInfrastructureResumeId(null); setInfrastructureReviewNext(false);
    setSentryScope(null);
    setStage('choose');
  };
  const securityOrigin = rootOrigin.current;
  const securityOwner = controllersRef.current;
  const ownsSecurityRoute = () =>
    securityOrigin?.stage === 'security' && !!securityOwner && mounted.current && AppState.currentState === 'active' &&
      controllersRef.current === securityOwner && nativeLifecycle.current(screenToken.current) === securityOwner &&
      rootOrigin.current === securityOrigin && epoch.current === securityOrigin.epoch && notificationView.current.stage === stage;
  const securityRouteCurrent = () => {
    const current = readyContext();
    return !!securityOrigin && ownsSecurityRoute() &&
      current?.context === securityOrigin.context && current.identity === securityOrigin.identity;
  };
  const openSecurityChild = (next: 'auto-lock' | 'backup-intro') => {
    if (stage !== 'security' || !securityRouteCurrent()) return;
    // Each visit owns a distinct return token without changing its account/session binding.
    rootOrigin.current = { ...securityOrigin! };
    setStage(next);
  };
  const closeStage = () => {
    if (stage === 'auto-lock' && securityOrigin?.stage === 'security') {
      if (!ownsSecurityRoute()) return;
      if (securityRouteCurrent()) { setStage('security'); return; }
    }
    const origin = rootOrigin.current, current = origin ? sendContext(origin) : readyContext();
    clearStage();
    if (origin && current && AppState.currentState === 'active' && origin.context === current.context && origin.identity === current.identity && origin.epoch === epoch.current)
      shell.restoreRoot(origin.tab, origin.identity);
  };
  const closeBackup = () => {
    if (securityOrigin?.stage === 'security' && !ownsSecurityRoute()) return;
    // In-flight credential work keeps the existing lock-on-leave behavior.
    if (submitting.current) { revoke(); return; }
    controllersRef.current?.backup.cancel(); clearSecrets(); setError('');
    if (securityOrigin && securityRouteCurrent()) setStage('security'); else closeStage();
  };
  const backFromBackupVerification = () => {
    if (!presentation || AppState.currentState !== 'active' || !controllersRef.current?.backup.isCurrent(presentation.id)) return;
    if (submitting.current) { closeBackup(); return; }
    setStage(current => current === 'backup-verify' ? 'words' : current);
  };
  const sendTarget = stage === 'send' && sendDraft &&
    sendDraft.origin.context === (sendDraft.origin.publicDraft ? publicSendContext(snapshot, catalogue) : custodyContext(snapshot, catalogue))?.context
    ? sendDraft.target : undefined;
  const canReplaceSmart = selectedAccountType === 'SmartAccount' && (sendTarget?.kind === 'speed-up' || sendTarget?.kind === 'cancel' || sendTarget?.kind === 'cancel-saved');
  const openSelectedSmartCancellation = useCallback((assertCurrent: () => void, signal: AbortSignal, authentication: NativePrivateAuthenticationScope) => {
    if (!openSmartCancellation || !sendTarget || sendTarget.kind !== 'cancel' && sendTarget.kind !== 'cancel-saved') throw Error('CANCELLED');
    return openSmartCancellation(sendTarget.reference ?? { originalHash: sendTarget.hash }, assertCurrent, signal, authentication);
  }, [openSmartCancellation, sendTarget]);
  const completedOrigin = rootOrigin.current;
  const viewCompletedTransaction = (hash: string) => {
    const context = readyContext();
    if (!mounted.current || !completedOrigin || rootOrigin.current !== completedOrigin || epoch.current !== completedOrigin.epoch ||
        !context || context.context !== completedOrigin.context || AppState.currentState !== 'active' || !/^0x[0-9a-f]{64}$/i.test(hash)) return;
    clearStage();
    setTransactionActivity({ context: context.context, hash });
    shell.restoreRoot('activity', context.identity);
  };

  const clearOwnerView = useCallback(() => {
    guardianActivityHandoff.current = null;
    networkReturnOwner.current = null; setNetworkReturn(null); setReceiveContinuation(undefined);
    depositBackupReturn.current = null; setDepositBackupRoute(null); setDepositTask(null);
    cancelNoteRestore();
    detachSubscriptions.current(); detachSubscriptions.current = () => undefined;
    controllersRef.current = null;
    accountNavigation.current = null; setPortfolioSend(null); setPortfolioDetail(null);
    setControllerOwner(null);
    setSentry(null); setSentryScope(null);
    if (rootOrigin.current?.stage === 'send' || rootOrigin.current?.stage === 'smart-resume') {
      rootOrigin.current = null;
      setSendDraft(null);
      setStage((current) => current === 'send' || current === 'smart-resume' ? 'choose' : current);
    }
    setCanRemoveWallet(false); setAuthenticationStatus(null); setCredentialPresent(null);
    setCanSignSmart(false); setCanManageSlh(false); setOpenSlhDsaManagement(null); setCanManageModules(false); setOpenSmartAccountModules(null); setOpenSmartInfrastructure(null);
    setCanUseWalletAuthenticator(false); setOpenWalletAuthenticator(null); setSmartResumeId(null); setInfrastructureResumeId(null); setInfrastructureReviewNext(false);
    setPublicSource(null); setBalanceReader(null); setRecipientResolver(undefined); setReadGuardianRecovery(null); setOpenGuardianPolicy(null); setInspectGuardianRemoval(null); setGuardianRecoveryController(null); setRecoveryActivity(null); setResumeGuardianScope(null); setAccountView(null); setTrezorView(null); setLedgerView(null); setLedgerConnection(null); setConnectionView(null); setConnectionSnapshot(null); setSigningReview(null); setNetworkView(null);
    setOpenNoteCapacity(null); setReadNoteInventory(null); setOpenPrivateDeposit(null); setTransactionActivity(null); setSaveIdle(null); setCatalogue(null); setTransferView(null); setOpenUtxoSend(null); setOpenSmartDeployment(null); setOpenSmartSend(null); setOpenSmartCancellation(null); setTokenView(null); setKeyExportView(null); setActivityView(null); setUtxoActivityView(null);
    bridge.current?.onNativeCatalogue(null);
  }, [cancelNoteRestore, controllersRef]);
  const attach = useCallback((local: Controllers) => {
    detachSubscriptions.current(); controllersRef.current = local;
    setCanRemoveWallet(!!local.removal);
    setOpenSlhDsaManagement(() => async (signal: AbortSignal, assertView: () => void, authentication: NativePrivateAuthenticationScope) => {
      if (AppState.currentState !== 'active') throw new Error('CANCELLED');
      const origin = rootOrigin.current, address = local.authority.getSnapshot().account?.address;
      const check = () => {
        assertView();
        if (!origin || origin.stage !== 'slh-dsa' || !address || !mounted.current || controllersRef.current !== local ||
            rootOrigin.current !== origin || epoch.current !== origin.epoch || (AppState.currentState !== 'active' && !allowsPrivateAuthenticationInterruption(authentication, AppState.currentState)) ||
            readyContext()?.identity !== origin.identity || local.authority.getSnapshot().account?.address !== address)
          throw new Error('CANCELLED');
      };
      check(); const manager = await local.openSlhDsaManagement(signal, check, authentication); check(); return manager;
    });
    setOpenSmartInfrastructure(() => async (signal: AbortSignal, assertView: () => void, authentication: NativePrivateAuthenticationScope) => {
      if (AppState.currentState !== 'active') throw new Error('CANCELLED');
      const origin = rootOrigin.current, address = local.authority.getSnapshot().account?.address;
      const check = () => {
        assertView();
        if (!origin || origin.stage !== 'smart-infrastructure' || !address || !mounted.current || controllersRef.current !== local ||
            rootOrigin.current !== origin || epoch.current !== origin.epoch || (AppState.currentState !== 'active' && !allowsPrivateAuthenticationInterruption(authentication, AppState.currentState)) ||
            readyContext()?.identity !== origin.identity || local.authority.getSnapshot().account?.address !== address)
          throw new Error('CANCELLED');
      };
      check(); const manager = await local.openSmartInfrastructure(signal, check, authentication);
      try { check(); return manager; } catch (error) { manager.dispose(); throw error; }
    });
    setOpenSmartAccountModules(() => async (signal: AbortSignal, assertView: () => void, authentication: NativePrivateAuthenticationScope) => {
      if (AppState.currentState !== 'active') throw new Error('CANCELLED');
      const origin = rootOrigin.current, address = local.authority.getSnapshot().account?.address;
      const check = () => {
        assertView();
        if (!origin || origin.stage !== 'smart-modules' || !address || !mounted.current || controllersRef.current !== local ||
            rootOrigin.current !== origin || epoch.current !== origin.epoch || (AppState.currentState !== 'active' && !allowsPrivateAuthenticationInterruption(authentication, AppState.currentState)) ||
            readyContext()?.identity !== origin.identity || local.authority.getSnapshot().account?.address !== address)
          throw new Error('CANCELLED');
      };
      check(); const manager = await local.openSmartAccountModules(signal, check, authentication); check(); return manager;
    });
    setOpenWalletAuthenticator(() => async (signal: AbortSignal, assertView: () => void, authentication: NativePrivateAuthenticationScope) => {
      if (AppState.currentState !== 'active') throw new Error('CANCELLED');
      const origin = rootOrigin.current;
      const address = local.authority.getSnapshot().account?.address;
      const check = () => {
        assertView();
        if (!origin || origin.stage !== 'smart-authenticator' || !address ||
            !mounted.current || controllersRef.current !== local || rootOrigin.current !== origin ||
            epoch.current !== origin.epoch || (AppState.currentState !== 'active' && !allowsPrivateAuthenticationInterruption(authentication, AppState.currentState)) ||
            readyContext()?.identity !== origin.identity || local.authority.getSnapshot().account?.address !== address)
          throw new Error('CANCELLED');
      };
      check();
      const operation = await local.openWalletAuthenticator(signal, check, authentication);
      try {
        check();
        return operation;
      } catch (error) {
        await operation.dispose().catch(() => undefined);
        throw error;
      }
    });
    setReadGuardianRecovery(() => (signal: AbortSignal, assertView: () => void) => {
      const capturedEpoch = epoch.current;
      return local.readGuardianRecovery(signal, () => {
        assertView();
        if (!mounted.current || controllersRef.current !== local || epoch.current !== capturedEpoch)
          throw new Error('CANCELLED');
      });
    });
    const networks = createNativeNetworkView(local.authority, { utxoSendAvailable: !!local.openUtxoSend, fetch: walletFetch });
    const publicView: PublicCustodySource = Object.freeze({
      getSnapshot: () => local.authority.getSnapshot(),
      getCatalogue: () => local.authority.getCatalogue(),
      subscribe: (listener: Parameters<PublicCustodySource['subscribe']>[0]) => local.authority.subscribe(listener),
    });
    const allActivity = new AccountActivityController({ source: publicView, choices: () => local.getNotificationChoices(), filter: portfolioFilter,
      runtime: local.getScopedActivityRuntime, ...local.activityReaders });
    const update = (state: CustodySnapshot) => {
      if (!mounted.current || controllersRef.current !== local) return;
      setControllerOwner(local);
      setGuardianEpoch(epoch.current);
      setCanSignSmart(local.canSignSmartAccount()); setCanManageSlh(local.canManageSlhDsa()); setCanManageModules(local.canManageSmartAccountModules());
      setCanUseWalletAuthenticator(local.canUseWalletAuthenticator());
      {
        void local.authority.getAuthenticationStatus().then((status) => {
          if (mounted.current && controllersRef.current === local && local.authority.getSnapshot() === state) {
            setAuthenticationStatus(status?.deviceAuth ?? null);
            setCredentialPresent(status?.credentialPresent ?? null);
          }
        }).catch(() => {
          if (mounted.current && controllersRef.current === local && local.authority.getSnapshot() === state) { setAuthenticationStatus(null); setCredentialPresent(null); }
        });
      }
      setSentry(local.sentry);
      setSnapshot(state); setPublicSource(publicView); setBalanceReader(local.balanceReader); setRecipientResolver(local.recipientResolver); setConnectionView(local.connections); setTransferView(local.transfers); setOpenUtxoSend(() => local.openUtxoSend); setOpenSmartDeployment(() => local.openSmartAccountDeployment); setOpenSmartSend(() => local.openSmartAccountSend); setTokenView(local.tokens); setActivityView(local.activity); setUtxoActivityView(local.utxoActivity); setKeyExportView(local.keyExport); setNetworkView(networks);
      setOpenSmartCancellation(() => local.openSmartAccountCancellation);
      setAccountActivity(allActivity);
      setGuardianRecoveryController({
        supportsPasskeys: () => local.guardianRecovery.supportsPasskeys(),
        hasIntent: () => local.guardianRecovery.hasIntent(),
        open: async (draft, signal, assertView, authentication) => {
          if (AppState.currentState !== 'active') throw new Error('CANCELLED');
          const capturedEpoch = epoch.current;
          return local.guardianRecovery.open(draft, signal, () => {
            assertView();
            if (!mounted.current || controllersRef.current !== local || epoch.current !== capturedEpoch || (AppState.currentState !== 'active' && !allowsPrivateAuthenticationInterruption(authentication, AppState.currentState)))
              throw new Error('CANCELLED');
          }, authentication);
        },
      });
      setOpenGuardianPolicy(() => local.canManageGuardianPolicy() ? async (draft: Parameters<Controllers['openGuardianPolicy']>[0], signal: AbortSignal, assertView: () => void, authentication: NativePrivateAuthenticationScope) => {
        if (AppState.currentState !== 'active') throw new Error('CANCELLED');
        const capturedEpoch = epoch.current;
        return local.openGuardianPolicy(draft, signal, () => {
          assertView();
          if (!mounted.current || controllersRef.current !== local || epoch.current !== capturedEpoch || (AppState.currentState !== 'active' && !allowsPrivateAuthenticationInterruption(authentication, AppState.currentState)))
            throw new Error('CANCELLED');
        }, authentication);
      } : null);
      setInspectGuardianRemoval(() => local.canManageGuardianPolicy() ? (signal: AbortSignal, assertView: () => void) => {
        const capturedEpoch = epoch.current;
        return local.inspectGuardianRemoval(signal, () => {
          assertView();
          if (!mounted.current || controllersRef.current !== local || epoch.current !== capturedEpoch || AppState.currentState !== 'active')
            throw new Error('CANCELLED');
        });
      } : null);
      const nextCatalogue = local.authority.getCatalogue();
      setCatalogue(nextCatalogue); bridge.current?.onNativeCatalogue(nextCatalogue);
      const origin = rootOrigin.current;
      if ((origin?.stage === 'smart-infrastructure' || origin?.stage === 'smart-authenticator' || origin?.stage === 'slh-dsa' || origin?.stage === 'smart-modules' || origin?.stage === 'smart-resume') && origin.identity !== custodyContext(state, nextCatalogue)?.identity) {
        rootOrigin.current = null;
        setSmartResumeId(null); setInfrastructureResumeId(null); setInfrastructureReviewNext(false);
        setStage((current) => current === 'smart-infrastructure' || current === 'smart-authenticator' || current === 'slh-dsa' || current === 'smart-modules' || current === 'smart-resume' ? 'choose' : current);
      }
      if (origin?.stage === 'sentry-keys' && origin.context !== custodyContext(state, nextCatalogue)?.context) {
        rootOrigin.current = null; setSentryScope(null);
        setStage((current) => current === 'sentry-keys' ? 'choose' : current);
      }
      if (origin?.stage === 'send' && origin.context !== (origin.publicDraft ? publicSendContext(state, nextCatalogue) : custodyContext(state, nextCatalogue))?.context) {
        rootOrigin.current = null;
        setSendDraft(null);
        setStage((current) => current === 'send' ? 'choose' : current);
      }
      if (origin?.stage === 'private-notes' && origin.context !== custodyContext(state, nextCatalogue)?.context) {
        rootOrigin.current = null;
        setStage((current) => current === 'note-deposit' || current === 'note-maintenance' || current === 'privacy-settings' ? 'choose' : current);
      }
      if (nextCatalogue) selectedNative.current?.(nextCatalogue.active.accountId);
      setAccountView(local.authority.supportsAccountManagement() ? local.accounts : null);
      setLedgerView(local.ledger); setLedgerConnection(local.ledgerConnection); setTrezorView(local.trezor);
      const removal = removalRef.current;
      if (removal?.local === local && removal.phase === 'reviewing' && state !== removal.authority) {
        local.removal.cancel(); removalRef.current = null; setRemovalScope(null); setStage('choose');
      }
      if (['locked', 'unavailable', 'disposed'].includes(state.phase)) {
        rootOrigin.current = null;
        setStage((current) => current === 'note-inventory' || current === 'note-import' || current === 'note-deposit' || current === 'note-maintenance' || current === 'privacy-settings' ? 'choose' : current);
      }
      if (!['ready', 'authenticating'].includes(state.phase)) clearSecrets();
      notificationGuardListener.current?.();
    };
    setSaveIdle(() => local.saveIdlePreference);
    setOpenNoteCapacity(() => local.openNoteCapacity ?? null);
    setOpenNoteMaintenance(() => local.openNoteMaintenance ?? null);
    setOpenPrivacyControls(() => local.openPrivacyControls ?? null);
    setReadNoteInventory(() => local.readNoteInventory ?? null);
    setOpenNoteImport(() => local.openNoteImport ?? null);
    setOpenPrivateDeposit(() => local.openPrivateDeposit ?? null);
    const unsubscribe = local.authority.subscribe(update);
    update(local.authority.getSnapshot());
    const updateMessage = () => {
      notificationGuardListener.current?.();
      if (mounted.current && controllersRef.current === local) {
        const next = local.connections.getSnapshot();
        setConnectionSnapshot(next);
        setSigningReview(next.signingReview);
      }
    };
    const unsubscribeMessages = local.connections.subscribe(updateMessage);
    updateMessage();
    const clear = local.backup.onClear(() => { backupCopyOwner.current = null; setPresentation(null); });
    detachSubscriptions.current = () => { unsubscribe(); unsubscribeMessages(); clear(); };
    setProtectedScreen(true);
  }, [clearSecrets, readyContext, controllersRef]);
  const install = useCallback(async () => {
    // Android blur leaves AppState active. Controllers must capture an active
    // idle owner, so focus restores it before any replacement is created.
    if (updateSession.current || pausedIdle.current || storageResetOwner.current) return;
    const token = screenToken.current, captured = epoch.current;
    const current = () => !updateSession.current && !pausedIdle.current && mounted.current &&
      screenToken.current === token && epoch.current === captured && AppState.currentState === 'active';
    try {
      let local = await nativeLifecycle.acquire(token, current);
      // Focus may have joined an older, cancelled acquisition still draining.
      // Retry a null admission once; an actual cleanup failure still throws.
      if (!local && current()) local = await nativeLifecycle.acquire(token, current);
      if (local && current() && nativeLifecycle.current(token) === local) {
        if (controllersRef.current !== local) attach(local);
        await finishPublicOpen.current(local);
      }
    } catch {
      if (current()) { setProtectedScreen(false); setError(t("mobile.walletViews.secureWalletStorageIsUnavailableCloseAndReopenPaliToTryAgain")); }
      throw new Error('REOPEN_REQUIRED');
    }
  }, [attach, controllersRef]);
  const openWalletUpdate = () => {
    if (updateSession.current || !mounted.current || AppState.currentState !== 'active' || recoveryRef.current || removalRef.current) return;
    let closed!: () => void, failed!: (error: unknown) => void;
    const session = { close: new Promise<void>((resolve, reject) => { closed = resolve; failed = reject; }), leaving: false };
    onExplicitNavigation?.();
    updateSession.current = session; setUpdatePhase('closing');
    void session.close.then(() => {
      if (mounted.current && updateSession.current === session) setUpdatePhase('ready');
    }, () => {
      if (mounted.current && updateSession.current === session) setUpdatePhase('failed');
    });
    revoke();
    // Install the existing process-wide disposal barrier before detaching the UI.
    try { void nativeLifecycle.release(screenToken.current).then(closed, failed); }
    catch (error) { failed(error); }
    clearOwnerView(); clearSecrets(); setSnapshot(INITIAL); setProtectedScreen(false);
  };
  async function closeWalletUpdate() {
    const session = updateSession.current;
    if (!session || session.leaving) return;
    session.leaving = true;
    try { await session.close; } catch { /* The lifecycle preserves its cleanup quarantine. */ }
    if (!mounted.current || updateSession.current !== session) return;
    updateSession.current = null; setUpdatePhase(null);
    if (AppState.currentState === 'active') void install().catch(() => undefined);
  }
  const backFromSetupSecurity = () => {
    setPhrase(''); setError('');
    setStage(stage === 'import-security' ? 'import' : 'choose');
  };
  const latestBack = useRef<() => boolean>(() => true);
  useLayoutEffect(() => {
    latestBack.current = () => {
      if (updateSession.current) { void closeWalletUpdate(); return true; }
      if (accountNavigation.current) { revoke(); return true; }
      if (snapshot.phase === 'empty' && (stage === 'create' || stage === 'import-security' && !!phrase)) {
        backFromSetupSecurity(); return true;
      }
      if (stage === 'backup-verify' && presentation && !submitting.current && snapshot.phase === 'ready') { backFromBackupVerification(); return true; }
      if (['backup-intro', 'backup-auth', 'words', 'backup-verify'].includes(stage) && snapshot.phase === 'ready') { closeBackup(); return true; }
      if (stage === 'backup-complete' && snapshot.phase === 'ready') {
        closeBackup();
        return true;
      }
      // Full-screen leaf flows own their Back behavior regardless of listener order.
      if (snapshot.phase === 'ready' && (stage === 'choose' || stage === 'connections') && (signingReview || connectionSnapshot?.accountChangeReview || connectionSnapshot?.preparationReview || connectionSnapshot?.controlReview || connectionSnapshot?.sentryReview || connectionSnapshot?.psbtReview)) return false;
      if ((stage === 'private-notes' || stage === 'connections') && snapshot.phase === 'ready') {
        if (stage === 'connections') {
          scanFinished();
          if (incomingPairing) onPairingHandled?.(incomingPairing.id);
        }
        closeStage(); return true;
      }
      if ((stage === 'smart-infrastructure' || stage === 'smart-authenticator' || stage === 'slh-dsa' || stage === 'smart-modules' || stage === 'smart-deploy' || stage === 'smart-resume' || stage === 'send' && canSendSmart) && snapshot.phase === 'ready') return false;
      if (sentryRoute || stage === 'recovery' || stage === 'remove-wallet' || stage === 'auto-lock' || (stage === 'restore-notes' || stage === 'backup-notes' || stage === 'note-capacity' || stage === 'note-maintenance' || stage === 'privacy-settings' || stage === 'note-inventory' || stage === 'note-import' || stage === 'note-deposit') && snapshot.phase === 'ready' ||
          stage === 'accounts' && accounts && snapshot.phase !== 'authenticating' ||
          stage === 'trezor' && trezorView && ['ready', 'authenticating'].includes(snapshot.phase) ||
          stage === 'ledger' && ledgerView && ['ready', 'authenticating'].includes(snapshot.phase) ||
          stage === 'manage-hd' && accountView && ['ready', 'authenticating'].includes(snapshot.phase) ||
          stage === 'networks' && networkView && ['ready', 'authenticating'].includes(snapshot.phase) ||
          stage === 'security' && snapshot.phase === 'ready' && catalogue && snapshot.account && keyExportView ||
          stage === 'send' && snapshot.phase === 'ready' && (transferView && canSign || canSendUtxo || canSendSmart) ||
          stage === 'import-key' && importScope && ['ready', 'authenticating'].includes(snapshot.phase) &&
            (snapshot.revision === importScope.contextRevision || importActiveToken === importScope.token && snapshot.revision === importScope.contextRevision + 1)) return false;
      if (snapshot.phase === 'ready' && stage === 'choose') shell.goBack(); else exit();
      return true;
    };
  });

  useLayoutEffect(() => {
    const local = controllersRef.current;
    if (removalRef.current || (stage === 'remove-wallet' && snapshot.phase !== 'locked') || !local?.removal?.requiresControllerReopen()) return;
    const token = screenToken.current;
    const generation = ++epoch.current;
    // Preparation stopped asynchronous producers before sealing the removal
    // snapshot. An abandoned attempt needs a fresh bundle, not its closed view.
    const draining = nativeLifecycle.release(token);
    clearOwnerView(); clearSecrets(); setSnapshot(INITIAL); setProtectedScreen(false); setStage('choose');
    void draining.then(async () => {
      if (mounted.current && epoch.current === generation && screenToken.current === token &&
          AppState.currentState === 'active' && !controllersRef.current) await install();
    }).catch(() => {
      if (mounted.current && epoch.current === generation)
        setError(t("mobile.walletViews.secureWalletStorageIsUnavailableCloseAndReopenPaliToTryAgain"));
    });
  }, [stage, snapshot.phase, snapshot.revision, clearOwnerView, clearSecrets, install, controllersRef]);
  useEffect(() => {
    const lifecycleEpoch = epoch, ownedToken = screenToken.current;
    mounted.current = true;
    void install().catch(() => undefined);
    const resume = () => {
      if (updateSession.current || storageResetOwner.current || publicViewLock.getSnapshot().phase !== 'unlocked' || !mounted.current || AppState.currentState !== 'active') return;
      const restoreIdle = pausedIdle.current; pausedIdle.current = null;
      if (restoreIdle && !restoreIdle()) { lockIdleWallet(); return; }
      if (finishAbandonedSetup.current()) return;
      custodyIdle.begin(screenToken.current, lockIdleWallet);
      const local = controllersRef.current;
      // The removal layout effect owns retirement and fresh installation.
      // Resuming this bundle can race that effect and revive retired producers.
      if (local?.removal?.requiresControllerReopen()) return;
      if (local) {
        const captured = epoch.current;
        void local.authority.getAuthenticationStatus().then(status => {
          if (mounted.current && controllersRef.current === local && epoch.current === captured) {
            setAuthenticationStatus(status?.deviceAuth ?? null);
            setCredentialPresent(status?.credentialPresent ?? null);
          }
        }).catch(() => undefined);
      }
      if (!local && !recoveryRef.current && !removalRef.current)
        void install().catch(() => undefined);
      else if (local && !recoveryRef.current && !removalRef.current && local.authority.getSnapshot().phase === 'locked') {
        const captured = epoch.current;
        void local.authority.unlock().then(() => finishPublicOpen.current(local)).catch(() => {
          if (mounted.current && controllersRef.current === local && epoch.current === captured &&
              nativeLifecycle.current(screenToken.current) === local && AppState.currentState === 'active' &&
              !local.removal?.requiresControllerReopen())
            setError(t("mobile.walletViews.yourSavedWalletCouldNotBeOpenedPleaseTryAgain"));
        });
      }
    };
    const lifecycle = AppState.addEventListener('change', (state) => {
      if (((state === 'inactive' || state === 'background') && (controllersRef.current?.authentication?.isAnyPromptActive() ||
          storageResetOwner.current && isNativeCredentialPromptActive(storageResetOwner.current))) || state === 'inactive' && (isNotificationPermissionPromptActive() || isCameraPermissionPromptActive())) { clearSecrets(); Keyboard.dismiss(); }
      else if (state !== 'active') {
        if (state === 'background' && controllersRef.current?.authority.getSnapshot().presence !== 'existing')
          abandonedEmptySetup.current = true;
        revoke(true);
      } else resume();
    });
    const blur = Platform.OS === 'android' ? AppState.addEventListener('blur', () => {
      if (controllersRef.current?.authentication?.isAnyPromptActive() || storageResetOwner.current && isNativeCredentialPromptActive(storageResetOwner.current) || isNotificationPermissionPromptActive() || isCameraPermissionPromptActive()) { clearSecrets(); Keyboard.dismiss(); } else revoke(true);
    }) : null;
    const focus = AppState.addEventListener('focus', resume);
    return () => {
      mounted.current = false; lifecycleEpoch.current++; recoveryRef.current?.cancel();
      if (viewUnlocking.current) publicViewLock.cancelUnlock();
      removalRef.current?.local.removal.cancel(); removalRef.current = null;
      detachSubscriptions.current(); detachSubscriptions.current = () => undefined;
      bridge.current?.onNativeCatalogue(null); controllersRef.current = null;
      lifecycle.remove(); blur?.remove(); focus.remove(); pausedIdle.current = null; custodyIdle.stop(ownedToken);
      void nativeLifecycle.release(ownedToken).catch(() => undefined);
    };
  }, [install, revoke, lockIdleWallet, clearSecrets, controllersRef]);

  const openRemoval = () => {
    const local = controllersRef.current, authority = local?.authority.getSnapshot();
    if (!local?.removal || !onWalletRemoved || !protectedScreen || removalRef.current || !mounted.current ||
        AppState.currentState !== 'active' || stage !== 'security' || !authority || authority.phase !== 'ready' ||
        nativeLifecycle.current(screenToken.current) !== local) return;
    onExplicitNavigation?.();
    const scope: RemovalScope = { local, authority, epoch: epoch.current, phase: 'reviewing' };
    removalRef.current = scope; setRemovalScope(scope); setStage('remove-wallet');
  };

  const removalOwned = (scope: RemovalScope) => {
    if (!mounted.current || removalRef.current !== scope || controllersRef.current !== scope.local || scope.epoch !== epoch.current ||
        nativeLifecycle.current(screenToken.current) !== scope.local) return false;
    const now = scope.local.authority.getSnapshot();
    return now === scope.authority || scope.phase === 'working' && now.phase === 'disposed' && now.revision === scope.authority.revision + 1;
  };
  const removalCurrent = (scope: RemovalScope) => AppState.currentState === 'active' && removalOwned(scope);

  const confirmRemoval = async (scope: RemovalScope, ticket: WalletRemovalTicket, check: () => void): Promise<RemovalScreenOutcome> => {
    if (scope.phase !== 'reviewing') return 'unconfirmed';
    if (!removalCurrent(scope)) { scope.phase = 'settled'; scope.outcome = 'unchanged'; return 'unchanged'; }
    scope.phase = 'working';
    let outcome: RemovalScreenOutcome;
    try {
      const result = await scope.local.removal.confirm(ticket, check);
      outcome = result === 'wallet-records-removed' && scope.local.removal.hasVerifiedRemoval() ? 'removed'
        : result === 'wallet-records-unchanged' ? 'unchanged' : 'unconfirmed';
    } catch (cause) {
      outcome = cause instanceof WalletRemovalError && ['CANCELLED', 'STATE_CHANGED', 'SELECTION_UNAVAILABLE'].includes(cause.code)
        ? 'unchanged' : 'unconfirmed';
    }
    scope.phase = 'settled'; scope.outcome = outcome;
    return outcome;
  };

  const finishRemoval = async (scope: RemovalScope, outcome: 'removed' | 'unchanged') => {
    if (!mounted.current || removalRef.current !== scope || scope.outcome !== outcome || AppState.currentState !== 'active') return;
    const retired = scope.local.authority.getSnapshot().phase === 'disposed';
    if (outcome === 'removed' && (!retired || !scope.local.removal.hasVerifiedRemoval())) throw new Error('REOPEN_REQUIRED');
    if (retired) {
      const draining = nativeLifecycle.release(screenToken.current);
      if (controllersRef.current === scope.local) { clearOwnerView(); setSnapshot(INITIAL); setProtectedScreen(false); }
      await draining;
    }
    if (!mounted.current || removalRef.current !== scope || AppState.currentState !== 'active') return;
    removalRef.current = null; setRemovalScope(null);
    if (outcome === 'removed') {
      requestedAccount.current = undefined;
      onWalletRemoved?.();
    } else if (retired) {
      setStage('choose');
      await install();
    } else setStage(scope.local.authority.getSnapshot().phase === 'ready' ? 'security' : 'choose');
  };

  const openRecovery = () => {
    const local = controllersRef.current;
    if (!local || recoveryRef.current || submitting.current || !protectedScreen || AppState.currentState !== 'active' ||
        !['ready', 'locked'].includes(local.authority.getSnapshot().phase) || nativeLifecycle.current(screenToken.current) !== local) return;
    onExplicitNavigation?.();
    cancelNoteRestore();
    rootOrigin.current = null; requestedAccount.current = undefined; feedbackRequest.current++;
    clearSecrets(); setError(''); setSendDraft(null); const captured = ++epoch.current;
    let flow!: NativeRecoveryFlow, recoveryStarted = false;
    flow = new NativeRecoveryFlow({
      readInventory: () => local.readRecoveryInventory(),
      createCoordinator: () => { recoveryStarted = true; return nativeLifecycle.startRecovery(screenToken.current, local); },
      isCurrent: () => mounted.current && recoveryRef.current === flow && controllersRef.current === local && epoch.current === captured &&
        (AppState.currentState === 'active' || flow.getSnapshot().phase === 'committing' && allowsPrivateAuthenticationInterruption(flow, AppState.currentState)),
      leave: exit,
      finish: async (outcome) => {
        savedRecoveryOutcome = outcome;
        const retired = recoveryStarted || nativeLifecycle.hasRecovery(screenToken.current);
        // Install the process-wide drain before rendering or invoking the bridge.
        const draining = retired ? nativeLifecycle.release(screenToken.current, outcome.cleanupFailed === true) : null;
        if (mounted.current) setRecoveryOutcome(outcome);
        try {
          if (retired) {
            clearOwnerView(); setSnapshot(INITIAL); setProtectedScreen(false);
            await draining;
          }
          if (mounted.current && recoveryRef.current === flow) {
            if (retired && AppState.currentState === 'active') await install();
            recoveryRef.current = null; setRecoveryFlow(null); setStage('choose');
          }
        } catch {
          const failed = Object.freeze({ ...outcome, cleanupFailed: true }); savedRecoveryOutcome = failed;
          if (mounted.current) { setRecoveryOutcome(failed); recoveryRef.current = null; setRecoveryFlow(null); setStage('choose'); }
          throw new Error('REOPEN_REQUIRED');
        }
      },
    });
    recoveryRef.current = flow; setRecoveryFlow(flow); setStage('recovery');
  };

  // Keep listener order stable so Receive can consume Back before wallet exit.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => latestBack.current());
    return () => sub.remove();
  }, []);

  const perform = async (action: (local: Controllers) => Promise<void>) => {
    if (submitting.current || !protectedScreen || AppState.currentState !== 'active') return;
    const local = controllersRef.current; if (!local) return;
    const captured = epoch.current;
    feedbackRequest.current++;
    submitting.current = true; setBusy(true); setError('');
    try { await action(local); }
    catch (cause) {
      if (mounted.current && epoch.current === captured)
        setError(message(cause, stage === 'import-security' && local.authority.getSnapshot().presence === 'empty'));
    }
    finally {
      submitting.current = false;
      if (mounted.current) { setBusy(false); setPhrase(''); }
    }
  };

  const finishUnlock = async (local: Controllers) => {
    const captured = epoch.current;
    const currentOwner = () => mounted.current && controllersRef.current === local && epoch.current === captured;
    if (!currentOwner()) return;
    const { authority } = local;
    const requested = requestedAccount.current, current = authority.getCatalogue();
    if (authority.getSnapshot().phase === 'ready') {
      requestedAccount.current = undefined;
      savedRecoveryOutcome = null; setRecoveryOutcome(null);
    }
    if (requested && current && authority.getSnapshot().phase === 'ready' && current.active.accountId !== requested && current.accounts.some((entry) => entry.id === requested)) {
      await local.accounts.execute({ kind: 'select', id: requested }, authority.getSnapshot().revision, current.revision);
    }
    if (!currentOwner()) return;
    if (authority.getSnapshot().phase === 'ready' && noteRestore.resume()) return;
    if (authority.getSnapshot().phase === 'ready')
      setStage('choose');
    if (authority.getSnapshot().phase === 'ready' && AppState.currentState === 'active') permissionReturn.resume(permissionReturnContext.current());
  };

  useLayoutEffect(() => { finishPublicOpen.current = finishUnlock; });
  useEffect(() => {
    if (lastRequestedAccount.current === initialAccountId) return;
    lastRequestedAccount.current = initialAccountId;
    requestedAccount.current = initialAccountId;
    const local = controllersRef.current;
    if (local && local.authority.getSnapshot().phase === 'ready') {
      // The parent also echoes our own selections. That acknowledgement must
      // not navigate away from account management or an interrupted form.
      if (!initialAccountId || local.authority.getCatalogue()?.active.accountId === initialAccountId) {
        requestedAccount.current = undefined;
        return;
      }
      void finishPublicOpen.current(local).catch(() => undefined);
    }
  }, [initialAccountId, controllersRef]);

  const createOrImport = () => {
    const enteredPhrase = phrase, importing = stage === 'import-security';
    void perform(async local => {
      if (importing) await local.authority.importPhrase(enteredPhrase);
      else await local.authority.create(creationWordCount);
      clearSecrets();
      if (local.authority.getSnapshot().phase === 'ready') setStage('choose');
    });
  };

  const openImport = () => {
    const local = controllersRef.current;
    const context = local?.authority.getSnapshot();
    const current = local?.authority.getCatalogue();
    if (!local?.imports || !context?.account || context.phase !== 'ready' || !current) return;
    const token = ++importRequest.current.token;
    importRequest.current.active = false; setImportActiveToken(null);
    local.keyExport.cancel(); local.backup.cancel(); setError('');
    const scoped: NativeImportView = Object.freeze({
      previewUtxo: (...args: Parameters<NativeImportView['previewUtxo']>) => local.imports.previewUtxo(...args),
      submit: (...args: Parameters<NativeImportView['submit']>) => local.imports.submit(...args),
      cancel: () => {
        const now = local.authority.getSnapshot();
        if (controllersRef.current === local && importRequest.current.token === token && importRequest.current.active &&
            now.phase === 'authenticating' && now.revision === context.revision + 1) local.imports.cancel();
      },
    });
    const network = findUtxoNetwork(context.account.network, current.utxoNetworks);
    setImportScope({ contextRevision: context.revision, catalogueRevision: current.revision, utxo: !!network,
      utxoAddressTypes: network && UTXO_IMPORT_TYPES.filter((type) => supportsUtxoSoftwareCustody(network, type === 'p2tr' ? 1 : 0)),
      networkLabel: network?.name ?? getNativeSendContext(context.account.network, current.networks).name, token, imports: scoped });
    setStage('import-key');
  };
  const previewImport = useCallback(async (words: string, assertView: () => void) => {
    const local = controllersRef.current, captured = epoch.current;
    const check = () => {
      assertView();
      if (!local || controllersRef.current !== local || !mounted.current || epoch.current !== captured ||
          AppState.currentState !== 'active' || local.authority.getSnapshot().phase !== 'empty') throw new Error('CANCELLED');
    };
    check();
    return local!.authority.previewPhrase(words, check);
  }, [controllersRef]);
  const locked = snapshot.phase === 'locked' || viewLock.phase !== 'unlocked' && snapshot.presence === 'existing';
  const viewLocked = viewLock.phase === 'locked';
  const unavailable = snapshot.phase === 'unavailable' || !!error && !protectedScreen;
  const title = locked ? t("mobile.walletViews.welcomeBack") : snapshot.phase === 'ready' && stage === 'choose' ? t("mobile.walletViews.yourWallet") :
    stage === 'words' ? t("mobile.walletViews.yourRecoveryPhrase") : stage === 'backup-complete' ? t('mobile.security.backupComplete') :
    stage === 'backup-auth' ? t("mobile.portfolioCopy.backupTitle") : stage === 'import-security' ? t("mobile.walletViews.secureYourImportedWallet") : stage === 'create' ? t("mobile.walletViews.protectYourWallet") : t("mobile.walletViews.makeItYours");
  const accountLabel = catalogue?.accounts.find((account) => account.id === catalogue.active.accountId)?.label ?? t("mobile.walletViews.account1");
  const selectWatch = (selection: import('../core/accountDirectory').AccountSelection) => {
    if (selection.kind !== 'watch') return;
    // Revoke credentials, reviews, transfer work and secret presentation before routing.
    revoke();
    bridge.current?.onSelectWatch(selection);
  };
  const recoveryNotice = recoveryOutcome && <Notice title={recoveryOutcome.kind === 'success' ? t("mobile.walletViews.walletRestored") : recoveryOutcome.kind === 'uncertain' ? t("mobile.walletViews.checkYourWallet") : t("mobile.walletViews.recoveryUpdate")} body={recoveryOutcomeText(recoveryOutcome, t) + (recoveryOutcome.cleanupFailed ? " " + t("mobile.walletViews.theWalletCouldNotBeReopenedCloseAndReopenPaliToUnlock") : '')} tone={recoveryOutcome.kind === 'success' ? undefined : 'amber'} />;
  const restoreNotice = noteRestore.step.phase === 'unconfirmed' && <Notice title={t("mobile.noteFlows.restore.restoreCouldNotBeConfirmed")} body={t("mobile.walletViews.openThisBackupAgainAfterUnlockingToSeeWhichNotesAreAlreadySaved")} tone="amber" />;
  const smartMetadataScope = !updatePhase && !locked && stage === 'choose' && shell.tab === 'wallet' && snapshot.phase === 'ready' &&
    selectedCatalogueAccount?.smartAccount && !signingReview && !connectionSnapshot?.accountChangeReview && !connectionSnapshot?.preparationReview &&
    !connectionSnapshot?.psbtReview && !connectionSnapshot?.sentryReview && !connectionSnapshot?.controlReview && !connectionSnapshot?.callsStatus
    ? JSON.stringify([selectedCatalogueAccount.id, snapshot.account?.address, snapshot.account?.network,
      catalogue?.networks.find(network => network.id === snapshot.account?.network)]) : null;
  const metadataDetail = portfolioDetail?.owner === controllerOwner && portfolioDetail.detail.accountId === selectedCatalogueAccount?.id &&
    portfolioDetail.detail.networkId === snapshot.account?.network ? portfolioDetail.detail : null;
  const smartMetadataKey = smartMetadataScope && JSON.stringify([smartMetadataScope, metadataDetail
    ? [metadataDetail.accountId, metadataDetail.networkId, metadataDetail.token, metadataDetail.receive] : null]);
  const smartMetadataView = useRef(smartMetadataKey);
  const latestPortfolioDetail = useRef(portfolioDetail);
  useLayoutEffect(() => { smartMetadataView.current = smartMetadataKey; latestPortfolioDetail.current = portfolioDetail; }, [smartMetadataKey, portfolioDetail]);
  const smartMetadataRefresh = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    if (!smartMetadataKey || !controllerOwner) return;
    const local = controllerOwner, capturedEpoch = epoch.current, key = smartMetadataKey, scope = smartMetadataScope;
    let live = true, request: AbortController | undefined, pending: Promise<void> | undefined;
    const check = () => {
      const state = local.authority.getSnapshot(), saved = local.authority.getCatalogue();
      if (!live || request?.signal.aborted || !mounted.current || controllersRef.current !== local || epoch.current !== capturedEpoch ||
          smartMetadataView.current !== key || AppState.currentState !== 'active' || state.phase !== 'ready' ||
          JSON.stringify([saved?.active.accountId, state.account?.address, state.account?.network,
            saved?.networks.find(network => network.id === state.account?.network)]) !== scope) throw Error('CANCELLED');
    };
    const refresh = () => {
      if (pending) return pending;
      request = new AbortController();
      let detail = latestPortfolioDetail.current;
      const before = local.authority.getSnapshot(), savedBefore = local.authority.getCatalogue();
      const preserveDetail = detail?.owner === local && detail.context === `${before.revision}:${savedBefore?.active.accountId}:${before.account?.network}`;
      const checkRequest = () => { check(); if (latestPortfolioDetail.current !== detail) throw Error('CANCELLED'); };
      const published = () => {
        checkRequest();
        const state = local.authority.getSnapshot(), saved = local.authority.getCatalogue();
        setCatalogue(saved);
        setCanSignSmart(local.canSignSmartAccount()); setCanManageSlh(local.canManageSlhDsa());
        setCanManageModules(local.canManageSmartAccountModules()); setCanUseWalletAuthenticator(local.canUseWalletAuthenticator());
        if (preserveDetail && detail?.owner === local && detail.detail.accountId === saved?.active.accountId && detail.detail.networkId === state.account?.network) {
          detail = { ...detail, context: `${state.revision}:${saved.active.accountId}:${state.account.network}` };
          latestPortfolioDetail.current = detail;
          setPortfolioDetail(detail);
        }
        bridge.current?.onNativeCatalogue(saved);
      };
      pending = Promise.resolve().then(async () => {
        try {
          checkRequest(); await local.refreshSmartAccountMetadata(request!.signal, checkRequest, published); checkRequest();
        } catch { /* Keep the last observed metadata until a later explicit refresh. */ }
      }).finally(() => { pending = undefined; });
      return pending;
    };
    smartMetadataRefresh.current = refresh;
    void refresh();
    const background = AppState.addEventListener('change', state => { if (state !== 'active') request?.abort(); });
    return () => {
      live = false; request?.abort(); background.remove();
      if (smartMetadataRefresh.current === refresh) smartMetadataRefresh.current = null;
    };
  }, [smartMetadataKey, smartMetadataScope, controllerOwner, controllersRef]);
  const refreshVisibleSmartAccount = useCallback(async () => { await smartMetadataRefresh.current?.(); }, []);
  if (updatePhase) return <WalletUpdateScreen phase={updatePhase} onBack={() => void closeWalletUpdate()} />;
  if (stage === 'recovery' && recoveryFlow) return <NativeRecovery flow={recoveryFlow} />;
  if (snapshot.phase === 'empty' && stage === 'choose') return <SafeAreaView edges={['top', 'bottom']} style={s.safeArea}>
    <Screen gap={24}>
      <Header title={t("mobile.walletViews.setUpYourWallet")} onBack={exit} />
      <Text style={styles.muted}>{t("mobile.walletViews.createAWalletOrBringOneYouAlreadyUse")}</Text>
      <Card>
        <Row title={t("mobile.walletViews.createAWallet")} subtitle={t("mobile.walletViews.startWithANewRecoveryPhrase")} icon="plus" onPress={() => { setCreationWordCount(DEFAULT_GENERATED_PHRASE_WORD_COUNT); setStage('create'); }} />
        <Row title={t("mobile.walletViews.importExistingWallet")} subtitle={t("mobile.walletViews.useYourRecoveryPhrase")} icon="key" onPress={() => setStage('import')} last={!accounts} />
        {accounts && <Row title={t("mobile.welcome.watch")} subtitle={t("mobile.walletViews.followAnAddressWithoutItsPrivateKeys")} icon="eye" onPress={() => setStage('accounts')} last />}
      </Card>
    </Screen>
  </SafeAreaView>;
  if (snapshot.phase === 'empty' && (stage === 'create' || stage === 'import-security' && !!phrase))
    return <SafeAreaView edges={['top', 'bottom']} style={s.safeArea}>
      <Screen gap={24} footer={<Button title={busy ? t("mobile.walletViews.securingWallet") : stage === 'import-security' ? t("titles.importWallet") : t("mobile.walletViews.createWallet")}
        disabled={busy || authenticationStatus !== 'ready'} onPress={createOrImport} />}>
        <Header title={t("mobile.walletViews.secureWithYourDevice")} onBack={backFromSetupSecurity} />
        <View style={{ alignItems: 'center', paddingVertical: 32, gap: 24 }}>
          <Icon name="shield" size={64} color={colors.blue} />
          <Text style={{ fontSize: 28, lineHeight: 36, fontWeight: '600', textAlign: 'center' }}>{t("mobile.walletViews.yourWalletProtectedByYourPhone")}</Text>
          <Text style={[styles.muted, { textAlign: 'center', fontSize: 16, lineHeight: 24 }]}>{t("mobile.walletViews.useYourDeviceSBiometricsOrPasscodeToApproveTransactionsAndAccessPrivateInformation")}</Text>
        </View>
        {stage === 'create' && <View style={{ gap: 8 }}>
          <Text>{t('mobile.recoveryDevices.recovery.recoveryPhraseLength')}</Text>
          <SegmentedControl<GeneratedPhraseWordCount> label={t('mobile.recoveryDevices.recovery.recoveryPhraseLength')} value={creationWordCount}
            options={GENERATED_PHRASE_WORD_COUNTS.map(count => ({ value: count, label: t('mobile.recoveryDevices.common.wordCount', { count }) }))}
            disabled={busy} onChange={setCreationWordCount} />
        </View>}
        {authenticationStatus === 'unsupported' && <Notice title={t("mobile.walletViews.deviceAuthenticationUnavailable")} body={t("mobile.walletViews.thisDeviceDoesNotSupportTheSecureAuthenticationRequiredForASigningWalletYouCanStillWatchAnAccount")} tone="amber" />}
        {authenticationStatus === 'missing' && <Notice title={t("mobile.walletViews.setUpYourDevicePasscode")} body={t("mobile.walletViews.enableAScreenLockInYourPhoneSSettingsThenReturnToPali")} tone="amber" />}
        {error && <Notice title={t("mobile.walletViews.walletSetupWasNotCompleted")} body={error} tone="amber" />}
      </Screen>
    </SafeAreaView>;
  if (locked && protectedScreen) return <SafeAreaView edges={['top', 'bottom']} style={s.safeArea}>
    <Screen footer={<><Button title={viewLocked ? t(busy ? 'mobile.viewLock.unlocking' : 'mobile.viewLock.unlock') : busy ? t("mobile.walletViews.openingWallet") : t("mobile.walletViews.openWallet")} disabled={busy || viewLock.phase === 'opening' || viewLock.phase === 'unavailable'} onPress={() => {
      void perform(async local => {
        const captured = epoch.current;
        const check = () => {
          if (!mounted.current || controllersRef.current !== local || epoch.current !== captured ||
              (AppState.currentState !== 'active' && !isNativeCredentialPromptActive())) throw Error('CANCELLED');
        };
        check();
        if (publicViewLock.getSnapshot().phase === 'locked') {
          viewUnlocking.current = true;
          try { await publicViewLock.unlock(authorizePublicView, check); }
          finally { viewUnlocking.current = false; }
        }
        check(); await local.authority.unlock(); await finishUnlock(local);
      });
    }} /><Button title={t("mobile.walletViews.restoreAccess")} variant="secondary" disabled={busy} onPress={openRecovery} /></>}>
      <Header title={viewLocked ? t('mobile.viewLock.title') : t("mobile.walletViews.yourWallet")} onBack={exit} />
      <View style={{ alignItems: 'center', paddingVertical: 40 }}>{viewLocked ? <Icon name="lock" size={64} color={colors.blue} /> : <PaliMark size={96} />}</View>
      {snapshot.error && <NativeCustodyFeedback error={snapshot.error} />}
      {viewLock.phase === 'unavailable' && <Notice title={t('mobile.viewLock.unavailableTitle')} body={t('mobile.viewLock.unavailableBody')} tone="amber" />}
      {error ? <Notice title={t("mobile.walletViews.walletCouldNotBeOpened")} body={error} tone="amber" /> : <Text style={styles.muted}>{viewLocked ? t('mobile.viewLock.hint') : t("mobile.walletViews.yourSavedWalletIsPreserved")}</Text>}
      {recoveryNotice}{restoreNotice}<LockedWalletUpdate disabled={busy} onOpen={openWalletUpdate} />
    </Screen>
  </SafeAreaView>;
  if (snapshot.phase === 'empty' && (stage === 'import' || stage === 'import-security' && !phrase))
    return <NativeImportWallet preview={previewImport} onBack={exit} setupError={stage === 'import-security' ? error : undefined} onConfirmed={words => {
      if (AppState.currentState === 'active' && controllersRef.current?.authority.getSnapshot().phase === 'empty') {
        setError(''); setPhrase(words); setStage('import-security');
      }
    }} />;
  if (stage === 'backup-verify' && presentation && snapshot.phase === 'ready')
    return <BackupVerification key={presentation.id} presentation={presentation} busy={busy} error={error} onBack={backFromBackupVerification}
      onConfirm={answers => {
        const id = presentation.id;
        void perform(async local => {
          const captured = epoch.current;
          await local.backup.confirm(id, answers);
          if (mounted.current && controllersRef.current === local && epoch.current === captured && AppState.currentState === 'active' && local.authority.getSnapshot().phase === 'ready') {
            clearSecrets(); setStage('backup-complete');
          }
        });
      }} />;
  if (['backup-intro', 'backup-auth'].includes(stage) && snapshot.phase === 'ready') {
    return <>
      <BackupIntroduction onBack={closeBackup} onLater={closeBackup} disabled={busy} error={error}
        onStart={() => {
          if (submitting.current || AppState.currentState !== 'active') return;
          clearSecrets(); setStage('backup-auth');
          void perform(async local => {
            const captured = epoch.current;
            let shown: Awaited<ReturnType<Controllers['backup']['begin']>>;
            try { shown = await local.backup.begin({ method: 'device' }); }
            catch (cause) {
              if (cause instanceof Error && cause.message === 'CANCELLED' && mounted.current &&
                  controllersRef.current === local && epoch.current === captured && AppState.currentState === 'active' &&
                  local.authority.getSnapshot().phase === 'ready') setStage('backup-intro');
              throw cause;
            }
            if (mounted.current && controllersRef.current === local && epoch.current === captured &&
                AppState.currentState === 'active' && local.authority.getSnapshot().phase === 'ready') {
              setPresentation(shown); setStage('words');
            }
          });
        }} />
    </>;
  }
  if ((stage === 'choose' || stage === 'connections') && snapshot.phase === 'ready' && connectionSnapshot?.accountChangeReview && connectionView)
    return <NativeAccountChangeReview key={connectionSnapshot.accountChangeReview.id} review={connectionSnapshot.accountChangeReview} controller={connectionView} onUnavailable={() => openStage('connections', undefined, false)} />;
  if ((stage === 'choose' || stage === 'connections') && snapshot.phase === 'ready' && connectionSnapshot?.preparationReview && connectionView)
    return <NativeSmartPreparationReview key={connectionSnapshot.preparationReview.id} review={connectionSnapshot.preparationReview} controller={connectionView} />;
  if ((stage === 'choose' || stage === 'connections') && snapshot.phase === 'ready' && connectionSnapshot?.psbtReview && connectionView)
    return <NativePsbtReview key={connectionSnapshot.psbtReview.id} review={connectionSnapshot.psbtReview} p2mrAccount={selectedAccountType === 'Imported' && !!utxo && isP2MRPaymentAddress(connectionSnapshot.psbtReview.address, utxo)} controller={connectionView} ledgerConnection={selectedAccountType === 'Ledger' ? ledgerConnection ?? undefined : undefined} />;
  if ((stage === 'choose' || stage === 'connections') && snapshot.phase === 'ready' && connectionSnapshot?.sentryReview && connectionView)
    return <NativeSentryReview key={connectionSnapshot.sentryReview.id} review={connectionSnapshot.sentryReview} controller={connectionView} />;
  if ((stage === 'choose' || stage === 'connections') && snapshot.phase === 'ready' && connectionSnapshot?.controlReview && connectionView) {
    const owner = controllersRef.current;
    const captured = epoch.current;
    const review = connectionSnapshot.controlReview;
    return <NativeDappControlReview key={review.id} review={review} controller={connectionView} onApprovalFailure={() => {
      if (!owner || !mounted.current || controllersRef.current !== owner || epoch.current !== captured ||
          AppState.currentState !== 'active' || owner.authority.getSnapshot().phase !== 'ready') return;
      const active = connectionView.getSnapshot().controlReview;
      if (active && active.id !== review.id) return;
      Alert.alert(t('mobile.dappConsent.dappControlReview.requestUnavailable'), t('mobile.accountPortfolio.error'));
    }} />;
  }
  if ((stage === 'choose' || stage === 'connections') && snapshot.phase === 'ready' && signingReview && connectionView)
    return signingReview.kind === 'encryption'
      ? <NativeEncryptionReviewScreen key={signingReview.id} review={signingReview} controller={connectionView} />
      : signingReview.kind === 'smart-transaction'
      ? <NativeSmartTransactionReviewScreen key={signingReview.id} review={signingReview} controller={connectionView} ledgerConnection={ledgerConnection ?? undefined} />
      : signingReview.kind === 'transaction'
      ? <NativeTransactionReviewScreen key={signingReview.id} review={signingReview} controller={connectionView} ledgerConnection={selectedAccountType === 'Ledger' ? ledgerConnection ?? undefined : undefined} />
      : <NativeMessageReviewScreen key={signingReview.id} review={signingReview} controller={connectionView} ledgerConnection={selectedAccountType === 'Ledger' || selectedAccountType === 'SmartAccount' ? ledgerConnection ?? undefined : undefined} />;
  if ((stage === 'choose' || stage === 'connections') && snapshot.phase === 'ready' && connectionView && connectionSnapshot?.callsStatus)
    return <NativeCallsStatus key={connectionSnapshot.callsStatus.id} view={connectionSnapshot.callsStatus} controller={connectionView} />;
  if (stage === 'connections' && snapshot.phase === 'ready' && connectionView)
    return <NativeConnections controller={connectionView} getP2MRPaymentActive={accountView?.getP2MRPaymentActive} incomingPairing={incomingPairing} onPairingHandled={onPairingHandled}
      initialScan={scanIntentExpiresAt !== null} onScanStarted={scanStarted} onScanFinished={scanFinished} onBack={() => {
      scanFinished();
      if (incomingPairing) onPairingHandled?.(incomingPairing.id);
      closeStage();
    }} />;
  if (stage === 'remove-wallet' && removalScope) return <NativeWalletRemovalScreen removal={removalScope.local.removal} backupConfirmed={removalScope.authority.backup === 'confirmed'}
    isCurrent={() => removalOwned(removalScope)} confirm={(ticket, check) => confirmRemoval(removalScope, ticket, check)}
    onBack={() => {
      if (removalRef.current !== removalScope || removalScope.phase !== 'reviewing') return;
      removalRef.current = null; setRemovalScope(null);
      setStage(removalScope.local.authority.getSnapshot().phase === 'ready' ? 'security' : 'choose');
    }} onContinue={(outcome) => finishRemoval(removalScope, outcome)} />;
  if (stage === 'accounts' && accounts && snapshot.phase !== 'authenticating')
    return <WalletAccounts {...accounts} getP2MRPaymentActive={accountView?.getP2MRPaymentActive} catalogue={catalogue} active={catalogue ? nativeAccountSelection(catalogue.active.accountId) : null}
      onBack={() => { onExplicitNavigation?.(); closeStage(); }} onSelect={async (selection) => {
        if (selection.kind === 'watch') { selectWatch(selection); return; }
        const origin = rootOrigin.current, local = controllersRef.current, captured = epoch.current;
        const ownsReturn = () => mounted.current && controllersRef.current === local && !!local &&
          epoch.current === captured && rootOrigin.current === origin &&
          notificationView.current.stage === 'accounts' && AppState.currentState === 'active';
        if (!ownsReturn()) return;
        onExplicitNavigation?.();
        if (snapshot.phase === 'ready' && accountView && catalogue && selection.id !== catalogue.active.accountId)
          await accountView.execute({ kind: 'select', id: selection.id }, accountView.getContextRevision(), catalogue.revision);
        if (ownsReturn()) clearStage();
      }} onManageHd={snapshot.phase === 'ready' && accountView ? () => setStage('manage-hd') : undefined}
      onAdd={async (input) => { revoke(); setStage('accounts'); await accounts.onAdd(input); }} />;
  if (stage === 'trezor' && trezorView && snapshot.phase === 'ready') {
    const visit = trezorVisit.current;
    const ownsVisit = () => mounted.current && visit !== null && trezorVisit.current === visit;
    return <NativeTrezor controller={trezorView} onBack={() => {
      if (!ownsVisit()) return;
      trezorVisit.current = null;
      void controllersRef.current?.connections.cancelSigningHandoff().catch(() => undefined);
      if (rootOrigin.current?.stage === 'trezor') closeStage(); else setStage('manage-hd');
    }} onImported={() => { if (ownsVisit()) { trezorVisit.current = null; rootOrigin.current = null; setStage('choose'); } }} onResumeSend={async (intent: NativeTrezorResumeIntent) => {
      const local = controllersRef.current;
      const current = readyContext();
      const captured = local?.authority.getCatalogue();
      if (!ownsVisit() || !current || !captured || AppState.currentState !== 'active' ||
          captured.active.accountId !== intent.accountId || captured.active.networkId !== intent.networkId)
        throw new Error('CANCELLED');
      if (intent.kind === 'external-psbt' || intent.kind === 'external-signing') {
        if (!local) throw Error('CANCELLED');
        const resumeEpoch = epoch.current, origin = rootOrigin.current;
        await local.connections.resumeSigning(intent.id);
        if (ownsVisit() && controllersRef.current === local && epoch.current === resumeEpoch &&
            rootOrigin.current === origin && notificationView.current.stage === 'trezor' && AppState.currentState === 'active') clearStage();
        return;
      }
      if (intent.kind === 'infrastructure') {
        if (captured.accounts.find(account => account.id === intent.accountId)?.type !== 'Trezor') throw new Error('CANCELLED');
        rootOrigin.current = {tab: shell.tab, stage: 'smart-infrastructure', ...current, epoch: epoch.current};
        setInfrastructureResumeId(intent.id);
        setStage('smart-infrastructure');
        return;
      }
      if (intent.kind === 'smart-operation') {
        rootOrigin.current = {tab: shell.tab, stage: 'smart-resume', ...current, epoch: epoch.current};
        setSmartResumeId(intent.id);
        setStage('smart-resume');
        return;
      }
      const resume = trezorResumeDraft(intent);
      const target: SendTarget = resume.kind === 'utxo' ? { kind: 'utxo', asset: resume.asset }
        : resume.kind === 'utxo-replacement' ? { kind: 'utxo-replacement', replacement: resume.replacement }
        : resume.kind === 'replacement' ? { kind: resume.replacement.operation, hash: resume.replacement.originalHash }
        : resume.kind === 'token' ? { kind: 'token', token: resume.token }
        : resume.kind === 'collectible' ? { kind: 'collectible', collectible: resume.collectible }
        : { kind: 'native' };
      const origin: RootOrigin = { tab: resume.kind === 'utxo-replacement' ? 'activity' : shell.tab, stage: 'send', ...current, epoch: epoch.current };
      rootOrigin.current = origin;
      if (resume.kind === 'utxo-replacement') setTransactionActivity({ context: current.context, hash: resume.replacement.txid });
      setSendDraft({ origin, target, resume, resumeId: intent.id });
      setStage('send');
    }} />;
  }
  if (stage === 'ledger' && ledgerView && ['ready', 'authenticating'].includes(snapshot.phase))
    return <NativeLedger controller={ledgerView} onBack={() => setStage('manage-hd')} onFinished={() => {
      rootOrigin.current = null; setStage('choose');
    }} />;
  if (stage === 'manage-hd' && accountView && ['ready', 'authenticating'].includes(snapshot.phase))
    return <NativeAccounts controller={accountView} p2mrAvailable={!!utxo && !!p2mrPaymentNetwork(utxo)} networkLabel={utxo?.name} onTrezor={trezorView ? () => { trezorVisit.current = {}; setStage('trezor'); } : undefined} onLedger={ledgerView ? () => setStage('ledger') : undefined} onImport={canSign || canSendUtxo ? openImport : undefined} onBack={() => setStage(accounts ? 'accounts' : 'choose')} />;
  if (stage === 'import-key' && importScope && ['ready', 'authenticating'].includes(snapshot.phase) &&
      (snapshot.revision === importScope.contextRevision || importActiveToken === importScope.token && snapshot.revision === importScope.contextRevision + 1))
    return <NativeImport key={`${importScope.token}:${importScope.contextRevision}:${importScope.catalogueRevision}`} imports={importScope.imports} contextRevision={importScope.contextRevision} catalogueRevision={importScope.catalogueRevision}
      networkLabel={importScope.networkLabel} utxo={importScope.utxo} p2mrAvailable={!!utxo && !!p2mrPaymentNetwork(utxo)} utxoAddressTypes={importScope.utxoAddressTypes}
      onSubmitStart={() => { if (mounted.current && importRequest.current.token === importScope.token) { importRequest.current.active = true; setImportActiveToken(importScope.token); } }}
      onSubmitEnd={() => {
        if (importRequest.current.token !== importScope.token) return;
        importRequest.current.active = false;
        if (!mounted.current) return;
        setImportActiveToken(value => value === importScope.token ? null : value);
        const current = controllersRef.current?.authority.getSnapshot();
        // Admission failures keep their inline form error; an admitted attempt
        // consumes the revision even when OS authorization is cancelled.
        if (!current || current.revision === importScope.contextRevision) return;
        setImportScope(value => value?.token === importScope.token ? null : value);
        setStage(value => value === 'import-key' ? 'choose' : value);
      }}
      onBack={() => { setImportScope(null); setStage('manage-hd'); }}
      onImported={() => {
        const local = controllersRef.current, now = local?.authority.getSnapshot(), current = local?.authority.getCatalogue();
        if (mounted.current && importRequest.current.token === importScope.token && now?.phase === 'ready' &&
            now.revision === importScope.contextRevision + 1 && current?.accounts.some((account) => account.id === current.active.accountId && account.type === 'Imported')) {
          rootOrigin.current = null; setImportScope(null); setStage('choose');
        }
      }} />;
  if (stage === 'networks' && networkView && ['ready', 'authenticating'].includes(snapshot.phase))
    return <NativeNetworks controller={networkView} onBack={networkReturn ? () => finishNetworkSelection(networkReturn) : closeStage}
      selection={networkReturn ? { purpose: networkReturn.kind,
        balance: snapshot.account ? { networkId: snapshot.account.network, available: sendAvailable, loading: sendBalance?.status === 'loading' || sendBalance?.status === 'unknown' } : undefined,
        balances: accountPortfolio?.cachedBalances(),
        assertCurrent() {
        const current = networkReturn.kind === 'send' ? sendContext(networkReturn.origin) : readyContext();
        if (!networkRouteCurrent(networkReturn) || current?.context !== networkReturn.origin.context) throw Error('CANCELLED');
      }, onSelected: receipt => finishNetworkSelection(networkReturn, receipt) } : undefined} />;
  if (sentryRoute && sentry) return <NativeSentryHub key={sentryScope!.context}
    networkLabel={utxo!.name} openKeys={sentry.openKeys} openNodes={sentry.openNodes} onBack={closeStage} />;
  if (stage === 'auto-lock' && snapshot.phase === 'ready' && saveIdle) return <AutoLockSettings mode="custody" save={saveIdle} onBack={closeStage} />;
  if (stage === 'private-notes' && snapshot.phase === 'ready') return <NativeNoteFilesMenu onBack={closeStage}
    onDeposit={canDeposit ? () => {
      if (AppState.currentState === 'active' && readyContext()) { depositBackupReturn.current = null; setDepositBackupRoute(null); setDepositTask(null); setStage('note-deposit'); }
    } : undefined}
    onExport={() => { if (noteRestore.begin('export')) { depositBackupReturn.current = null; setDepositBackupRoute(null); setDepositTask(null); setStage('backup-notes'); } }}
    onRestore={() => { if (noteRestore.begin('restore')) { depositBackupReturn.current = null; setDepositBackupRoute(null); setDepositTask(null); setStage('restore-notes'); } }}
    onImport={openNoteImport ? () => {
      if (AppState.currentState === 'active' && readyContext()) setStage('note-import');
    } : undefined}
    onInventory={readNoteInventory ? () => {
      if (AppState.currentState === 'active' && readyContext()) setStage('note-inventory');
    } : undefined}
    onMaintenance={openNoteMaintenance && catalogue?.networks.find(network => network.id === catalogue.active.networkId)?.chainId === String(PRIVACY_CHAIN_ID) ? () => {
      if (AppState.currentState === 'active' && readyContext()) setStage('note-maintenance');
    } : undefined}
    onPrivacySettings={openPrivacyControls && catalogue?.networks.find(network => network.id === catalogue.active.networkId)?.chainId === String(PRIVACY_CHAIN_ID) ? () => {
      if (AppState.currentState === 'active' && readyContext()) setStage('privacy-settings');
    } : undefined}
    onCapacity={openNoteCapacity ? () => {
      if (AppState.currentState === 'active' && readyContext()) setStage('note-capacity');
    } : undefined} />;
  if (stage === 'note-inventory' && snapshot.phase === 'ready' && protectedScreen && readNoteInventory) return <NativeNoteInventory
    key={snapshot.revision} readInventory={readNoteInventory} onBack={() => setStage('private-notes')} onLock={lockWallet}
    onExport={() => { if (noteRestore.begin('export')) { depositBackupReturn.current = null; setDepositBackupRoute(null); setDepositTask(null); setStage('backup-notes'); } }} />;
  if (stage === 'note-import' && snapshot.phase === 'ready' && protectedScreen && openNoteImport) return <NativeNoteImport
    key={snapshot.revision} openImport={openNoteImport} onBack={() => setStage('private-notes')} />;
  if (stage === 'note-deposit' && snapshot.phase === 'ready' && protectedScreen && canDeposit && openPrivateDeposit) return <NativePrivateDeposit
    key={snapshot.revision} open={openPrivateDeposit} initialTask={depositTask ?? undefined}
    onBack={() => { depositBackupReturn.current = null; setDepositBackupRoute(null); setDepositTask(null); setStage('private-notes'); }}
    onBackup={task => {
      const owner = controllersRef.current, current = readyContext();
      if (!owner || !current || current.context !== guardianContext || AppState.currentState !== 'active') return;
      if (noteRestore.begin('export')) {
        depositBackupReturn.current = task ? { owner, identity: current.identity, task: Object.freeze({ poolId: task.poolId, noteId: task.noteId }) } : null;
        setDepositBackupRoute(depositBackupReturn.current);
        setDepositTask(null); setStage('backup-notes');
      }
    }}
    onActivity={activityView ? (hash) => {
      const current = readyContext();
      if (!current || current.context !== guardianContext || AppState.currentState !== 'active' || !/^0x[0-9a-f]{64}$/i.test(hash)) return;
      setTransactionActivity({ context: current.context, hash });
      depositBackupReturn.current = null; setDepositBackupRoute(null); setDepositTask(null);
      rootOrigin.current = null;
      setStage('choose');
      shell.restoreRoot('activity', current.identity);
    } : undefined} />;
  if (stage === 'note-maintenance' && snapshot.phase === 'ready' && protectedScreen && openNoteMaintenance) return <NativeNoteMaintenance
    key={snapshot.revision} open={openNoteMaintenance} onBack={closePrivateLeaf} />;
  if (stage === 'privacy-settings' && snapshot.phase === 'ready' && protectedScreen && openPrivacyControls) return <NativePrivacyControls
    key={snapshot.revision} open={openPrivacyControls} onBack={closePrivateLeaf} />;
  if (stage === 'note-capacity' && snapshot.phase === 'ready' && openNoteCapacity) return <NativeNoteCapacity
    key={snapshot.revision} openCapacity={openNoteCapacity} onBack={() => setStage('private-notes')} />;
  if (stage === 'restore-notes' && snapshot.phase === 'ready') return <NativeNoteRestore
    step={noteRestore.step} busy={noteRestore.busy} error={noteRestore.error}
    onChoose={noteRestore.choose} onOpen={noteRestore.open} onRestore={noteRestore.restore}
    onBack={() => { if (noteRestore.leaveRestore()) setStage('private-notes'); }} />;
  if (stage === 'backup-notes' && snapshot.phase === 'ready') {
    const returning = depositBackupRoute;
    const canContinue = !!returning && returning.identity === custodyContext(snapshot, catalogue)?.identity;
    return <NativeNoteExport
      step={noteRestore.exportStep} busy={noteRestore.busy} error={noteRestore.error}
      doneLabel={canContinue ? t("mobile.walletViews.continueDeposit") : undefined}
      onChoose={noteRestore.choose} onSave={noteRestore.saveExport} onShowVerify={noteRestore.showVerify} onVerify={noteRestore.verifyExport}
      onBack={() => {
        if (AppState.currentState !== 'active' || depositBackupReturn.current !== returning) return;
        const current = readyContext();
        if (returning && (!current || returning.owner !== controllersRef.current || returning.identity !== current.identity)) {
          depositBackupReturn.current = null; setDepositBackupRoute(null); setDepositTask(null); return;
        }
        if (!noteRestore.leaveExport()) return;
        depositBackupReturn.current = null; setDepositBackupRoute(null);
        if (returning && current) {
          setDepositTask(returning.task); setStage('note-deposit');
        } else { setDepositTask(null); setStage('private-notes'); }
      }} />;
  }
  if (stage === 'security' && snapshot.phase === 'ready' && catalogue && snapshot.account && keyExportView) {
    const selected = catalogue.accounts.find((account) => account.id === catalogue.active.accountId)!;
    const extended = selected.type === 'HDAccount' || selected.utxoExtended;
    const script = utxo && !extended ? findWifAddressType(selected.address, utxo) : undefined;
    const keyFormat = selected.type === 'Ledger' || selected.type === 'Trezor' ? null : canSign ? 'evm' : utxo && extended
      ? { kind: 'extended' as const, networkLabel: utxo.name, addressType: UTXO_IMPORT_LABELS.p2wpkh }
      : utxo && isP2MRPaymentAddress(selected.address, utxo) ? { kind: 'p2mr' as const, networkLabel: utxo.name, addressType: 'P2MR' }
      : utxo && script ? { kind: 'wif' as const, networkLabel: utxo.name, addressType: UTXO_IMPORT_LABELS[script] } : null;
    return <NativeSecurity key={`${snapshot.revision}:${catalogue.active.accountId}:${snapshot.account.network}`}
      keyExport={keyExportView} keyFormat={keyFormat} accountId={selected.id} accountType={selected.type} accountLabel={accountLabel} address={snapshot.account.address} backupConfirmed={snapshot.backup === 'confirmed'}
      onBack={closeStage} onLock={lockWallet} onViewRecovery={() => openSecurityChild('backup-intro')}
      onRemoveWallet={onWalletRemoved && canRemoveWallet ? openRemoval : undefined}
      onRestoreAccess={credentialPresent === false ? openRecovery : undefined}
      onAutoLock={snapshot.phase === 'ready' && saveIdle ? () => openSecurityChild('auto-lock') : undefined}
      captureFailureHandler={() => {
        const local = controllersRef.current;
        const context = local?.authority.getSnapshot();
        const capturedEpoch = epoch.current;
        const request = ++feedbackRequest.current;
        return (cause) => {
          const code = cause instanceof Error ? cause.message : '';
          if (!local || !context || context.phase !== 'ready' || !context.account ||
              !mounted.current || controllersRef.current !== local || epoch.current !== capturedEpoch || feedbackRequest.current !== request ||
              (code !== 'INVALID_CREDENTIAL' && code !== 'AUTH_THROTTLED')) return;
          const current = local.authority.getSnapshot();
          // Only this request's own failure lock may publish feedback. A new
          // unlock, explicit lock, account/network change or departure revokes it.
          if (current.phase === 'locked' && current.revision === context.revision + 1 && current.error === null)
            setError(message(cause));
        };
      }} />;
  }
  const restoreUnconfirmed = stage === 'restore-notes' && noteRestore.step.phase === 'unconfirmed';
  let body: React.ReactNode;
  let footer: React.ReactNode;
  if (unavailable) body = restoreUnconfirmed ? <NoteRestoreUnconfirmedNotice reopen /> :
    <Notice title={t("mobile.walletViews.walletUnavailable")} body={t("mobile.walletViews.yourSavedWalletHasBeenPreservedCloseAndReopenPaliToTryAgain")} tone="amber" />;
  else if (!protectedScreen || snapshot.phase === 'opening') body = <View style={s.center}><ActivityIndicator color={colors.pink} /><Text style={styles.muted}>{t("mobile.walletViews.openingYourWalletSecurely")}</Text></View>;
  else if (snapshot.phase === 'authenticating') body = <View style={s.center}><ActivityIndicator color={colors.pink} /><Text style={styles.muted}>{t("mobile.walletViews.unlockingYourWalletSecurely")}</Text></View>;
  else if (stage === 'words' && presentation) {
    footer = <Button title={t("buttons.continue")} disabled={busy} onPress={() => { backupCopyOwner.current = null; setStage('backup-verify'); }} />;
    body = <>
      <Notice title={t("mobile.walletViews.writeTheseWordsDownInOrder")} body={t("mobile.walletViews.anyoneWithTheseWordsCanControlYourWalletKeepThemOfflinePaliSupportWillNeverAskForThem")} tone="amber" />
      <SecretQrReveal key={`qr-${presentation.id}`} value={presentation.words.join(' ')} isCurrent={() => isBackupCopyCurrent(presentation)}>
        <View style={s.wordGrid}>{presentation.words.map((word, index) => <View key={index} style={s.word}><Text style={s.wordNumber}>{index + 1}</Text><Text style={s.wordText}>{word}</Text></View>)}</View>
      </SecretQrReveal>
      <NativeSeedPhraseCopy key={presentation.id} presentation={presentation} isCurrent={isBackupCopyCurrent} />
    </>;
  }
  else if (stage === 'backup-complete' && snapshot.phase === 'ready') {
    footer = <Button title={t('privacy.deposit.done')} disabled={busy} onPress={closeBackup} />;
    body = <View style={s.backupComplete}>
      <View style={s.backupCompleteIcon} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Icon name="check" size={40} color={colors.bg} />
      </View>
      <Text accessibilityRole="header" style={s.backupCompleteTitle}>{t('mobile.security.backupComplete')}</Text>
      <Text style={[styles.muted, s.backupCompleteBody]}>{t("mobile.walletViews.keepYourRecoveryPhrasePrivateAndOffline")}</Text>
    </View>;
  }
  else if (snapshot.phase === 'ready' && stage === 'slh-dsa' && openSlhDsaManagement) return <NativeSlhDsaManagementScreen ledgerConnection={ledgerConnection ?? undefined} open={openSlhDsaManagement} onBack={closeStage} />;
  else if (snapshot.phase === 'ready' && stage === 'smart-infrastructure' && openSmartInfrastructure) return <NativeInfrastructureScreen mode={infrastructureResumeId ? {kind:'suite-resume',id:infrastructureResumeId,onContinue:() => {setInfrastructureResumeId(null); setInfrastructureReviewNext(true);}} : {kind:'new',reviewNext:infrastructureReviewNext}} ledgerConnection={selectedAccountType === 'Ledger' ? ledgerConnection ?? undefined : undefined} open={infrastructureResumeId ? openResumedInfrastructure : openSmartInfrastructure} onBack={closeStage} />;
  else if (snapshot.phase === 'ready' && stage === 'smart-modules' && openSmartAccountModules) return <NativeSmartAccountModulesScreen ledgerConnection={ledgerConnection ?? undefined} open={openSmartAccountModules} onBack={closeStage} />;
  else if (snapshot.phase === 'ready' && stage === 'smart-authenticator' && openWalletAuthenticator) return <NativeSmartAccountAuthenticator ledgerConnection={ledgerConnection ?? undefined}
    open={openWalletAuthenticator} onBack={closeStage} />;
  else if (snapshot.phase === 'ready' && stage === 'smart-deploy' && openSmartDeployment) return <NativeSmartAccountOperationRoute ledgerConnection={ledgerConnection ?? undefined}
    open={openSmartDeployment} onBack={closeStage} onViewTransaction={viewCompletedTransaction} />;
  else if (snapshot.phase === 'ready' && stage === 'smart-resume' && smartResumeId) return <NativeSmartAccountOperationRoute ledgerConnection={ledgerConnection ?? undefined}
    key={smartResumeId} open={openResumedSmartOperation} onBack={closeStage} onViewTransaction={viewCompletedTransaction} />;
  else if (snapshot.phase === 'ready' && canReplaceSmart && openSmartCancellation && (sendTarget?.kind === 'cancel' || sendTarget?.kind === 'cancel-saved'))
    return <NativeSmartAccountOperationRoute key={sendTarget.hash} ledgerConnection={ledgerConnection ?? undefined}
      open={openSelectedSmartCancellation} onBack={closeStage} onViewTransaction={viewCompletedTransaction} />;
  else if (snapshot.phase === 'ready' && (sendTarget?.kind === 'native' || sendTarget?.kind === 'token' || sendTarget?.kind === 'collectible') && canSendSmart && openSmartSend && snapshot.account && publicSource && balanceReader && transferView)
    return <NativeSmartAccountSend key={sendTarget.kind === 'token' ? sendTarget.token.contractAddress : sendTarget.kind}
      feeRecommendations={signal => transferView.feeRecommendations(signal)}
      assetChoices={accountPortfolio?.cachedAssets(snapshot.account.network)?.tokens} availableNative={sendAvailable} nativeBalance={sendBalance}
      initialRecipient={sendDraft?.form?.kind === 'evm' ? sendDraft.form.recipient : undefined}
      onChangeAsset={sendTarget.kind === 'native' || sendTarget.kind === 'token' ? changeSendAsset : undefined}
      ledgerConnection={ledgerConnection ?? undefined} recipientResolver={recipientResolver} account={{ ...snapshot.account, revision: snapshot.revision }} source={publicSource} reader={balanceReader} tokenView={tokenView ?? undefined} token={sendTarget.kind === 'token' ? sendTarget.token : undefined} collectible={sendTarget.kind === 'collectible' ? sendTarget.collectible : undefined} open={openSmartSend} context={getNativeSendContext(snapshot.account.network, catalogue?.networks)} accountLabel={accountLabel} onBack={closeStage} onViewTransaction={viewCompletedTransaction} />;
  else if (snapshot.phase === 'ready' && sendTarget && sendTarget.kind !== 'spt' && sendTarget.kind !== 'utxo' && sendTarget.kind !== 'utxo-replacement' && (canSign || canReplaceSmart) && transferView && snapshot.account) return <NativeSend availableAmount={sendAvailable} recipientResolver={recipientResolver} key={`${sendDraft?.resumeId ?? ''}:${sendTarget.kind === 'token' ? sendTarget.token.contractAddress : sendTarget.kind}`}
    assetChoices={accountPortfolio?.cachedAssets(snapshot.account.network)?.tokens}
    onChangeAsset={sendTarget.kind === 'native' || sendTarget.kind === 'token' ? changeSendAsset : undefined}
    beforeClose={selectedAccountType === 'Trezor' || canReplaceSmart ? trezorView?.cancel : undefined}
    initialDraft={sendDraft?.form?.kind === 'evm' ? sendDraft.form : sendDraft?.resume && sendDraft.resume.kind !== 'utxo' && sendDraft.resume.kind !== 'utxo-replacement' ? sendDraft.resume.draft : undefined} draftNotice={sendDraft?.notice}
    account={{ ...snapshot.account, revision: snapshot.revision }}
    ledgerConnection={selectedAccountType === 'Ledger' || canReplaceSmart ? ledgerConnection ?? undefined : undefined}
    tokenView={tokenView ?? undefined}
    controller={transferView} context={getNativeSendContext(snapshot.account.network, catalogue?.networks)}
    recipientPicker={sendDraft?.recipientPicker}
    token={sendTarget.kind === 'token' ? sendTarget.token : undefined}
    collectible={sendTarget.kind === 'collectible' ? sendTarget.collectible : undefined}
    replacement={sendTarget.kind === 'cancel' || sendTarget.kind === 'cancel-saved' || sendTarget.kind === 'speed-up' ? { hash: sendTarget.hash, mode: sendTarget.kind } : undefined}
    onChangeNetwork={networkView && !utxo && (!accountPortfolio || accountPortfolio.getSnapshot().filter === 'all') ? openSendNetwork : undefined}
    onViewTransaction={activityView ? viewCompletedTransaction : undefined}
    accountLabel={accountLabel} onBack={closeStage} />;
  else if (snapshot.phase === 'ready' && (sendTarget?.kind === 'native' || sendTarget?.kind === 'spt' && canSendSpt || sendTarget?.kind === 'utxo' || sendTarget?.kind === 'utxo-replacement') && utxo && canSendUtxo && openUtxoSend)
    return <NativeUtxoSendScreen beforeClose={selectedAccountType === 'Trezor' ? trezorView?.cancel : undefined} initialDraft={sendDraft?.form?.kind === 'utxo' ? sendDraft.form : sendDraft?.resume?.kind === 'utxo' ? sendDraft.resume.draft : undefined} draftNotice={sendDraft?.notice} key={sendDraft?.resumeId ?? snapshot.revision} network={utxo} open={openUtxoSend}
      ledgerConnection={selectedAccountType === 'Ledger' ? ledgerConnection ?? undefined : undefined}
      replacement={sendTarget.kind === 'utxo-replacement' ? sendTarget.replacement : undefined}
      initialReplacementFeeChoice={sendDraft?.resume?.kind === 'utxo-replacement' ? sendDraft.resume.feeChoice : undefined}
      availableAmount={sendTarget.kind === 'spt' ? sendTarget.maximumAmount : sendTarget.kind === 'utxo' && sendTarget.asset ? undefined : sendAvailable}
      onChangeNetwork={networkView && !utxo && (!accountPortfolio || accountPortfolio.getSnapshot().filter === 'all') ? openSendNetwork : undefined}
      onViewActivity={utxoActivityView ? hash => {
        const context = readyContext();
        if (!context || context.context !== guardianContext || AppState.currentState !== 'active' || (hash !== undefined && !/^[0-9a-f]{64}$/i.test(hash))) return;
        setTransactionActivity(hash ? { context: context.context, hash } : null); rootOrigin.current = null; setStage('choose'); shell.restoreRoot('activity', context.identity);
      } : undefined}
      asset={sendTarget.kind === 'spt' || sendTarget.kind === 'utxo' ? sendTarget.asset : undefined} maximumAmount={sendTarget.kind === 'spt' ? sendTarget.maximumAmount : undefined} accountLabel={accountLabel} onBack={submitted => {
        if (submitted && sendTarget.kind === 'utxo-replacement') {
          const { txid } = sendTarget.replacement;
          setTransactionActivity(current => current && current.context === sendDraft?.origin.context && current.hash === txid ? null : current);
        }
        closeStage();
      }} />;
  else if (snapshot.phase === 'ready' && publicSource) {
    const onAccounts = () => openStage(accounts ? 'accounts' : 'manage-hd');
    let content: React.ReactNode;
    if (shell.tab === 'wallet') content = <NativePortfolioRoute getP2MRPaymentActive={accountView?.getP2MRPaymentActive} onReceiveWarningChange={onReceiveWarningChange} onSourceNavigationChange={onSourceNavigationChange} overview={utxo ? null : accountPortfolio} selectNetwork={selectPortfolioNetwork} sendFrom={sendFromPortfolio} detail={visiblePortfolioDetail} closeDetail={() => setPortfolioDetail(null)} navigateDetail={openPortfolioDetail} navigateActivity={openPortfolioActivity} cancelSelection={() => { if (accountNavigation.current) revoke(); else controllersRef.current?.authority.cancelAccountOperation(); }}
    hardwareRequest={trezorView ? <NativeTrezorResumeNotice controller={trezorView} onResume={() => openStage('trezor')} /> : undefined}
    smartAccount={selectedCatalogueAccount?.smartAccount}
    onRefreshSmartAccount={selectedCatalogueAccount?.smartAccount ? refreshVisibleSmartAccount : undefined}
    onManageSmartAccountModules={selectedCatalogueAccount?.smartAccount?.isDeployed && canManageModules && openSmartAccountModules ? () => openStage('smart-modules') : undefined}
    onManageSlhDsa={canManageSlh && openSlhDsaManagement ? () => openStage('slh-dsa') : undefined}
    onUseWalletAuthenticator={canUseWalletAuthenticator && openWalletAuthenticator ? () => openStage('smart-authenticator') : undefined}
    onDeploySmartAccount={selectedCatalogueAccount?.smartAccount && !selectedCatalogueAccount.smartAccount.isDeployed && openSmartDeployment ? () => openStage('smart-deploy') : undefined}
    reader={balanceReader ?? undefined}
    tokenView={tokenView ?? undefined}
    source={publicSource} accountLabel={accountLabel} onManageAccounts={accounts || accountView ? onAccounts : undefined} onExit={exit} onLock={lockWallet}
    onSend={canSign || canSendUtxo || canSendSmart ? () => openSendDraft({ kind: 'native' }) : undefined}
    onSendSpt={canSendSpt ? asset => openSendDraft({ kind: 'spt', asset, maximumAmount: formatBaseUnits(sptBalanceTotalUnits(asset), asset.decimals) }) : undefined}
    onSendToken={canSign || canSendSmart ? (token) => openSendDraft({ kind: 'token', token }) : undefined}
    onSendCollectible={canSign || canSendSmart ? (collectible) => openSendDraft({ kind: 'collectible', collectible }) : undefined}
    onManageNetworks={networkView ? () => openStage('networks') : undefined}
    onChangeReceiveNetwork={networkView ? openReceiveNetwork : undefined} initialReceive={receiveContinuation} onReceiveIntentConsumed={consumePortfolioReceiveIntent}
    onViewRecovery={() => openStage('backup-intro')} onBackup={() => openStage('backup-intro')} onSecurity={() => openStage('security')}
    onActivity={(utxo ? utxoActivityView : activityView) ? () => shell.select('activity') : undefined}
    navigation={shell.navigation}
  />;
    else if (shell.tab === 'activity') content = utxo && utxoActivityView
      ? <UtxoActivityScreen authority={utxoActivityView} selectedNetwork={utxo} accountLabel={accountLabel}
          availableReplacements={canSendUtxo ? checkUtxoReplacement : undefined}
          onReplace={canSendUtxo ? replacement => {
            const context = readyContext();
            if (!context || context.context !== guardianContext || AppState.currentState !== 'active') return;
            setTransactionActivity({ context: context.context, hash: replacement.txid });
            openStage('send', { kind: 'utxo-replacement', replacement });
          } : undefined}
          initialHash={activityTarget?.hash} onInitialTargetOpened={consumeActivityTarget}
          onBack={() => shell.finishLeave('wallet')} navigation={shell.navigation} />
      : accountActivity && !utxo
      ? <AllNetworksActivity controller={accountActivity} accountLabel={accountLabel} navigation={shell.navigation}
          initialTarget={activityTarget ? { networkId: snapshot.account!.network, hash: activityTarget.hash } : undefined}
          onInitialTargetOpened={consumeActivityTarget}
          onAction={canSign || canReplaceSelectedSmart ? openAccountActivityAction : undefined} />
      : activityView && !utxo
      ? <NativeActivityScreen controller={activityView} accountLabel={accountLabel}
          initialHash={activityTarget?.hash} onInitialTargetOpened={consumeActivityTarget}
          onCancelPending={canSign || canReplaceSelectedSmart ? (hash, reference) => openStage('send', { kind: 'cancel', hash, ...(reference ? { reference } : {}) }) : undefined}
          onCancelSaved={canSign || selectedAccountType === 'SmartAccount' ? (hash) => openStage('send', { kind: 'cancel-saved', hash }) : undefined}
          onSpeedUpPending={canSign || selectedAccountType === 'SmartAccount' ? (hash) => openStage('send', { kind: 'speed-up', hash }) : undefined}
          onBack={() => shell.finishLeave('wallet')} navigation={shell.navigation} />
      : <UnavailableActivity accountLabel={accountLabel} watchOnly={false} onBack={() => shell.select('wallet')} />;
    else if (shell.tab === 'tools') content = <RealTools accountLabel={accountLabel} guardianRecovery={guardianRecovery}
      onGuardianClose={closeGuardian}
      initialGuardianScope={resumeGuardianScope} onGuardianOpened={() => setResumeGuardianScope(null)}
      connections={connectionView ?? undefined}
      incomingPairing={incomingPairing} onPairingHandled={onPairingHandled}
      initialScan={scanIntentExpiresAt !== null} onScanStarted={scanStarted} onScanFinished={scanFinished}
      networkLabel={utxo?.name ?? getNativeNetwork(snapshot.account!.network, catalogue?.networks).name} watchOnly={false}
      onAccounts={onAccounts} onNetworks={networkView ? () => openStage('networks') : undefined}
      onPrivateNotes={() => openStage('private-notes')}
      onSentryKeys={sentryAvailable ? () => openStage('sentry-keys') : undefined}
      onBack={() => shell.select('wallet')} navigation={shell.navigation} />;
    else content = <RealSettings navigation={shell.navigation} notifications={notificationSettings} notificationReturn={notificationReturn} accountLabel={accountLabel} watchOnly={false} onSecurity={() => openStage('security')} backupRequired={snapshot.backup !== 'confirmed'} onBackup={() => openStage('backup-intro')} onConnections={connectionView ? () => openStage('connections') : undefined}
      onInfrastructure={canSign && openSmartInfrastructure && !utxo && (selectedAccountType === 'HDAccount' || selectedAccountType === 'Imported' || selectedAccountType === 'Ledger' && !!ledgerConnection || selectedAccountType === 'Trezor' && !!trezorView) ? () => { setInfrastructureResumeId(null); setInfrastructureReviewNext(false); openStage('smart-infrastructure'); } : undefined}
      activityReset={(canSign || canReplaceSelectedSmart || (utxo && utxoActivityView)) && catalogue && snapshot.account ? {
        scope: custodyContext(snapshot, catalogue)!.context,
        networkLabel: utxo?.name ?? getNativeNetwork(snapshot.account.network, catalogue.networks).name,
        utxo: !!utxo,
        async reset(assertView) {
          const local = controllersRef.current;
          const expected = custodyContext(snapshot, catalogue)!.context;
          const check = () => {
            assertView();
            if (!mounted.current || !local || local !== controllersRef.current || AppState.currentState !== 'active' ||
                readyContext()?.context !== expected) throw new Error('CANCELLED');
          };
          check();
          await local!.resetActivity(check);
          check();
        },
      } : undefined}
      onLock={lockWallet} onUpdate={openWalletUpdate} onBack={() => shell.select('wallet')} />;
    return <RealAppShell tab={shell.tab} onTab={tab => { cancelAccountNavigation(); shell.select(tab); }} immersive={shell.immersive}>
      {recoveryActivity && recoveryActivity.context === guardianContext && <Button title={t("mobile.walletViews.returnToRecovery")} variant="secondary" onPress={() => void returnToRecovery().catch(() => undefined)} />}
      {snapshot.error && <SafeAreaView edges={['top']} style={{ paddingHorizontal: 24, paddingBottom: 8 }}><NativeCustodyFeedback error={snapshot.error} /></SafeAreaView>}
      {content}
    </RealAppShell>;
  }
  else body = <Notice title={t("mobile.walletViews.walletUnavailable")} body={t("mobile.walletViews.closeAndReopenPaliToTryAgain")} tone="amber" />;

  const duplicateAuthenticationError = (snapshot.error === 'INVALID_CREDENTIAL' || snapshot.error === 'AUTH_THROTTLED' || snapshot.error === 'DEVICE_UNLOCK_UNAVAILABLE') &&
    error === message(new Error(snapshot.error));
  const walletScreen = <SafeAreaView edges={['top', 'bottom']} style={s.safeArea}>
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Screen footer={footer} gap={16}>{locked
        ? <View style={s.unlockBrand}><PaliMark size={36} /><Text style={s.unlockBrandName}>Pali</Text></View>
        : stage === 'backup-complete' ? null : <Header title={title} onBack={['backup-intro', 'backup-auth', 'words', 'backup-verify'].includes(stage) ? closeBackup : exit} subtitle={typeof __DEV__ !== 'undefined' && __DEV__ ? t("mobile.common.development") : undefined} />}
        {recoveryNotice}
        {restoreNotice}
        {snapshot.error && !duplicateAuthenticationError && <NativeCustodyFeedback error={snapshot.error} />}
        {!!error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.error}>{error}</Text>}
        {body}
        {busy && <ActivityIndicator accessibilityLabel={t("mobile.walletViews.working")} color={colors.pink} />}
      </Screen>
    </KeyboardAvoidingView>
  </SafeAreaView>;
  if (!unavailable || restoreUnconfirmed) return walletScreen;
  return <>
    <OrphanedStorageRecovery onBack={exit} onAvailability={setOrphanedStorage} onResetOwner={setStorageResetOwner} captureOwner={() => {
      const captured = epoch.current, token = screenToken.current;
      return () => {
        if (!mounted.current || epoch.current !== captured || screenToken.current !== token || controllersRef.current ||
            nativeLifecycle.current(token) || updateSession.current || recoveryRef.current || removalRef.current) throw Error('CANCELLED');
      };
    }} />
    {!orphanedStorage && walletScreen}
  </>;
}

const s = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.bg },
  unlockBrand: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, paddingTop: 36 },
  unlockBrandName: { fontSize: 18, fontWeight: '600' },
  unlockIntro: { alignItems: 'center', gap: 14, paddingTop: 48, paddingBottom: 18 },
  unlockTitle: { fontSize: 26, lineHeight: 34, fontWeight: '600', textAlign: 'center' },
  unlockCopy: { textAlign: 'center' },
  field: { gap: 10 }, label: { color: colors.muted, fontSize: 13, fontWeight: '500', letterSpacing: 0.2 },
  input: { color: colors.text, backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: 12, padding: 14, minHeight: 52, fontSize: 16 },
  phraseInput: { minHeight: 120, textAlignVertical: 'top', lineHeight: 26 }, center: { gap: 18, alignItems: 'center', paddingVertical: 50 },
  wordGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 }, word: { width: '47%', borderRadius: 14, backgroundColor: colors.surface, padding: 12, flexDirection: 'row', alignItems: 'center', gap: 8 },
  wordNumber: { color: colors.muted, fontSize: 12, minWidth: 18 }, wordText: { fontSize: 15, fontWeight: '600', flexShrink: 1 },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, minHeight: 48 },
  checkbox: { width: 24, height: 24, borderColor: colors.muted, borderWidth: 1, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  checked: { backgroundColor: colors.pink, borderColor: colors.pink }, checkmark: { color: colors.bg, fontWeight: '700' },
  checkLabel: { flex: 1, lineHeight: 22 },
  backupComplete: { flex: 1, justifyContent: 'center', alignItems: 'center', minHeight: 320, gap: 20 },
  backupCompleteIcon: { width: 80, height: 80, borderRadius: 40, backgroundColor: colors.blue, alignItems: 'center', justifyContent: 'center', marginBottom: 8 },
  backupCompleteTitle: { fontSize: 28, lineHeight: 36, fontWeight: '600', textAlign: 'center' },
  backupCompleteBody: { textAlign: 'center' },
  address: { fontSize: 15, lineHeight: 24, marginTop: 12, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  error: { color: colors.red, fontSize: 14, lineHeight: 21 },
});
