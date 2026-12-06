import { encodeGuardianRecoveryInitData } from './account';
import { getPaliModuleAddress, PaliAuthenticatorModuleId } from './contracts';

export type PaliSmartAccountTemplateId = 'guardian-recovery';

export type PaliModuleInstallTemplate = {
  description: string;
  displayName: string;
  id: PaliSmartAccountTemplateId;
  modules: Array<{
    initData: string;
    module: PaliAuthenticatorModuleId;
    moduleAddress: string;
  }>;
};

export {
  getAvailablePaliModules,
  isSLHDSAOffscreenSignerSupported,
} from './capabilities';

export const createGuardianRecoveryTemplate = (params: {
  chainId: number;
  delaySeconds: number;
  expirationSeconds: number;
  guardians: string[];
  threshold: number;
}): PaliModuleInstallTemplate => ({
  description: 'Guardians can recover the account after a timelock.',
  displayName: 'Guardian recovery',
  id: 'guardian-recovery',
  modules: [
    {
      initData: encodeGuardianRecoveryInitData(params),
      module: 'guardian-recovery',
      moduleAddress: getPaliModuleAddress(params.chainId, 'guardian-recovery'),
    },
  ],
});
