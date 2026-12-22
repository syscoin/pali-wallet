import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { SMART_ACCOUNT_PAYER_BUDGET_EXCEEDED } from '../../../source/shared/smartAccountFeeQuote.ts';
import { readNativeP2MRPaymentActive, readWatchP2MRPaymentActive } from '../src/core/utxoReadSession.ts';
import * as p2mrPublication from '../../../source/shared/p2mrPublication.ts';
import * as recoveryPhrase from '../../../source/shared/recoveryPhrase.ts';

const hookPaths: Record<string, string> = {
  './useNativeP2MRPublication': '../src/screens/useNativeP2MRPublication.ts',
  '../../../../source/shared/useP2MRAddressPublication': '../../../source/shared/useP2MRAddressPublication.ts',
  '../../../../source/shared/usePaymentAccountType': '../../../source/shared/usePaymentAccountType.ts',
};
const paymentHookCode = new Map<string, string>();
let smartSubmissionLeaveCode: string | undefined;

/** Leaf tests retain their native event ports; the real host has its own tests. */
export function walletUiFixture(name: string, ports: Record<string, any>): Record<string, unknown> | undefined {
  if (name === '../custody/nevmHistoryStore' && !Object.hasOwn(ports, name)) return { nativeNevmHistoryStore: undefined };
  if (name === '../custody/nativeCompactStore.ts') {
    const nativeCompactStore = () => ({ update: () => { throw Error('Unexpected payment journal use in UI fixture'); } });
    return { nativeCompactStore, nativePaymentWatchStore: nativeCompactStore() };
  }
  if (name === './src/platform/http' && !Object.hasOwn(ports, name)) return { walletFetch: async () => { throw new Error('No wallet HTTP fixture'); } };
  if ((name === '../core/utxoReadSession' || name === './src/core/utxoReadSession') && !Object.hasOwn(ports, name)) return { readNativeP2MRPaymentActive, readWatchP2MRPaymentActive };
  if (name === '../../../../source/shared/p2mrPublication') return p2mrPublication;
  const path = hookPaths[name];
  if (path && Object.keys(ports[name] ?? {}).length === 0) {
    if (!paymentHookCode.has(path)) paymentHookCode.set(path, ts.transpileModule(
      readFileSync(new URL(path, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
    ).outputText);
    const exports = {};
    runInNewContext(paymentHookCode.get(path)!, { exports, AbortController, setInterval, clearInterval,
      require: (key: string) => walletUiFixture(key, ports) ?? ports[key] });
    return exports;
  }
  if (name === '../../../../source/shared/recoveryPhrase') return recoveryPhrase;
  if (name === './SecretQr' && !Object.hasOwn(ports, name))
    return { SecretQrReveal: 'SecretQrReveal', SecretScanButton: 'SecretScanButton', SecretQrScanner: 'SecretQrScanner' };
  if (name === '../platform/cameraPermission' && !Object.hasOwn(ports, name))
    return { isCameraPermissionPromptActive: () => false };
  if (name === '../../../../source/shared/smartAccountFeeQuote.ts')
    return { SMART_ACCOUNT_PAYER_BUDGET_EXCEEDED };
  if (name === '../ui/WalletBackHandler' || name === './src/ui/WalletBackHandler')
    return { get WalletBackHandler() { return ports['react-native'].BackHandler; } };
  if (name === '../ui/WalletModal' || name === './src/ui/WalletModal')
    return { WalletModal: ports['react-native'].Modal ?? 'Modal', WalletModalHost: 'WalletModalHost' };
  if (name === './SubmissionLeavePrompt' && !Object.hasOwn(ports, name)) return { SubmissionLeavePrompt: 'SubmissionLeavePrompt' };
  if (name === './useSmartAccountSubmissionLeave') {
    smartSubmissionLeaveCode ??= ts.transpileModule(
      readFileSync(new URL('../src/screens/useSmartAccountSubmissionLeave.ts', import.meta.url), 'utf8'),
      { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
    ).outputText;
    const exports = {};
    runInNewContext(smartSubmissionLeaveCode, { exports, require: () => ports.react });
    return exports;
  }
  return undefined;
}
