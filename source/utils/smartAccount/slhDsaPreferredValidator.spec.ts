import {
  SLH_DSA_PARAMETER_SET,
  SLH_DSA_SHAKE_PARAMETER_SET,
} from '../slhDsa/constants';

import { getPreferredInstalledSlhDsaValidator } from './modules';
import type { ISmartAccountMetadata } from '../../types/network';

const legacy = {
  address: '0x' + '11'.repeat(20),
  type: 'validator',
  id: 'slh-dsa',
  data: '0x',
  config: {
    keyId: 'legacy',
    parameterSet: SLH_DSA_PARAMETER_SET,
    pkSeed: '0x11',
    pkRoot: '0x11',
    signatureLimit: 1,
  },
} as const;
const shake = {
  ...legacy,
  address: '0x' + '22'.repeat(20),
  config: {
    ...legacy.config,
    parameterSet: SLH_DSA_SHAKE_PARAMETER_SET,
    keyId: 'shake',
  },
};
const metadata: ISmartAccountMetadata = {
  chainId: 1,
  contractVersion: 'v2',
  isDeployed: true,
  deploymentSalt: '0x',
  auth: { validator: legacy.address, data: '0x', module: 'slh-dsa' },
  installedModules: [shake, legacy],
};

it('keeps the active legacy validator when the new suite is installed first', () => {
  expect(getPreferredInstalledSlhDsaValidator(metadata, shake.address)).toBe(
    legacy
  );
  expect(
    getPreferredInstalledSlhDsaValidator(metadata, shake.address, {
      keyId: shake.config.keyId,
      activeOnly: true,
    })
  ).toBeUndefined();
});

it('prefers the configured suite among two active composite children and restores the named child', () => {
  const composite = {
    type: 'validator',
    id: 'composite',
    data: '0x',
    address: '0x' + '33'.repeat(20),
    config: { threshold: 1, childValidators: [legacy.address, shake.address] },
  } as const;
  const both: ISmartAccountMetadata = {
    ...metadata,
    auth: { module: 'composite', validator: composite.address, data: '0x' },
    installedModules: [
      legacy,
      shake,
      {
        ...composite,
        config: {
          ...composite.config,
          childValidators: [...composite.config.childValidators],
        },
      },
    ],
  };
  expect(getPreferredInstalledSlhDsaValidator(both, shake.address)).toBe(shake);
  expect(
    getPreferredInstalledSlhDsaValidator(both, shake.address, {
      keyId: legacy.config.keyId,
      activeOnly: true,
    })
  ).toBe(legacy);
});
