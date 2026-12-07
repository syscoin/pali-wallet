import { isOperationAuthenticationCancellation } from '../src/core/operationAuthentication.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenElements, screenFixture } from './screenFixture.ts';
import * as privateAuthentication from '../src/custody/privateAuthentication.ts';
import { allowsPrivateAuthenticationInterruption } from '../src/screens/privateAuthenticationLifecycle.ts';
import * as importedAccounts from '../src/custody/importedAccounts.ts';

const components = (names: string[]) => Object.fromEntries(names.map(name => [name, name]));
function environment() {
  const listeners = new Set<(state: string) => void>();
  const native = {
    ...components(['KeyboardAvoidingView', 'View', 'Modal']),
    AppState: { currentState: 'active', addEventListener(_event: string, callback: (state: string) => void) {
      listeners.add(callback); return { remove() { listeners.delete(callback); } };
    } },
    BackHandler: { addEventListener: () => ({ remove() {} }) }, Keyboard: { dismiss() {} },
    Platform: { OS: 'ios' }, StyleSheet: { create: (value: unknown) => value },
  };
  return {
    ports: {
      'react-native': native, 'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
      '../ui': { ...components(['Button', 'Card', 'Header', 'Icon', 'Notice', 'PaliMark', 'Row', 'Screen', 'Text']), colors: {}, styles: {} },
      './IdleActivityBoundary': { IdlePressable: 'IdlePressable', IdleTextInput: 'IdleTextInput' },
      '../platform/useBiometricPresentation': { useBiometricPresentation: () => ({ label: 'biometrics', icon: 'fingerprint' }) },
      './usePinErrorFeedback': { usePinErrorFeedback: () => ({ style: {}, shaking: false, clear() {} }) },
      '../core/biometricPresentation': { genericBiometrics: { label: 'biometrics', icon: 'fingerprint' } },
      './PinEntry': { PinField: 'PinField' }, './BackupPasswordField': { BackupPasswordField: 'FilePassword' },
    },
    background() { native.AppState.currentState = 'background'; [...listeners].forEach(callback => callback('background')); },
    change(state: string) { native.AppState.currentState = state; [...listeners].forEach(callback => callback(state)); },
  };
}
function find(tree: unknown, type: unknown, label?: string) {
  const value = screenElements(tree).find(node => node.type === type && (!label || node.props.label === label || node.props.title === label));
  assert(value, `Missing ${String(type)} ${label ?? ''}`); return value;
}

for (const cancel of [false, true]) test(`key import submits only its reviewed key and owned authentication scope (${cancel ? 'Back cancels' : 'success'})`, async () => {
  const env = environment(), held = Promise.withResolvers<void>();
  let imported = 0, cancelled = 0;
  let submitted: { input: importedAccounts.NativeImportRequest; signal: AbortSignal; authentication: privateAuthentication.NativePrivateAuthenticationScope } | undefined;
  const f = screenFixture(new URL('../src/screens/NativeImport.tsx', import.meta.url), 'NativeImport', {
    ...env.ports, '../custody/importedAccounts': importedAccounts, '../custody/privateAuthentication': privateAuthentication,
    './privateAuthenticationLifecycle': { allowsPrivateAuthenticationInterruption },
    '../core/operationAuthentication': { isOperationAuthenticationCancellation },
    '../platform/localization': { useNativeTranslation: () => ({ t: (key: string) => key }) },
    '../core/utxoAddresses': { UTXO_IMPORT_LABELS: {}, UTXO_IMPORT_TYPES: [] },
  }, { AbortController });
  const props = { imports: {
    previewUtxo() { assert.fail('EVM key review does not request UTXO discovery'); },
    async submit(input: importedAccounts.NativeImportRequest, context: number, catalogue: number, signal: AbortSignal, authentication: privateAuthentication.NativePrivateAuthenticationScope) {
      assert.equal(context, 4); assert.equal(catalogue, 8); submitted = { input, signal, authentication }; await held.promise;
    }, cancel() { cancelled++; },
  }, contextRevision: 4, catalogueRevision: 8, networkLabel: 'Ethereum', utxo: false, onImported() { imported++; }, onBack() {}, onSubmitStart() {}, onSubmitEnd() {} };
  const render = () => f.render(props);
  try {
    let tree = render();
    const inputs = screenElements(tree).filter(node => node.type === 'IdleTextInput');
    inputs.find(node => node.props.accessibilityLabel === 'mobile.accounts.accountName')!.props.onChangeText('Imported');
    inputs.find(node => node.props.accessibilityLabel === 'mobile.importAccount.evmKey')!.props.onChangeText('0x' + '11'.repeat(32));
    tree = render(); find(tree, 'Button', 'mobile.importAccount.review').props.onPress();
    tree = render(); screenElements(tree).find(node => node.props.accessibilityRole === 'checkbox')!.props.onPress();
    tree = render(); assert.equal(screenElements(tree).some(node => node.type === 'PinField'), false);
    const sending = find(tree, 'Button', 'mobile.importAccount.import').props.onPress();
    assert(submitted); assert.equal(submitted.input.label, 'Imported'); assert.equal(submitted.signal.aborted, false);
    if (cancel) find(render(), 'Header').props.onBack();
    assert.equal(submitted.signal.aborted, cancel); held.resolve(); await sending;
    assert.equal(imported, cancel ? 0 : 1); assert.equal(cancelled, cancel ? 1 : 0);
    assert.equal(submitted.signal.aborted, true);
  } finally { held.resolve(); f.close(); }
});
