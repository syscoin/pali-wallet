import { getAddress, keccak256 } from '../ethersV6Compat';
import {
  SLH_DSA_PARAMETER_SET as sha2,
  SLH_DSA_SHAKE_PARAMETER_SET as shake,
  getSLHDSAKeyId,
} from '../slhDsa/constants';

import {
  buildHydratedSLHDSAAuthenticator,
  buildSLHDSAAuthenticator,
} from './authenticators';
import { getPaliModuleRegistryEntry } from './contracts';
import { PALI_SLH_SHAKE_DEPLOYMENT } from './deployment';
import {
  PALI_INFRASTRUCTURE_METADATA_BY_ID,
  PALI_SLH_SHAKE_VALIDATOR_ADDRESS,
} from './deploymentMetadata';
import {
  getSmartAccountSlhParameterSet,
  getSmartAccountSlhValidatorAddresses,
} from './slhDeployment';

const legacy = getAddress(
  PALI_INFRASTRUCTURE_METADATA_BY_ID.slhDsaValidator.address
);
const candidate = getAddress(PALI_SLH_SHAKE_VALIDATOR_ADDRESS);
const publicKey = {
  pkRoot: '0x' + '01'.repeat(16) + '00'.repeat(16),
  pkSeed: '0x' + '02'.repeat(16) + '00'.repeat(16),
};

it('preserves deployed suites until the candidate is configured for the chain', () => {
  for (const chainId of [57057, 5757]) {
    expect(getSmartAccountSlhParameterSet(chainId)).toBe(sha2);
    expect(getSmartAccountSlhValidatorAddresses(chainId)).toEqual([legacy]);
    expect(() => getSmartAccountSlhParameterSet(chainId, candidate)).toThrow();
  }
});

it('selects new keys by deployment and restores old keys by installed address', () => {
  const chainId = 123456789;
  const addresses = getPaliModuleRegistryEntry('slh-dsa').addresses;
  addresses[chainId] = candidate;
  try {
    expect(getSmartAccountSlhParameterSet(chainId)).toBe(shake);
    expect(getSmartAccountSlhValidatorAddresses(chainId)).toEqual([
      candidate,
      legacy,
    ]);
    for (const [address, parameterSet] of [
      [legacy, sha2],
      [candidate, shake],
    ] as const) {
      const hydrated = buildHydratedSLHDSAAuthenticator({
        chainId,
        validatorAddress: address,
        ...publicKey,
      });
      expect(hydrated.auth.validator).toBe(address);
      expect(hydrated.metadata.installedModules?.[0]?.config).toMatchObject({
        parameterSet,
        keyId: getSLHDSAKeyId({ parameterSet, ...publicKey }),
      });
      expect(() =>
        buildSLHDSAAuthenticator({
          chainId,
          validatorAddress: address,
          config: {
            ...publicKey,
            keyId: '',
            signatureLimit: 100,
            parameterSet: parameterSet === sha2 ? shake : sha2,
          },
        })
      ).toThrow('parameter sets disagree');
    }
    expect(() =>
      getSmartAccountSlhParameterSet(chainId, '0x' + 'ab'.repeat(20))
    ).toThrow();
  } finally {
    delete addresses[chainId];
  }
});

it('binds the built SHAKE adapter into the validator constructor', () => {
  const { validator, verifier } = PALI_SLH_SHAKE_DEPLOYMENT;
  expect(keccak256('0x' + verifier.deployCalldata.slice(66))).toBe(
    '0xe65da1fefd72e7d00057e996e1af555636ec5ee810bbc831fe371421ddfc8780'
  );
  expect(
    validator.deployCalldata.endsWith(
      verifier.address.slice(2).toLowerCase() +
        verifier.runtimeCodeHash.slice(2)
    )
  ).toBe(true);
  expect(getAddress(validator.address)).toBe(candidate);
  expect(candidate).not.toBe(legacy);
});
