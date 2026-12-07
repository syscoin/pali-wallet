import { walletUiFixture } from './walletUiFixture.ts';
import { NotificationPermissionReturn } from '../src/notifications/permissionReturn.ts';
import { watchNotificationChoices } from '../src/notifications/choices.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { URL } from 'node:url';
import test from 'node:test';
import ts from 'typescript';
import * as core from '../src/core/index.ts';
import * as pairingLinks from '../src/connections/pairingLinks.ts';
import { quietActivityNotifications } from './notificationFixture.ts';
import { createTestPublicViewLock } from './publicViewLockFixture.ts';
import { nativeTranslationFixture } from './localizationFixture.ts';
import { IdleLock } from '../src/core/idleLock.ts';
import { getNativeNetwork } from '../src/custody/networkContext.ts';
import type { NotificationPermissionResult } from '../src/notifications/types.ts';

type Element = {
  type: unknown;
  props: Record<string, any>;
  children: unknown[];
};
type Cell = {
  value?: any;
  dependencies?: readonly unknown[];
  cleanup?: () => void;
};
const URI = `wc:${'ab'.repeat(32)}@2?relay-protocol=irn&symKey=${'cd'.repeat(
  32
)}`;
const LINK = `pali://wc?uri=${encodeURIComponent(URI)}`;
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function harness(watch = false, locked = watch, idleMinutes = 0) {
  const viewPrivacy = createTestPublicViewLock(locked ? 'locked' : 'unlocked');
  let monotonic = 0, wall = 0, nextTimer = 0;
  const timers = new Map<number, () => void>();
  const idle = new IdleLock(() => ({ monotonic, wall }),
    ((callback: () => void) => { const id = ++nextTimer; timers.set(id, callback); return id; }) as unknown as typeof setTimeout,
    ((id: number) => { timers.delete(id); }) as unknown as typeof clearTimeout);
  idle.setPolicy(idleMinutes);
  const authorization = deferred<void>();
  let promptActive = false, authCalls = 0, publicOpens = 0;
  let authSignal: AbortSignal | undefined;
  const appListeners = new Map<string, Set<(state: string) => void>>();
  const initial = deferred<string | null>(),
    selection = deferred<null | { kind: 'hd' | 'watch'; id: string; networkId?: string }>();
  const load = deferred<void>();
  const cells: Cell[] = [],
    effects: (() => void)[] = [];
  const saved: unknown[] = [];
  let index = 0,
    listener: ((event: { url: string }) => void) | undefined;
  const cell = () => cells[index++] ?? (cells[index - 1] = {});
  const effect = (
    callback: () => void | (() => void),
    dependencies: readonly unknown[] = []
  ) => {
    const entry = cell();
    if (
      entry.dependencies &&
      dependencies.length === entry.dependencies.length &&
      dependencies.every((value, n) => Object.is(value, entry.dependencies![n]))
    )
      return;
    entry.dependencies = dependencies;
    effects.push(() => {
      entry.cleanup?.();
      entry.cleanup = callback() || undefined;
    });
  };
  const react = {
    Fragment: 'Fragment',
    createElement: (
      type: unknown,
      props: Record<string, any> | null,
      ...children: unknown[]
    ) => ({ type, props: props ?? {}, children }),
    useState(initial: any) {
      const entry = cell();
      if (!Object.hasOwn(entry, 'value'))
        entry.value = typeof initial === 'function' ? initial() : initial;
      return [
        entry.value,
        (next: any) => {
          entry.value = typeof next === 'function' ? next(entry.value) : next;
        },
      ];
    },
    useRef(initial: unknown) {
      const entry = cell();
      entry.value ??= { current: initial };
      return entry.value;
    },
    useCallback(callback: unknown) {
      cell();
      return callback;
    },
    useSyncExternalStore(_subscribe: unknown, read: () => unknown) {
      cell();
      return read();
    },
    useEffect: effect,
  };
  // Match React's stable useCallback identity for dependency-controlled effects.
  react.useCallback = (
    callback: unknown,
    dependencies: readonly unknown[] = []
  ) => {
    const entry = cell();
    if (
      !entry.dependencies ||
      dependencies.some((value, n) => value !== entry.dependencies![n])
    ) {
      entry.dependencies = dependencies;
      entry.value = callback;
    }
    return entry.value;
  };
  const watchRecords: { id: string; name: string; addresses: Record<string, string> }[] = watch ? [{ id: 'watch-1', name: 'Watch', addresses: { ethereum: '0x' + '11'.repeat(20), zksys: '0x' + '11'.repeat(20) } }] : [];
  let blank = {
    status: 'locked',
    accounts: watchRecords,
    selectedAccountId: null as string | null,
    selectedNetworkId: 'ethereum',
    generation: 0,
    balance: { status: 'unknown' },
    capabilities: {},
  };
  const authorityListeners = new Set<(state: typeof blank) => void>();
  let watchIdle: { begin(): void; stop(): void } | undefined;
  const publish = () => { for (const notify of authorityListeners) notify(blank); };
  const authority = {
    getSnapshot: () => blank,
    lock() { watchIdle?.stop(); blank = { ...blank, status: 'locked' }; publish(); },
    unlock() { watchIdle?.begin(); publicOpens++; blank = { ...blank, status: 'ready' }; publish(); },
    selectAccount(id: string) { blank = { ...blank, selectedAccountId: id }; publish(); },
    selectNetwork(id: string) { assert(watchRecords.find(account => account.id === blank.selectedAccountId)?.addresses[id]); blank = { ...blank, selectedNetworkId: id }; publish(); },
    async refresh() {},
    restoreSelection(id: string, networkId?: string) {
      const account = watchRecords.find(item => item.id === id);
      if (!account) return;
      blank = { ...blank, selectedAccountId: id, selectedNetworkId: networkId && account.addresses[networkId] ? networkId : blank.selectedNetworkId }; publish();
    },
    subscribe: (notify: (state: typeof blank) => void) => { authorityListeners.add(notify); return () => authorityListeners.delete(notify); },
    getNetwork: core.getNetwork,
    getAccountNetworks: () => [],
    getMonitoringEntries() {
      if (blank.status !== 'ready') throw Error('Watch accounts are locked');
      return watchRecords.map(account => ({ accountId: account.id, label: account.name, address: account.addresses.ethereum,
        network: getNativeNetwork('ethereum'), identifier: account.addresses.ethereum, isAccount: false }));
    },
  };
  class Accounts {
    subscribe = () => () => {};
    getSnapshot = () => ({ status: 'ready', accounts: watchRecords, utxoNetworks: [] });
    async load() {
      await load.promise;
    }
  }
  const native = {
    Platform: { OS: 'android' },
    StyleSheet: { create: (value: unknown) => value },
    AppState: {
      currentState: 'active',
      addEventListener: (name: string, notify: (state: string) => void) => {
        const listeners = appListeners.get(name) ?? new Set(); listeners.add(notify); appListeners.set(name, listeners);
        return { remove() { listeners.delete(notify); } };
      },
    },
    AccessibilityInfo: {
      isReduceMotionEnabled: async () => false,
      addEventListener: () => ({ remove() {} }),
    },
    Linking: {
      getInitialURL: () => initial.promise,
      addEventListener(_name: string, callback: typeof listener) {
        listener = callback;
        return {
          remove() {
            listener = undefined;
          },
        };
      },
    },
    BackHandler: { addEventListener: () => ({ remove() {} }) },
  };
  const ui = Object.fromEntries(
    [
      'Text',
      'Icon',
      'Coin',
      'PaliMark',
      'Button',
      'Card',
      'Screen',
      'Header',
      'Row',
      'Notice',
      'Label',
    ].map((key) => [key, key])
  );
  const dependencies: Record<string, unknown> = {
    react,
    './src/platform/localization': nativeTranslationFixture,
    'react-native': native,
    'react-native-safe-area-context': {
      SafeAreaProvider: 'Provider',
      SafeAreaView: 'SafeArea',
    },
    'expo-status-bar': { StatusBar: 'StatusBar' },
    'expo-clipboard': {},
    'react-native-qrcode-svg': {},
    './src/connections/pairingLinks': pairingLinks,
    './src/platform/security': {
      publicViewLock: viewPrivacy.viewLock,
      securityPreferences: {},
      watchIdle: idle,
      custodyIdle: { allowNewInput() {} },
    },
    './src/platform/credential': {
      isNativeCredentialPromptActive: () => promptActive,
      async authorizePublicView(signal: AbortSignal, check: () => void) {
        authCalls++; authSignal = signal; promptActive = true;
        try { await authorization.promise; check(); } finally { promptActive = false; }
      },
    },
    './src/screens/IdleActivityBoundary': {},
    './src/ui': { ...ui, colors: {}, styles: {} },
    './src/screens/Onboarding': {
      Welcome: 'Welcome',
      AddWatchAccount: 'AddWatchAccount',
    },
    './src/screens/NativeWallet': { NativeWalletScreen: 'NativeWalletScreen' },
    './src/screens/NetworkSourceSheet': { NetworkSourceSheet: 'NetworkSourceSheet' },
    './src/notifications/choices': { watchNotificationChoices },
    './src/notifications/permissionReturn': { NotificationPermissionReturn },
    './src/notifications/service': { nativeActivityNotifications: quietActivityNotifications, isNotificationPermissionPromptActive: () => false },
    './src/platform/cameraPermission': { isCameraPermissionPromptActive: () => false },
    './src/screens/WalletAccounts': {},
    './src/screens/WatchSession': { WatchSession: 'WatchSession' },
    './src/core/watchAccounts': { WatchAccounts: Accounts },
    './src/core/accountDirectory': {
      nativeAccountSelection: (id: string) => ({ kind: 'hd', id }),
    },
    './src/design/Studio': {},
    './src/screens/Settings': {},
    './src/core/index': {
      ...core,
      WatchOnlyAuthority: { openRecords: async (options: { idle: typeof watchIdle }) => { watchIdle = options.idle; return authority; } },
    },
    './src/platform': {
      publicAccountRecords: {},
      loadAccountSelection: () => selection.promise,
      saveAccountSelection: async (value: unknown) => {
        saved.push(value);
      },
      isNativePersistence: true,
    },
  };
  const module = { exports: {} as { AppContent(props: object): Element } };
  const code = ts.transpileModule(
    readFileSync(new URL('../App.tsx', import.meta.url), 'utf8') +
      '\nexport { AppContent };',
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.React,
        esModuleInterop: true,
      },
    }
  ).outputText;
  runInNewContext(code, { process: { env: {} },
    module,
    exports: module.exports,
    AbortController,
    setTimeout,
    clearTimeout,
    require(name: string) { const walletUi = walletUiFixture(name, dependencies); if (walletUi) return walletUi;
      assert.ok(
        Object.hasOwn(dependencies, name),
        `Unexpected dependency ${name}`
      );
      return dependencies[name];
    },
  });
  const render = () => {
    index = 0;
    const value = module.exports.AppContent({});
    effects.splice(0).forEach((run) => run());
    return value;
  };
  const find = (element: unknown, type: string): Element | undefined => {
    if (!element || typeof element !== 'object' || !('children' in element))
      return;
    const node = element as Element;
    return node.type === type
      ? node
      : [...node.children, node.props.footer].flatMap((child) => find(child, type) ?? []).at(0);
  };
  render();
  return {
    initial,
    selection,
    load,
    saved,
    render,
    find,
    viewPrivacy, authorization,
    authCalls: () => authCalls,
    publicOpens: () => publicOpens,
    notificationScope: () => watchNotificationChoices(authority as unknown as core.WatchOnlyAuthority)[0]!.scope,
    expireIdle() { idle.invalidate(); },
    advanceClocks(milliseconds: number, wallMilliseconds = milliseconds) { monotonic += milliseconds; wall += wallMilliseconds; },
    checkIdle: () => idle.check(),
    authSignal: () => authSignal,
    state(value: string, owned = true) {
      if (!owned) promptActive = false;
      native.AppState.currentState = value;
      for (const notify of appListeners.get('change') ?? []) notify(value);
    },
    focus(value: 'blur' | 'focus') { for (const notify of appListeners.get(value) ?? []) notify(value); },
    warm(url: string) {
      assert.ok(listener);
      listener({ url });
    },
    dispose() {
      cells.forEach((entry) => entry.cleanup?.());
      idle.stop();
    },
  };
}

test('a warm pairing link wins a racing saved-account restore without persisting an account selection', async () => {
  const f = harness();
  try {
    await f.viewPrivacy.ready;
    f.warm(LINK);
    let wallet = f.find(f.render(), 'NativeWalletScreen');
    assert.ok(wallet);
    assert.equal(wallet.props.initialAccountId, undefined);
    assert.equal(wallet.props.incomingPairing.uri, URI);
    f.load.resolve();
    await settle();
    f.selection.resolve({ kind: 'hd', id: 'hd:60:7' });
    await settle();
    wallet = f.find(f.render(), 'NativeWalletScreen');
    assert.ok(wallet);
    assert.equal(wallet.props.initialAccountId, undefined);
    assert.equal(wallet.props.incomingPairing.uri, URI);
    assert.deepEqual(f.saved, []);
    f.initial.resolve(LINK.replace('ab', 'ef'));
    await settle();
    assert.equal(
      f.find(f.render(), 'NativeWalletScreen')!.props.incomingPairing.uri,
      URI
    );
  } finally {
    f.dispose();
  }
});

test('a late cold link opens review after automatic restore while ignoring the saved account hint', async () => {
  const f = harness();
  try {
    f.load.resolve();
    await settle();
    f.selection.resolve({ kind: 'hd', id: 'hd:60:7' });
    await settle();
    assert.equal(
      f.find(f.render(), 'NativeWalletScreen')!.props.initialAccountId,
      'hd:60:7'
    );
    f.initial.resolve(LINK);
    await settle();
    const wallet = f.find(f.render(), 'NativeWalletScreen');
    assert.ok(wallet);
    assert.equal(wallet.props.initialAccountId, undefined);
    assert.equal(wallet.props.incomingPairing.uri, URI);
    const id = wallet.props.incomingPairing.id;
    wallet.props.onPairingHandled(id);
    assert.equal(
      f.find(f.render(), 'NativeWalletScreen')!.props.incomingPairing,
      null
    );
    assert.deepEqual(f.saved, []);
  } finally {
    f.dispose();
  }
});

test('a user navigation makes a delayed cold link stale', async () => {
  const f = harness();
  try {
    f.load.resolve();
    await settle();
    f.selection.resolve(null);
    await settle();
    const welcome = f.find(f.render(), 'Welcome');
    assert.ok(welcome);
    welcome.props.onWatch();
    f.render();
    f.initial.resolve(LINK);
    await settle();
    assert.ok(f.find(f.render(), 'AddWatchAccount'));
    assert.equal(f.find(f.render(), 'NativeWalletScreen'), undefined);
  } finally {
    f.dispose();
  }
});

for (const kind of ['create', 'import'] as const) {
  test(`welcome ${kind} opens that native form without selecting an account`, async () => {
    const f = harness();
    try {
      f.load.resolve();
      await settle();
      f.selection.resolve(null);
      await settle();
      const welcome = f.find(f.render(), 'Welcome');
      assert.ok(welcome);
      welcome.props[kind === 'create' ? 'onCreateWallet' : 'onImportWallet']();
      const wallet = f.find(f.render(), 'NativeWalletScreen');
      assert.ok(wallet);
      assert.equal(wallet.props.initialSetup, kind);
      assert.equal(wallet.props.initialAccountId, undefined);
      assert.deepEqual(f.saved, []);
      wallet.props.onExit();
      const next = f.find(f.render(), 'Welcome');
      assert.ok(next);
      next.props.onWatch();
      assert.ok(f.find(f.render(), 'AddWatchAccount'));
    } finally {
      f.dispose();
    }
  });
}

for (const owned of [true, false]) test(`watch OS unlock ${owned ? 'survives its owned passcode background' : 'rejects unrelated background'}`, async () => {
  const f = harness(true);
  try {
    await f.viewPrivacy.ready;
    f.initial.resolve(null); f.load.resolve(); f.selection.resolve(null); await settle();
    const button = f.find(f.render(), 'Button'); assert(button);
    assert.equal(button.props.title, 'Unlock wallet');
    button.props.onPress(); await settle();
    assert.equal(f.authCalls(), 1);
    assert.equal(f.publicOpens(), 0);
    f.state('background', owned);
    assert.equal(f.authSignal()?.aborted, !owned);
    f.state('active'); f.authorization.resolve(); await settle();
    assert.equal(f.publicOpens(), owned ? 1 : 0);
    assert.equal(f.viewPrivacy.marker(), owned ? 'unlocked' : 'locked');
    if (owned) assert(f.find(f.render(), 'WatchSession'));
  } finally { f.authorization.resolve(); f.dispose(); }
});

for (const watch of [true, false]) test(`locked ${watch ? 'watch-only' : 'native-only'} entry cannot expose native setup or account routes through a pairing link`, async () => {
  const f = harness(watch);
  try {
    await f.viewPrivacy.ready;
    if (!watch) await f.viewPrivacy.viewLock.lock();
    f.warm(LINK);
    assert.equal(f.find(f.render(), 'NativeWalletScreen'), undefined, 'do not mount empty-vault setup or its Watch-account chooser before authorization');
    f.initial.resolve(null); f.load.resolve(); f.selection.resolve(null); await settle();
    assert.equal(f.find(f.render(), 'NativeWalletScreen'), undefined);
    assert.equal(f.find(f.render(), 'AddWatchAccount'), undefined);
    const unlock = f.find(f.render(), 'Button'); assert(unlock);
    assert.equal(unlock.props.title, 'Unlock wallet'); unlock.props.onPress(); await settle();
    assert.equal(f.authCalls(), 1); assert.equal(f.publicOpens(), 0);
    assert.equal(f.find(f.render(), 'NativeWalletScreen'), undefined);
    f.authorization.resolve(); await settle();
    const wallet = f.find(f.render(), 'NativeWalletScreen'); assert(wallet);
    assert.equal(wallet.props.incomingPairing.uri, URI);
    assert.equal(f.publicOpens(), 0, 'native entry must not unlock or select a watch account');
    assert.equal(f.viewPrivacy.marker(), 'unlocked');
  } finally { f.authorization.resolve(); f.dispose(); }
});

test('cancelled OS authorization preserves a locked saved-native route without exposing watch accounts', async () => {
  const f = harness(true);
  try {
    await f.viewPrivacy.ready;
    f.initial.resolve(null); f.load.resolve(); f.selection.resolve({ kind: 'hd', id: 'hd:60:7' }); await settle();
    assert.equal(f.find(f.render(), 'NativeWalletScreen'), undefined);
    f.find(f.render(), 'Button')!.props.onPress(); await settle();
    assert.equal(f.authCalls(), 1);
    f.state('background', false); f.state('active');
    f.authorization.resolve(); await settle();
    assert.equal(f.authSignal()?.aborted, true);
    assert.equal(f.viewPrivacy.marker(), 'locked');
    assert.equal(f.publicOpens(), 0);
    assert.equal(f.find(f.render(), 'NativeWalletScreen'), undefined);
    assert.equal(f.find(f.render(), 'AddWatchAccount'), undefined);
    assert.equal(f.find(f.render(), 'WalletAccounts'), undefined);
  } finally { f.authorization.resolve(); f.dispose(); }
});

test('locking an open native wallet replaces setup and public views with the lock screen even without watch accounts', async () => {
  const f = harness();
  try {
    await f.viewPrivacy.ready;
    f.initial.resolve(null); f.load.resolve(); f.selection.resolve({ kind: 'hd', id: 'hd:60:7' }); await settle();
    assert(f.find(f.render(), 'NativeWalletScreen'));
    await f.viewPrivacy.viewLock.lock();
    const locked = f.render();
    assert.equal(f.find(locked, 'NativeWalletScreen'), undefined);
    assert.equal(f.find(locked, 'Welcome'), undefined);
    assert.equal(f.find(locked, 'AddWatchAccount'), undefined);
    assert.equal(f.find(locked, 'Button')!.props.title, 'Unlock wallet');
    assert.equal(f.authCalls(), 0, 'locking must not start an authorization prompt');
    f.find(locked, 'Button')!.props.onPress(); await settle();
    f.authorization.resolve(); await settle();
    assert(f.find(f.render(), 'NativeWalletScreen'));
    assert.equal(f.authCalls(), 1);
    assert.equal(f.publicOpens(), 0);
  } finally { f.authorization.resolve(); f.dispose(); }
});

test('a persisted privacy lock also guards Welcome and remains unlockable without saved accounts', async () => {
  const f = harness();
  try {
    await f.viewPrivacy.ready; await f.viewPrivacy.viewLock.lock();
    f.initial.resolve(null); f.load.resolve(); f.selection.resolve(null); await settle();
    assert.equal(f.find(f.render(), 'Welcome'), undefined);
    const unlock = f.find(f.render(), 'Button'); assert(unlock);
    assert.equal(unlock.props.title, 'Unlock wallet'); unlock.props.onPress(); await settle();
    f.authorization.resolve(); await settle();
    assert(f.find(f.render(), 'Welcome'));
    assert.equal(f.authCalls(), 1); assert.equal(f.publicOpens(), 0);
  } finally { f.authorization.resolve(); f.dispose(); }
});

async function openRememberedWatch(idleMinutes = 0, networkId?: string) {
  const f = harness(true, false, idleMinutes);
  await f.viewPrivacy.ready;
  f.initial.resolve(null); f.load.resolve(); f.selection.resolve({ kind: 'watch', id: 'watch-1', ...(networkId ? { networkId } : {}) });
  await settle(); f.render(); await settle();
  assert(f.find(f.render(), 'WatchSession'));
  assert.equal(f.authCalls(), 0);
  return f;
}

test('App restores the saved watch network before opening and remembers later network changes', async () => {
  const f = await openRememberedWatch(0, 'zksys');
  try {
    const session = f.find(f.render(), 'WatchSession')!;
    assert.equal(session.props.authority.getSnapshot().selectedNetworkId, 'zksys');
    session.props.authority.selectNetwork('ethereum'); await settle();
    assert.deepEqual(JSON.parse(JSON.stringify(f.saved.at(-1))), { kind: 'watch', id: 'watch-1', networkId: 'ethereum' });
    session.props.authority.selectNetwork('zksys'); await settle();
    assert.deepEqual(JSON.parse(JSON.stringify(f.saved.at(-1))), { kind: 'watch', id: 'watch-1', networkId: 'zksys' });
  } finally { f.dispose(); }
});

test('App watch permission return survives lock and fresh reopening for either OS decision', async () => {
  for (const permission of ['granted', 'denied'] as const) {
    const f = await openRememberedWatch(), result = deferred<NotificationPermissionResult>();
    try {
      const original = f.find(f.render(), 'WatchSession')!, scope = f.notificationScope();
      original.props.onNotificationPermissionPresentation(scope, result.promise);
      f.state('background', false); f.render();
      assert.equal(f.find(f.render(), 'WatchSession'), undefined, 'permission continuation never keeps the background view alive');
      if (permission === 'denied') { result.resolve(permission); await settle(); }
      f.state('active'); await settle(); f.render();
      f.focus('focus'); await settle();
      if (permission === 'granted') { result.resolve(permission); await settle(); }
      f.render(); await settle();
      const reopened = f.find(f.render(), 'WatchSession')!;
      assert(reopened);
      assert.deepEqual(JSON.parse(JSON.stringify(reopened.props.notificationReturn)), { scopeKey: JSON.stringify(scope), permission });
      assert.equal(f.publicOpens(), 2); assert.equal(f.authCalls(), 0);
      reopened.props.cancelNotificationReturn();
      assert.equal(f.find(f.render(), 'WatchSession')!.props.notificationReturn, null);
      f.state('background', false); f.render(); f.state('active'); await settle();
      assert.equal(f.find(f.render(), 'WatchSession')!.props.notificationReturn, null,
        'manual cancellation removes the delivered result before a later WatchSession remount');
    } finally { f.dispose(); }
  }
});

test('explicit watch navigation or a pairing link discards a pending permission return', async () => {
  for (const destination of ['accounts', 'pairing'] as const) {
    const f = await openRememberedWatch(), result = deferred<NotificationPermissionResult>();
    try {
      const original = f.find(f.render(), 'WatchSession')!;
      original.props.onNotificationPermissionPresentation(f.notificationScope(), result.promise);
      if (destination === 'accounts') original.props.onAccounts();
      else f.warm(LINK);
      f.render(); f.state('background', false); f.render();
      result.resolve('granted'); await settle(); f.state('active'); await settle();
      assert.equal(f.find(f.render(), 'WatchSession'), undefined);
      assert.equal(f.publicOpens(), 1, 'later permission results cannot reopen a departed public session');
    } finally { f.dispose(); }
  }
});

test('a pending watch permission return cannot bypass the original idle deadline', async () => {
  const f = await openRememberedWatch(5), result = deferred<NotificationPermissionResult>();
  try {
    const original = f.find(f.render(), 'WatchSession')!;
    f.advanceClocks(240000);
    original.props.onNotificationPermissionPresentation(f.notificationScope(), result.promise);
    f.state('background', false); f.render(); f.advanceClocks(60000);
    result.resolve('granted'); await settle(); f.state('active'); await settle();
    assert.equal(f.viewPrivacy.marker(), 'locked');
    assert.equal(f.find(f.render(), 'WatchSession'), undefined);
    assert.equal(f.publicOpens(), 1); assert.equal(f.authCalls(), 0);
    assert.equal(f.find(f.render(), 'Button')?.props.title, 'Unlock wallet');
  } finally { f.dispose(); }
});

test('remembered public watch resumes on cold and warm entry when no privacy or idle lock is set', async () => {
  const f = await openRememberedWatch();
  try {
    assert.equal(f.publicOpens(), 1);
    f.state('inactive', false); f.render();
    f.state('background', false); f.render();
    assert.equal(f.find(f.render(), 'WatchSession'), undefined, 'background still hides the public view');
    f.state('active'); await settle();
    assert(f.find(f.render(), 'WatchSession'));
    assert.equal(f.publicOpens(), 2); assert.equal(f.authCalls(), 0);
    assert.equal(f.viewPrivacy.marker(), 'unlocked');
  } finally { f.dispose(); }
});

test('Android watch blur and focus hide then resume without reading credentials', async () => {
  const f = await openRememberedWatch();
  try {
    f.focus('blur'); f.render();
    assert.equal(f.find(f.render(), 'WatchSession'), undefined);
    f.focus('focus'); await settle();
    assert(f.find(f.render(), 'WatchSession'));
    assert.equal(f.authCalls(), 0); assert.equal(f.publicOpens(), 2);
  } finally { f.dispose(); }
});

test('watch return after its original idle deadline locks before reopening with suspended timers', async () => {
  const f = await openRememberedWatch(5);
  try {
    f.advanceClocks(240_000);
    f.state('background', false); f.render();
    f.advanceClocks(60_000);
    f.state('active'); await settle();
    assert.equal(f.viewPrivacy.marker(), 'locked');
    assert.equal(f.find(f.render(), 'WatchSession'), undefined);
    assert.equal(f.find(f.render(), 'Button')?.props.title, 'Unlock wallet');
    assert.equal(f.publicOpens(), 1, 'expired watch view must not briefly reopen');
    assert.equal(f.authCalls(), 0, 'foreground return must not launch authorization itself');
  } finally { f.dispose(); }
});

test('brief watch background return preserves the original idle deadline', async () => {
  const f = await openRememberedWatch(5);
  try {
    f.advanceClocks(240_000);
    f.state('background', false); f.render();
    f.advanceClocks(30_000);
    f.state('active'); await settle();
    assert(f.find(f.render(), 'WatchSession'));
    assert.equal(f.publicOpens(), 2);
    f.advanceClocks(30_000);
    assert.equal(f.checkIdle(), false, 'resume cannot count as fresh user activity');
    await settle();
    assert.equal(f.viewPrivacy.marker(), 'locked');
    assert.equal(f.find(f.render(), 'WatchSession'), undefined);
    assert.equal(f.authCalls(), 0);
  } finally { f.dispose(); }
});

test('repeated short watch background returns cannot extend the idle deadline', async () => {
  const f = await openRememberedWatch(5);
  try {
    for (let n = 0; n < 3; n++) {
      f.advanceClocks(90_000);
      f.state('background', false); f.render();
      f.advanceClocks(9_000);
      f.state('active'); await settle();
      assert(f.find(f.render(), 'WatchSession'));
    }
    f.advanceClocks(3_000);
    assert.equal(f.checkIdle(), false);
    await settle();
    assert.equal(f.viewPrivacy.marker(), 'locked');
    assert.equal(f.find(f.render(), 'WatchSession'), undefined);
    assert.equal(f.authCalls(), 0);
  } finally { f.dispose(); }
});

test('watch idle Off still permits a long foreground and background return', async () => {
  const f = await openRememberedWatch(0);
  try {
    f.advanceClocks(3_600_000);
    f.state('background', false); f.render();
    f.advanceClocks(3_600_000);
    f.state('active'); await settle();
    assert(f.find(f.render(), 'WatchSession'));
    assert.equal(f.checkIdle(), true);
    assert.equal(f.viewPrivacy.marker(), 'unlocked');
    assert.equal(f.publicOpens(), 2); assert.equal(f.authCalls(), 0);
  } finally { f.dispose(); }
});

for (const kind of ['explicit', 'idle'] as const) test(`${kind} public lock prevents automatic watch resume`, async () => {
  const f = await openRememberedWatch();
  try {
    if (kind === 'idle') f.expireIdle(); else await f.viewPrivacy.viewLock.lock();
    await settle(); f.render();
    f.state('background', false); f.render(); f.state('active'); await settle();
    assert.equal(f.find(f.render(), 'WatchSession'), undefined);
    assert.equal(f.find(f.render(), 'Button')?.props.title, 'Unlock wallet');
    assert.equal(f.publicOpens(), 1); assert.equal(f.authCalls(), 0);
    assert.equal(f.viewPrivacy.marker(), 'locked');
  } finally { f.dispose(); }
});

test('a pairing navigation supersedes the suspended watch return', async () => {
  const f = await openRememberedWatch();
  try {
    f.state('background', false); f.render();
    f.warm(LINK); f.render(); f.state('active'); await settle();
    assert.equal(f.find(f.render(), 'WatchSession'), undefined);
    assert.equal(f.find(f.render(), 'NativeWalletScreen')?.props.incomingPairing.uri, URI);
    assert.equal(f.authCalls(), 0); assert.equal(f.publicOpens(), 1);
  } finally { f.dispose(); }
});

test('a remembered watch account stays locked on cold entry when the persistent marker requires authorization', async () => {
  const f = harness(true);
  try {
    await f.viewPrivacy.ready;
    f.initial.resolve(null); f.load.resolve(); f.selection.resolve({ kind: 'watch', id: 'watch-1' });
    await settle(); f.render(); await settle();
    assert.equal(f.find(f.render(), 'WatchSession'), undefined);
    assert.equal(f.find(f.render(), 'Button')?.props.title, 'Unlock wallet');
    f.state('background', false); f.render(); f.state('active'); await settle();
    assert.equal(f.publicOpens(), 0); assert.equal(f.authCalls(), 0);
    assert.equal(f.viewPrivacy.marker(), 'locked');
  } finally { f.dispose(); }
});
