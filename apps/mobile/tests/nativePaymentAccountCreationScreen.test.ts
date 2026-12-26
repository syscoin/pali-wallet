import assert from 'node:assert/strict';
import test from 'node:test';
import { screenElements, screenFixture } from './screenFixture.ts';

for (const [active, evm, legacy] of [
  [true, false], [false, false], ['unavailable', false], [true, true], [false, false, 0], [false, false, 7],
] as const) test(`native Add Account keeps phrase UTXO and explicit legacy EVM distinct (status=${active}, EVM=${evm}, legacy=${legacy})`, async () => {
  const type = screenFixture(new URL('../../../source/shared/usePaymentAccountType.ts', import.meta.url), 'usePaymentAccountType', {}, { AbortController });
  const ui = Object.fromEntries(['Button', 'Card', 'Header', 'IconButton', 'Notice', 'Row', 'Screen', 'Text'].map(name => [name, name]));
  const native = { FlatList: 'FlatList', View: 'View', Keyboard: { dismiss() {} }, KeyboardAvoidingView: 'KeyboardAvoidingView',
    Platform: { OS: 'ios' }, StyleSheet: { create: (value: unknown) => value },
    BackHandler: { addEventListener: () => ({ remove() {} }) } };
  const screen = screenFixture(new URL('../src/screens/NativeAccounts.tsx', import.meta.url), 'NativeAccounts', {
    '../../../../source/shared/usePaymentAccountType': { usePaymentAccountType: type.render },
    'react-native': native, 'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    '../ui': { ...ui, colors: {}, styles: {} }, './IdleActivityBoundary': { IdleTextInput: 'Input', IdlePressable: 'Pressable' },
  });
  const requests: { kind: string; label: string; index?: number }[] = [];
  const catalogue = { revision: 5, accounts: [], active: { accountId: 'HDAccount:0', networkId: 'syscoin' } };
  let activationReads = 0;
  const controller = { getSnapshot: () => catalogue, getContextRevision: () => 9, subscribe: () => () => {}, cancel() {},
    getP2MRPaymentActive: async () => {
      activationReads++;
      if (active === 'unavailable') throw Error('backend unavailable');
      return active;
    },
    execute: async (request: { kind: string; label: string }) => { requests.push(request); } };
  const props = { controller, p2mrAvailable: !evm, framesRequired: evm, legacyEvmAvailable: evm, networkLabel: 'Syscoin', onBack() {} };
  const render = () => screenElements(screen.render(props));
  const header = () => screenElements(render().find(el => el.type === 'FlatList')!.props.ListHeaderComponent);
  try {
    header().find(el => el.type === 'Header')!.props.right.props.onPress();
    const choices = header().filter(el => el.type === 'Row');
    assert.equal(choices.length, 1);
    choices[0]!.props.onPress();
    render(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(activationReads, evm ? 0 : 1);
    const radios = render().filter(el => el.props.accessibilityRole === 'radio');
    assert.equal(render().filter(el => el.props.accessibilityRole === 'checkbox').length, 0);
    if (evm) {
      assert.equal(radios.length, 2);
      assert.equal(radios[0]!.props.accessibilityState.checked, true);
      const submit = render().find(el => el.type === 'Button')!;
      assert.equal(submit.props.disabled, true);
      submit.props.onPress();
      assert.equal(requests.length, 0);
      radios[1]!.props.onPress();
    } else {
      assert.equal(radios.length, 2);
      assert.equal(radios[0]!.props.accessibilityState.checked, true);
    }
    if (legacy !== undefined) radios[1]!.props.onPress();
    render().find(el => el.type === 'Input')!.props.onChangeText('Savings');
    if (legacy !== undefined) {
      const index = () => render().find(el => el.type === 'Input' && el.props.keyboardType === 'number-pad')!;
      assert.equal(index().props.value,'0');
      assert.equal(render().find(el => el.type === 'Button')!.props.disabled,false);
      if (legacy !== 0) {
        for (const invalid of ['', '2147483648','1.5','-1']) {
          index().props.onChangeText(invalid);
          const submit = render().find(el => el.type === 'Button')!;
          assert.equal(submit.props.disabled,true);
          submit.props.onPress();
          assert.equal(requests.length,0);
        }
        index().props.onChangeText(String(legacy));
      }
      assert.equal(render().find(el => el.type === 'Button')!.props.disabled,false);
    }
    render().find(el => el.type === 'Button')!.props.onPress();
    assert.equal(requests.length, 1);
    assert.equal(requests[0]!.kind, evm ? 'create-legacy-evm' : legacy !== undefined ? 'restore-legacy-syscoin' : 'create');
    assert.equal(requests[0]!.label, 'Savings');
    if (legacy !== undefined) assert.equal(requests[0]!.index,legacy);
  } finally { screen.close(); type.close(); }
});
