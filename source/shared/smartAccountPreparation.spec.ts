import { getAddress } from '../utils/ethersV6Compat';

import {
  getRequestedSmartAccountAuthenticator,
  projectSmartAccountPreparationResult,
  resolveSmartAccountPreparationTarget,
  SmartAccountPreparationError,
  validateSmartAccountPreparationRequest,
} from './smartAccountPreparation';

const owner = '0x1111111111111111111111111111111111111111';
const otherOwner = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const resolve = (
  selected: Parameters<typeof resolveSmartAccountPreparationTarget>[0],
  slhDsaSupported = true
) => resolveSmartAccountPreparationTarget(selected, { slhDsaSupported });

it('defaults only an omitted authenticator and canonicalizes each supported alias', () => {
  expect(validateSmartAccountPreparationRequest({})).toEqual({});
  expect(getRequestedSmartAccountAuthenticator({})).toEqual({ id: 'ecdsa' });
  const authenticator = { id: 'slh-dsa' };
  for (const request of [
    { authenticator },
    { initialAuthenticator: authenticator },
    { policy: { authenticator } },
  ]) {
    expect(
      validateSmartAccountPreparationRequest({ label: 'Desk', ...request })
    ).toEqual({ label: 'Desk', authenticator });
    expect(getRequestedSmartAccountAuthenticator(request)).toEqual(
      authenticator
    );
  }
});

it('accepts equivalent policies across aliases after normalizing addresses and threshold', () => {
  const first = { id: 'ecdsa', config: { owners: [otherOwner, owner] } };
  const equivalent = {
    id: 'ecdsa',
    config: { owners: [getAddress(otherOwner), owner], threshold: 1 },
  };
  const request = {
    authenticator: first,
    initialAuthenticator: equivalent,
    policy: { authenticator: first },
  };
  const canonical = validateSmartAccountPreparationRequest(request);
  expect(canonical).toEqual({ authenticator: equivalent });
  expect(getRequestedSmartAccountAuthenticator(request)).toEqual(equivalent);
  first.config.owners.reverse();
  expect(canonical.authenticator).toEqual(equivalent);
});

it('rejects different methods, owners, thresholds or signing order before either host can use a policy', () => {
  const policy = {
    id: 'ecdsa',
    config: { owners: [owner, otherOwner], threshold: 1 },
  };
  for (const conflict of [
    { id: 'slh-dsa' },
    { id: 'ecdsa' },
    { id: 'ecdsa', config: { owners: [owner] } },
    { id: 'ecdsa', config: { owners: [owner, otherOwner], threshold: 2 } },
    { id: 'ecdsa', config: { owners: [otherOwner, owner] } },
  ]) {
    for (const request of [
      { authenticator: policy, initialAuthenticator: conflict },
      { initialAuthenticator: policy, policy: { authenticator: conflict } },
      { authenticator: conflict, policy: { authenticator: policy } },
    ]) {
      expect(() => validateSmartAccountPreparationRequest(request)).toThrow(
        'PREPARE_FAILED'
      );
      expect(() =>
        resolve(getRequestedSmartAccountAuthenticator(request))
      ).toThrow('PREPARE_FAILED');
    }
  }
});

it('keeps default ECDSA separate from an explicit owner/threshold target', () => {
  expect(resolve({ id: 'ecdsa' })).toEqual({ id: 'ecdsa', config: undefined });
  const config = { owners: [otherOwner, owner] };
  const target = resolve({ id: 'ecdsa', config });
  expect(target).toEqual({
    id: 'ecdsa',
    config: { owners: [getAddress(otherOwner), owner], threshold: 1 },
  });
  if (target.id !== 'ecdsa' || !target.config)
    throw new Error('Invalid fixture target');
  expect(Object.isFrozen(target)).toBe(true);
  expect(Object.isFrozen(target.config)).toBe(true);
  expect(Object.isFrozen(target.config.owners)).toBe(true);
  config.owners.reverse();
  expect(target.config.owners).toEqual([getAddress(otherOwner), owner]);
  expect(
    resolve({
      id: 'ecdsa',
      config: { owners: [owner, otherOwner], threshold: 2 },
    })
  ).toEqual({
    id: 'ecdsa',
    config: { owners: [owner, getAddress(otherOwner)], threshold: 2 },
  });
});

it.each([
  null,
  {},
  [],
  { owners: [] },
  { owners: 'invalid' },
  { owners: null },
])('does not default an explicitly malformed ECDSA config: %p', (config) => {
  expect(() => resolve({ id: 'ecdsa', config })).toThrow('PREPARE_FAILED');
});

it.each([0, -1, 2, 1.5, '1', null, true])(
  'retains ECDSA threshold validation: %p',
  (threshold) => {
    expect(() =>
      resolve({ id: 'ecdsa', config: { owners: [owner], threshold } })
    ).toThrow('PREPARE_FAILED');
  }
);

it('rejects normalized duplicate owners and preserves address validation before acquisition', () => {
  expect(() =>
    resolve({
      id: 'ecdsa',
      config: { owners: [otherOwner, getAddress(otherOwner)], threshold: 2 },
    })
  ).toThrow('PREPARE_FAILED');
  expect(() =>
    resolve({ id: 'ecdsa', config: { owners: ['invalid-address'] } })
  ).toThrow();
});

it.each([{}, { config: null }, { config: { publicKey: {} } }])(
  'rejects an explicit on-chain passkey in any supported request shape',
  (options) => {
    const unsupported = { id: 'p256-webauthn', ...options };
    for (const request of [
      { authenticator: unsupported },
      { initialAuthenticator: unsupported },
      { policy: { authenticator: unsupported } },
      {
        authenticator: { id: 'ecdsa' },
        policy: { authenticator: unsupported },
      },
    ]) {
      expect(() =>
        resolve(getRequestedSmartAccountAuthenticator(request))
      ).toThrow('PREPARE_FAILED');
    }
  }
);

it.each([null, false, 0, {}, []])(
  'rejects a non-string account label before approval: %p',
  (label) => {
    expect(() => validateSmartAccountPreparationRequest({ label })).toThrow(
      'PREPARE_FAILED'
    );
  }
);

it('admits a wallet-managed SLH signer only when supported', () => {
  expect(resolve({ id: 'slh-dsa' })).toEqual({ id: 'slh-dsa' });
  expect(() => resolve({ id: 'slh-dsa' }, false)).toThrow('PREPARE_FAILED');
});

it.each([
  null,
  false,
  0,
  '',
  {},
  [],
  { keyId: 'remote-key', pkSeed: 'remote-seed', pkRoot: 'remote-root' },
])('rejects caller-provided SLH signer configuration: %p', (config) => {
  expect(() => resolve({ id: 'slh-dsa', config })).toThrow('PREPARE_FAILED');
});

it('retains the distinct composite unsupported error and generic unknown/missing-id error', () => {
  expect(() => resolve({ id: 'composite' })).toThrow('COMPOSITE_UNSUPPORTED');
  for (const selected of [{}, { id: 'custom' }, { id: 'future-validator' }])
    expect(() => resolve(selected)).toThrow(SmartAccountPreparationError);
});

it('projects only the exact lazy-bootstrap or adopted-validator public result', () => {
  const lazy = projectSmartAccountPreparationResult(owner, 5700);
  expect(lazy).toEqual({ address: owner, chainId: '0x1644' });
  expect(Object.hasOwn(lazy, 'installedValidator')).toBe(false);
  const adopted = projectSmartAccountPreparationResult(owner, 5700, otherOwner);
  expect(adopted).toEqual({
    address: owner,
    chainId: '0x1644',
    installedValidator: otherOwner,
  });
  expect(Object.keys(adopted)).toEqual([
    'address',
    'chainId',
    'installedValidator',
  ]);
});
