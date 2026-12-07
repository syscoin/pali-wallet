import { Wallet } from 'ethers/wallet';

import { defaultAbiCoder } from '../ethersV6Compat';
import { SLH_DSA_SIGNATURE_LENGTH } from '../slhDsa/constants';

import { encodeEcdsaValidatorInitData } from './account';
import {
  signSmartAccountActionHash,
  canSignSmartAccountActionHash,
  getSmartAccountSigningPlan,
  SmartAccountExternalSignatureRequired,
  type SmartAccountAuthenticatorPorts,
} from './authenticatorDispatch';
import { signSmartAccountActionHash as extensionSign } from './execution';
import { signSmartAccountEcdsaOperation } from './signOperation';
import {
  isPaliSignableValidator,
  isPaliValidatorAlgorithmSupported,
} from './validatorSignability';
import type {
  ISmartAccountMetadata,
  KeyringAccountType,
} from '../../types/network';

const slhSignature = '0x' + 'ab'.repeat(SLH_DSA_SIGNATURE_LENGTH);
const digest = `0x${'12'.repeat(32)}`;
const signers = [
  new Wallet('0x' + '21'.repeat(32)),
  new Wallet('0x' + '22'.repeat(32)),
];
const owners = signers.map((signer) => signer.address);
const validators = {
  ecdsa: `0x${'31'.repeat(20)}`,
  composite: `0x${'33'.repeat(20)}`,
  slh: `0x${'34'.repeat(20)}`,
  custom: `0x${'35'.repeat(20)}`,
};
const signatures = signers.map(
  (signer) => signer.signingKey.sign(digest).serialized
);
const localOwners = owners.map((address, id) => ({
  address,
  id,
  type: 'HDAccount' as KeyringAccountType,
}));
function metadata(threshold = 1): ISmartAccountMetadata {
  const data = encodeEcdsaValidatorInitData(owners, threshold);
  return {
    chainId: 57057,
    isDeployed: true,
    auth: { module: 'ecdsa', validator: validators.ecdsa, data },
    installedModules: [
      {
        id: 'ecdsa',
        type: 'validator',
        address: validators.ecdsa,
        data,
        config: { owners, threshold },
      },
    ],
  } as ISmartAccountMetadata;
}
function composite(
  children = [validators.slh, validators.ecdsa],
  threshold = 2
): ISmartAccountMetadata {
  const value = metadata();
  value.auth = {
    module: 'composite',
    validator: validators.composite,
    data: '0x',
  };
  value.installedModules!.push(
    {
      id: 'slh-dsa',
      type: 'validator',
      address: validators.slh,
      config: {
        keyId: 'test-key',
        parameterSet: 'SLH-DSA-SHA2-128-24',
        pkRoot: '0x' + 'aa'.repeat(32),
        pkSeed: '0x' + 'bb'.repeat(32),
        signatureLimit: 100,
      },
    } as never,
    {
      id: 'composite',
      type: 'validator',
      address: validators.composite,
      config: { childValidators: children, threshold },
    }
  );
  return value;
}
const absent = (): SmartAccountAuthenticatorPorts => ({
  ecdsa: null,
  slhDsa: null,
});

it('collects threshold owners without overlapping custody and stops after a rejected owner', async () => {
  let active = false;
  const visited: number[] = [];
  const signActionHash = jest.fn(async ({ owner }: any) => {
    if (active) throw new Error('BUSY');
    active = true;
    visited.push(owner.id);
    await Promise.resolve();
    active = false;
    return signatures[owner.id];
  });
  const request = {
    smartAccount: metadata(2),
    actionHash: digest,
    assertBeforeAuthentication: async () => undefined,
    authenticatorContexts: { ecdsa: { localOwners, signActionHash } },
  };
  await extensionSign(request);
  expect(visited).toEqual([0, 1]);
  signActionHash.mockClear();
  signActionHash.mockRejectedValueOnce(new Error('owner session ended'));
  await expect(extensionSign(request)).rejects.toThrow('owner session ended');
  expect(signActionHash).toHaveBeenCalledTimes(1);
});

it.each([false, true])(
  'both host entry points preserve digest, owner order and threshold bytes (hydrated: %s)',
  async (hydrated) => {
    const value = metadata(2);
    const nativeCalls: unknown[] = [],
      extensionCalls: unknown[] = [];
    const localValue = hydrated
      ? value
      : { ...value, installedModules: undefined };
    const native = await signSmartAccountEcdsaOperation({
      metadata: localValue,
      actionHash: digest,
      assertCurrent: jest.fn(),
      findOwner: (address) =>
        localOwners.find((owner) => owner.address === address) ?? null,
      async signOwner(address, actionHash, owner) {
        nativeCalls.push([address, actionHash, owner.id]);
        return signatures[owner.id];
      },
    });
    const extension = await extensionSign({
      smartAccount: value,
      actionHash: digest,
      assertBeforeAuthentication: async () => undefined,
      authenticatorContexts: {
        ecdsa: {
          localOwners,
          async signActionHash({ actionHash, owner }: any) {
            extensionCalls.push([owner.address, actionHash, owner.id]);
            return signatures[owner.id];
          },
        },
      },
    });
    expect(nativeCalls).toEqual(extensionCalls);
    expect(nativeCalls).toEqual(
      owners.map((address, id) => [address, digest, id])
    );
    expect(extension.signature).toBe(native);
    expect(native).toBe(defaultAbiCoder.encode(['bytes[]'], [signatures]));
  }
);

it('local signing uses the canonical active auth data rather than unrelated hydrated module configuration', async () => {
  const value = metadata(2);
  const installed = value.installedModules![0];
  if (installed.id !== 'ecdsa') throw new Error('fixture');
  installed.config = { owners: [owners[1]], threshold: 1 };
  const signOwner = jest.fn(
    async (_address: string, _hash: string, owner: { id: number }) =>
      signatures[owner.id]
  );
  const signature = await signSmartAccountEcdsaOperation({
    metadata: value,
    actionHash: digest,
    assertCurrent: jest.fn(),
    findOwner: (address) =>
      localOwners.find((owner) => owner.address === address) ?? null,
    signOwner,
  });
  expect(
    signOwner.mock.calls.map(([address, hash, owner]) => [
      address,
      hash,
      owner.id,
    ])
  ).toEqual(owners.map((address, id) => [address, digest, id]));
  expect(signature).toBe(defaultAbiCoder.encode(['bytes[]'], [signatures]));
});

it('keeps composite contract order and checks authority before every child', async () => {
  const events: string[] = [];
  const result = await signSmartAccountActionHash({
    smartAccount: composite(),
    actionHash: digest,
    async assertBeforeAuthentication() {
      events.push('check');
    },
    onAuthenticatorSigningStarted: (id) => events.push(`start:${id}`),
    onAuthenticatorSigningResolved: (id) => events.push(`end:${id}`),
    ports: {
      ecdsa: {
        localOwners,
        async signActionHash(request) {
          expect(request.actionHash).toBe(digest);
          events.push('ecdsa');
          return signatures[0];
        },
      },
      slhDsa: {
        async signActionHash(request) {
          expect(request.actionHash).toBe(digest);
          events.push('slh');
          return slhSignature;
        },
        signMessageActionHash: null,
      },
    },
  });
  expect(events).toEqual([
    'check',
    'start:composite',
    'check',
    'start:slh-dsa',
    'slh',
    'end:slh-dsa',
    'check',
    'start:ecdsa',
    'ecdsa',
    'end:ecdsa',
    'end:composite',
  ]);
  expect(result.signature).toBe(
    defaultAbiCoder.encode(['bytes[]'], [[slhSignature, signatures[0]]])
  );
});

it('uses the ECDSA owner for an optional missing SLH key, retaining proof indices', async () => {
  const value = composite(undefined, 1);
  const slh = jest.fn();
  const available = { ecdsa: localOwners, slhDsa: true, slhDsaKeyIds: [] };
  expect(
    getSmartAccountSigningPlan(value, available)?.authenticators.map(
      ({ index }) => index
    )
  ).toEqual([1]);
  const result = await signSmartAccountActionHash({
    smartAccount: value,
    actionHash: digest,
    assertBeforeAuthentication: async () => undefined,
    ports: {
      ecdsa: { localOwners, signActionHash: async () => signatures[0] },
      slhDsa: {
        availableKeyIds: [],
        signActionHash: slh,
        signMessageActionHash: null,
      },
    },
  });
  expect(result.signature).toBe(
    defaultAbiCoder.encode(['bytes[]'], [['0x', signatures[0]]])
  );
  expect(slh).not.toHaveBeenCalled();
  expect(
    getSmartAccountSigningPlan(value, { ...available, ecdsa: [] })
  ).toBeNull();
  expect(() =>
    getSmartAccountSigningPlan(value, {
      ...available,
      slhDsaKeyIds: [null] as never,
    })
  ).toThrow('key inventory');
});

it('stops before the next required child when SLH custody discovers a missing key', async () => {
  const ecdsa = jest.fn();
  const missing = Object.assign(new Error('Local key absent'), {
    code: 'COMPOSITE_CHILD_UNAVAILABLE',
    transactionNotBroadcast: true,
  });
  await expect(
    signSmartAccountActionHash({
      smartAccount: composite(),
      actionHash: digest,
      assertBeforeAuthentication: async () => undefined,
      ports: {
        ecdsa: { localOwners, signActionHash: ecdsa },
        slhDsa: {
          signActionHash: async () => {
            throw missing;
          },
          signMessageActionHash: null,
        },
      },
    })
  ).rejects.toBe(missing);
  expect(ecdsa).not.toHaveBeenCalled();
});

it('requires explicit ports and never falls back to browser authentication', async () => {
  const value = composite();
  value.auth = {
    module: 'slh-dsa',
    validator: validators.slh,
    data: '0x',
  };
  await expect(
    signSmartAccountActionHash({
      smartAccount: value,
      actionHash: digest,
      assertBeforeAuthentication: async () => undefined,
      ports: {} as never,
    })
  ).rejects.toThrow('Explicit');
  await expect(
    signSmartAccountActionHash({
      smartAccount: value,
      actionHash: digest,
      assertBeforeAuthentication: async () => undefined,
      ports: absent(),
    })
  ).rejects.toBeInstanceOf(SmartAccountExternalSignatureRequired);
  await expect(
    signSmartAccountEcdsaOperation({
      metadata: value,
      actionHash: digest,
      assertCurrent: jest.fn(),
      findOwner: () => null,
      signOwner: jest.fn(),
    })
  ).rejects.toThrow('interactive');
});

it('does not skip rejected or stale composite child approvals', async () => {
  const ecdsa = jest.fn(),
    failure = new Error('user rejected');
  await expect(
    signSmartAccountActionHash({
      smartAccount: composite(),
      actionHash: digest,
      assertBeforeAuthentication: async () => undefined,
      ports: {
        ...absent(),
        ecdsa: { localOwners, signActionHash: ecdsa },
        slhDsa: {
          signMessageActionHash: null,
          signActionHash: async () => {
            throw failure;
          },
        },
      },
    })
  ).rejects.toBe(failure);
  expect(ecdsa).not.toHaveBeenCalled();
  let calls = 0;
  await expect(
    signSmartAccountActionHash({
      smartAccount: composite(),
      actionHash: digest,
      async assertBeforeAuthentication() {
        if (++calls === 3) throw new Error('stale');
      },
      ports: {
        ...absent(),
        ecdsa: { localOwners, signActionHash: ecdsa },
        slhDsa: {
          signMessageActionHash: null,
          signActionHash: async () => slhSignature,
        },
      },
    })
  ).rejects.toThrow('stale');
  expect(ecdsa).not.toHaveBeenCalled();
});

it('does not skip an invalid ECDSA proof in favor of a later composite authenticator', async () => {
  const slh = jest.fn(async () => slhSignature);
  await expect(
    signSmartAccountActionHash({
      smartAccount: composite([validators.ecdsa, validators.slh], 1),
      actionHash: digest,
      assertBeforeAuthentication: async () => undefined,
      ports: {
        ecdsa: { localOwners, signActionHash: async () => signatures[1] },
        slhDsa: { signActionHash: slh, signMessageActionHash: null },
      },
    })
  ).rejects.toThrow('owner signature is invalid');
  expect(slh).not.toHaveBeenCalled();
});

it('queries actual host ports through the same owner and composite thresholds without signing', () => {
  const available = { ecdsa: localOwners, slhDsa: false };
  expect(canSignSmartAccountActionHash(metadata(2), available)).toBe(true);
  expect(
    canSignSmartAccountActionHash(metadata(2), {
      ...available,
      ecdsa: localOwners.slice(0, 1),
    })
  ).toBe(false);
  expect(
    canSignSmartAccountActionHash(composite(undefined, 1), available)
  ).toBe(true);
  expect(
    canSignSmartAccountActionHash(composite(undefined, 2), available)
  ).toBe(false);
  expect(
    canSignSmartAccountActionHash(composite(undefined, 2), {
      ...available,
      slhDsa: true,
    })
  ).toBe(true);
  const configured = composite(undefined, 2),
    validator = configured.installedModules!.find(
      (module) => module.id === 'composite'
    )!;
  expect(
    isPaliSignableValidator(
      validator as never,
      configured,
      isPaliValidatorAlgorithmSupported
    )
  ).toBe(true);
  expect(() =>
    canSignSmartAccountActionHash(configured, undefined as never)
  ).toThrow('Explicit');
  expect(() =>
    isPaliSignableValidator(validator as never, configured, undefined as never)
  ).toThrow('Explicit');
  for (const answer of [
    undefined,
    1,
    'yes',
    Promise.resolve(true),
    { then: () => undefined },
  ])
    expect(
      isPaliSignableValidator(
        validator as never,
        configured,
        (() => answer) as never
      )
    ).toBe(false);
});

it.each([
  { parameterSet: 'SLH-DSA-SHAKE-128-24', keyId: 'legacy-id' },
  {
    parameterSet: 'SLH-DSA-SHA2-128-24',
    keyId: 'SLH-DSA-SHAKE-128-24:restored',
  },
])(
  'refuses restored smart-account metadata for a SHAKE key before authentication',
  async (restored) => {
    const smartAccount = composite();
    smartAccount.auth = {
      data: '0x',
      module: 'slh-dsa',
      validator: validators.slh,
    };
    const installed = smartAccount.installedModules!.find(
      (m) => m.type === 'validator' && m.id === 'slh-dsa'
    )!;
    Object.assign(
      (installed as Extract<typeof installed, { id: 'slh-dsa' }>).config,
      restored
    );
    const signActionHash = jest.fn(),
      assertBeforeAuthentication = jest.fn();
    await expect(
      signSmartAccountActionHash({
        smartAccount,
        actionHash: digest,
        assertBeforeAuthentication,
        ports: {
          ...absent(),
          slhDsa: { signActionHash, signMessageActionHash: null },
        },
      })
    ).rejects.toThrow('Unsupported SLH-DSA smart-account');
    expect(assertBeforeAuthentication).not.toHaveBeenCalled();
    expect(signActionHash).not.toHaveBeenCalled();
  }
);
