import { walletUiFixture } from './walletUiFixture.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { URL as NodeURL } from 'node:url';
import test from 'node:test';
import ts from 'typescript';
import { formatBaseUnits } from '../src/core/amounts.ts';
import { getNativeNetwork, getNativeSendContext, nativeSigningEnabled } from '../src/custody/networkContext.ts';
import { TabDeparture } from '../src/navigation/tabDeparture.ts';
import { nativeTranslationFixture } from './localizationFixture.ts';
import { NotificationPermissionReturn } from '../src/notifications/permissionReturn.ts';
import type { NotificationPermissionResult } from '../src/notifications/types.ts';

type Element = { type: any; props: Record<string, any>; children: unknown[] };
type Cell = { value?: any; deps?: readonly unknown[]; cleanup?: () => void };
function elements(value: unknown): Element[] {
  if (Array.isArray(value)) return value.flatMap(elements);
  if (!value || typeof value !== 'object' || !('children' in value)) return [];
  const element = value as Element;
  return [element, ...element.children.flatMap(elements), ...elements(element.props.footer), ...elements(element.props.right)];
}

/** Actual overview, portfolio and shell handlers with public data and native event ports. */
function fixture(overview: boolean, receiveEntry?: 'detail' | 'continuation', unbacked = false, receiveAcknowledged = true, onNavigation?: (explicit: boolean) => void) {
  const cells = new Map<unknown, Cell[]>(), nativeBacks = new Set<() => boolean>();
  const componentKeys = new Map<unknown, unknown>(), childComponents = new Map<unknown, Set<unknown>>(), componentStack: unknown[] = [];
  const renderedComponents = new Set<unknown>();
  let current: Cell[] = [], cursor = 0, pendingEffects: (() => void)[] = [], dirty = false;
  let exits = 0, sends = 0, backups = 0, consumed = 0, shell: any, currentAccount = true;
  let metadataRefreshes = 0, balanceRefreshes = 0;
  const copied: string[] = [];
  const warningChanges: boolean[] = [];
  const onReceiveWarningChange = (active: boolean) => { warningChanges.push(active); };
  const cell = () => current[cursor++] ?? (current[cursor - 1] = {});
  const react = {
    createElement: (type: unknown, props: object | null, ...children: unknown[]): Element => ({ type, props: props ?? {}, children }),
    useState(initial: unknown) {
      const slot = cell();
      if (!Object.hasOwn(slot, 'value')) slot.value = typeof initial === 'function' ? initial() : initial;
      return [slot.value, (value: any) => {
        const next = typeof value === 'function' ? value(slot.value) : value;
        if (!Object.is(next, slot.value)) { slot.value = next; dirty = true; }
      }];
    },
    useRef(initial: unknown) { const slot = cell(); slot.value ??= { current: initial }; return slot.value; },
    useMemo(create: () => unknown, deps: readonly unknown[]) {
      const slot = cell();
      if (!slot.deps || deps.length !== slot.deps.length || deps.some((value, index) => value !== slot.deps![index])) {
        slot.value = create(); slot.deps = deps;
      }
      return slot.value;
    },
    useCallback(callback: unknown, deps: readonly unknown[]) { return react.useMemo(() => callback, deps); },
    useSyncExternalStore(_subscribe: unknown, read: () => unknown) { cell(); return read(); },
    useLayoutEffect(callback: () => void | (() => void), deps?: readonly unknown[]) {
      const slot = cell();
      if (deps && slot.deps && deps.length === slot.deps.length && deps.every((value, index) => value === slot.deps![index])) return;
      slot.deps = deps;
      pendingEffects.push(() => { slot.cleanup?.(); slot.cleanup = callback() || undefined; });
    },
    useEffect(callback: () => void | (() => void), deps?: readonly unknown[]) { react.useLayoutEffect(callback, deps); },
  };
  const network = getNativeNetwork('syscoin-nevm'), address = '0x' + '11'.repeat(20);
  let account = { address, network: network.id, revision: 1 };
  let payment: { getP2MRPaymentActive(): Promise<boolean>; issueReceivingAddress(): Promise<string> } | undefined;
  let source = { getSnapshot: () => ({ phase: 'ready', backup: receiveEntry || unbacked ? 'unconfirmed' : 'confirmed', revision: account.revision, account }),
    getCatalogue: () => ({ active: { accountId: 'hd:60:0', networkId: account.network }, networks: [network] }), subscribe: () => () => {} };
  const choice = { networkName: network.name, symbol: network.symbol,
    scope: { id: 'native:hd:60:0:syscoin-nevm', accountId: 'hd:60:0', accountAddress: address, network } };
  const controller = { subscribe: () => () => {}, getSnapshot: () => ({ status: 'ready', filter: 'all', choices: [choice],
    rows: [{ choice, units: '1000000000000000000', decimals: 18, status: 'available', tokens: [], collectibles: [] }],
    knownValue: null, currency: null, partial: true, refreshing: false }), setCurrency() {}, connect: () => () => {}, cachedBalances: () => [], async refresh() { balanceRefreshes++; } };
  const native = {
    ...Object.fromEntries(['ActivityIndicator', 'Modal', 'ScrollView', 'View'].map(value => [value, value])),
    AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
    BackHandler: { addEventListener(_name: string, handler: () => boolean) { nativeBacks.add(handler); return { remove: () => nativeBacks.delete(handler) }; } },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }), StyleSheet: { create: (value: unknown) => value },
  };
  const common = {
    react, 'react-native': native, 'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    '../ui': { ...Object.fromEntries(['Button', 'Card', 'Coin', 'Header', 'Icon', 'IconButton', 'Notice', 'Row', 'Screen', 'Text'].map(value => [value, value])), colors: {}, styles: {} },
    './IdleActivityBoundary': { IdlePressable: 'IdlePressable' },
    '../platform/localization': nativeTranslationFixture,
    '../platform/balancePrivacy': { useBalancePrivacy: () => ({ hidden: false }), HIDDEN_BALANCE: 'hidden' },
    '../platform/fiatPreferences': { useFiatCurrency: () => ({ status: 'ready', currency: 'usd' }) },
    '../core/amounts': { formatBaseUnits },
    '../custody/networkContext': { getNativeSendContext, nativeSigningEnabled },
    '../portfolio/fiatDisplay': { formatIndicativeFiat: () => '—' },
    '../activity/activityAmountLabel': { compactActivityAmountLabel: (value: string) => value },
  };
  function load(file: string, imports: Record<string, unknown>) {
    const source = readFileSync(new NodeURL(`../src/screens/${file}.ts${file === 'useRealShell' ? '' : 'x'}`, import.meta.url), 'utf8');
    const module = { exports: {} as Record<string, any> };
    runInNewContext(ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true,
    } }).outputText, { module, exports: module.exports, AbortController, require(name: string) { const walletUi = walletUiFixture(name, imports); if (walletUi) return walletUi;
      assert(Object.hasOwn(imports, name), `Missing ${file} port: ${name}`); return imports[name];
    } });
    return module.exports;
  }
  function TokenFixture(props: any) {
    const [selected, setSelected] = react.useState(false);
    react.useLayoutEffect(() => {
      props.onModeChange(selected ? 'Token details' : null);
      props.onBackHandlerChange(() => { if (!selected) return false; setSelected(false); return true; });
      return () => props.onBackHandlerChange(null);
    }, [selected, props.onBackHandlerChange, props.onModeChange]);
    return react.createElement('TokenFixture', null, selected ? 'Token details' : props.nativeAsset,
      react.createElement('Button', { title: 'Open token', onPress: () => { props.onNavigation?.(); setSelected(true); } }));
  }
  const { NativePortfolio } = load('NativePortfolio', { ...common,
    'expo-clipboard': { async setStringAsync(value: string) { copied.push(value); return true; } }, 'react-native-qrcode-svg': { __esModule: true, default: 'QRCode' }, './CopyableAddress': { CopyableAddress: 'CopyableAddress' },
    '../custody/testnetFaucet': { getTestnetFaucet: () => null }, '../core/utxoAddresses': { canUseUtxoCustodyAddress: () => true },
    '../platformRpc': {}, '../platform/http': {}, '../portfolio/useNativeCoinQuote': { useNativeCoinQuote: () => ({ supported: false }) },
    '../portfolio/nativePortfolio': { NativePortfolioController: class {
      subscribe = () => () => {}; getSnapshot = () => ({ status: 'available', account, units: '1000000000000000000', updatedAt: 1 });
      connect = () => () => {}; getUtxoNetwork = () => payment && { name: 'Syscoin', symbol: 'SYS', chainId: 57, decimals: 8 }; getNetworkRegistration = (id: string) => getNativeNetwork(id); isCurrent = () => currentAccount;
      async refresh() { balanceRefreshes++; }
    } }, './NativeTokens': { NativeTokens: TokenFixture }, './PortfolioQuote': { PortfolioQuote: 'PortfolioQuote' },
    '../portfolio/AssetMarketCard': { AssetMarketCard: 'AssetMarketCard' }, './TestnetFaucetCard': {},
    '../../../../source/shared/sptInventory': { supportsSptUtxoChain: () => false }, './NativeSptAssets': {},
  });
  const { NativeAccountOverview, NativePortfolioRoute } = load('NativeAccountOverview', { ...common,
    '../portfolio/accountPortfolio': {}, '../../../../source/shared/erc20': {}, './NativePortfolio': { NativePortfolio },
    './NetworkSourceSheet': { NetworkSourceSheet: 'NetworkSourceSheet' }, './WalletBackupBadge': {},
  });
  const { useRealShell } = load('useRealShell', { react, 'react-native': native, '../navigation/tabDeparture': { TabDeparture } });
  const scope = () => 'hd:60:0:syscoin-nevm', exit = () => { exits++; }, onSend = () => { sends++; };
  const reader = {}, tokenView = {};
  let detail = receiveEntry === 'detail' ? { accountId: 'hd:60:0', networkId: network.id, receive: true } : undefined;
  let continuation = receiveEntry === 'continuation' ? { account, backupAcknowledged: receiveAcknowledged } : undefined;
  function Root() {
    shell = useRealShell(scope(), scope, exit, onNavigation);
    const portfolio = { ...payment, source, reader, tokenView, onReceiveWarningChange, accountLabel: 'Account 1', onExit: exit, onLock() {}, onViewRecovery() { backups++; },
      onReceiveIntentConsumed() { consumed++; if (detail) detail = { ...detail, receive: false }; continuation = undefined; dirty = true; },
      initialReceive: continuation, onSend, navigation: shell.navigation, async onRefreshSmartAccount() { metadataRefreshes++; } };
    if (receiveEntry) return react.createElement(NativePortfolioRoute, { ...portfolio, overview: overview || receiveEntry === 'detail' ? controller : undefined,
      detail, selectNetwork: async () => {}, sendFrom: async () => {} });
    return overview ? react.createElement(NativeAccountOverview, { controller, portfolio, selectNetwork: async () => {}, send: async () => {} })
      : react.createElement(NativePortfolio, portfolio);
  }
  function expand(value: any): any {
    if (Array.isArray(value)) return value.map(expand);
    if (!value || typeof value !== 'object' || !('children' in value)) return value;
    if (typeof value.type === 'function') return renderOne(value.type, value.props);
    return { ...value, children: value.children.map(expand), props: { ...value.props,
      ...(value.props.footer ? { footer: expand(value.props.footer) } : {}), ...(value.props.right ? { right: expand(value.props.right) } : {}) } };
  }
  function renderOne(component: (props: any) => Element, props: any): Element {
    const parent = componentStack.at(-1);
    if (parent) { const children = childComponents.get(parent) ?? new Set(); children.add(component); childComponents.set(parent, children); }
    if (componentKeys.has(component) && !Object.is(componentKeys.get(component), props.key)) {
      const retire = (target: unknown) => {
        for (const child of childComponents.get(target) ?? []) retire(child);
        for (const slot of cells.get(target) ?? []) slot.cleanup?.();
        cells.delete(target); componentKeys.delete(target); childComponents.delete(target);
      };
      retire(component);
    }
    componentKeys.set(component, props.key);
    renderedComponents.add(component);
    current = cells.get(component) ?? []; cells.set(component, current); cursor = 0; pendingEffects = [];
    const result = component(props), ownEffects = pendingEffects;
    componentStack.push(component);
    const expanded = expand(result);
    componentStack.pop();
    ownEffects.forEach(run => run());
    return expanded;
  }
  const render = () => {
    for (let pass = 0; pass < 20; pass++) { dirty = false; const tree = renderOne(Root, {}); if (!dirty) return tree; }
    throw Error('Portfolio layout did not settle');
  };
  return { render, copied, warningChanges, retireAccount() { currentAccount = false; },
    selectPayment(ports: NonNullable<typeof payment>) {
      account = { address: 'sys1zroot', network: 'syscoin', revision: account.revision + 1 };
      payment = ports;
    },
    publishRevision() { account = { ...account, revision: account.revision + 1 }; },
    changeAccount() { account = { ...account, address: '0x' + '22'.repeat(20), revision: account.revision + 1 }; },
    changeNetwork() { account = { ...account, network: 'rollux', revision: account.revision + 1 }; },
    restoreAccount() { account = { ...account, address, network: network.id, revision: account.revision + 1 }; },
    replaceSource() { source = { ...source }; },
    get renderedOverview() { return renderedComponents.has(NativeAccountOverview); },
    back(nativeFirst = false) { if (!nativeFirst || ![...nativeBacks].reverse().some(handler => handler())) shell.goBack(); },
    get exits() { return exits; }, get sends() { return sends; },
    get backups() { return backups; }, get consumed() { return consumed; },
    refreshes: () => ({ metadata: metadataRefreshes, balance: balanceRefreshes }),
    remountPortfolio() {
      for (const [component, slots] of cells) if (component !== Root) {
        for (const slot of slots) slot.cleanup?.();
        cells.delete(component);
      }
    },
    close() { for (const slots of cells.values()) for (const slot of slots) slot.cleanup?.(); },
  };
}

for (const overview of [false, true]) test(`manual ${overview ? 'all-network overview' : 'network portfolio'} refresh updates both public balance and Smart metadata`, () => {
  const f = fixture(overview);
  try {
    const button = elements(f.render()).find(value => value.props.testID === 'native-portfolio-refresh' || value.type === 'IconButton' && value.props.icon === 'refresh');
    assert(button); button.props.onPress();
    assert.deepEqual(f.refreshes(), { metadata: 1, balance: 1 });
  } finally { f.close(); }
});

test('Android shell Back dismisses an immersive pane without discarding a queued alert', () => {
  let queued = false;
  const f = fixture(false, undefined, false, true, explicit => { if (explicit) queued = false; });
  try {
    const receive = elements(f.render()).find(value => value.type === 'Button' && value.props.title === 'Receive');
    assert(receive); receive.props.onPress();
    assert(elements(f.render()).some(value => value.props.testID === 'native-receive-address'));
    queued = true;
    f.back();
    assert(!elements(f.render()).some(value => value.props.testID === 'native-receive-address'));
    assert.equal(queued, true);
    assert.equal(f.exits, 0);
    f.back();
    assert.equal(queued, false, 'Back that leaves the root still supersedes the alert');
    assert.equal(f.exits, 1);
  } finally { f.close(); }
});

test('native coin detail survives metadata revision publication while Back still closes it', () => {
  const f = fixture(false);
  try {
    const asset = elements(f.render()).find(value => value.type === 'Row' && value.props.title === 'SYS');
    assert(asset); asset.props.onPress();
    assert(elements(f.render()).some(value => value.type === 'AssetMarketCard'));
    f.publishRevision();
    assert(elements(f.render()).some(value => value.type === 'AssetMarketCard'), 'keyed content remount must preserve only the owned native detail');
    f.back();
    assert(!elements(f.render()).some(value => value.type === 'AssetMarketCard'));
    assert.equal(f.exits, 0);
    f.back(); assert.equal(f.exits, 1);
  } finally { f.close(); }
});

for (const change of ['changeAccount', 'changeNetwork', 'replaceSource'] as const) test(`native coin detail closes on ${change}`, () => {
  const f = fixture(false);
  try {
    const asset = elements(f.render()).find(value => value.type === 'Row' && value.props.title === 'SYS');
    assert(asset); asset.props.onPress();
    assert(elements(f.render()).some(value => value.type === 'AssetMarketCard'));
    f[change]();
    assert(!elements(f.render()).some(value => value.type === 'AssetMarketCard'));
    if (change !== 'replaceSource') {
      f.restoreAccount();
      assert(!elements(f.render()).some(value => value.type === 'AssetMarketCard'), 'returning to the old account does not revive retired navigation');
    }
  } finally { f.close(); }
});

test('SYS Receive holds a single address through publication checks and retires it on Back', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = fixture(false);
  let active = true, reservations = 0;
  f.selectPayment({
    async getP2MRPaymentActive() { return active; },
    async issueReceivingAddress() { return 'sys1zchild' + ++reservations; },
  });
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  const view = (id: string) => elements(f.render()).find(value => value.props.testID === id);
  const qr = () => elements(f.render()).find(value => value.type === 'QRCode')?.props.value;
  const open = async () => {
    f.render(); await flush();
    view('native-portfolio-receive')!.props.onPress();
    f.render(); await flush(); f.render(); await flush();
  };
  try {
    await open();
    assert.equal(qr(), 'sys1zchild1');
    for (const status of [true, false, true]) {
      active = status;
      t.mock.timers.tick(15_000);
      assert.equal(view('native-receive-qr'), undefined);
      assert.equal(view('native-receive-address'), undefined);
      assert.equal(view('native-receive-copy')?.props.disabled, true);
      await flush(); f.render(); await flush();
      assert.equal(reservations, 1);
      assert.equal(qr(), active ? 'sys1zchild1' : undefined);
      assert.equal(view('native-receive-copy')?.props.disabled, !active);
      assert.equal(view('native-receive-share')?.props.disabled, !active);
    }
    await view('native-receive-copy')!.props.onPress();
    assert.deepEqual(f.copied, ['sys1zchild1']);
    t.mock.timers.tick(15_000);
    f.render(); f.back(); f.render(); await flush();
    assert.equal(view('native-receive-qr'), undefined);
    assert.equal(f.exits, 0);
    await open();
    assert.equal(qr(), 'sys1zchild2');
    assert.equal(reservations, 2);
  } finally { f.close(); }
});

test('metadata revision still resets Receive state in the keyed content', () => {
  const f = fixture(false);
  try {
    const receive = elements(f.render()).find(value => value.type === 'Button' && value.props.title === 'Receive');
    assert(receive); receive.props.onPress();
    assert(elements(f.render()).some(value => value.props.testID === 'native-receive-address'));
    f.publishRevision();
    assert(!elements(f.render()).some(value => value.props.testID === 'native-receive-address'));
  } finally { f.close(); }
});

test('a previous account detail Back callback cannot close the current account detail', () => {
  const f = fixture(false);
  try {
    const open = () => {
      const asset = elements(f.render()).find(value => value.type === 'Row' && value.props.title === 'SYS');
      assert(asset); asset.props.onPress();
      const header = elements(f.render()).find(value => value.type === 'Header' && value.props.title === 'Syscoin NEVM');
      assert(header); return header;
    };
    const previous = open();
    f.changeAccount(); f.render();
    const current = open();
    previous.props.onBack();
    assert(elements(f.render()).some(value => value.type === 'AssetMarketCard'));
    current.props.onBack();
    assert(!elements(f.render()).some(value => value.type === 'AssetMarketCard'));
  } finally { f.close(); }
});

for (const nativeFirst of [false, true]) test(`overview market detail returns through both Back levels (${nativeFirst ? 'native' : 'shell'} first)`, async () => {
  const f = fixture(true);
  try {
    const row = elements(f.render()).find(value => value.type === 'IdlePressable' && value.props.accessibilityLabel?.startsWith('SYS, Syscoin NEVM'));
    assert(row); row.props.onPress(); await Promise.resolve(); await Promise.resolve();
    const native = elements(f.render()).find(value => value.type === 'Row' && value.props.title === 'SYS');
    assert(native); native.props.onPress();
    assert(elements(f.render()).some(value => value.type === 'AssetMarketCard'));
    f.back(nativeFirst);
    assert(!elements(f.render()).some(value => value.type === 'AssetMarketCard'));
    assert.equal(f.exits, 0);
    f.back(nativeFirst);
    assert(elements(f.render()).some(value => value.props.accessibilityLabel?.startsWith('SYS, Syscoin NEVM')));
    assert.equal(f.exits, 0);
  } finally { f.close(); }
});

for (const overview of [false, true]) for (const nativeFirst of [false, true]) test(`${overview ? 'overview' : 'root'} portfolio preserves Send, nested Receive and token Back (${nativeFirst ? 'native' : 'shell'} first)`, async () => {
  const f = fixture(overview);
  const button = (title: string) => { const found = elements(f.render()).find(value => value.type === 'Button' && value.props.title === title); assert(found, title); return found; };
  try {
    if (overview) {
      const row = elements(f.render()).find(value => value.type === 'IdlePressable' && value.props.accessibilityLabel?.startsWith('SYS, Syscoin NEVM'));
      assert(row); row.props.onPress(); await Promise.resolve(); await Promise.resolve();
    }
    button('Send').props.onPress(); assert.equal(f.sends, 1); assert.equal(f.exits, 0);
    button('Open token').props.onPress();
    assert(elements(f.render()).some(value => value.type === 'Header' && value.props.title === 'Token details'));
    f.back(nativeFirst);
    assert(!elements(f.render()).some(value => value.type === 'Header' && value.props.title === 'Token details'));
    assert.equal(f.exits, 0);
    button('Receive').props.onPress();
    assert(elements(f.render()).some(value => value.props.testID === 'native-receive-address'));
    f.back(nativeFirst);
    assert(!elements(f.render()).some(value => value.props.testID === 'native-receive-address'));
    assert.equal(f.exits, 0);
    f.back(nativeFirst);
    assert.equal(f.exits, overview ? 0 : 1);
    if (overview) assert(elements(f.render()).some(value => value.props.accessibilityLabel?.startsWith('SYS, Syscoin NEVM')));
  } finally { f.close(); }
});

for (const entry of ['detail', 'continuation'] as const) test(`Receive ${entry} is consumed before Back, Send and portfolio remount`, () => {
  const f = fixture(entry === 'detail', entry);
  const button = (title: string) => {
    const found = elements(f.render()).find(value => value.type === 'Button' && value.props.title === title);
    assert(found, title); return found;
  };
  try {
    if (entry === 'detail') button('Receive Anyway').props.onPress();
    assert(elements(f.render()).some(value => value.props.testID === 'native-receive-address'));
    f.back();
    assert(!elements(f.render()).some(value => value.props.testID === 'native-receive-address'));
    button('Send').props.onPress();
    assert.equal(f.backups, 0);
    assert.equal(f.sends, 1, 'Send must open a fresh public draft rather than restore the consumed Receive intent');
    f.remountPortfolio();
    const returned = elements(f.render());
    assert(!returned.some(value => value.props.testID === 'native-receive-address'), 'the prior receive route must not reopen');
    assert(!returned.some(value => value.type === 'Button' && value.props.title === 'Receive Anyway'), 'the prior receive warning must not reopen');
    assert.equal(f.consumed, 1);
  } finally { f.close(); }
});

test('cancelled Receive warning stays cancelled across remount and stale acknowledgement', () => {
  const f = fixture(true, 'detail');
  try {
    const oldContinue = elements(f.render()).find(value => value.type === 'Button' && value.props.title === 'Receive Anyway');
    assert(oldContinue);
    assert.deepEqual(f.warningChanges, [true]);
    f.back();
    oldContinue.props.onPress();
    f.remountPortfolio();
    assert(!elements(f.render()).some(value => value.props.testID === 'native-receive-address' || value.props.title === 'Receive Anyway'));
    assert.equal(f.consumed, 1);
    assert.deepEqual(f.warningChanges, [true, false]);
    elements(f.render()).find(value => value.type === 'Button' && value.props.title === 'Receive')!.props.onPress();
    oldContinue.props.onPress();
    assert(!elements(f.render()).some(value => value.props.testID === 'native-receive-address'));
    const freshContinue = elements(f.render()).find(value => value.type === 'Button' && value.props.title === 'Receive Anyway');
    assert(freshContinue); freshContinue.props.onPress();
    assert(elements(f.render()).some(value => value.props.testID === 'native-receive-address'));
  } finally { f.close(); }
});


test('unbacked asset address copies without entering Receive or acknowledging backup', async () => {
  const f = fixture(false, undefined, true);
  try {
    const asset = elements(f.render()).find(value => value.type === 'Row' && value.props.title === 'SYS');
    assert(asset); asset.props.onPress();
    const copy = elements(f.render()).find(value => value.type === 'CopyableAddress');
    assert(copy); copy.props.onCopy(); await Promise.resolve(); await Promise.resolve();
    assert.deepEqual(f.copied, ['0x' + '11'.repeat(20)]);
    assert.equal(f.backups, 0);
    assert(!elements(f.render()).some(value => value.props.testID === 'native-receive-address' || value.props.title === 'Receive Anyway'));
    const receive = elements(f.render()).find(value => value.type === 'Button' && value.props.title === 'Receive');
    assert(receive); receive.props.onPress();
    assert(elements(f.render()).some(value => value.props.title === 'Receive Anyway'), 'copy must not acknowledge the Receive warning');
    f.back();
    const send = elements(f.render()).find(value => value.type === 'Button' && value.props.title === 'Send');
    assert(send); send.props.onPress(); assert.equal(f.backups, 0); assert.equal(f.sends, 1);
    f.retireAccount(); copy.props.onCopy(); await Promise.resolve();
    assert.equal(f.copied.length, 1, 'a stale public address must not be copied');
  } finally { f.close(); }
});


for (const overview of [false, true]) test(`unacknowledged Receive continuation opens its own warning (${overview ? 'overview' : 'direct'} route)`, () => {
  const f = fixture(overview, 'continuation', true, false);
  try {
    const tree = f.render();
    assert.equal(f.renderedOverview, overview, 'exercise the requested direct or overview route');
    const warning = elements(tree).find(value => value.type === 'Button' && value.props.title === 'Receive Anyway');
    assert(warning, 'changing network must not silently land on the balance screen');
    assert(!elements(tree).some(value => value.props.testID === 'native-receive-address'), 'the previous network acknowledgement is not reused');
    assert.equal(f.consumed, 1);
    warning.props.onPress();
    assert(elements(f.render()).some(value => value.props.testID === 'native-receive-address'));
    assert.equal(f.backups, 0);
    f.back();
    f.remountPortfolio();
    assert(!elements(f.render()).some(value => value.props.testID === 'native-receive-address' || value.props.title === 'Receive Anyway'), 'the completed continuation is not replayed');
  } finally { f.close(); }
});

for (const target of ['receive', 'filter', 'asset', 'token'] as const) test(`late permission grant cannot replace a newly opened ${target} view`, async () => {
  const network = getNativeNetwork('syscoin-nevm');
  const scope = { id: 'native:hd:60:0:syscoin-nevm', accountId: 'hd:60:0', accountType: 'HDAccount', accountAddress: '0x' + '11'.repeat(20), network };
  const context = { owner: {}, identity: 'hd:60:0:syscoin-nevm', scopes: [scope] };
  const pending = Promise.withResolvers<NotificationPermissionResult>();
  const returns = new NotificationPermissionReturn(() => {});
  const f = fixture(target === 'filter', undefined, false, true, returns.discard);
  try {
    const before = elements(f.render());
    returns.capture(context, scope, pending.promise); returns.pause(context); returns.resume(context);
    const action = target === 'receive' ? before.find(value => value.type === 'Button' && value.props.title === 'Receive')
      : target === 'filter' ? before.find(value => value.type === 'IdlePressable' && value.props.accessibilityRole === 'button')
      : target === 'asset' ? before.find(value => value.type === 'Row' && value.props.title === 'SYS')
      : before.find(value => value.type === 'Button' && value.props.title === 'Open token');
    assert(action, target); action.props.onPress();
    pending.resolve('granted'); await Promise.resolve();
    assert.equal(returns.take(context), null, 'the child action synchronously retires the old permission intent');
    const after = elements(f.render());
    if (target === 'receive') assert(after.some(value => value.props.testID === 'native-receive-address'));
    if (target === 'filter') assert(after.some(value => value.type === 'NetworkSourceSheet'));
    if (target === 'asset') assert(after.some(value => value.type === 'AssetMarketCard'));
    if (target === 'token') assert(after.some(value => value.props.title === 'Token details'));
  } finally { f.close(); }
});
