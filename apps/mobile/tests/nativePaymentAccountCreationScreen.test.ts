import assert from 'node:assert/strict';
import test from 'node:test';
import { screenElements, screenFixture } from './screenFixture.ts';

for (const [active, chooseEcdsa, expected, random, evm = false] of [
  [true, false, 'create',false], [true, true, 'create-legacy',false], [false, false, 'create',false], [true,false,'create-fresh-p2mr',true], [true,true,'create-legacy-evm',false,true],
] as const) test(`native Add Account uses the selected payment type (active=${active}, choose ECDSA=${chooseEcdsa}, EVM=${evm})`, async () => {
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
  const requests: { kind: string; label: string }[] = [];
  const catalogue = { revision: 5, accounts: [], active: { accountId: 'HDAccount:0', networkId: 'syscoin' } };
  const controller = { getSnapshot: () => catalogue, getContextRevision: () => 9, subscribe: () => () => {}, cancel() {},
    getP2MRPaymentActive: async () => active,
    execute: async (request: { kind: string; label: string }) => { requests.push(request); } };
  const props = { controller, p2mrAvailable: !evm, framesRequired: evm, legacyEvmAvailable: evm, freshRegtest:random, networkLabel: 'Syscoin', onBack() {} };
  const render = () => screenElements(screen.render(props));
  const header = () => screenElements(render().find(el => el.type === 'FlatList')!.props.ListHeaderComponent);
  try {
    header().find(el => el.type === 'Header')!.props.right.props.onPress();
    const choices = header().filter(el => el.type === 'Row');
    assert.equal(choices.length, 1);
    choices[0]!.props.onPress();
    render(); await new Promise(resolve => setImmediate(resolve));
    const radios = render().filter(el => el.props.accessibilityRole === 'radio');
    assert.equal(radios.length, 2);
    assert.equal(radios[0]!.props.accessibilityState.checked, true);
    assert.equal(!!radios[0]!.props.accessibilityState.disabled, false);
    if (evm) {
      const submit = render().find(el => el.type === 'Button')!;
      assert.equal(submit.props.disabled, true);
      submit.props.onPress();
      assert.equal(requests.length, 0);
    }
    if(random)render().find(el=>el.props.accessibilityRole==='checkbox')!.props.onPress();
    if (chooseEcdsa) radios[1]!.props.onPress();
    render().find(el => el.type === 'Input')!.props.onChangeText('Savings');
    render().find(el => el.type === 'Button')!.props.onPress();
    assert.equal(requests.length, 1);
    assert.equal(requests[0]!.kind, expected);
    assert.equal(requests[0]!.label, 'Savings');
  } finally { screen.close(); type.close(); }
});
