import { readWatchP2MRPaymentActive } from '../core/utxoReadSession';
import { WalletBackHandler as BackHandler } from '../ui/WalletBackHandler';
import { AutoLockSettings } from './AutoLockSettings';
import { publicViewLock, securityPreferences, watchIdle } from '../platform/security';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, AppState } from 'react-native';
import type { WatchOnlyAuthority } from '../core/watchOnlyAuthority';
import { RealAppShell } from './RealAppShell';
import { RealTools } from './RealTools';
import { RealSettings } from './RealSettings';
import { WatchAccountPortfolio } from './WatchAccountPortfolio';
import { useRealShell } from './useRealShell';
import { UtxoActivityScreen } from './UtxoActivityScreen';
import { createWatchEvmActivity } from '../activity/watchActivity';
import { NativeActivityScreen } from './NativeActivity';
import { walletFetch } from '../platform/http';
import { watchNotificationChoices } from '../notifications/choices';
import { nativeActivityNotifications } from '../notifications/service';
import type { NativeNotificationScope, NotificationPermissionResult } from '../notifications/types';
import type { NotificationReturn } from '../notifications/permissionReturn';
import { authorizePublicView, getPublicViewAuthorizationStatus, isNativeCredentialPromptActive } from '../platform/credential';
import { weakensIdlePolicy } from '../../../../source/shared/idleLockPolicy';
import { bindNativePrivateAuthentication, withNativePrivateAuthentication } from '../custody/privateAuthentication';
import { useNativeTranslation } from '../platform/localization';

const readGuardianStatus: import('../core/watchOnlyAuthority').GuardianRecoveryReader = async (network, address, signal, check) => {
  const { EvmTransferReadRpc } = await import('../custody/evmTransferReadRpc');
  check();
  return new EvmTransferReadRpc(network, { fetch: walletFetch }).readGuardianRecoveryStatus(address, signal, check);
};

/** Owns public navigation only; the existing App-owned authority remains authoritative. */
export function WatchSession({ authority, onAccounts, onExit, notificationReturn, onNotificationPermissionPresentation, cancelNotificationReturn, discardPendingNotificationReturn, onExplicitNavigation, registerNotificationNavigationGuard }: {
  authority: WatchOnlyAuthority; onAccounts(): void; onExit(): void;
  notificationReturn?: NotificationReturn | null;
  onNotificationPermissionPresentation?(scope: NativeNotificationScope, result: Promise<NotificationPermissionResult>): void;
  cancelNotificationReturn?(): void;
  discardPendingNotificationReturn?(): void;
  onExplicitNavigation?(): void;
  registerNotificationNavigationGuard?(isBlocked: () => boolean, subscribe: (listener: () => void) => () => void): () => void;
}) {
  const { t } = useNativeTranslation();
  const subscribe = useCallback((listener: () => void) => authority.subscribe(listener), [authority]);
  const getSnapshot = useCallback(() => authority.getSnapshot(), [authority]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const viewLock = useSyncExternalStore(publicViewLock.subscribe, publicViewLock.getSnapshot, publicViewLock.getSnapshot);
  const [lockStatus, setLockStatus] = useState<'ready' | 'missing' | 'unsupported' | null>(null);
  useEffect(() => {
    let current = true;
    void getPublicViewAuthorizationStatus().then(status => { if (current) setLockStatus(status); }, () => { if (current) setLockStatus('unsupported'); });
    return () => { current = false; };
  }, []);
  const lockUnavailable = lockStatus === 'ready' ? undefined : t(lockStatus === null ? 'buttons.loading' : lockStatus === 'missing' ? 'mobile.viewLock.missing' : 'mobile.viewLock.unsupported');
  const notifications = useSyncExternalStore(nativeActivityNotifications.subscribe, nativeActivityNotifications.getSnapshot, nativeActivityNotifications.getSnapshot);
  const evmActivity = useMemo(() => createWatchEvmActivity(authority), [authority]);
  const currentScope = useCallback(() => {
    if (publicViewLock.getSnapshot().phase !== 'unlocked') return null;
    const state = authority.getSnapshot();
    return state.status === 'ready' ? `${state.generation}:${state.selectedAccountId}:${state.selectedNetworkId}` : null;
  }, [authority]);

  const identity = snapshot.status === 'ready' ? `${snapshot.selectedAccountId}:${snapshot.selectedNetworkId}` : null;
  const notificationTransition = useRef<{ eventId: string; tapRevision: number } | null>(null);
  const onShellNavigation = useCallback((explicit: boolean) => {
    if (explicit) {
      (cancelNotificationReturn ?? discardPendingNotificationReturn)?.();
      if (onExplicitNavigation) onExplicitNavigation();
      else {
        const { pendingEventId, tapRevision } = nativeActivityNotifications.getSnapshot();
        if (pendingEventId && tapRevision !== undefined) nativeActivityNotifications.consumeTap(pendingEventId, tapRevision);
      }
    } else discardPendingNotificationReturn?.();
  }, [cancelNotificationReturn, discardPendingNotificationReturn, onExplicitNavigation]);
  const shell = useRealShell(identity, currentScope, onExit, onShellNavigation);
  const restoreRoot = shell.restoreRoot;
  const returned = useRef<NotificationReturn | null>(null);
  useLayoutEffect(() => {
    if (notificationReturn && returned.current !== notificationReturn && identity && currentScope()) {
      returned.current = notificationReturn; restoreRoot('settings', identity);
    }
  }, [notificationReturn, identity, currentScope, restoreRoot]);
  const latestBack = useRef(shell.goBack);
  useLayoutEffect(() => { latestBack.current = shell.goBack; });
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { latestBack.current(); return true; });
    return () => subscription.remove();
  }, []);
  const [autoLockScope, setAutoLockScope] = useState<string | null>(null);
  const liveScope = currentScope();
  const [notificationActivity, setNotificationActivity] = useState<{ scope: string; hash: string } | null>(null);
  const activityTarget = notificationActivity?.scope === liveScope ? notificationActivity : null;
  const consumeActivityTarget = useCallback(() => {
    setNotificationActivity(current => current === activityTarget ? null : current);
  }, [activityTarget]);
  const [notificationGuardian, setNotificationGuardian] = useState<string | null>(null);
  const [notificationWake, setNotificationWake] = useState(0);
  const lastNotificationAttempt = useRef('');
  const navigationBlocked = shell.immersive || autoLockScope !== null && autoLockScope === liveScope;
  const lifetime = useRef({ alive: true, authority, navigationBlocked });
  const notificationGuardListener = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    lifetime.current.authority = authority;
    lifetime.current.navigationBlocked = navigationBlocked;
    notificationGuardListener.current?.();
  });
  useLayoutEffect(() => registerNotificationNavigationGuard?.(() => lifetime.current.navigationBlocked, listener => {
    notificationGuardListener.current = listener;
    return () => { notificationGuardListener.current = null; };
  }), [registerNotificationNavigationGuard]);
  useLayoutEffect(() => { const owner = lifetime.current; owner.alive = true; return () => { owner.alive = false; notificationTransition.current = null; }; }, []);
  const lockView = async () => {
    const scope = currentScope();
    const status = await getPublicViewAuthorizationStatus().catch(() => 'unsupported' as const);
    if (!lifetime.current.alive || currentScope() !== scope || AppState.currentState !== 'active') return;
    setLockStatus(status);
    if (status !== 'ready') {
      Alert.alert(t('mobile.viewLock.protectionTitle'), t(status === 'missing' ? 'mobile.viewLock.missing' : 'mobile.viewLock.unsupported'));
      return;
    }
    try { void publicViewLock.lock().catch(() => undefined); }
    finally { authority.lock(); onExit(); }
  };
  const notificationSettings = liveScope ? {
    scope: liveScope,
    assertCurrent() {
      if (!lifetime.current.alive || lifetime.current.authority !== authority || AppState.currentState !== 'active' || currentScope() !== liveScope)
        throw Error('CANCELLED');
    },
    readChoices: () => watchNotificationChoices(authority),
    onPermissionPresentation: onNotificationPermissionPresentation,
    cancelPermissionReturn: cancelNotificationReturn,
  } : undefined;
  useEffect(() => {
    if (viewLock.phase !== 'unlocked' || snapshot.status !== 'ready') return;
    try {
      const choices = watchNotificationChoices(authority), catalogueKey = JSON.stringify(choices);
      const check = () => {
        const current = authority.getSnapshot();
        if (!lifetime.current.alive || lifetime.current.authority !== authority || current.status !== 'ready' ||
            current.generation !== snapshot.generation || JSON.stringify(watchNotificationChoices(authority)) !== catalogueKey) throw Error('CANCELLED');
      };
      check();
      void nativeActivityNotifications.replaceAccountTypes(['watch'], choices.map(choice => choice.scope), check).catch(() => undefined);
    } catch { /* Keep enrollment while a full, current public catalogue is unavailable. */ }
  }, [authority, snapshot.status, snapshot.generation, snapshot.accounts, viewLock.phase]);
  useEffect(() => {
    const eventId = notifications.pendingEventId, tapRevision = notifications.tapRevision, attemptKey = `${eventId}:${tapRevision}:${liveScope}`;
    if (!eventId || tapRevision === undefined || !liveScope || navigationBlocked || notificationTransition.current ||
        lastNotificationAttempt.current === attemptKey || AppState.currentState !== 'active') return;
    const token = { eventId, tapRevision };
    notificationTransition.current = token; lastNotificationAttempt.current = attemptKey;
    let deferredForNavigation = false;
    const check = () => {
      const owner = lifetime.current, pending = nativeActivityNotifications.getSnapshot();
      if (!owner.alive || owner.authority !== authority ||
          notificationTransition.current !== token || pending.pendingEventId !== eventId || pending.tapRevision !== tapRevision ||
          AppState.currentState !== 'active' || !currentScope()) throw Error('CANCELLED');
      if (owner.navigationBlocked) {
        deferredForNavigation = true;
        throw Error('CANCELLED');
      }
    };
    void (async () => {
      const owner = await nativeActivityNotifications.getPendingOwner();
      check();
      // App selects other watch accounts before mounting their keyed session.
      if (owner?.accountType !== 'watch' || authority.getSnapshot().selectedAccountId !== owner.accountId) return;
      const catalogueKey = JSON.stringify(watchNotificationChoices(authority));
      const currentChoice = (id: string) => {
        check();
        const choices = watchNotificationChoices(authority);
        if (JSON.stringify(choices) !== catalogueKey) throw Error('CANCELLED');
        return choices.find(choice => choice.scope.id === id);
      };
      const route = await nativeActivityNotifications.readTapAfterUnlock(eventId, tapRevision, scope => {
        try { return currentScope() === liveScope && JSON.stringify(currentChoice(scope.id)?.scope) === JSON.stringify(scope); } catch { return false; }
      });
      if (!route) return;
      const choice = currentChoice(route.scopeId);
      if (!choice || currentScope() !== liveScope || route.accountId !== choice.scope.accountId || route.networkId !== choice.scope.network.id) return;
      if (authority.getSnapshot().selectedAccountId !== route.accountId) return;
      if (authority.getSnapshot().selectedNetworkId !== route.networkId) authority.selectNetwork(choice.scope.network.id);
      check();
      const after = authority.getSnapshot(), scope = currentScope();
      if (!scope || after.selectedAccountId !== route.accountId || after.selectedNetworkId !== route.networkId ||
          after.accounts.find(account => account.id === route.accountId)?.addresses[after.selectedNetworkId] !== choice.scope.accountAddress) return;
      if (route.kind.startsWith('transaction-')) {
        setNotificationActivity(route.transactionHash ? { scope, hash: route.transactionHash } : null);
        restoreRoot('activity', `${route.accountId}:${route.networkId}`);
      } else {
        setNotificationGuardian(scope);
        restoreRoot('tools', `${route.accountId}:${route.networkId}`);
      }
      nativeActivityNotifications.consumeTap(eventId, tapRevision);
      void authority.refresh().catch(() => undefined);
    })().catch(() => undefined).finally(() => {
      if (notificationTransition.current !== token) return;
      notificationTransition.current = null;
      if (deferredForNavigation) lastNotificationAttempt.current = '';
      const pending = nativeActivityNotifications.getSnapshot();
      if (lifetime.current.alive && pending.pendingEventId && (pending.pendingEventId !== eventId || pending.tapRevision !== tapRevision ||
          deferredForNavigation && !lifetime.current.navigationBlocked)) setNotificationWake(value => value + 1);
    });
  }, [notifications.pendingEventId, notifications.tapRevision, notificationWake, liveScope, navigationBlocked, authority, currentScope, restoreRoot]);
  if (viewLock.phase !== 'unlocked') return null;
  if (autoLockScope !== null && autoLockScope === liveScope) return <AutoLockSettings mode="watch" lockUnavailable={lockUnavailable} onBack={() => { if (currentScope() === autoLockScope) setAutoLockScope(null); }} save={async (expected, minutes, signal, authentication, check) => {
    const captured = liveScope;
    const current = () => {
      if (!lifetime.current.alive || lifetime.current.authority !== authority || signal.aborted || captured !== currentScope()) throw Error('CANCELLED');
      watchIdle.assertCurrent();
    };
    const guarded = () => { current(); check(); };
    guarded(); securityPreferences.validate(expected);
    if (minutes > 0) {
      const status = await getPublicViewAuthorizationStatus(); guarded(); setLockStatus(status);
      if (status !== 'ready') throw Error('VIEW_AUTHENTICATION_UNAVAILABLE');
    }
    if (weakensIdlePolicy(expected.watchIdleMinutes, minutes)) {
      const binding = bindNativePrivateAuthentication(authentication, { assertCurrent: current, isPromptActive: isNativeCredentialPromptActive });
      await withNativePrivateAuthentication(binding, signal, current, owner => authorizePublicView(owner, guarded));
      guarded();
    }
    return securityPreferences.save(expected, 'watch', minutes, guarded);
  }} />;
  const account = snapshot.accounts.find((row) => row.id === snapshot.selectedAccountId);
  const network = authority.getNetwork(snapshot.selectedNetworkId);
  const label = account?.name ?? 'Watch account';
  const openAccounts = () => { if (AppState.currentState === 'active' && currentScope()) onAccounts(); };
  let content: React.ReactNode;
  const readPaymentStatus = (signal: AbortSignal, address?: string) =>
    readWatchP2MRPaymentActive(authority, snapshot.selectedNetworkId, address, signal, walletFetch);
  if (shell.tab === 'wallet') content = <WatchAccountPortfolio authority={authority} getP2MRPaymentActive={readPaymentStatus} onAccounts={openAccounts} onExit={onExit} onLock={lockView} navigation={shell.navigation} />;
  else if (shell.tab === 'activity') content = network.kind === 'utxo'
    ? <UtxoActivityScreen authority={authority} selectedNetwork={network} accountLabel={label} initialHash={activityTarget?.hash} onInitialTargetOpened={consumeActivityTarget} navigation={shell.navigation} onBack={() => shell.select('wallet')} />
    : <NativeActivityScreen controller={evmActivity} accountLabel={label} initialHash={activityTarget?.hash} onInitialTargetOpened={consumeActivityTarget} onBack={() => shell.select('wallet')} navigation={shell.navigation} />;
  else if (shell.tab === 'tools') {
    const address = network.kind === 'evm' && account?.addresses[network.id];
    content = <RealTools accountLabel={label} networkLabel={network.name} watchOnly onAccounts={openAccounts}
      initialGuardianScope={notificationGuardian} onGuardianOpened={() => setNotificationGuardian(null)}
      onBack={() => shell.select('wallet')} navigation={shell.navigation} guardianRecovery={liveScope && address ? {
        scope: liveScope, address,
        read: (signal, check) => authority.readGuardianRecovery(readGuardianStatus, signal, () => {
          if (AppState.currentState !== 'active' || currentScope() !== liveScope) throw new Error('CANCELLED');
          check();
        }),
      } : undefined} />;
  }
  else content = <RealSettings key={liveScope} navigation={shell.navigation} notifications={notificationSettings} notificationReturn={notificationReturn} accountLabel={label} watchOnly onAutoLock={() => {
    if (liveScope && AppState.currentState === 'active' && currentScope() === liveScope) setAutoLockScope(liveScope);
  }} onLock={lockView} onBack={() => shell.select('wallet')} />;
  return <RealAppShell tab={shell.tab} onTab={shell.select} immersive={shell.immersive || snapshot.status !== 'ready'}>{content}</RealAppShell>;
}
