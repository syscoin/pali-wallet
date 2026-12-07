import type {
  ISmartAccountMetadata,
  SmartAccountExecutorModule,
  SmartAccountValidatorModule,
} from '../../types/network.ts';

export const getInstalledValidatorModule = <
  T extends SmartAccountValidatorModule
>(
  metadata: ISmartAccountMetadata,
  id: T['id']
): T | undefined =>
  metadata.installedModules?.find(
    (module): module is T => module.type === 'validator' && module.id === id
  );

export const getInstalledExecutorModule = <
  T extends SmartAccountExecutorModule
>(
  metadata: ISmartAccountMetadata,
  id: T['id']
): T | undefined =>
  metadata.installedModules?.find(
    (module): module is T => module.type === 'executor' && module.id === id
  );

export const listInstalledValidatorModules = (
  metadata: ISmartAccountMetadata
): SmartAccountValidatorModule[] =>
  (metadata.installedModules?.filter(
    (module) => module.type === 'validator'
  ) as SmartAccountValidatorModule[]) || [];

/**
 * Address-keyed lookup that works for both builtin and custom validators
 * (custom modules have no stable registry id, only an address).
 */
export const getInstalledValidatorModuleByAddress = (
  metadata: ISmartAccountMetadata,
  address: string
): SmartAccountValidatorModule | undefined =>
  metadata.installedModules?.find(
    (module): module is SmartAccountValidatorModule =>
      module.type === 'validator' &&
      module.address.toLowerCase() === address.toLowerCase()
  );

export function getActiveSlhDsaSigner(metadata?: ISmartAccountMetadata | null) {
  if (!metadata?.auth?.validator) return;
  const active = getInstalledValidatorModuleByAddress(
    metadata,
    metadata.auth.validator
  );
  if (active?.id === 'slh-dsa')
    return { config: active.config, required: true };
  if (active?.id !== 'composite') return;
  for (const address of active.config.childValidators) {
    const child = getInstalledValidatorModuleByAddress(metadata, address);
    if (child?.id === 'slh-dsa') {
      return {
        config: child.config,
        required:
          active.config.threshold === active.config.childValidators.length,
      };
    }
  }
}

export function getPreferredInstalledSlhDsaValidator(
  metadata: ISmartAccountMetadata | null | undefined,
  preferredAddress: string,
  { keyId, activeOnly = false }: { activeOnly?: boolean; keyId?: string } = {}
) {
  if (!metadata) return;
  const candidates = listInstalledValidatorModules(metadata).filter(
    (
      module
    ): module is Extract<SmartAccountValidatorModule, { id: 'slh-dsa' }> =>
      module.id === 'slh-dsa' &&
      (keyId === undefined || module.config.keyId === keyId)
  );
  const active = metadata.auth?.validator
    ? getInstalledValidatorModuleByAddress(metadata, metadata.auth.validator)
    : undefined;
  const activeAddresses =
    active?.id === 'composite'
      ? active.config.childValidators.map((address) => address.toLowerCase())
      : active
      ? [active.address.toLowerCase()]
      : [];
  const activeCandidates = candidates.filter((module) =>
    activeAddresses.includes(module.address.toLowerCase())
  );
  const eligible =
    activeOnly || activeCandidates.length ? activeCandidates : candidates;
  return (
    eligible.find(
      (module) =>
        module.address.toLowerCase() === preferredAddress.toLowerCase()
    ) ?? (eligible.length === 1 ? eligible[0] : undefined)
  );
}
