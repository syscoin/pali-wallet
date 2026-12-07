import { bindNativePrivateAuthentication, createNativePrivateAuthenticationScope, type NativePrivateAuthenticationScope } from '../../src/custody/privateAuthentication.ts';
/** Direct-runtime tests have no OS prompt; preserve their existing current-owner guard. */
export function createTestPrivateAuthentication(assertCurrent: () => void) {
  return bindNativePrivateAuthentication(createNativePrivateAuthenticationScope(), { assertCurrent, isPromptActive: () => false });
}

/** Queue fixtures own a stable request scope without an OS prompt. */
export function bindTestRequestAuthentication(scope: NativePrivateAuthenticationScope, assertCurrent: () => void) {
  return bindNativePrivateAuthentication(scope, { assertCurrent, isPromptActive: () => false });
}
