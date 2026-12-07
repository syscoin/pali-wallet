import type { P2mrFreshFactory } from '../../../../source/wallet/freshP2mrCustody';
let installed: P2mrFreshFactory | undefined;
export function installFreshP2mrHost(create: P2mrFreshFactory) {
  installed = create;
  return () => {
    if (installed === create) installed = undefined;
  };
}
export const createNativeFreshP2mr: P2mrFreshFactory = (key, signal) => {
  if (!installed) throw Error('Fresh regtest payment signer is unavailable.');
  return installed(key, signal);
};
