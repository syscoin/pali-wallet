import { webcrypto } from 'crypto';
import { Wallet } from 'ethers/wallet';
import {
  SYNTHETIC_ENTRYPOINT_USER_OPERATION,
  withReviewedSmartAccountExecution,
} from 'tests/fixtures/reviewedSmartAccountExecution';

import type {
  ISmartAccountMetadata,
  SmartAccountValidatorModule,
} from 'types/network';
import { defaultAbiCoder } from 'utils/ethersV6Compat';
import { SLH_DSA_SIGNATURE_LENGTH } from 'utils/slhDsa/constants';

import {
  getSmartAccountSigningPlan,
  canSignSmartAccountActionHash,
  signSmartAccountActionHash as dispatchPlannedSmartAccount,
} from './authenticatorDispatch';
import { getPaliModuleAddress, paliSmartAccountInterface } from './contracts';
import { isPaliSignableValidator } from './custom';
import {
  signAndSubmitSmartAccountExecutions,
  signSmartAccountActionHash,
  SmartAccountExternalSignatureRequired,
} from './execution';
import { isPaliValidatorAlgorithmSupported } from './validatorSignability';

const reviewedFixture = (
  params: Parameters<typeof signAndSubmitSmartAccountExecutions>[0]
) =>
  withReviewedSmartAccountExecution(params, {
    payer: { address: '0x' + '44'.repeat(20), id: 0, type: 'HDAccount' },
    userOperation: SYNTHETIC_ENTRYPOINT_USER_OPERATION,
  });

const signCompositeSlh = jest.fn();
const COMPOSITE = `0x${'11'.repeat(20)}`;
const ECDSA = `0x${'33'.repeat(20)}`;
const owner = new Wallet('0x' + '44'.repeat(32));
const OWNER = owner.address;
const ACTION_HASH = `0x${'55'.repeat(32)}`;
const ECDSA_SIGNATURE = owner.signingKey.sign(ACTION_HASH).serialized;
const SLH = `0x${'cc'.repeat(20)}`;
const CUSTOM = `0x${'dd'.repeat(20)}`;
const SLH_SIGNATURE = `0x${'ee'.repeat(SLH_DSA_SIGNATURE_LENGTH)}`;
const ACCOUNT = `0x${'ef'.repeat(20)}`;

const slhComposite = () => {
  const smartAccount = metadata(1);
  compositeModule(smartAccount).config.childValidators = [SLH];
  return smartAccount;
};

const localEcdsaContext = (
  signActionHash = jest.fn().mockResolvedValue(ECDSA_SIGNATURE)
) => ({
  localOwners: [{ address: OWNER, id: 0, type: 'HDAccount' }],
  signActionHash,
});

const compositeModule = (smartAccount: ISmartAccountMetadata) =>
  smartAccount.installedModules!.find(
    (module) => module.id === 'composite'
  ) as Extract<SmartAccountValidatorModule, { id: 'composite' }>;

const metadata = (threshold: number) => {
  const composite: SmartAccountValidatorModule = {
    address: COMPOSITE,
    config: { childValidators: [ECDSA, SLH], threshold },
    id: 'composite',
    type: 'validator',
  };
  return {
    auth: { data: '0x', module: 'composite', validator: COMPOSITE },
    chainId: 57057,
    installedModules: [
      {
        address: ECDSA,
        config: { owners: [OWNER], threshold: 1 },
        id: 'ecdsa',
        type: 'validator',
      },
      {
        address: SLH,
        config: {
          keyId: 'test-slh-key',
          parameterSet: 'SLH-DSA-SHA2-128-24' as const,
          pkRoot: '0x' + '33'.repeat(32),
          pkSeed: '0x' + '44'.repeat(32),
          signatureLimit: 100,
        },
        id: 'slh-dsa',
        type: 'validator',
      },
      composite,
    ],
    isDeployed: true,
  } as ISmartAccountMetadata;
};

describe('normal local composite approvals', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    signCompositeSlh.mockResolvedValue(SLH_SIGNATURE);
  });

  it.each([1, 2])(
    'signs a %i-of-2 all-local policy that the wallet accepts as signable',
    async (threshold) => {
      const smartAccount = metadata(threshold);
      const composite = smartAccount.installedModules!.find(
        (module) => module.id === 'composite'
      ) as SmartAccountValidatorModule;
      expect(
        isPaliSignableValidator(
          composite,
          smartAccount,
          isPaliValidatorAlgorithmSupported
        )
      ).toBe(true);
      const signEcdsa = jest.fn().mockResolvedValue(ECDSA_SIGNATURE);

      // Real dispatcher with a disposable ECDSA key and synthetic SLH signer.
      // No wallet records, RPC, chain or browser capability is used.
      const result = await signSmartAccountActionHash({
        assertBeforeAuthentication: async () => undefined,
        accountId: 7,
        actionHash: ACTION_HASH,
        authenticatorContexts: {
          'slh-dsa': { signActionHash: signCompositeSlh },
          ecdsa: {
            localOwners: [{ address: OWNER, id: 0, type: 'HDAccount' }],
            signActionHash: signEcdsa,
          },
        },
        executionContextId: 'approved-composite-operation',
        smartAccount,
      });

      const signatures = defaultAbiCoder.decode(
        ['bytes[]'],
        result.signature
      )[0];
      expect(result.validator?.toLowerCase()).toBe(COMPOSITE);
      expect(signatures).toHaveLength(2);
      expect(
        signatures.filter((signature: string) => signature !== '0x')
      ).toHaveLength(threshold);
      expect(signEcdsa).toHaveBeenCalledWith({
        actionHash: ACTION_HASH,
        executionContextId: 'approved-composite-operation',
        owner: { address: OWNER, id: 0, type: 'HDAccount' },
        validator: ECDSA,
      });
      expect(signatures[0]).toBe(ECDSA_SIGNATURE);
      if (threshold === 2) {
        expect(signCompositeSlh).toHaveBeenCalledTimes(1);
        expect(signatures[1]).toBe(SLH_SIGNATURE);
      }
    }
  );

  it('keeps configured child order, progress and the exact action context', async () => {
    const smartAccount = metadata(2);
    compositeModule(smartAccount).config.childValidators = [SLH, ECDSA];
    const events: string[] = [];
    const signEcdsa = jest.fn().mockResolvedValue(ECDSA_SIGNATURE);
    const result = await signSmartAccountActionHash({
      assertBeforeAuthentication: async () => undefined,
      accountId: 7,
      actionHash: ACTION_HASH,
      authenticatorContexts: {
        ecdsa: localEcdsaContext(signEcdsa),
        'slh-dsa': { signActionHash: signCompositeSlh },
      },
      executionContextId: 'same-approved-operation',
      onAuthenticatorSigningStarted: (id) => events.push(`start:${id}`),
      onAuthenticatorSigningResolved: (id) => events.push(`end:${id}`),
      smartAccount,
    });
    expect(
      Array.from(defaultAbiCoder.decode(['bytes[]'], result.signature)[0])
    ).toEqual([SLH_SIGNATURE, ECDSA_SIGNATURE]);
    expect(events).toEqual([
      'start:composite',
      'start:slh-dsa',
      'end:slh-dsa',
      'start:ecdsa',
      'end:ecdsa',
      'end:composite',
    ]);
    expect(signCompositeSlh).toHaveBeenCalledWith(
      expect.objectContaining({ actionHash: ACTION_HASH })
    );
    expect(signEcdsa).toHaveBeenCalledWith(
      expect.objectContaining({
        actionHash: ACTION_HASH,
        executionContextId: 'same-approved-operation',
      })
    );
  });

  it('pads an unavailable ECDSA approval instead of misaligning a later SLH approval', async () => {
    const result = await signSmartAccountActionHash({
      assertBeforeAuthentication: async () => undefined,
      actionHash: ACTION_HASH,
      smartAccount: metadata(1),
      authenticatorContexts: {
        'slh-dsa': { signActionHash: signCompositeSlh },
      },
    });
    expect(
      Array.from(defaultAbiCoder.decode(['bytes[]'], result.signature)[0])
    ).toEqual(['0x', SLH_SIGNATURE]);
  });

  it('does not silently fall back after a SLH approval rejection', async () => {
    const smartAccount = metadata(2);
    compositeModule(smartAccount).config.childValidators = [SLH, ECDSA];
    const denied = Object.assign(new Error('SLH signing rejected'), {
      name: 'NotAllowedError',
    });
    signCompositeSlh.mockRejectedValue(denied);
    const signEcdsa = jest.fn().mockResolvedValue(ECDSA_SIGNATURE);
    await expect(
      signSmartAccountActionHash({
        assertBeforeAuthentication: async () => undefined,
        actionHash: ACTION_HASH,
        authenticatorContexts: {
          ecdsa: localEcdsaContext(signEcdsa),
          'slh-dsa': { signActionHash: signCompositeSlh },
        },
        smartAccount,
      })
    ).rejects.toBe(denied);
    expect(signEcdsa).not.toHaveBeenCalled();
  });

  it('skips a compatible external child only when enough builtin children remain', async () => {
    const smartAccount = metadata(1);
    smartAccount.installedModules!.push({
      address: CUSTOM,
      config: { compositeCompatible: true, moduleType: 1, name: 'External' },
      id: 'custom',
      type: 'validator',
    });
    compositeModule(smartAccount).config.childValidators = [CUSTOM, ECDSA];
    const result = await signSmartAccountActionHash({
      assertBeforeAuthentication: async () => undefined,
      actionHash: ACTION_HASH,
      authenticatorContexts: { ecdsa: localEcdsaContext() },
      smartAccount,
    });
    expect(
      Array.from(defaultAbiCoder.decode(['bytes[]'], result.signature)[0])
    ).toEqual(['0x', ECDSA_SIGNATURE]);
  });

  it('forwards the account, context and reserved-signature policy to an SLH child', async () => {
    const smartAccount = metadata(2);
    const slhConfig = {
      keyId: 'synthetic-composite-key',
      parameterSet: 'SLH-DSA-SHA2-128-24' as const,
      pkRoot: `0x${'12'.repeat(32)}`,
      pkSeed: `0x${'34'.repeat(32)}`,
      signatureLimit: 100,
    };
    smartAccount.installedModules = smartAccount.installedModules!.filter(
      ({ id }) => id !== 'slh-dsa'
    );
    smartAccount.installedModules!.push({
      address: SLH,
      config: slhConfig,
      id: 'slh-dsa',
      type: 'validator',
    });
    compositeModule(smartAccount).config.childValidators = [ECDSA, SLH];
    const signSlh = jest.fn().mockResolvedValue(SLH_SIGNATURE);
    const result = await signSmartAccountActionHash({
      assertBeforeAuthentication: async () => undefined,
      accountId: 7,
      actionHash: ACTION_HASH,
      executionContextId: 'composite-context',
      allowReservedSLHDSASignature: true,
      authenticatorContexts: {
        ecdsa: localEcdsaContext(),
        'slh-dsa': { signActionHash: signSlh },
      },
      smartAccount,
    });
    expect(
      Array.from(defaultAbiCoder.decode(['bytes[]'], result.signature)[0])
    ).toEqual([ECDSA_SIGNATURE, SLH_SIGNATURE]);
    expect(signSlh).toHaveBeenCalledWith({
      accountId: 7,
      actionHash: ACTION_HASH,
      executionContextId: 'composite-context',
      allowReservedSignature: true,
      keyId: slhConfig.keyId,
      parameterSet: slhConfig.parameterSet,
      pkRoot: slhConfig.pkRoot,
      pkSeed: slhConfig.pkSeed,
    });
  });

  it.each([
    { children: [ECDSA, ECDSA], threshold: 2 },
    { children: [ECDSA, SLH], threshold: 0 },
    { children: [ECDSA, SLH], threshold: 1.5 },
    { children: [COMPOSITE, ECDSA], threshold: 1 },
    { children: [CUSTOM, ECDSA], threshold: 2 },
    { children: ['malformed', ECDSA], threshold: 1 },
  ])(
    'rejects an invalid or locally unavailable policy before child signing (%p)',
    async ({ children, threshold }) => {
      const smartAccount = metadata(threshold);
      compositeModule(smartAccount).config.childValidators = children;
      const signEcdsa = jest.fn().mockResolvedValue(ECDSA_SIGNATURE);
      await expect(
        signSmartAccountActionHash({
          assertBeforeAuthentication: async () => undefined,
          actionHash: ACTION_HASH,
          authenticatorContexts: {
            ecdsa: localEcdsaContext(signEcdsa),
            'slh-dsa': { signActionHash: signCompositeSlh },
          },
          smartAccount,
        })
      ).rejects.toBeInstanceOf(SmartAccountExternalSignatureRequired);
      expect(signEcdsa).not.toHaveBeenCalled();
      expect(signCompositeSlh).not.toHaveBeenCalled();
    }
  );
});
describe('composite submission and SLH reserve policy', () => {
  beforeAll(() => {
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: webcrypto,
    });
  });

  const emitterFor = (smartAccount: ISmartAccountMetadata) =>
    jest.fn(async ([, method]: string[], payload: any[]) => {
      if (method === 'prepareSmartAccountExecutions')
        return {
          accountId: 7,
          actionHash: ACTION_HASH,
          executionContextId: 'composite-background-context',
          executions: payload[0],
          smartAccount,
          userOperation: { sender: ACCOUNT },
        };
      if (
        method === 'assertSmartAccountExecutionContext' ||
        method === 'assertSmartAccountPreparedNonce'
      )
        return;
      if (method === 'submitSmartAccountExecution') return payload[0];
      throw new Error(`Unexpected method ${method}`);
    });

  const rotation = (validator: string, target = ACCOUNT) => ({
    data: paliSmartAccountInterface.encodeFunctionData('rotateValidator', [
      validator,
      '0x',
      '0x1234',
    ]),
    target,
    value: '0x0',
  });
  const install = () => ({
    data: paliSmartAccountInterface.encodeFunctionData('installModule', [
      1,
      getPaliModuleAddress(57057, 'ecdsa'),
      '0x1234',
    ]),
    target: ACCOUNT,
    value: '0x0',
  });
  const uninstall = () => ({
    data: paliSmartAccountInterface.encodeFunctionData('uninstallModule', [
      1,
      COMPOSITE,
      '0x',
    ]),
    target: ACCOUNT,
    value: '0x0',
  });

  it.each([
    ['ordinary activity', [{ target: OWNER, value: '0x1', data: '0x' }], false],
    ['same composite reconfiguration', [rotation(COMPOSITE)], false],
    ['direct PQ reconfiguration', [rotation(SLH)], false],
    [
      'canonical ECDSA escape',
      [rotation(getPaliModuleAddress(57057, 'ecdsa'))],
      true,
    ],
    [
      'foreign account rotation',
      [rotation(getPaliModuleAddress(57057, 'ecdsa'), OWNER)],
      false,
    ],
    ['install without active composite removal', [install()], false],
    ['install and remove active composite', [install(), uninstall()], true],
    [
      'escape followed by reactivating the composite',
      [rotation(getPaliModuleAddress(57057, 'ecdsa')), rotation(COMPOSITE)],
      false,
    ],
  ] as const)(
    'uses reserved PQ signatures only for %s',
    async (_name, executions, expected) => {
      const smartAccount = slhComposite();
      const signSlh = jest.fn().mockResolvedValue(SLH_SIGNATURE);
      await signAndSubmitSmartAccountExecutions(
        reviewedFixture({
          accountAddress: ACCOUNT,
          accountId: 7,
          smartAccount,
          authenticatorContexts: { 'slh-dsa': { signActionHash: signSlh } },
          controllerEmitter: emitterFor(smartAccount),
          executions: [...executions],
        })
      );
      expect(signSlh).toHaveBeenCalledWith(
        expect.objectContaining({
          accountId: 7,
          actionHash: ACTION_HASH,
          executionContextId: 'composite-background-context',
          allowReservedSignature: expected,
        })
      );
    }
  );

  it('shares one in-flight internal composite submission without a second PQ signature', async () => {
    const smartAccount = slhComposite();
    const signSlh = jest.fn().mockResolvedValue(SLH_SIGNATURE);
    const controllerEmitter = emitterFor(smartAccount);
    const params = {
      accountAddress: ACCOUNT,
      accountId: 7,
      smartAccount,
      authenticatorContexts: { 'slh-dsa': { signActionHash: signSlh } },
      controllerEmitter,
      executions: [{ target: OWNER, value: '0x0', data: '0x' }],
    };
    // Hold both real SHA-256 results at a common barrier so calls overlap.
    // An already-completed operation is intentionally not cached.
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    let completed = 0;
    let release!: () => void;
    const bothDigests = new Promise<void>((resolve) => {
      release = resolve;
    });
    const observedDigest = jest
      .spyOn(crypto.subtle, 'digest')
      .mockImplementation(async (...args) => {
        const result = await digest(...args);
        if (++completed === 2) release();
        await bothDigests;
        return result;
      });
    let results: any[];
    try {
      results = await Promise.all([
        signAndSubmitSmartAccountExecutions(reviewedFixture(params)),
        signAndSubmitSmartAccountExecutions(reviewedFixture(params)),
      ]);
    } finally {
      observedDigest.mockRestore();
    }
    expect(results[0]).toBe(results[1]);
    expect(signSlh).toHaveBeenCalledTimes(1);
    expect(
      controllerEmitter.mock.calls.filter(
        ([[, method]]) => method === 'prepareSmartAccountExecutions'
      )
    ).toHaveLength(1);
    expect(
      controllerEmitter.mock.calls.filter(
        ([[, method]]) => method === 'submitSmartAccountExecution'
      )
    ).toHaveLength(1);
  });

  it.each([
    'encrypted storage write failed',
    'PALI_TRANSACTION_CONTEXT_CHANGED',
  ])('does not skip a PQ child after %s', async (message) => {
    const smartAccount = slhComposite();
    compositeModule(smartAccount).config.childValidators = [SLH, ECDSA];
    compositeModule(smartAccount).config.threshold = 2;
    const signEcdsa = jest.fn().mockResolvedValue(ECDSA_SIGNATURE);
    const failure = new Error(message);
    await expect(
      signSmartAccountActionHash({
        assertBeforeAuthentication: async () => undefined,
        actionHash: ACTION_HASH,
        smartAccount,
        authenticatorContexts: {
          ecdsa: localEcdsaContext(signEcdsa),
          'slh-dsa': { signActionHash: jest.fn().mockRejectedValue(failure) },
        },
      })
    ).rejects.toBe(failure);
    expect(signEcdsa).not.toHaveBeenCalled();
  });
});

it('refuses stale SLH authorization before cryptographic work', async () => {
  const kind = 'slh-dsa';
  const smartAccount = slhComposite();
  const validator = smartAccount.installedModules!.find(
    (module) => module.id === kind
  )!;
  smartAccount.auth = {
    data: '0x',
    module: kind,
    validator: validator.address,
  };
  const signSlh = jest.fn();
  signCompositeSlh.mockClear();
  await expect(
    signSmartAccountActionHash({
      actionHash: ACTION_HASH,
      smartAccount,
      assertBeforeAuthentication: async () => {
        throw new Error('nonce changed');
      },
      authenticatorContexts: { 'slh-dsa': { signActionHash: signSlh } },
    })
  ).rejects.toThrow('nonce changed');
  expect(signSlh).not.toHaveBeenCalled();
});

it('rechecks the prepared operation before every composite child', async () => {
  const signEcdsa = jest.fn().mockResolvedValue(ECDSA_SIGNATURE);
  signCompositeSlh.mockClear();
  let checks = 0;
  await expect(
    signSmartAccountActionHash({
      actionHash: ACTION_HASH,
      smartAccount: metadata(2),
      assertBeforeAuthentication: async () => {
        if (++checks === 3) throw new Error('nonce changed');
      },
      authenticatorContexts: {
        ecdsa: localEcdsaContext(signEcdsa),
        'slh-dsa': { signActionHash: signCompositeSlh },
      },
    })
  ).rejects.toThrow('nonce changed');
  expect(signEcdsa).toHaveBeenCalledTimes(1);
  expect(signCompositeSlh).not.toHaveBeenCalled();
});

describe('one shared capability and connection plan', () => {
  it.each([1, 2])(
    'retains healthy extension composite ordering and exact %i-child stopping',
    async (threshold) => {
      const smartAccount = metadata(threshold);
      const inventory = [
        { address: OWNER, id: 7, type: 'Ledger' },
        { address: OWNER.toLowerCase(), id: 0, type: 'HDAccount' },
      ];
      const plan = getSmartAccountSigningPlan(smartAccount, {
        ecdsa: inventory,
        slhDsa: true,
      })!;
      expect(plan.authenticators.map((entry) => entry.index)).toEqual(
        threshold === 1 ? [0] : [0, 1]
      );
      expect(plan.authenticators[0].owners).toEqual([inventory[0]]);
      expect(
        canSignSmartAccountActionHash(smartAccount, {
          ecdsa: inventory,
          slhDsa: true,
        })
      ).toBe(true);
      const order: string[] = [];
      await dispatchPlannedSmartAccount({
        smartAccount,
        actionHash: ACTION_HASH,
        async assertBeforeAuthentication() {
          expect(plan.authenticators.length).toBe(threshold);
        },
        ports: {
          ecdsa: {
            localOwners: inventory,
            async signActionHash({ owner: requestedOwner }) {
              expect(requestedOwner).toEqual(inventory[0]);
              order.push('ecdsa');
              return ECDSA_SIGNATURE;
            },
          },
          slhDsa: {
            signMessageActionHash: null,
            async signActionHash() {
              order.push('slh-dsa');
              return SLH_SIGNATURE;
            },
          },
        },
      });
      expect(order).toEqual(
        plan.authenticators.map((entry) => entry.validator.id)
      );
    }
  );
  it('chooses the same ECDSA threshold subset as possession despite a prior SLH approval slot', () => {
    const smartAccount = metadata(1);
    compositeModule(smartAccount).config.childValidators = [SLH, ECDSA];
    const plan = getSmartAccountSigningPlan(smartAccount, {
      ecdsa: [{ address: OWNER, id: 7, type: 'Ledger' }],
      slhDsa: true,
    })!;
    expect(plan.authenticators.map((entry) => entry.validator.address)).toEqual(
      [ECDSA]
    );
    expect(plan.authenticators.flatMap((entry) => entry.owners)).toEqual([
      { address: OWNER, id: 7, type: 'Ledger' },
    ]);
  });
  it('retires a chosen child that loses capability without switching to a later unconnected owner', async () => {
    const smartAccount = metadata(2);
    compositeModule(smartAccount).config.childValidators = [SLH, ECDSA];
    const ledger = jest.fn(async () => ECDSA_SIGNATURE);
    const unavailable = new SmartAccountExternalSignatureRequired({
      actionHash: ACTION_HASH,
      authenticator: 'slh-dsa',
      validator: SLH,
      message: 'Owned capability retired',
    });
    await expect(
      dispatchPlannedSmartAccount({
        smartAccount,
        actionHash: ACTION_HASH,
        async assertBeforeAuthentication() {
          expect(ledger).not.toHaveBeenCalled();
        },
        ports: {
          ecdsa: {
            localOwners: [{ address: OWNER, id: 7, type: 'Ledger' }],
            signActionHash: ledger,
          },
          slhDsa: {
            signMessageActionHash: null,
            async signActionHash() {
              throw unavailable;
            },
          },
        },
      })
    ).rejects.toBe(unavailable);
    expect(ledger).not.toHaveBeenCalled();
  });
});
