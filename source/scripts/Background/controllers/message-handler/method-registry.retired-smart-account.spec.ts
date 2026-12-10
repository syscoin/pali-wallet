import { getMethodConfig, getUnrestrictedMethods } from './method-registry';

describe('Frames-only wallet method registry', () => {
  it.each([
    'wallet_prepareSmartAccount',
    'wallet_getSmartAccountModules',
    'wallet_requestSmartAccountModuleInstall',
    'wallet_requestSmartAccountModuleUninstall',
  ])('does not recognize retired method %s', (method) => {
    expect(getMethodConfig(method)).toBeFalsy();
    expect(getUnrestrictedMethods()).not.toContain(method);
  });

  it.each([
    'wallet_getCapabilities',
    'wallet_sendCalls',
    'wallet_getCallsStatus',
    'eth_getTransactionReceipt',
    'sys_sign',
    'sys_signSentryOperation',
  ])('keeps shared wallet method %s registered', (method) => {
    expect(getMethodConfig(method)).toBeDefined();
  });
});
