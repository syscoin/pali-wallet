import { WalletBackHandler as BackHandler } from './src/ui/WalletBackHandler';
import { WalletModal as Modal, WalletModalHost } from './src/ui/WalletModal';
import { NativePairingInbox, observePairingLinks } from './src/connections/pairingLinks';
import { publicViewLock, securityPreferences, watchIdle, custodyIdle } from './src/platform/security';
import { authorizePublicView, isNativeCredentialPromptActive } from './src/platform/credential';
import { isCameraPermissionPromptActive } from './src/platform/cameraPermission';
import { nativeI18n, useNativeTranslation } from './src/platform/localization';
import { IdleActivityBoundary, IdleTextInput, IdlePressable } from './src/screens/IdleActivityBoundary';
import React, { useState, useEffect, useRef, useCallback, useSyncExternalStore } from 'react';
import {
  View,
  ScrollView,
  StyleSheet,
  Platform,
  AppState,
  AccessibilityInfo,
  Linking,
  Share,
  KeyboardAvoidingView,
  ActivityIndicator,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import * as Clipboard from 'expo-clipboard';
import QRCode from 'react-native-qrcode-svg';
import {
  colors,
  Text,
  Icon,
  Coin,
  PaliMark,
  Button,
  Card,
  Screen,
  Header,
  Row,
  Notice,
  Label,
  styles,
} from './src/ui';
import { Welcome, AddWatchAccount } from './src/screens/Onboarding';
import { NativeWalletScreen } from './src/screens/NativeWallet';
import { NetworkSourceSheet } from './src/screens/NetworkSourceSheet';
import { isNotificationPermissionPromptActive, nativeActivityNotifications } from './src/notifications/service';
import { watchNotificationChoices } from './src/notifications/choices';
import { NotificationPermissionReturn, type NotificationReturn } from './src/notifications/permissionReturn';
import type { NativeNotificationScope, NotificationPermissionResult } from './src/notifications/types';
import { readWatchP2MRPaymentActive } from './src/core/utxoReadSession';
import { walletFetch } from './src/platform/http';
import { WalletAccounts } from './src/screens/WalletAccounts';
import { WatchSession } from './src/screens/WatchSession';
import { WatchAccounts } from './src/core/watchAccounts';
import type { WatchAccountNetwork } from './src/core/watchOnlyAuthority';
import { nativeAccountSelection, type AccountSelection } from './src/core/accountDirectory';
import type { NativeWalletCatalogueSnapshot } from './src/custody/walletCatalogue';
import { SettingsScreen, InformationScreen } from './src/screens/Settings';
import {
  WatchOnlyAuthority,
  getWatchNetworks,
  getNetwork,
  formatBaseUnits,
  parseDecimalAmount,
} from './src/core/index';
import type {
  PublicAccount,
  PublicSnapshot,
  NetworkId,
} from './src/core/types';
import {
  publicAccountRecords,
  watchUtxoNetworkSettings,
  loadAccountSelection,
  saveAccountSelection,
  balanceReader,
  activityReader,
  evmActivityReaders,
  isNativePersistence,
} from './src/platform';

type Asset = {
  id: string;
  name: string;
  networkId: NetworkId;
  network: string;
  symbol: string;
  amount: string;
  fiat: string;
  change: string;
};
const sampleAssets: Asset[] = [
  {
    id: 'bitcoin',
    name: 'Bitcoin',
    networkId: 'bitcoin',
    network: 'Bitcoin',
    symbol: 'BTC',
    amount: '0.0842',
    fiat: '$6,589.37',
    change: '+2.41%',
  },
  {
    id: 'ethereum',
    name: 'Ethereum',
    networkId: 'ethereum',
    network: 'Ethereum',
    symbol: 'ETH',
    amount: '1.82',
    fiat: '$4,461.64',
    change: '+1.26%',
  },
  {
    id: 'syscoin',
    name: 'Syscoin',
    networkId: 'syscoin',
    network: 'Syscoin UTXO',
    symbol: 'SYS',
    amount: '24,810.42',
    fiat: '$789.35',
    change: '+3.08%',
  },
  {
    id: 'usdc',
    name: 'USD Coin',
    networkId: 'base',
    network: 'Base',
    symbol: 'USDC',
    amount: '1,000.00',
    fiat: '$1,000.00',
    change: '0.00%',
  },
  {
    id: 'syscoin-nevm',
    name: 'Syscoin',
    networkId: 'syscoin-nevm',
    network: 'Syscoin NEVM',
    symbol: 'SYS',
    amount: '4,815.30',
    fiat: '$153.20',
    change: '+3.08%',
  },
];
const sampleActivity = [
  {
    id: '1',
    type: 'Received',
    symbol: 'ETH',
    amount: '+0.25',
    network: 'Ethereum',
    when: 'Today · 10:42',
    incoming: true,
  },
  {
    id: '2',
    type: 'Sent',
    symbol: 'SYS',
    amount: '−125.00',
    network: 'Syscoin NEVM',
    when: 'Yesterday · 16:08',
    incoming: false,
  },
  {
    id: '3',
    type: 'Received',
    symbol: 'BTC',
    amount: '+0.012',
    network: 'Bitcoin',
    when: 'Oct 30 · 09:15',
    incoming: true,
  },
];
const blankSnapshot: PublicSnapshot = {
  status: 'empty',
  accounts: [],
  selectedAccountId: null,
  selectedNetworkId: 'ethereum',
  generation: 0,
  balance: { status: 'unknown' },
  capabilities: {
    watchOnly: true,
    receive: false,
    send: false,
    createWallet: false,
    importRecoveryPhrase: false,
    biometrics: false,
    walletConnect: false,
  },
};
type Route =
  | 'welcome'
  | 'native'
  | 'accounts'
  | 'design'
  | 'add'
  | 'home'
  | 'asset'
  | 'activity'
  | 'settings'
  | 'receive'
  | 'send'
  | 'review'
  | 'done'
  | 'transaction'
  | 'security'
  | 'backup'
  | 'connections'
  | 'about'
  | 'locked';
type Sheet = 'send' | 'receive' | 'filter' | 'accounts';
type AppProps = { availableWatchNetworks?: readonly WatchAccountNetwork[] };
function AppContent({ availableWatchNetworks }: AppProps) {
  const { t } = useNativeTranslation();
  const viewLock = useSyncExternalStore(publicViewLock.subscribe, publicViewLock.getSnapshot, publicViewLock.getSnapshot);
  const openingView = useRef(false);
  const [viewBusy, setViewBusy] = useState(false), [viewError, setViewError] = useState(false);
  const [watchAccounts] = useState(() => new WatchAccounts(publicAccountRecords));
  const [pairingInbox] = useState(() => new NativePairingInbox());
  const incomingPairing = useSyncExternalStore(pairingInbox.subscribe, pairingInbox.getSnapshot, pairingInbox.getSnapshot);
  const pairingHandled = useCallback((id: string, paired?: boolean) => pairingInbox.consume(id, paired), [pairingInbox]);
  const watchState = useSyncExternalStore(watchAccounts.subscribe, watchAccounts.getSnapshot, watchAccounts.getSnapshot);
  const [catalogue, setCatalogue] = useState<NativeWalletCatalogueSnapshot | null>(null);
  const [requestedHdId, setRequestedHdId] = useState<string | undefined>();
  const [initialSetup, setInitialSetup] = useState<'create' | 'import' | undefined>();
  const lastSelection = useRef<AccountSelection | null>(null);
  const [selectionError, setSelectionError] = useState('');
  const [requestedRoute, setRoute] = useState<Route>('welcome');
  const [preview, setPreview] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled()
      .then(setReducedMotion)
      .catch(() => undefined);
    const motion = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      setReducedMotion
    );
    return () => motion.remove();
  }, []);
  const [hiddenLive, setHiddenLive] = useState(false);
  const [hiddenPreview, setHiddenPreview] = useState(false);
  const hideBalances = preview ? hiddenPreview : hiddenLive;
  const setHideBalances = preview ? setHiddenPreview : setHiddenLive;
  const [selected, setSelected] = useState<Asset>(sampleAssets[0]!);
  const [sheet, setSheetState] = useState<Sheet | null>(null);
  const [displayedSheet, setDisplayedSheet] = useState<Sheet>('filter');
  const setSheet = useCallback((next: Sheet | null) => {
    if (next) setDisplayedSheet(next);
    setSheetState(next);
  }, []);
  const [filter, setFilter] = useState<NetworkId | 'all'>('all');
  const [snapshot, setSnapshot] = useState(blankSnapshot);
  useEffect(() => {
    // The locked surface admits a new gesture after its previous owner retires.
    // Existing captured gestures remain invalid because stop() advances the interval.
    if (viewLock.phase === 'locked') custodyIdle.allowNewInput();
    if (snapshot.status !== 'ready' || viewLock.phase === 'locked') watchIdle.allowNewInput();
  }, [snapshot.status, viewLock.phase]);
  const [watchAuthority, setWatchAuthority] = useState<WatchOnlyAuthority | null>(null);
  const [watchConnection, setWatchConnection] = useState<'opening' | 'ready' | 'unavailable'>('opening');
  const { pendingEventId, tapRevision } = useSyncExternalStore(nativeActivityNotifications.subscribe, nativeActivityNotifications.getSnapshot, nativeActivityNotifications.getSnapshot);
  const routedNotification = useRef<string | null>(null);
  const watchNotificationUnlock = useRef<{ eventId: string; tapRevision: number; accountId: string } | null>(null);
  const [notificationRouteWake, wakeNotificationRoute] = useState(0);
  const notificationNavigationBlocked = useRef<(() => boolean) | null>(null);
  const registerNotificationNavigationGuard = useCallback((isBlocked: () => boolean, subscribe: (listener: () => void) => () => void) => {
    // In-flight lookups read the controller directly. Release wakes a deferred tap.
    notificationNavigationBlocked.current = isBlocked;
    let blocked = isBlocked();
    const unsubscribe = subscribe(() => {
      const next = isBlocked();
      if (blocked && !next) wakeNotificationRoute(value => value + 1);
      blocked = next;
    });
    return () => {
      unsubscribe();
      if (notificationNavigationBlocked.current !== isBlocked) return;
      notificationNavigationBlocked.current = null;
      if (blocked) wakeNotificationRoute(value => value + 1);
    };
  }, []);
  const route: Route =
    !preview && viewLock.phase !== 'unlocked' ? 'locked' : !preview &&
    !['welcome', 'add', 'locked', 'design', 'native', 'accounts'].includes(requestedRoute) &&
    snapshot.status !== 'ready'
      ? snapshot.accounts.length
        ? 'locked'
        : 'welcome'
      : requestedRoute;
  const [loading, setLoading] = useState(true);
  const [startupError, setStartupError] = useState('');
  const [toast, setToast] = useState('');
  const [amount, setAmount] = useState('');
  const [recipient, setRecipient] = useState('');
  const [sendError, setSendError] = useState('');
  const [txIndex, setTxIndex] = useState(0);
  const [activityFilter, setActivityFilter] = useState('All activity');
  const authority = useRef<WatchOnlyAuthority | null>(null);
  const addingAccount = useRef(false);
  const removeListener = useRef<(() => void) | null>(null);
  const openingWatch = useRef<AbortController | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const navigationGeneration = useRef(0);
  const lifecycleGeneration = useRef(0);
  const watchResume = useRef<{ authority: WatchOnlyAuthority; selection: AccountSelection; navigation: number; resumeIdle: () => boolean } | null>(null);
  const [watchNotificationReturn, setWatchNotificationReturn] = useState<NotificationReturn | null>(null);
  const [notificationWake, wakeNotificationReturn] = useState(0);
  const [notificationReturn] = useState(() => new NotificationPermissionReturn(() => wakeNotificationReturn(value => value + 1)));
  const watchNotificationContext = useCallback(() => {
    try {
      const owner = authority.current, state = owner?.getSnapshot();
      if (!owner || state?.status !== 'ready' || publicViewLock.getSnapshot().phase !== 'unlocked') return null;
      return { owner, identity: `${state.selectedAccountId}:${state.selectedNetworkId}`, scopes: watchNotificationChoices(owner).map(choice => choice.scope) };
    } catch { return null; }
  }, []);
  const cancelNotificationReturn = useCallback(() => { notificationReturn.discard(); setWatchNotificationReturn(null); }, [notificationReturn]);
  const foreground = useRef(
    Platform.OS === 'web' || AppState.currentState === 'active'
  );
  const go = useCallback((next: Route, resumingPermission = false) => {
    if (!resumingPermission) cancelNotificationReturn();
    navigationGeneration.current++;
    if (next !== 'native') {
      setInitialSetup(undefined);
      const pending = pairingInbox.getSnapshot();
      if (pending) pairingInbox.consume(pending.id);
    }
    setRoute(next);
  }, [pairingInbox, cancelNotificationReturn]);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const navigation = navigationGeneration.current;
    const close = observePairingLinks(Linking, (value) => {
      const entry = pairingInbox.offer(value);
      if (!entry) return;
      // A link opens connection review without choosing or persisting an account.
      setRequestedHdId(undefined);
      setInitialSetup(undefined);
      authority.current?.lock();
      setPreview(false);
      setSheet(null);
      go('native');
    }, () => navigationGeneration.current === navigation);
    return () => {
      close();
      const pending = pairingInbox.getSnapshot();
      if (pending) pairingInbox.consume(pending.id);
    };
  }, [go, pairingInbox, setSheet]);
  const rememberSelection = useCallback((selection: AccountSelection | null) => {
    const matches = (other: AccountSelection | null) => selection === other || !!selection && !!other &&
      selection.kind === other.kind && selection.id === other.id &&
      (selection.kind !== 'watch' || other.kind !== 'watch' || selection.networkId === other.networkId);
    if (matches(lastSelection.current)) return;
    lastSelection.current = selection;
    void saveAccountSelection(selection).then(() => setSelectionError('')).catch(() => {
      if (matches(lastSelection.current)) lastSelection.current = null;
      setSelectionError(nativeI18n.t('mobile.shellViews.app.yourLastAccountChoiceCouldNotBeSaved'));
    });
  }, []);
  const openWallet = useCallback((id?: unknown) => {
    setInitialSetup(undefined);
    const selectedId = typeof id === 'string' ? id : requestedHdId ?? catalogue?.active.accountId;
    setRequestedHdId(selectedId);
    if (selectedId) rememberSelection(nativeAccountSelection(selectedId));
    authority.current?.lock(); setSheet(null); setPreview(false); go('native');
  }, [requestedHdId, catalogue, rememberSelection, go, setSheet]);
  const startWalletSetup = (kind: 'create' | 'import') => {
    setRequestedHdId(undefined); setInitialSetup(kind);
    authority.current?.lock(); setSheet(null); setPreview(false); go('native');
  };
  const openWatch = useCallback(async (selection: AccountSelection, resumingPermission = false, assertRequestCurrent?: () => void) => {
    const local = authority.current, navigation = navigationGeneration.current, lifecycle = lifecycleGeneration.current;
    const saved = watchAccounts.getSnapshot();
    if (openingView.current || !foreground.current || selection.kind !== 'watch' || saved.status !== 'ready' || saved.busy || !local?.getSnapshot().accounts.some((account) => account.id === selection.id) || JSON.stringify(local.getSnapshot().accounts) !== JSON.stringify(saved.accounts)) return;
    openingView.current = true; setViewBusy(true); setViewError(false);
    const check = () => {
      if (authority.current !== local || navigationGeneration.current !== navigation || lifecycleGeneration.current !== lifecycle ||
          (!foreground.current && !isNativeCredentialPromptActive())) throw Error('CANCELLED');
      assertRequestCurrent?.();
    };
    try {
      check();
      if (publicViewLock.getSnapshot().phase === 'locked') await publicViewLock.unlock(authorizePublicView, check);
      publicViewLock.assertUnlocked(); check();
      if (local.getSnapshot().status === 'locked') local.restoreSelection(selection.id, selection.networkId);
      local.unlock(); local.selectAccount(selection.id);
      rememberSelection({ kind: 'watch', id: selection.id, networkId: local.getSnapshot().selectedNetworkId }); setPreview(false); setSheet(null); go('home', resumingPermission);
      void local.refresh();
      return true;
    } catch { setViewError(true); }
    finally { openingView.current = false; setViewBusy(false); }
  }, [watchAccounts, rememberSelection, go, setSheet]);
  const openWatchNotification = useCallback((target: NonNullable<typeof watchNotificationUnlock.current>) => {
    let deferredForReview = false;
    const check = () => {
      const pending = nativeActivityNotifications.getSnapshot();
      if (pending.pendingEventId !== target.eventId || pending.tapRevision !== target.tapRevision) throw Error('CANCELLED');
      if (notificationNavigationBlocked.current?.()) {
        deferredForReview = true;
        throw Error('CANCELLED');
      }
    };
    return openWatch({ kind: 'watch', id: target.accountId }, false, check).then(opened => {
      if (opened && watchNotificationUnlock.current === target) watchNotificationUnlock.current = null;
      if (deferredForReview && routedNotification.current === `${target.eventId}:${target.tapRevision}`) {
        routedNotification.current = null;
        wakeNotificationRoute(value => value + 1);
      }
    });
  }, [openWatch]);
  const retirePendingNotificationTap = useCallback(() => {
    const { pendingEventId, tapRevision } = nativeActivityNotifications.getSnapshot();
    watchNotificationUnlock.current = null;
    if (pendingEventId && tapRevision !== undefined) nativeActivityNotifications.consumeTap(pendingEventId, tapRevision);
  }, []);
  const selectWatchAccount = (selection: AccountSelection) => {
    retirePendingNotificationTap();
    void openWatch(selection);
  };
  useEffect(() => {
    let current = true;
    void Promise.resolve().then(() => {
      if (!current || route !== 'home' || preview || !foreground.current || AppState.currentState !== 'active') return;
      const returned = notificationReturn.take(watchNotificationContext());
      if (returned) setWatchNotificationReturn(returned);
    });
    return () => { current = false; };
  }, [notificationWake, notificationReturn, route, preview, snapshot, watchNotificationContext]);
  useEffect(() => () => notificationReturn.discard(), [notificationReturn]);
  const unlockRequestedView = async () => {
    if (openingView.current || !foreground.current) return;
    const navigation = navigationGeneration.current, lifecycle = lifecycleGeneration.current;
    openingView.current = true; setViewBusy(true); setViewError(false);
    const check = () => {
      if (navigationGeneration.current !== navigation || lifecycleGeneration.current !== lifecycle ||
          (!foreground.current && !isNativeCredentialPromptActive())) throw Error('CANCELLED');
    };
    try {
      check();
      if (publicViewLock.getSnapshot().phase === 'locked') await publicViewLock.unlock(authorizePublicView, check);
      publicViewLock.assertUnlocked(); check();
    } catch { setViewError(true); }
    finally { openingView.current = false; setViewBusy(false); }
  };
  useEffect(() => {
    const eventId = pendingEventId;
    const tap = `${eventId}:${tapRevision}`;
    if (!eventId || tapRevision === undefined || Platform.OS === 'web' || !foreground.current || routedNotification.current === tap ||
        loading || addingAccount.current || notificationNavigationBlocked.current?.()) return;
    let current = true;
    const navigation = navigationGeneration.current, lifecycle = lifecycleGeneration.current;
    void nativeActivityNotifications.getPendingOwner().then(owner => {
      const pending = nativeActivityNotifications.getSnapshot();
      if (!current || !owner || !foreground.current || navigationGeneration.current !== navigation || lifecycleGeneration.current !== lifecycle ||
          pending.pendingEventId !== eventId || pending.tapRevision !== tapRevision || addingAccount.current || notificationNavigationBlocked.current?.()) return;
      if (owner.accountType === 'watch') {
        const saved = watchAccounts.getSnapshot(), local = authority.current?.getSnapshot();
        if (openingView.current || saved.status !== 'ready' || saved.busy || !local?.accounts.some(account => account.id === owner.accountId) ||
            JSON.stringify(local.accounts) !== JSON.stringify(saved.accounts)) return;
        routedNotification.current = tap;
        if (route !== 'home' || preview || local.status !== 'ready' || local.selectedAccountId !== owner.accountId) {
          const target = { eventId, tapRevision, accountId: owner.accountId };
          if (publicViewLock.getSnapshot().phase === 'locked') watchNotificationUnlock.current = target;
          void openWatchNotification(target);
        }
      } else {
        // Cold-start native membership is checked after unlock against its complete catalogue.
        try { nativeAccountSelection(owner.accountId); } catch { return; }
        routedNotification.current = tap;
        if (route !== 'native' || preview)
          openWallet(catalogue?.accounts.some(account => account.id === owner.accountId) ? owner.accountId : undefined);
      }
    }).catch(() => undefined);
    return () => { current = false; };
  }, [pendingEventId, tapRevision, notificationRouteWake, loading, viewBusy, watchState.status, watchState.busy, watchAuthority, route, preview, catalogue, openWallet, openWatchNotification, watchAccounts]);
  const announce = (message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 2800);
  };
  const connect = useCallback(async (accounts: readonly PublicAccount[]) => {
    openingWatch.current?.abort();
    const opening = new AbortController(); openingWatch.current = opening;
    const navigation = navigationGeneration.current, lifecycle = lifecycleGeneration.current;
    const privacy = publicViewLock.getSnapshot();
    removeListener.current?.();
    removeListener.current = null;
    const previous = authority.current;
    previous?.lock();
    if (previous) setSnapshot(previous.getSnapshot());
    authority.current = null; setWatchAuthority(null); setWatchConnection('opening');
    let next: WatchOnlyAuthority | undefined;
    const owner = {};
    try {
    next = await WatchOnlyAuthority.openRecords({ repository: publicAccountRecords, reader: balanceReader, historyReader: activityReader, evmActivityReaders, signal: opening.signal,
      idle: { begin: () => watchIdle.begin(owner, () => {
        try { void publicViewLock.lock().catch(() => undefined); } finally { next?.lock(); }
      }), check: () => watchIdle.check(owner), stop: () => watchIdle.stop(owner) },
    });
    if (opening.signal.aborted || openingWatch.current !== opening || navigationGeneration.current !== navigation || lifecycleGeneration.current !== lifecycle || publicViewLock.getSnapshot() !== privacy || JSON.stringify(next.getSnapshot().accounts) !== JSON.stringify(accounts)) throw new Error(nativeI18n.t('mobile.shellViews.app.savedWatchAccountsChangedReopenThem'));
    const remembered = lastSelection.current;
    if (remembered?.kind === 'watch') next.restoreSelection(remembered.id, remembered.networkId);
    authority.current = next; setWatchAuthority(next);
    setWatchConnection('ready');
    setSnapshot(next.getSnapshot());
    removeListener.current = next.subscribe(state => {
      setSnapshot(state);
      if (state.status === 'ready' && state.selectedAccountId && !openingView.current)
        rememberSelection({ kind: 'watch', id: state.selectedAccountId, networkId: state.selectedNetworkId });
    });
    return next;
    } catch (error) {
      next?.lock();
      if (openingWatch.current === opening && !opening.signal.aborted) setWatchConnection('unavailable');
      throw error;
    } finally {
      if (openingWatch.current === opening) openingWatch.current = null;
    }
  }, [rememberSelection]);
  const loadAccounts = async () => {
    await watchAccounts.load();
    return connect(watchAccounts.getSnapshot().accounts);
  };
  useEffect(() => {
    let active = true;
    const navigation = navigationGeneration.current;
    void (async () => {
      try {
        const next = await watchAccounts.load().then(() => watchAccounts.getSnapshot());
        if (!active) return;
        await connect(next.accounts);
        if (!active) return;
        try {
          const saved = await loadAccountSelection();
          if (!active || navigationGeneration.current !== navigation) return;
          lastSelection.current = saved;
          if (saved?.kind === 'watch' && next.accounts.some((entry) => entry.id === saved.id)) {
            // Restore only an advisory choice; the authority remains privacy-locked.
            authority.current?.restoreSelection(saved.id, saved.networkId);
            if (publicViewLock.getSnapshot().phase === 'unlocked') { await openWatch(saved); return; }
          }
          if (saved && saved.kind !== 'watch' && Platform.OS !== 'web') { setRequestedHdId(saved.id); setRoute('native'); }
          else if (next.accounts.length) setRoute('locked');
        } catch { if (active && navigationGeneration.current === navigation) { setSelectionError(nativeI18n.t('mobile.shellViews.app.yourLastAccountChoiceCouldNotBeRead')); if (next.accounts.length) setRoute('locked'); } }
      } catch (cause) { if (active) setStartupError(cause instanceof Error ? cause.message : nativeI18n.t('mobile.shellViews.app.yourSavedAccountsCouldNotBeReadNothing')); }
      finally { if (active) setLoading(false); }
    })();
    return () => {
      active = false; openingWatch.current?.abort(); removeListener.current?.(); authority.current?.lock();
      if (openingView.current) publicViewLock.cancelUnlock();
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, [watchAccounts, openWatch, connect]);
  useEffect(() => {
    const hide = () => {
      if (isNativeCredentialPromptActive()) return;
      notificationReturn.pause(watchNotificationContext()); setWatchNotificationReturn(null);
      const local = authority.current, state = local?.getSnapshot();
      if (!preview && requestedRoute === 'home' && state?.status === 'ready' && state.selectedAccountId &&
          publicViewLock.getSnapshot().phase === 'unlocked') {
        const resumeIdle = watchIdle.pause();
        watchResume.current = resumeIdle ? { authority: local!, selection: { kind: 'watch', id: state.selectedAccountId }, navigation: navigationGeneration.current, resumeIdle } : null;
        if (!resumeIdle) { notificationReturn.discard(); void publicViewLock.lock().catch(() => undefined); }
      } else if (watchResume.current?.navigation !== navigationGeneration.current) watchResume.current = null;
      if (openingView.current) publicViewLock.cancelUnlock();
      lifecycleGeneration.current++; authority.current?.lock(); setSheet(null); setAmount(''); setRecipient('');
    };
    const resume = () => {
      const pending = watchResume.current;
      watchResume.current = null;
      if (!pending || preview || !foreground.current || authority.current !== pending.authority ||
          navigationGeneration.current !== pending.navigation || publicViewLock.getSnapshot().phase !== 'unlocked') return;
      if (!pending.resumeIdle()) {
        notificationReturn.discard();
        if (publicViewLock.getSnapshot().phase === 'unlocked') void publicViewLock.lock().catch(() => undefined);
        return;
      }
      void openWatch(pending.selection, true).then(opened => {
        if (opened) notificationReturn.resume(watchNotificationContext()); else notificationReturn.discard();
      });
    };
    const activate = () => {
      if (!foreground.current) {
        foreground.current = true;
        // Native can deliver the tap before the app becomes active.
        const pending = nativeActivityNotifications.getSnapshot();
        if (pending.pendingEventId && routedNotification.current !== `${pending.pendingEventId}:${pending.tapRevision}`)
          wakeNotificationRoute(value => value + 1);
      }
      resume();
    };
    const blur = Platform.OS === 'android' ? AppState.addEventListener('blur', () => {
      if (isNotificationPermissionPromptActive() || isNativeCredentialPromptActive() || isCameraPermissionPromptActive()) return;
      foreground.current = false; hide();
    }) : null;
    const focus = Platform.OS === 'android' ? AppState.addEventListener('focus', () => {
      if (AppState.currentState !== 'active') return;
      activate();
    }) : null;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') { activate(); return; }
      foreground.current = false;
      if (state === 'inactive' && (isNotificationPermissionPromptActive() || isCameraPermissionPromptActive()) || isNativeCredentialPromptActive()) return;
      hide();
      if (requestedRoute !== 'native' && !preview && authority.current?.getSnapshot().accounts.length)
        go('locked', true);
      if (watchResume.current) watchResume.current.navigation = navigationGeneration.current;
    });
    return () => { sub.remove(); blur?.remove(); focus?.remove(); };
  }, [preview, requestedRoute, setSheet, go, openWatch, notificationReturn, watchNotificationContext]);
  useEffect(() => {
    if (route === 'design' || route === 'native' || route === 'accounts' || route === 'add' || Platform.OS === 'web') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (sheet) {
        setSheet(null);
        return true;
      }
      if (!['welcome', 'home', 'locked'].includes(route)) {
        go(route === 'review' ? 'send' : 'home');
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [route, sheet, setSheet, go]);
  const activeAccount = snapshot.accounts.find(
    (a) => a.id === snapshot.selectedAccountId
  );
  const liveNetwork = watchAuthority ? watchAuthority.getNetwork(snapshot.selectedNetworkId) : getNetwork(snapshot.selectedNetworkId);
  const liveAmount =
    snapshot.balance.status === 'available'
      ? formatBaseUnits(snapshot.balance.units, liveNetwork.decimals)
      : null;
  const liveAsset: Asset = {
    id: liveNetwork.id,
    name: liveNetwork.name,
    networkId: liveNetwork.id,
    network: liveNetwork.name,
    symbol: liveNetwork.symbol,
    amount: liveAmount ?? 'Unavailable',
    fiat: 'Price unavailable',
    change: '',
  };
  const assets = preview
    ? sampleAssets.filter((a) => filter === 'all' || a.networkId === filter)
    : [liveAsset];
  const current = preview ? selected : liveAsset;
  const networkChoices = preview ? sampleAssets : (watchAuthority ? watchAuthority.getAccountNetworks(activeAccount) : getWatchNetworks(activeAccount)).map((network) => ({
    ...liveAsset,
    id: network.id,
    name: network.name,
    networkId: network.id,
    network: network.name,
    symbol: network.symbol,
  }));
  const exit = () => {
    authority.current?.lock();
    setPreview(false);
    setSheet(null);
    setAmount('');
    setRecipient('');
    go(snapshot.accounts.length ? 'locked' : 'welcome');
  };
  const walletRemoved = () => {
    setRequestedHdId(undefined);
    if (lastSelection.current?.kind !== 'watch') {
      lastSelection.current = null;
      setSelectionError('');
    }
    setCatalogue(null);
    exit();
  };
  const openDesign = () => {
    authority.current?.lock();
    setPreview(true);
    go('design');
  };
  const startPreview = () => {
    authority.current?.lock();
    setHiddenPreview(false);
    setPreview(true);
    go('home');
    setFilter('all');
    setSelected(sampleAssets[0]!);
  };
  const changeWatch = async (change: Parameters<WatchAccounts['change']>[0]) => {
    const selectedId = authority.current?.getSnapshot().selectedAccountId;
    const selectedNetwork = authority.current?.getSnapshot().selectedNetworkId;
    const wasReady = authority.current?.getSnapshot().status === 'ready';
    const navigation = navigationGeneration.current;
    const lifecycle = lifecycleGeneration.current;
    const privacy = publicViewLock.getSnapshot();
    let accounts: readonly PublicAccount[];
    try { accounts = await watchAccounts.change(change); }
    catch (cause) {
      if (watchAccounts.getSnapshot().status === 'unavailable') setStartupError(nativeI18n.t('mobile.shellViews.app.theWatchAccountChangeCouldNotBeVerified'));
      throw cause;
    }
    const saved = watchAccounts.getSnapshot();
    if (saved.busy || JSON.stringify(saved.accounts) !== JSON.stringify(accounts)) return null;
    if (!foreground.current || navigation !== navigationGeneration.current || lifecycle !== lifecycleGeneration.current || publicViewLock.getSnapshot() !== privacy) {
      if (JSON.stringify(authority.current?.getSnapshot().accounts ?? []) !== JSON.stringify(accounts)) setWatchConnection('unavailable');
      return null;
    }
    let next: WatchOnlyAuthority;
    try { next = await connect(accounts); }
    catch {
      // The list write committed. Retry only its public connection, never Add.
      return null;
    }
    if (lastSelection.current?.kind === 'watch' && !accounts.some((entry) => entry.id === lastSelection.current?.id))
      rememberSelection(accounts[0] ? { kind: 'watch', id: accounts[0].id } : null);
    if (wasReady && publicViewLock.getSnapshot().phase === 'unlocked' && accounts.length && foreground.current && navigation === navigationGeneration.current && lifecycle === lifecycleGeneration.current) {
      if (selectedId && accounts.some((entry) => entry.id === selectedId)) next.restoreSelection(selectedId, selectedNetwork);
      next.unlock();
      void next.refresh();
    }
    return next;
  };
  const addAccount = async ({ name, address, network }: { name: string; address: string; network?: WatchAccountNetwork }) => {
    if (addingAccount.current) throw new Error(nativeI18n.t('mobile.shellViews.app.anotherAccountIsStillSavingPleaseWait'));
    addingAccount.current = true;
    retirePendingNotificationTap();
    const startNavigation = navigationGeneration.current;
    const startLifecycle = lifecycleGeneration.current;
    const startPrivacy = publicViewLock.getSnapshot();
    try {
      // IDs are local to the watch store. Authority routing always also checks kind.
      const id = `watch_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      const next = await changeWatch({ kind: 'add', id, name, address, ...(network ? { network } : {}) });
      if (!foreground.current || startNavigation !== navigationGeneration.current || startLifecycle !== lifecycleGeneration.current || publicViewLock.getSnapshot() !== startPrivacy) return;
      if (!next) { go('accounts'); return; }
      await openWatch({ kind: 'watch', id });
    } finally {
      addingAccount.current = false;
      if (nativeActivityNotifications.getSnapshot().pendingEventId) wakeNotificationRoute(value => value + 1);
    }
  };
  const renameWatch = async (id: string, name: string) => { await changeWatch({ kind: 'rename', id, name }); };
  const removeWatch = async (id: string) => { await nativeActivityNotifications.disableOwner('watch', id); await changeWatch({ kind: 'remove', id }); };
  const chooseAsset = (asset: Asset, action: 'send' | 'receive' | 'filter') => {
    setSheet(null);
    if (action === 'filter') {
      setFilter(asset.networkId);
      return;
    }
    setSelected(asset);
    setAmount('');
    setRecipient('');
    setSendError('');
    go(action);
  };
  const address = preview
    ? `PALI-PREVIEW:${current.networkId}:NOT-A-PAYMENT-ADDRESS`
    : activeAccount?.addresses[snapshot.selectedNetworkId] ?? '';
  const copyAddress = async () => {
    try {
      await Clipboard.setStringAsync(address);
      announce(preview ? 'Preview text copied' : 'Address copied');
    } catch {
      announce('Copy failed. Try again.');
    }
  };
  const review = () => {
    try {
      if (!preview) throw new Error('This account is watch-only.');
      if (recipient.trim().length < 3)
        throw new Error('Enter a sample recipient to continue.');
      const units = parseDecimalAmount(
        amount,
        current.id === 'usdc' ? 6 : getNetwork(current.networkId).decimals
      );
      const balance = parseDecimalAmount(
        current.amount.replaceAll(',', ''),
        current.id === 'usdc' ? 6 : getNetwork(current.networkId).decimals
      );
      const maxFee =
        current.id === 'usdc'
          ? 0n
          : parseDecimalAmount(
              '0.000042',
              getNetwork(current.networkId).decimals
            );
      if (units + maxFee > balance)
        throw new Error(
          'Amount plus the maximum fee exceeds the sample balance.'
        );
      setSendError('');
      go('review');
    } catch (e) {
      setSendError(e instanceof Error ? e.message : 'Check your amount.');
    }
  };
  const navigateInfo = (s: string) => go(s as Route);
  const back = () => go('home');
  if (Platform.OS === 'web' && route === 'design') {
    // Only web onboarding offers the sample catalogue. Let Metro omit it on devices.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { DesignStudio } = require('./src/design/Studio') as typeof import('./src/design/Studio');
    return <DesignStudio onExit={exit} />;
  }
  const watchNetworkActions = isNativePersistence ? {
    networkSettings: watchUtxoNetworkSettings,
    onNetworksChanged: async () => { await loadAccounts(); },
  } : {};
  const accountActions = { ...watchNetworkActions, watchGeneration: snapshot.generation,
    getWatchP2MRPaymentActive: async (network: NetworkId, address: string, signal: AbortSignal) =>
      !!watchAuthority && authority.current === watchAuthority && await readWatchP2MRPaymentActive(watchAuthority, network, address, signal, walletFetch)
        && authority.current === watchAuthority, watch: watchState, watchConnection: { status: watchConnection, accountIds: watchAuthority?.getSnapshot().accounts.map(account => account.id) ?? [] }, onAdd: addAccount, onRename: renameWatch, onRemove: removeWatch, onRetry: async () => { await loadAccounts(); setStartupError(''); }, availableWatchNetworks };
  const selectionNotice = selectionError ? <Notice title={nativeI18n.t('mobile.shellViews.app.accountChoiceNotSaved')} body={selectionError} tone="amber" /> : null;
  if (route === 'native') return <><NativeWalletScreen onExit={exit} incomingPairing={incomingPairing} onPairingHandled={pairingHandled}
    initialAccountId={requestedHdId} initialSetup={initialSetup} onWalletRemoved={walletRemoved}
    registerNotificationNavigationGuard={registerNotificationNavigationGuard} onExplicitNavigation={retirePendingNotificationTap}
    onSelectedNative={(id) => { setRequestedHdId(id); rememberSelection(nativeAccountSelection(id)); }}
    accounts={{ ...accountActions, onSelectWatch: selectWatchAccount, onNativeCatalogue: setCatalogue }} />{selectionNotice}</>;
  if (!preview && route === 'accounts') return <><WalletAccounts {...accountActions} catalogue={null}
    active={snapshot.selectedAccountId ? { kind: 'watch', id: snapshot.selectedAccountId } : null}
    onSelect={(selection) => {
      if (selection.kind === 'watch') return selectWatchAccount(selection);
      retirePendingNotificationTap();
      openWallet(selection.id);
    }}
    onBack={() => { retirePendingNotificationTap(); go(snapshot.status === 'ready' ? 'home' : snapshot.accounts.length ? 'locked' : 'welcome'); }}
    onOpenWallet={Platform.OS !== 'web' ? () => { retirePendingNotificationTap(); openWallet(); } : undefined} />{selectionNotice}</>;
  if (!preview && route === 'home' && watchAuthority && !startupError) return <><WatchSession key={snapshot.selectedAccountId} authority={watchAuthority}
    onAccounts={() => { retirePendingNotificationTap(); go('accounts'); }} onExit={() => { retirePendingNotificationTap(); exit(); }}
    registerNotificationNavigationGuard={registerNotificationNavigationGuard} onExplicitNavigation={retirePendingNotificationTap}
    notificationReturn={watchNotificationReturn} cancelNotificationReturn={cancelNotificationReturn} discardPendingNotificationReturn={notificationReturn.discard}
    onNotificationPermissionPresentation={(scope: NativeNotificationScope, result: Promise<NotificationPermissionResult>) => {
      if (AppState.currentState !== 'active' || preview) return;
      setWatchNotificationReturn(null); notificationReturn.capture(watchNotificationContext(), scope, result);
    }} />{selectionNotice}</>;
  let content: React.ReactNode;
  if (loading)
    content = (
      <View style={s.center}>
        <ActivityIndicator color={colors.blue} />
        <Text style={styles.muted}>{t('mobile.shellViews.app.openingPali')}</Text>
      </View>
    );
  else if (startupError)
    content = (
      <Screen
        footer={
          <Button
            title={nativeI18n.t('mobile.connections.tryAgain')}
            onPress={() => {
              setStartupError('');
              setLoading(true);
              loadAccounts()
                .then((next) => {
                  go(next.getSnapshot().accounts.length ? 'locked' : 'welcome');
                })
                .catch(() =>
                  setStartupError(
                    nativeI18n.t('mobile.shellViews.app.savedAccountsAreStillUnavailableNothingHasBeen')
                  )
                )
                .finally(() => setLoading(false));
            }}
          />
        }
      >
        <Header title={nativeI18n.t('mobile.shellViews.app.unableToOpenAccounts')} />
        <Notice
          title={nativeI18n.t('mobile.shellViews.app.yourSavedDataIsPreserved')}
          body={startupError}
          tone="amber"
        />
        {Platform.OS !== 'web' && <Button title={nativeI18n.t('mobile.shellViews.app.openWallet')} onPress={openWallet} />}
      </Screen>
    );
  else if (route === 'welcome')
    content = (
      <Welcome
        onPreview={startPreview}
        onWatch={() => go('add')}
        onDesign={openDesign}
        onCreateWallet={Platform.OS !== 'web' ? () => startWalletSetup('create') : undefined}
        onImportWallet={Platform.OS !== 'web' ? () => startWalletSetup('import') : undefined}
      />
    );
  else if (route === 'add')
    content = (
      <AddWatchAccount
        {...watchNetworkActions}
        utxoNetworks={watchState.utxoNetworks}
        availableNetworks={availableWatchNetworks}
        onCancel={() =>
          go(
            snapshot.status === 'ready'
              ? 'home'
              : snapshot.accounts.length
              ? 'locked'
              : 'welcome'
          )
        }
        onAdd={addAccount}
      />
    );
  else if (route === 'locked')
    content = (
      <Screen
        footer={
          <>
            <Button
              title={viewLock.phase === 'locked' ? t(viewBusy ? 'mobile.viewLock.unlocking' : 'mobile.viewLock.unlock') : viewBusy ? nativeI18n.t('mobile.shellViews.app.openingAccounts') : nativeI18n.t('mobile.shellViews.app.viewMyAccounts')}
              icon="eye"
              disabled={viewBusy || viewLock.phase === 'opening' || viewLock.phase === 'unavailable'}
              onPress={() => {
                const target = watchNotificationUnlock.current;
                const pending = nativeActivityNotifications.getSnapshot(), saved = watchAccounts.getSnapshot();
                if (requestedRoute !== 'native' && target && pending.pendingEventId === target.eventId && pending.tapRevision === target.tapRevision &&
                    saved.status === 'ready' && saved.accounts.some(account => account.id === target.accountId)) {
                  void openWatchNotification(target); return;
                }
                const id = snapshot.selectedAccountId ?? snapshot.accounts[0]?.id;
                if (requestedRoute !== 'native' && id) void openWatch({ kind: 'watch', id });
                else void unlockRequestedView();
              }}
            />
            {viewLock.phase === 'unlocked' && <>
              <Button title={nativeI18n.t('mobile.accounts.title')} variant="secondary" onPress={() => go('accounts')} />
              {Platform.OS !== 'web' && <Button title={nativeI18n.t('mobile.shellViews.app.openWallet')} variant="secondary" onPress={openWallet} />}
            </>}
          </>
        }
      >
        <View style={[s.center, { flex: 1 }]}>
          {viewLock.phase === 'locked' ? <Icon name="lock" size={64} color={colors.blue} /> : <PaliMark size={64} />}
          <Text accessibilityRole="header" style={[styles.h1, { textAlign: 'center' }]}>
            {viewLock.phase === 'locked' ? t('mobile.viewLock.title') : nativeI18n.t('mobile.shellViews.app.welcomeBack')}
          </Text>
          <Text style={[styles.muted, { textAlign: 'center', maxWidth: 280 }]}>
            {viewLock.phase === 'locked' ? t('mobile.viewLock.hint') : nativeI18n.t('mobile.shellViews.app.yourWatchOnlyAccountsAreHiddenWhilePali')}
          </Text>
          <Notice
            title={nativeI18n.t('mobile.shellViews.app.privacyScreen')}
            body={viewLock.phase === 'locked' ? t('mobile.viewLock.publicOnly') : nativeI18n.t('mobile.shellViews.app.watchOnlyAccountsDoNotStoreSigningKeys')}
          />
          {viewError && <Notice title={t('mobile.viewLock.title')} body={t('mobile.viewLock.openFailed')} tone="amber" />}
        </View>
      </Screen>
    );
  else if (route === 'home')
    content = (
      <Screen>
        <View style={s.topline}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
            <PaliMark />
            <Text
              style={{ fontSize: 22, fontWeight: '600', letterSpacing: -0.7 }}
            >
              pali
            </Text>
          </View>
          <IdlePressable
            accessibilityRole="button"
            accessibilityLabel="Switch account"
            onPress={() => setSheet('accounts')}
            style={s.account}
          >
            <View style={s.avatar}>
              <Text
                style={{ fontSize: 12, fontWeight: '600', color: colors.blue }}
              >
                P
              </Text>
            </View>
            <Text style={{ fontSize: 13, maxWidth: 150 }} numberOfLines={1}>
              {preview ? 'Personal wallet' : activeAccount?.name}
            </Text>
            <Icon name="chevron-down" size={15} color={colors.muted} />
          </IdlePressable>
        </View>
        <View style={s.balanceBlock}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 7,
            }}
          >
            <Text style={styles.muted}>
              {preview ? 'Total balance' : 'Observed balance'}
            </Text>
            <IdlePressable
              accessibilityRole="button"
              accessibilityLabel={
                hideBalances ? 'Show balances' : 'Hide balances'
              }
              style={s.eye}
              onPress={() => setHideBalances(!hideBalances)}
            >
              <Icon name="eye" size={18} color={colors.muted} />
            </IdlePressable>
          </View>
          <Text
            adjustsFontSizeToFit
            minimumFontScale={0.6}
            numberOfLines={1}
            style={s.total}
          >
            {hideBalances
              ? '••••••'
              : preview
              ? '$12,993.56'
              : liveAmount ?? '—'}
          </Text>
          <Text
            style={{
              color: preview ? colors.green : colors.muted,
              fontSize: 13,
            }}
          >
            {hideBalances
              ? 'Balances hidden'
              : preview
              ? '+$246.80  (1.94%)  today'
              : `${liveNetwork.symbol} · ${
                  snapshot.balance.status === 'loading'
                    ? 'Updating…'
                    : snapshot.balance.status === 'available'
                    ? 'On-chain balance'
                    : 'Balance unavailable'
                }`}
          </Text>
        </View>
        <View style={styles.split}>
          <Button
            style={{ flex: 1 }}
            title={preview ? 'Preview send' : 'Send unavailable'}
            disabled={!preview}
            icon="arrow-up-right"
            onPress={() => setSheet('send')}
          />
          <Button
            style={{ flex: 1 }}
            title={preview ? 'Receive' : 'View address'}
            variant="secondary"
            icon="arrow-down-left"
            onPress={() => (preview ? setSheet('receive') : go('receive'))}
          />
        </View>
        {!preview && (
          <View style={{ marginTop: 18 }}>
            <Notice
              title="You’re watching this account"
              body="Pali can show its public balance. Spending requires the wallet that holds its keys."
            />
          </View>
        )}
        <View style={[s.sectionLine, { marginTop: 32 }]}>
          <Text style={styles.sectionHeading}>Assets</Text>
          <IdlePressable
            accessibilityRole="button"
            onPress={() => setSheet('filter')}
            style={s.smallButton}
          >
            <Text style={{ fontSize: 12, color: colors.muted }}>
              {filter === 'all' && preview
                ? 'All networks'
                : preview
                ? getNetwork(filter as NetworkId).name
                : liveNetwork.name}
            </Text>
            <Icon name="chevron-down" size={14} color={colors.muted} />
          </IdlePressable>
        </View>
        <Card>
          {assets.map((a, index) => (
            <IdlePressable
              key={a.id}
              accessibilityRole="button"
              accessibilityLabel={`${a.name}, ${a.network}, ${
                hideBalances ? 'balance hidden' : a.amount + ' ' + a.symbol
              }`}
              onPress={() => {
                setSelected(a);
                go('asset');
              }}
              style={({ pressed }) => [
                s.assetRow,
                index !== assets.length - 1 && s.line,
                pressed && { backgroundColor: colors.raised },
              ]}
            >
              <Coin id={a.id} />
              <View style={{ flex: 1 }}>
                <Text style={{ fontWeight: '500' }}>{a.name}</Text>
                <Text style={s.subtext}>{a.network}</Text>
              </View>
              <View style={{ alignItems: 'flex-end', maxWidth: '48%' }}>
                <Text numberOfLines={1} style={{ fontWeight: '500' }}>
                  {hideBalances ? '••••' : preview ? a.fiat : a.amount}
                </Text>
                <Text style={s.subtext}>
                  {hideBalances
                    ? '••••'
                    : preview
                    ? `${a.amount} ${a.symbol}`
                    : a.symbol}
                </Text>
              </View>
            </IdlePressable>
          ))}
        </Card>
        {!preview && (
          <Button
            title={
              snapshot.balance.status === 'loading'
                ? 'Updating balance…'
                : 'Refresh balance'
            }
            variant="quiet"
            icon="refresh"
            disabled={snapshot.balance.status === 'loading'}
            onPress={() => void authority.current?.refresh()}
          />
        )}
        <View style={[s.sectionLine, { marginTop: 28 }]}>
          <Text style={styles.sectionHeading}>Recent activity</Text>
          <IdlePressable
            accessibilityRole="button"
            onPress={() => go('activity')}
            style={s.smallButton}
          >
            <Text style={{ color: colors.blue, fontSize: 13 }}>View all</Text>
            <Icon name="arrow-right" size={15} color={colors.blue} />
          </IdlePressable>
        </View>
        {preview ? (
          <Card>
            {sampleActivity.slice(0, 2).map((tx, index) => (
              <TransactionRow
                key={tx.id}
                tx={tx}
                last={index === 1}
                onPress={() => {
                  setTxIndex(sampleActivity.findIndex((t) => t.id === tx.id));
                  go('transaction');
                }}
              />
            ))}
          </Card>
        ) : (
          <Card style={{ padding: 20 }}>
            <Text style={styles.muted}>
              Transaction history is not available in this build.
            </Text>
          </Card>
        )}
      </Screen>
    );
  else if (route === 'activity')
    content = (
      <Screen>
        <Header title="Activity" subtitle="Your transactions, at a glance" />
        {preview ? (
          <>
            <View style={s.chips}>
              {['All activity', 'Received', 'Sent'].map((f) => (
                <IdlePressable
                  key={f}
                  accessibilityRole="button"
                  style={[
                    s.chip,
                    f === activityFilter && { backgroundColor: '#203c52' },
                  ]}
                  onPress={() => setActivityFilter(f)}
                >
                  <Text
                    style={{
                      fontSize: 13,
                      color: f === activityFilter ? colors.blue : colors.muted,
                    }}
                  >
                    {f}
                  </Text>
                </IdlePressable>
              ))}
            </View>
            <Label>Recent transactions</Label>
            <Card>
              {sampleActivity
                .filter(
                  (tx) =>
                    activityFilter === 'All activity' ||
                    tx.type === activityFilter
                )
                .map((tx, index) => (
                  <TransactionRow
                    key={tx.id}
                    tx={tx}
                    last={index === 2}
                    onPress={() => {
                      setTxIndex(
                        sampleActivity.findIndex((t) => t.id === tx.id)
                      );
                      go('transaction');
                    }}
                  />
                ))}
            </Card>
            <Text style={[s.subtext, { textAlign: 'center', marginTop: 24 }]}>
              All activity shown here is sample data.
            </Text>
          </>
        ) : (
          <Notice
            title="Activity isn’t connected yet"
            body="You can view this account’s balance and address in Wallet. Transaction history is not available yet."
          />
        )}
      </Screen>
    );
  else if (route === 'settings')
    content = (
      <SettingsScreen
        preview={preview}
        hideBalances={hideBalances}
        onHideBalances={setHideBalances}
        onNavigate={navigateInfo}
        onExit={exit}
        onWallet={Platform.OS !== 'web' && !preview ? openWallet : undefined}
      />
    );
  else if (['security', 'backup', 'connections', 'about'].includes(route))
    content = (
      <InformationScreen
        screen={route}
        preview={preview}
        onBack={() => go('settings')}
      />
    );
  else if (route === 'asset')
    content = (
      <Screen
        footer={
          <View style={styles.split}>
            <Button
              title={preview ? 'Preview send' : 'Send unavailable'}
              disabled={!preview}
              icon="arrow-up-right"
              style={{ flex: 1 }}
              onPress={() => {
                setAmount('');
                setRecipient('');
                go('send');
              }}
            />
            <Button
              title={preview ? 'Receive' : 'View address'}
              variant="secondary"
              icon="arrow-down-left"
              style={{ flex: 1 }}
              onPress={() => go('receive')}
            />
          </View>
        }
      >
        <Header title={current.name} onBack={back} />
        <View style={[s.center, { paddingVertical: 25 }]}>
          <Coin id={current.id} size={64} />
          <Text
            style={{
              fontSize: 34,
              lineHeight: 44,
              fontWeight: '500',
              letterSpacing: -1,
            }}
          >
            {hideBalances ? '••••' : `${current.amount} ${current.symbol}`}
          </Text>
          <Text style={{ color: colors.muted, fontSize: 18 }}>
            {hideBalances ? '••••' : current.fiat}
          </Text>
        </View>
        <Label>Asset details</Label>
        <Card>
          <Row
            title="Network"
            right={<Text style={{ fontSize: 14 }}>{current.network}</Text>}
          />
          <Row
            title="Asset type"
            right={
              <Text style={{ fontSize: 14 }}>
                {current.id === 'usdc' ? 'ERC-20 token' : 'Native asset'}
              </Text>
            }
            last
          />
        </Card>
        <View style={{ marginTop: 24 }}>
          <Notice
            title={preview ? 'Sample portfolio' : 'Public account'}
            body={
              preview
                ? 'These illustrative balances do not represent assets held by this app.'
                : 'This app observes the public address. It cannot sign or send transactions.'
            }
          />
        </View>
      </Screen>
    );
  else if (route === 'receive')
    content = (
      <Screen
        footer={
          <View style={styles.split}>
            <Button
              title="Copy"
              icon="copy"
              style={{ flex: 1 }}
              onPress={() => void copyAddress()}
            />
            <Button
              title="Share"
              icon="share"
              variant="secondary"
              style={{ flex: 1 }}
              onPress={() =>
                void Share.share({
                  message: `${
                    preview
                      ? 'Pali design preview'
                      : 'Public address on ' + current.network
                  }\n${address}`,
                }).catch(() => announce('Sharing was cancelled.'))
              }
            />
          </View>
        }
      >
        <Header title={preview ? 'Receive' : 'Public address'} onBack={back} />
        <View style={[s.center, { gap: 9, marginTop: 5 }]}>
          <Coin id={current.id} size={46} />
          <Text style={{ fontWeight: '500', fontSize: 19 }}>
            {current.network}
          </Text>
          <Text style={styles.muted}>
            {preview ? 'Sample address screen' : 'Watch-only account'}
          </Text>
        </View>
        <View style={s.qrCard}>
          <QRCode
            value={address || 'PALI:ADDRESS-UNAVAILABLE'}
            size={208}
            backgroundColor="#ffffff"
            color="#071325"
            ecl="M"
          />
        </View>
        <Text
          selectable
          style={{
            fontSize: 13,
            lineHeight: 21,
            textAlign: 'center',
            color: colors.text,
            marginHorizontal: 8,
            marginBottom: 24,
          }}
        >
          {address}
        </Text>
        <Notice
          title={
            preview ? 'Preview QR · not a payment address' : 'Check the network'
          }
          body={
            preview
              ? 'This code contains sample text. It cannot receive funds.'
              : `Only use this address on ${current.network}. This app does not hold its keys; verify you control it in your signing wallet.`
          }
          tone={preview ? 'amber' : 'blue'}
        />
      </Screen>
    );
  else if (route === 'send')
    content = (
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Screen
          footer={
            <Button
              title="Preview review"
              onPress={review}
              disabled={!amount || !recipient}
            />
          }
        >
          <Header title={`Send ${current.symbol}`} onBack={back} />
          <IdlePressable
            accessibilityRole="button"
            onPress={() => setSheet('send')}
            style={[s.assetRow, styles.card, { marginBottom: 24 }]}
          >
            <Coin id={current.id} />
            <View style={{ flex: 1 }}>
              <Text style={{ fontWeight: '500' }}>{current.name}</Text>
              <Text style={s.subtext}>{current.network}</Text>
            </View>
            <Icon name="chevron-down" color={colors.muted} />
          </IdlePressable>
          <Text style={{ fontWeight: '500', marginBottom: 10 }}>To</Text>
          <IdleTextInput
            accessibilityLabel="Sample recipient"
            value={recipient}
            onChangeText={setRecipient}
            placeholder="Enter a sample recipient"
            placeholderTextColor={colors.muted}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={120}
            style={styles.input}
          />
          <Label>Amount</Label>
          <View style={s.amountInput}>
            <IdleTextInput
              accessibilityLabel={`Amount in ${current.symbol}`}
              value={amount}
              onChangeText={setAmount}
              placeholder="0.00"
              placeholderTextColor="#5e728b"
              keyboardType="decimal-pad"
              maxLength={40}
              style={{
                color: colors.text,
                fontSize: 40,
                fontWeight: '500',
                flex: 1,
                paddingVertical: 12,
              }}
            />
            <Text style={{ fontWeight: '500', fontSize: 18 }}>
              {current.symbol}
            </Text>
          </View>
          <Text style={[s.subtext, { marginTop: 10 }]}>
            Sample balance: {current.amount} {current.symbol}
          </Text>
          <View style={{ marginTop: 28 }}>
            <Notice
              title="Try the review flow"
              body="Use sample details only. No transaction is prepared, signed, or sent."
            />
          </View>
          {!!sendError && (
            <Text
              accessibilityRole="alert"
              style={{ color: colors.red, marginTop: 16 }}
            >
              {sendError}
            </Text>
          )}
        </Screen>
      </KeyboardAvoidingView>
    );
  else if (route === 'review')
    content = (
      <Screen
        gap={8}
        footer={
          <>
            <Button title="Finish preview" onPress={() => go('done')} />
            <Text
              style={{ fontSize: 12, color: colors.muted, textAlign: 'center' }}
            >
              No transaction will be sent.
            </Text>
          </>
        }
      >
        <Header title="Review send" onBack={() => go('send')} />
        <View style={[s.center, { paddingVertical: 6, gap: 8 }]}>
          <View
            style={[s.reviewIcon, { width: 44, height: 44, borderRadius: 16 }]}
          >
            <Icon name="arrow-up-right" size={23} color={colors.pink} />
          </View>
          <Text
            style={{
              fontSize: 36,
              lineHeight: 44,
              fontWeight: '500',
              letterSpacing: -1,
            }}
          >
            {amount} {current.symbol}
          </Text>
          <Text style={styles.muted}>{current.network}</Text>
        </View>
        <Label>Transaction details</Label>
        <Card>
          <Row dense title="From" subtitle="Personal wallet · sample account" />
          <Row dense title="To" subtitle={recipient} />
          <Row
            dense
            title="Network"
            right={<Text style={{ fontSize: 14 }}>{current.network}</Text>}
          />
          <Row
            dense
            title="Amount"
            right={
              <Text style={{ fontSize: 14 }}>
                {amount} {current.symbol}
              </Text>
            }
          />
          <Row
            dense
            title="Maximum network fee"
            subtitle="Illustrative estimate"
            right={
              <Text style={{ fontSize: 14 }}>
                0.000042 {getNetwork(current.networkId).symbol}
              </Text>
            }
            last
          />
        </Card>
        <View style={{ marginTop: 22 }}>
          <Notice
            title="Review every detail"
            body="Check the recipient, network, amount and fee before you approve a transfer."
            tone="amber"
          />
        </View>
      </Screen>
    );
  else if (route === 'done')
    content = (
      <Screen footer={<Button title="Back to wallet" onPress={back} />}>
        <View style={[s.center, { flex: 1, paddingVertical: 50 }]}>
          <View style={s.doneIcon}>
            <Icon name="check" color={colors.blue} size={44} />
          </View>
          <Text style={[styles.h1, { textAlign: 'center' }]}>
            Review complete.
          </Text>
          <Text
            style={{ color: colors.muted, textAlign: 'center', maxWidth: 280 }}
          >
            You’ve reached the end of the sample send flow. No assets have
            moved.
          </Text>
        </View>
      </Screen>
    );
  else if (route === 'transaction') {
    const tx = sampleActivity[txIndex]!;
    content = (
      <Screen
        footer={
          <Button
            title="Back to activity"
            variant="secondary"
            onPress={() => go('activity')}
          />
        }
      >
        <Header title="Transaction" onBack={() => go('activity')} />
        <View style={[s.center, { paddingVertical: 25 }]}>
          <View style={s.doneIcon}>
            <Icon
              name={tx.incoming ? 'arrow-down-left' : 'arrow-up-right'}
              size={34}
              color={tx.incoming ? colors.green : colors.pink}
            />
          </View>
          <Text style={{ fontSize: 32, lineHeight: 42, fontWeight: '500' }}>
            {tx.amount} {tx.symbol}
          </Text>
          <Text style={styles.muted}>{tx.type} · sample activity</Text>
        </View>
        <Card>
          <Row title="Network" right={<Text>{tx.network}</Text>} />
          <Row title="Date" right={<Text>{tx.when}</Text>} />
          <Row
            title="Status"
            right={<Text style={{ color: colors.blue }}>Example only</Text>}
            last
          />
        </Card>
        <View style={{ marginTop: 22 }}>
          <Notice
            title="Sample transaction"
            body="This activity has no blockchain transaction ID and cannot be opened in an explorer."
          />
        </View>
      </Screen>
    );
  } else content = null;
  return (
    <View style={s.appOuter}>
      <SafeAreaView style={s.app} edges={['top', 'bottom']}>
        <StatusBar style="light" />
        <View
          style={{ flex: 1 }}
          pointerEvents={sheet ? 'none' : 'auto'}
          accessibilityElementsHidden={!!sheet}
          importantForAccessibility={sheet ? 'no-hide-descendants' : 'auto'}
        >
          {preview && (
            <View style={s.previewBar}>
              <View style={s.previewDot} />
              <Text
                style={{
                  fontSize: 11,
                  color: colors.blue,
                  fontWeight: '500',
                  flex: 1,
                }}
              >
                DESIGN PREVIEW · SAMPLE DATA
              </Text>
              <IdlePressable
                accessibilityRole="button"
                onPress={exit}
                style={{ padding: 8, minHeight: 44, justifyContent: 'center' }}
              >
                <Text style={{ fontSize: 12, color: colors.muted }}>Exit</Text>
              </IdlePressable>
            </View>
          )}
          {!preview &&
            !['welcome', 'add', 'locked', 'design'].includes(route) && (
              <View style={s.watchBar}>
                <Icon name="eye" size={14} color={colors.blue} />
                <Text style={{ fontSize: 11, color: colors.blue }}>
                  WATCH-ONLY {isNativePersistence ? '' : '· WEB SESSION ONLY'}
                </Text>
              </View>
            )}
          <View style={{ flex: 1 }}>{content}</View>
          {['home', 'activity', 'settings'].includes(route) && (
            <View style={s.tabs}>
              {(
                [
                  { id: 'home', label: 'Wallet', icon: 'wallet' },
                  { id: 'activity', label: 'Activity', icon: 'activity' },
                  { id: 'settings', label: 'Settings', icon: 'settings' },
                ] as const
              ).map((tab) => (
                <IdlePressable
                  key={tab.id}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: route === tab.id }}
                  onPress={() => go(tab.id)}
                  style={s.tab}
                >
                  <View
                    style={[
                      s.tabIcon,
                      route === tab.id && { backgroundColor: '#173249' },
                    ]}
                  >
                    <Icon
                      name={tab.icon}
                      color={route === tab.id ? colors.blue : colors.muted}
                    />
                  </View>
                  <Text
                    style={{
                      fontSize: 11,
                      color: route === tab.id ? colors.blue : colors.muted,
                      fontWeight: route === tab.id ? '600' : '400',
                    }}
                  >
                    {tab.label}
                  </Text>
                </IdlePressable>
              ))}
            </View>
          )}
          {!!toast && (
            <View accessibilityLiveRegion="polite" style={s.toast}>
              <Icon name="check" size={18} color={colors.blue} />
              <Text style={{ fontSize: 13 }}>{toast}</Text>
            </View>
          )}
        </View>
        <Modal
          visible={sheet !== null}
          transparent
          animationType={reducedMotion ? 'none' : 'slide'}
          onRequestClose={() => setSheet(null)}
        >
          {displayedSheet === 'send' || displayedSheet === 'receive' ? <NetworkSourceSheet
            purpose={displayedSheet} selectedId={current.id} overContent
            options={networkChoices.map(asset => ({ id: asset.id, name: asset.network, symbol: asset.symbol, iconId: asset.id,
              available: preview ? asset.amount : asset.networkId === liveNetwork.id && liveAmount !== null ? liveAmount : undefined }))}
            onSelect={id => { const asset = networkChoices.find(choice => choice.id === id); if (asset) chooseAsset(asset, displayedSheet); }}
            onClose={() => setSheet(null)} /> : <View style={s.modal}>
            <IdlePressable
              accessibilityLabel="Close sheet"
              accessibilityRole="button"
              style={StyleSheet.absoluteFill}
              onPress={() => setSheet(null)}
            />
            <View style={s.sheet} accessibilityViewIsModal>
              <View style={s.handle} />
              <ScrollView
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
              >
                <View style={s.sectionLine}>
                  <View>
                    <Text
                      style={{
                        fontSize: 23,
                        fontWeight: '600',
                        lineHeight: 30,
                      }}
                    >
                      {displayedSheet === 'accounts'
                        ? 'Your accounts'
                        : 'Networks'}
                    </Text>
                    <Text style={s.subtext}>
                      {displayedSheet === 'accounts'
                        ? 'Keep every wallet in view'
                        : displayedSheet === 'filter'
                        ? 'Choose what you see'
                        : 'Choose an asset and network'}
                    </Text>
                  </View>
                  <IdlePressable
                    accessibilityRole="button"
                    accessibilityLabel="Close"
                    onPress={() => setSheet(null)}
                    style={styles.iconButton}
                  >
                    <Icon name="close" />
                  </IdlePressable>
                </View>
                {displayedSheet === 'accounts' ? (
                  <>
                    <Card>
                      {preview ? (
                        <Row
                          title="Personal wallet"
                          subtitle="Sample account"
                          icon="wallet"
                          right={<Icon name="check" color={colors.blue} />}
                          last
                        />
                      ) : (
                        snapshot.accounts.map((account, index) => (
                          <Row
                            key={account.id}
                            title={account.name}
                            subtitle="Watch-only · public address"
                            icon="wallet"
                            right={
                              account.id === snapshot.selectedAccountId ? (
                                <Icon name="check" color={colors.blue} />
                              ) : undefined
                            }
                            last={index === snapshot.accounts.length - 1}
                            onPress={() => {
                              authority.current?.selectAccount(account.id);
                              setSheet(null);
                              go('home');
                              void authority.current
                                ?.refresh()
                                .catch(() => undefined);
                            }}
                          />
                        ))
                      )}
                    </Card>
                    <View style={{ marginTop: 16 }}>
                      <Button
                        title="Watch another address"
                        icon="plus"
                        variant="secondary"
                        onPress={() => {
                          setPreview(false);
                          setSheet(null);
                          go('add');
                        }}
                      />
                    </View>
                  </>
                ) : (
                  <Card>
                    {displayedSheet === 'filter' && preview && (
                      <Row
                        title="All networks"
                        icon="globe"
                        onPress={() => {
                          setFilter('all');
                          setSheet(null);
                        }}
                      />
                    )}
                    {networkChoices.map((a, index) => (
                      <IdlePressable
                        key={a.id}
                        accessibilityRole="button"
                        accessibilityLabel={`Choose ${a.name} on ${a.network}`}
                        onPress={() => {
                          if (!preview && displayedSheet === 'filter') {
                            try {
                              authority.current?.selectNetwork(a.networkId);
                              void authority.current?.refresh().catch(() => undefined);
                              setSheet(null);
                            } catch {
                              announce('Could not switch networks. Select your account and try again.');
                            }
                          } else
                            chooseAsset(a, 'filter');
                        }}
                        style={[
                          s.assetRow,
                          index !== networkChoices.length - 1 &&
                            s.line,
                        ]}
                      >
                        <Coin id={a.id} />
                        <View style={{ flex: 1 }}>
                          <Text style={{ fontWeight: '500' }}>{a.name}</Text>
                          <Text style={s.subtext}>{a.network}</Text>
                        </View>
                        <Icon
                          name="chevron-right"
                          size={18}
                          color={colors.muted}
                        />
                      </IdlePressable>
                    ))}
                  </Card>
                )}
              </ScrollView>
            </View>
          </View>}
        </Modal>
      </SafeAreaView>
    </View>
  );
}
function TransactionRow({
  tx,
  last,
  onPress,
}: {
  tx: (typeof sampleActivity)[number];
  last: boolean;
  onPress: () => void;
}) {
  return (
    <IdlePressable
      accessibilityRole="button"
      onPress={onPress}
      style={[s.assetRow, !last && s.line]}
    >
      <View
        style={[
          s.txIcon,
          { backgroundColor: tx.incoming ? '#123435' : '#382037' },
        ]}
      >
        <Icon
          name={tx.incoming ? 'arrow-down-left' : 'arrow-up-right'}
          size={20}
          color={tx.incoming ? colors.green : colors.pink}
        />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ fontWeight: '500' }}>{tx.type}</Text>
        <Text style={s.subtext}>{tx.network}</Text>
      </View>
      <View style={{ alignItems: 'flex-end' }}>
        <Text
          style={{
            color: tx.incoming ? colors.green : colors.text,
            fontSize: 14,
            fontWeight: '500',
          }}
        >
          {tx.amount} {tx.symbol}
        </Text>
        <Text style={s.subtext}>{tx.when.split(' · ')[0]}</Text>
      </View>
    </IdlePressable>
  );
}
function SecurityGate(props: AppProps) {
  useNativeTranslation();
  const state = useSyncExternalStore(securityPreferences.subscribe, securityPreferences.getSnapshot, securityPreferences.getSnapshot);
  const viewLock = useSyncExternalStore(publicViewLock.subscribe, publicViewLock.getSnapshot, publicViewLock.getSnapshot);
  const [checking, setChecking] = useState(false);
  const pending = useRef<Promise<unknown> | null>(null);
  const ready = state.status === 'ready' && (viewLock.phase === 'unlocked' || viewLock.phase === 'locked');
  const unavailable = !checking && (state.status === 'unavailable' || viewLock.phase === 'unavailable');
  const loadSettings = useCallback(() => {
    if (pending.current) return;
    setChecking(true);
    const attempt = Promise.allSettled([securityPreferences.load(), publicViewLock.load()]);
    pending.current = attempt;
    void attempt.then(() => {
      if (pending.current !== attempt) return;
      pending.current = null;
      setChecking(false);
    });
  }, []);
  useEffect(() => {
    if (ready) return;
    custodyIdle.allowNewInput();
    watchIdle.allowNewInput();
  }, [ready, state.status]);
  useEffect(() => {
    loadSettings();
    return () => {
      pending.current = null;
      custodyIdle.invalidate();
      watchIdle.invalidate();
    };
  }, [loadSettings]);
  if (ready && !checking) {
    return <IdleActivityBoundary><WalletModalHost><AppContent {...props} /></WalletModalHost></IdleActivityBoundary>;
  }
  return (
    <SafeAreaView style={s.securityGate} edges={['top', 'bottom']}>
      <Screen>
        <Header title={nativeI18n.t('mobile.shellViews.app.securitySettings')} />
        <Notice
          title={nativeI18n.t(unavailable ? 'mobile.shellViews.app.securitySettingsUnavailable' : 'mobile.shellViews.app.openingSecuritySettings')}
          body={unavailable ? nativeI18n.t('mobile.shellViews.app.yourSavedDataHasNotBeenReplacedRetry') : undefined}
          announce
        />
        {unavailable && <Button title={nativeI18n.t('mobile.shellViews.app.retrySecuritySettings')} onPress={loadSettings} />}
      </Screen>
    </SafeAreaView>
  );
}
// Metro omits the retained development signer from normal release bundles.
const FreshP2mrView = process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST === '1'
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  ? (require('./src/crypto/FreshP2mrView') as typeof import('./src/crypto/FreshP2mrView')).default : null;
export default function App(props: AppProps = {}) {
  return (
    <SafeAreaProvider>
      <SecurityGate {...props} />
      {FreshP2mrView && <FreshP2mrView/>}
    </SafeAreaProvider>
  );
}
const s = StyleSheet.create({
  securityGate: { flex: 1, backgroundColor: colors.bg },
  appOuter: { flex: 1, backgroundColor: '#040b16', alignItems: 'center' },
  app: { width: '100%', maxWidth: 520, flex: 1, backgroundColor: colors.bg },
  center: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
    paddingHorizontal: 8,
  },
  topline: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  account: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    padding: 8,
    minHeight: 46,
    borderRadius: 25,
    backgroundColor: colors.surface,
  },
  avatar: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: '#1d3e55',
    justifyContent: 'center',
    alignItems: 'center',
  },
  balanceBlock: { alignItems: 'center', paddingTop: 26, paddingBottom: 28 },
  eye: { padding: 10, minWidth: 44, minHeight: 44 },
  total: {
    fontSize: 43,
    lineHeight: 58,
    fontWeight: '500',
    letterSpacing: -1.6,
    marginVertical: 5,
  },
  sectionLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 16,
  },
  smallButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 44,
    paddingHorizontal: 5,
  },
  assetRow: {
    minHeight: 86,
    padding: 17,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  line: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#26364a',
  },
  subtext: { fontSize: 12, lineHeight: 18, color: colors.muted, marginTop: 4 },
  txIcon: {
    width: 40,
    height: 40,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chips: { flexDirection: 'row', gap: 9, flexWrap: 'wrap' },
  chip: {
    padding: 13,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 24,
    minHeight: 46,
  },
  qrCard: {
    backgroundColor: '#fff',
    padding: 24,
    borderRadius: 28,
    alignSelf: 'center',
    marginTop: 24,
    marginBottom: 22,
  },
  amountInput: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    gap: 10,
  },
  reviewIcon: {
    height: 64,
    width: 64,
    borderRadius: 24,
    backgroundColor: '#352035',
    alignItems: 'center',
    justifyContent: 'center',
  },
  doneIcon: {
    height: 86,
    width: 86,
    borderRadius: 43,
    backgroundColor: '#193b4c',
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewBar: {
    paddingLeft: 22,
    paddingRight: 10,
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    borderBottomWidth: 1,
    borderBottomColor: '#173048',
  },
  previewDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.blue,
  },
  watchBar: {
    paddingHorizontal: 22,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#173048',
  },
  tabs: {
    flexDirection: 'row',
    borderTopWidth: 1,
    borderTopColor: '#203047',
    paddingTop: 7,
    paddingBottom: 7,
    backgroundColor: '#0a172a',
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 60,
    gap: 3,
  },
  tabIcon: {
    width: 55,
    height: 32,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toast: {
    position: 'absolute',
    bottom: 90,
    alignSelf: 'center',
    backgroundColor: '#1c344c',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#3d5c77',
    padding: 14,
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center',
    maxWidth: '90%',
  },
  modal: { flex: 1, justifyContent: 'flex-end', backgroundColor: '#000000a8' },
  sheet: {
    backgroundColor: '#102038',
    borderTopLeftRadius: 30,
    borderTopRightRadius: 30,
    padding: 22,
    paddingBottom: 40,
    maxHeight: '90%',
  },
  handle: {
    height: 4,
    width: 35,
    borderRadius: 2,
    alignSelf: 'center',
    backgroundColor: '#4a5b73',
    marginBottom: 22,
  },
});
