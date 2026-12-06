import { getAddress } from '../utils/ethersV6Compat.ts';

export type SmartAccountPreparationAuthenticator = Readonly<{
  config?: unknown;
  id?: string;
}>;
export type SmartAccountPreparationRequest = Readonly<{
  authenticator?: SmartAccountPreparationAuthenticator;
  initialAuthenticator?: SmartAccountPreparationAuthenticator;
  label?: string;
  policy?: Readonly<{ authenticator?: SmartAccountPreparationAuthenticator }>;
}>;
export type SmartAccountPreparationEcdsaConfig = Readonly<{
  owners: readonly string[];
  threshold: number;
}>;
export type SmartAccountPreparationTarget =
  | Readonly<{
      config: SmartAccountPreparationEcdsaConfig | undefined;
      id: 'ecdsa';
    }>
  | Readonly<{ id: 'slh-dsa' }>;

export class SmartAccountPreparationError extends Error {
  readonly code: 'PREPARE_FAILED' | 'COMPOSITE_UNSUPPORTED';

  constructor(code: SmartAccountPreparationError['code']) {
    super(code);
    this.name = 'SmartAccountPreparationError';
    this.code = code;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function requestedAliases(input: Record<string, unknown>): unknown[] {
  const aliases: unknown[] = [];
  if ('authenticator' in input) aliases.push(input.authenticator);
  if ('initialAuthenticator' in input) aliases.push(input.initialAuthenticator);
  if ('policy' in input) {
    if (!isRecord(input.policy))
      throw new SmartAccountPreparationError('PREPARE_FAILED');
    if ('authenticator' in input.policy)
      aliases.push(input.policy.authenticator);
  }
  return aliases;
}

function canonicalAuthenticator(
  aliases: unknown[]
): SmartAccountPreparationTarget | undefined {
  let selected: SmartAccountPreparationTarget | undefined;
  for (const alias of aliases) {
    if (!isRecord(alias))
      throw new SmartAccountPreparationError('PREPARE_FAILED');
    const target = resolveSmartAccountPreparationTarget(alias, {
      slhDsaSupported: true,
    });
    // The resolver returns a closed DTO with checksummed owners in signing order.
    if (selected && JSON.stringify(selected) !== JSON.stringify(target))
      throw new SmartAccountPreparationError('PREPARE_FAILED');
    selected = target;
  }
  return selected;
}

/** Admit a single canonical policy before either host can create an approval. */
export function validateSmartAccountPreparationRequest(
  input: unknown
): SmartAccountPreparationRequest {
  if (!isRecord(input))
    throw new SmartAccountPreparationError('PREPARE_FAILED');
  const { label } = input;
  if ('label' in input && typeof label !== 'string')
    throw new SmartAccountPreparationError('PREPARE_FAILED');
  const authenticator = canonicalAuthenticator(requestedAliases(input));
  return {
    ...(typeof label === 'string' ? { label } : {}),
    ...(authenticator ? { authenticator } : {}),
  };
}

/** Normal admission has already resolved aliases. An invalid UI request stays unsigned. */
export function getRequestedSmartAccountAuthenticator(
  request: SmartAccountPreparationRequest
): SmartAccountPreparationAuthenticator {
  try {
    const aliases = requestedAliases(request);
    if (!aliases.length) return { id: 'ecdsa' };
    if (aliases.length === 1) return isRecord(aliases[0]) ? aliases[0] : {};
    return canonicalAuthenticator(aliases) ?? {};
  } catch {
    // A malformed popup route can still render the invalid-request state.
    return {};
  }
}

/** Public target policy only. Credential acquisition and external-owner consent remain in the host. */
export function resolveSmartAccountPreparationTarget(
  selected: SmartAccountPreparationAuthenticator,
  { slhDsaSupported }: { slhDsaSupported: boolean }
): SmartAccountPreparationTarget {
  if (selected?.id === 'composite')
    throw new SmartAccountPreparationError('COMPOSITE_UNSUPPORTED');
  if (selected?.id === 'slh-dsa') {
    if (selected.config !== undefined || !slhDsaSupported)
      throw new SmartAccountPreparationError('PREPARE_FAILED');
    return Object.freeze({ id: 'slh-dsa' });
  }
  if (selected?.id !== 'ecdsa')
    throw new SmartAccountPreparationError('PREPARE_FAILED');
  if (selected.config === undefined)
    return Object.freeze({ id: 'ecdsa', config: undefined });
  const config = selected.config as {
    owners?: unknown;
    threshold?: unknown;
  } | null;
  if (!Array.isArray(config?.owners) || config.owners.length === 0)
    throw new SmartAccountPreparationError('PREPARE_FAILED');
  const owners = config.owners.map((owner: string) => getAddress(owner));
  const threshold = config.threshold === undefined ? 1 : config.threshold;
  if (
    typeof threshold !== 'number' ||
    !Number.isInteger(threshold) ||
    threshold < 1 ||
    threshold > owners.length ||
    new Set(owners).size !== owners.length
  )
    throw new SmartAccountPreparationError('PREPARE_FAILED');
  return Object.freeze({
    id: 'ecdsa',
    config: Object.freeze({ owners: Object.freeze(owners), threshold }),
  });
}

export type SmartAccountPreparationResult = Readonly<{
  address: string;
  chainId: `0x${string}`;
  installedValidator?: string;
}>;

export function projectSmartAccountPreparationResult(
  address: string,
  chainId: number,
  installedValidator?: string
): SmartAccountPreparationResult {
  return Object.freeze({
    address,
    chainId: `0x${chainId.toString(16)}`,
    ...(installedValidator === undefined ? {} : { installedValidator }),
  });
}
