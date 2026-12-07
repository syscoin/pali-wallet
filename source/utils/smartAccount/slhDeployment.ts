import { getAddress } from '../ethersV6Compat.ts';
import {
  SLH_DSA_PARAMETER_SET,
  SLH_DSA_SHAKE_PARAMETER_SET,
  type SLHDSAParameterSet,
} from '../slhDsa/constants.ts';

import { getPaliModuleAddress } from './contracts.ts';
import {
  PALI_INFRASTRUCTURE_METADATA_BY_ID,
  PALI_SLH_SHAKE_VALIDATOR_ADDRESS,
} from './deploymentMetadata.ts';

export function getSmartAccountSlhParameterSet(
  chainId: number,
  installedAddress?: string
): SLHDSAParameterSet {
  const configured = getPaliModuleAddress(chainId, 'slh-dsa');
  const address = getAddress(installedAddress ?? configured);
  if (
    address ===
    getAddress(PALI_INFRASTRUCTURE_METADATA_BY_ID.slhDsaValidator.address)
  )
    return SLH_DSA_PARAMETER_SET;
  if (
    address === getAddress(PALI_SLH_SHAKE_VALIDATOR_ADDRESS) &&
    address === getAddress(configured)
  )
    return SLH_DSA_SHAKE_PARAMETER_SET;
  throw new Error('Unrecognized SLH-DSA validator for this chain');
}

export function getSmartAccountSlhValidatorAddresses(
  chainId: number
): string[] {
  const configured = getPaliModuleAddress(chainId, 'slh-dsa');
  if (!configured) return [];
  getSmartAccountSlhParameterSet(chainId, configured);
  return [
    ...new Set(
      [
        configured,
        PALI_INFRASTRUCTURE_METADATA_BY_ID.slhDsaValidator.address,
      ].map((address) => getAddress(address))
    ),
  ];
}
