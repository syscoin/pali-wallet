import assert from 'node:assert/strict';
import test from 'node:test';
import { URL } from 'node:url';
import { screenElements, screenFixture } from './screenFixture.ts';

function fixture(ready = true, payment?: { asset: 'SYS' | 'zkSYS'; recipient: string; amount: string }) {
  const commands: unknown[] = [];
  const supplied = ready ? { genesis: '0x' + '12'.repeat(32), request: assert.fail } : undefined;
  let listener: ((state: string) => void) | undefined;
  let closed = 0, opened = 0, acts = 0, exits = 0;
  const app = {
    currentState: 'active',
    addEventListener(type: string, callback: typeof listener) {
      assert.equal(type, 'change');
      listener = callback;
      return { remove() { listener = undefined; } };
    },
    change(state: string) { this.currentState = state; listener?.(state); },
  };
  const journal = {}, access = {}, initial = { title: 'Guardian', rev: 7 };
  const f = screenFixture(new URL('../src/screens/NativeGuardianHd.tsx', import.meta.url), 'NativeGuardianHd', {
    'react-native': { AppState: app, KeyboardAvoidingView: 'KeyboardAvoidingView', Platform: { OS: 'ios' } },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    '@react-native-async-storage/async-storage': {},
    '../../../../source/wallet/privateReceiptJournal': { privateReceiptJournal: () => journal, localPaymentLock: () => ({}) },
    '../../../../source/wallet/guardianNetwork': { guardianNetwork: () => supplied },
    '../../../../source/wallet/guardianFlow.mjs': {
      async createGuardianFlow(selected: unknown, storage: unknown, network: unknown) {
        assert.equal(selected, access);
        assert.equal(storage, journal);
        assert.ok(supplied);
        assert.equal(network, supplied);
        return { view: () => initial, act(command: unknown) { commands.push(command); acts++; return payment ? { title: 'Compose' } : initial; }, close() { closed++; } };
      },
    },
    '../../../../source/wallet/useGuardianPanel': { useGuardianPanel: (conn: { initial: unknown }) => conn.initial },
    './GuardianPanel': { GuardianPanel: 'GuardianPanel' },
    '../ui': { colors: {}, Header: 'Header', Button: 'Button', Notice: 'Notice', Screen: 'Screen' },
  }, { AbortController });
  const signals: AbortSignal[] = [];
  const props = { payment,
    async open(signal: AbortSignal, current: () => void) {
      opened++;
      signals.push(signal);
      current();
      return access;
    },
    onBack() { exits++; },
  };
  return {
    f, app, props, signals, initial, commands,
    button: () => screenElements(f.render(props)).find(el => el.type === 'Button')!,
    connected: () => screenElements(f.render(props)).find(el => typeof el.type === 'function')!,
    counts: () => ({ closed, opened, acts, exits }),
  };
}

test('the web Guardian fallback only passes Back to the native-only notice', () => {
  const f = screenFixture(new URL('../src/screens/NativeGuardianHd.web.tsx', import.meta.url), 'NativeGuardianHd', {
    './NativeWallet.web': { NativeWalletScreen: 'NativeWalletScreen' },
  });
  try {
    let exits = 0;
    const notice = f.render({ open: assert.fail, onBack() { exits++; } });
    assert.equal(notice.type, 'NativeWalletScreen');
    assert.equal(notice.props.open, undefined);
    notice.props.onExit();
    assert.equal(exits, 1);
  } finally { f.close(); }
});

test('an unpinned deployment offers Back without an authentication prompt', () => {
  const { f, props, counts } = fixture(false);
  try {
    const elements = screenElements(f.render(props));
    assert.equal(elements.some(el => el.type === 'Button'), false);
    const header = elements.find(el => el.type === 'Header')!;
    assert.match(header.props.subtitle, /zkSYS/);
    header.props.onBack();
    assert.deepEqual(counts(), { closed: 0, opened: 0, acts: 0, exits: 1 });
  } finally { f.close(); }
});

test('mobile Guardian review is single-session and closes on background or exit', async () => {
  const { f, app, signals, initial, button, connected, counts } = fixture();
  try {
    const open = button().props.onPress;
    await Promise.all([open(), open()]);
    const screen = connected();
    const panel = screenElements(f.renderChild(screen)).find(el => el.type === 'GuardianPanel');
    assert.equal(panel?.props.view, initial);
    const { connection } = screen.props;
    assert.equal(connected().props.connection, connection);
    assert.equal(await connection.send({}), initial);
    app.change('inactive');
    assert.equal(signals[0]!.aborted, true);
    await assert.rejects(connection.send({}), /CANCELLED/);
    await button().props.onPress();
    assert.deepEqual(counts(), { closed: 1, opened: 1, acts: 1, exits: 0 });
    app.change('active');
    await button().props.onPress();
    connected().props.onExit();
    assert.equal(signals[1]!.aborted, true);
    assert.deepEqual(counts(), { closed: 2, opened: 2, acts: 1, exits: 1 });
  } finally { f.close(); }
});

test('leaving a pending Guardian unlock discards its result and stale callbacks', async () => {
  const { f, button, signals, counts } = fixture();
  const open = button().props.onPress;
  const opening = open();
  f.close();
  await opening;
  await open();
  assert.equal(signals[0]!.aborted, true);
  assert.deepEqual(counts(), { closed: 0, opened: 1, acts: 0, exits: 0 });
});

test('wallet Send opens one unsigned payment form only after explicit unlock', async () => {
  const payment = { asset: 'zkSYS' as const, recipient: '0x' + '44'.repeat(20), amount: '0.123456789123456789' };
  const f = fixture(true, payment);
  try {
    const button = f.button();
    assert.deepEqual(f.commands, []);
    await button.props.onPress();
    assert.deepEqual(JSON.parse(JSON.stringify(f.commands)), [{ rev: 7, op: 'compose', ...payment }]);
    assert.equal(f.connected().props.connection.initial.title, 'Compose');
    f.connected().props.onExit();
    assert.deepEqual(f.counts(), { closed: 1, opened: 1, acts: 1, exits: 1 });
  } finally { f.f.close(); }
});
