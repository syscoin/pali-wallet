import { AddressZero, getAddress } from '../ethersV6Compat.ts';
import {
  SLH_DSA_SIGNATURE_LIMIT,
  assertSmartAccountSlhProfile,
  getSLHDSAKeyId,
} from '../slhDsa/constants.ts';

import {
  encodeEcdsaValidatorInitData,
  encodeSLHDSAValidatorInitData,
  getConfiguredAuthenticatorAddress,
  type PaliAuthConfig,
} from './account.ts';
import type {
  ISmartAccountMetadata,
  SmartAccountEcdsaConfig,
  SmartAccountSLHDSAConfig,
} from '../../types/network.ts';

export type SmartAccountAuthenticatorBuildResult = {
  auth: PaliAuthConfig;
  metadata: Partial<ISmartAccountMetadata>;
};

export const buildECDSAAuthenticator = ({
  chainId,
  config,
}: {
  chainId: number;
  config: SmartAccountEcdsaConfig;
}): SmartAccountAuthenticatorBuildResult => {
  const validator = getAddress(
    getConfiguredAuthenticatorAddress(chainId, 'ecdsa')
  );
  const owners = config.owners.map((owner) => getAddress(owner));
  if (owners.includes(AddressZero)) throw new Error('Invalid ECDSA owner');
  const data = encodeEcdsaValidatorInitData(owners, config.threshold);
  return {
    auth: { data, module: 'ecdsa', validator },
    metadata: {
      installedModules: [
        {
          address: validator,
          config: { owners, threshold: config.threshold },
          data,
          id: 'ecdsa',
          type: 'validator',
        },
      ],
    },
  };
};

export const buildSLHDSAAuthenticator = ({
  chainId,
  config,
}: {
  chainId: number;
  config: SmartAccountSLHDSAConfig;
}): SmartAccountAuthenticatorBuildResult => {
  assertSmartAccountSlhProfile(config);
  const validator = getConfiguredAuthenticatorAddress(chainId, 'slh-dsa');
  const data = encodeSLHDSAValidatorInitData(config);

  return {
    auth: {
      data,
      module: 'slh-dsa',
      validator,
    },
    metadata: {
      installedModules: [
        {
          address: getAddress(validator),
          config,
          data,
          id: 'slh-dsa',
          type: 'validator',
        },
      ],
    },
  };
};

export const buildHydratedSLHDSAAuthenticator = ({
  chainId,
  pkRoot,
  pkSeed,
}: {
  chainId: number;
  pkRoot: string;
  pkSeed: string;
}): SmartAccountAuthenticatorBuildResult =>
  buildSLHDSAAuthenticator({
    chainId,
    config: {
      keyId: getSLHDSAKeyId({ pkRoot, pkSeed }),
      parameterSet: 'SLH-DSA-SHA2-128-24',
      pkRoot,
      pkSeed,
      signatureLimit: SLH_DSA_SIGNATURE_LIMIT,
    },
  });
