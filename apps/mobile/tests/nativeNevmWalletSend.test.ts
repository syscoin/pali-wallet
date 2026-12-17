import assert from 'node:assert/strict';
import test from 'node:test';

import { EVM_NETWORK_DEFINITIONS } from '../../../source/shared/evmNetworks.ts';
import { nevmWalletNetwork } from '../../../source/shared/nevmFrameNetwork.ts';
import type { NativeNevmWalletAccount, NativeNevmWalletApproval, NativeNevmWalletDraft } from '../src/custody/keyringRuntime.ts';
import { getNativeNetwork } from '../src/custody/networkContext.ts';
import * as authentication from '../src/custody/privateAuthentication.ts';
import { allowsPrivateAuthenticationInterruption } from '../src/screens/privateAuthenticationLifecycle.ts';
import { screenElements, screenFixture } from './screenFixture.ts';

const hash = '0x' + 'aa'.repeat(32);
const frameAddress = '0x' + '33'.repeat(20);
const draft = { accountId: 'hd:60:0', networkId: 'syscoin-nevm', address: '0x' + '11'.repeat(20),
  payment: { recipient: '0x' + '22'.repeat(20), amount: '0.25' } };
function fixture(history = false) {
  const urls: string[] = [];
  const handlers = new Map<string, (...args: any[]) => void>();
  const listen = (name: string, fn: (...args: any[]) => void) => {
    handlers.set(name, fn);
    return { remove: () => handlers.delete(name) };
  };
  const screen = screenFixture(new URL('../src/screens/NativeNevmWalletSend.tsx', import.meta.url), history ? 'NativeNevmWalletHistory' : 'NativeNevmWalletSend', {
    '../../../../source/shared/evmNetworks': { EVM_NETWORK_DEFINITIONS },
    'react-native': { Linking: { async openURL(url: string) { urls.push(url); } }, View: 'View', StyleSheet: { create: (value: unknown) => value },
      AppState: { currentState: 'active', addEventListener: listen }, BackHandler: { addEventListener: listen } },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    '../ui': { ...Object.fromEntries(['Button', 'Card', 'Header', 'Notice', 'Screen', 'Text'].map(name => [name, name])), colors: {} },
    '../custody/privateAuthentication': authentication,
    './privateAuthenticationLifecycle': { allowsPrivateAuthenticationInterruption },
  }, { AbortController });
  return { screen, urls, handlers };
}
function setup(mode: 'success' | 'lost response' | 'info' | 'delayed', testnet = false) {
  const { screen, urls, handlers } = fixture();
  const gate = Promise.withResolvers<void>();
  let opened = 0, signed = 0, closed = 0, signal: AbortSignal | undefined;
  const backs: boolean[] = [];
  const selected = testnet ? { ...draft, networkId: 'syscoin-nevm-testnet' } : draft;
  const props = {
    accountLabel: 'Account 1', draft: selected, network: getNativeNetwork(selected.networkId),
    assertOwner() {}, onBack(sent: boolean) { backs.push(sent); },
    async open(input: NativeNevmWalletDraft, lifetime: AbortSignal, current: () => void,
      auth: authentication.NativePrivateAuthenticationScope, broadcast: (hash: string) => void): Promise<NativeNevmWalletApproval> {
      current();
      assert.equal(input, selected);
      assert.equal(auth.isAuthenticating(), false);
      opened++;
      signal = lifetime;
      if (mode === 'delayed') await gate.promise;
      return {
        view: { button: 'Sign and send SYS', title: 'Frame review', description: 'Frame description',
          ...(mode === 'info' ? { infoOnly: true } : {}),
          rows: [{ label: 'Frame account', value: frameAddress }, { label: 'Frame balance', value: '0.1 SYS' },
            { label: mode === 'info' ? 'Shortfall' : 'Maximum network fee', value: '0.01 SYS' }] },
        async confirm() {
          current();
          signed++;
          broadcast(hash);
          if (mode === 'lost response') throw Error('NETWORK_FAILURE');
          return hash;
        },
        close() { closed++; },
      };
    },
  };
  const render = () => screenElements(screen.render(props));
  return {
    button: (name: string) => render().find(element => element.type === 'Button' && element.props.title === name)?.props.onPress,
    text: () => render().filter(el => el.type === 'Text').flatMap(el => el.children),
    notices: () => render().filter(el => el.type === 'Notice'),
    event: (name: string) => handlers.get(name)!(), gate, backs, urls, close: screen.close,
    counts: () => ({ opened, signed, closed, aborted: signal?.aborted }),
  };
}

test('shipped NEVM wallet Send deployments are disabled on both mobile networks', () => {
  for (const id of ['syscoin-nevm', 'syscoin-nevm-testnet'])
    assert.equal(nevmWalletNetwork(getNativeNetwork(id)), undefined);
});

for (const mode of ['success', 'lost response'] as const) test('wallet Frame Send displays the hash once on ' + mode, async () => {
  const testnet = mode === 'lost response';
  const s = setup(mode, testnet);
  try {
    assert(!s.button('Sign and send SYS'));
    assert(s.text().includes(testnet ? 'tSYS' : 'SYS'));
    assert.equal(s.counts().opened, 0);
    const review = s.button('Review transaction');
    await Promise.all([review(), review()]);
    assert(s.text().includes(frameAddress));
    assert(s.text().includes('Maximum network fee'));
    assert.equal(s.counts().signed, 0);
    const confirm = s.button('Sign and send SYS');
    await Promise.all([confirm(), confirm()]);
    assert(s.text().includes(hash));
    assert.equal(s.text().includes('Transaction submitted'), mode === 'success');
    assert.equal(s.notices().length, mode === 'lost response' ? 1 : 0);
    assert(!s.button('Sign and send SYS') && !s.button('Review transaction'));
    await confirm();
    assert.deepEqual(s.urls, []);
    const view = s.button('View on Explorer');
    await view();
    assert.deepEqual(s.urls, [(testnet ? 'https://explorer.tanenbaum.io' : 'https://explorer.syscoin.org') + '/tx/' + hash]);
    s.button('Close')();
    await view();
    assert.equal(s.urls.length, 1);
    assert.deepEqual(s.backs, [true]);
    assert.deepEqual(s.counts(), { opened: 1, signed: 1, closed: 1, aborted: true });
  } finally { s.close(); }
});

test('funding view retains the verified Frame address and shortfall with no sign action', async () => {
  const s = setup('info', true);
  try {
    assert(s.text().includes('tSYS'));
    await s.button('Review transaction')();
    assert(s.text().includes('Shortfall') && s.text().includes(frameAddress) && s.text().includes('0.1 SYS'));
    assert(!s.button('Sign and send SYS'));
    s.button('Back')();
    assert.deepEqual(s.backs, [false]);
    assert.deepEqual(s.counts(), { opened: 1, signed: 0, closed: 1, aborted: true });
  } finally { s.close(); }
});

test('a late Frame preview is retired after Back, and blur invalidates a displayed confirmation', async () => {
  for (const mode of ['delayed', 'success'] as const) {
    const s = setup(mode);
    try {
      const opening = s.button('Review transaction')();
      if (mode === 'delayed') {
        s.event('hardwareBackPress');
        s.gate.resolve();
        await opening;
      } else {
        await opening;
        const confirm = s.button('Sign and send SYS');
        s.event('blur');
        await confirm();
      }
      assert.deepEqual(s.backs, [false]);
      assert.deepEqual(s.counts(), { opened: 1, signed: 0, closed: 1, aborted: true });
    } finally { s.close(); }
  }
});

test('recent Frame payments require fresh authentication after Close, offer status and explorer only, and retire on blur', async () => {
  const { screen, urls, handlers } = fixture(true);
  const visits: { signal: AbortSignal; auth: authentication.NativePrivateAuthenticationScope }[] = [];
  const gate = Promise.withResolvers<void>();
  const { accountId, address, networkId } = draft;
  const props = {
    account: { accountId, address, networkId }, accountLabel: 'Account 1', network: getNativeNetwork(networkId),
    assertOwner() {},
    async read(input: NativeNevmWalletAccount, signal: AbortSignal, current: () => void, auth: authentication.NativePrivateAuthenticationScope) {
      current();
      assert.equal(input, props.account);
      visits.push({ signal, auth });
      if (visits.length === 3) await gate.promise;
      return ['unknown', 'pending', 'included', 'reverted'].map((status, index) => ({
        id: index ? '0x' + String(index).repeat(64) : hash, sender: frameAddress, recipient: draft.payment.recipient,
        status, symbol: 'SYS', amount: '0.25', fee: index > 1 ? '0.001' : undefined, createdAt: 1700000000000,
      }));
    },
  };
  const render = () => screenElements(screen.render(props));
  const open = () => render().find(node => node.type === 'Button' && node.props.title === 'Recent Frame payments')!.props.onPress();
  const words = () => render().filter(node => node.type === 'Text').flatMap(node => node.children);
  try {
    assert(!words().includes(hash));
    assert.equal(visits.length, 0);
    await open();
    for (const visible of [frameAddress, draft.payment.recipient, '0.25', 'SYS', '0.001', hash, 'Pending',
      'Included · finality not checked', 'Reverted', 'Unknown', 'Check the transaction status before sending again.'])
      assert(words().includes(visible), visible);
    const buttons = render().filter(row => row.type === 'Button' && !row.props.disabled);
    assert.equal(buttons.length, 4);
    assert(buttons.every(button => button.props.title === 'View on Explorer'));
    const see = buttons[0]!.props.onPress;
    assert.equal(urls.length, 0);
    await see();
    assert.deepEqual(urls, ['https://explorer.syscoin.org/tx/' + hash]);
    render().find(row => row.type === 'Modal')!.props.onRequestClose();
    assert(visits[0]!.signal.aborted);
    assert(!words().includes(hash));
    await open();
    assert.notEqual(visits[1]!.auth, visits[0]!.auth);
    await see();
    assert.equal(urls.length, 1);
    handlers.get('blur')!();
    assert(visits[1]!.signal.aborted && !words().includes(hash));
    const delayed = open();
    handlers.get('blur')!();
    gate.resolve();
    await delayed;
    assert(visits[2]!.signal.aborted && !words().includes(hash));
  } finally { screen.close(); }
});
