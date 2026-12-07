import { webcrypto } from 'node:crypto';
jest.mock('./offscreenClient', () => ({
  prepareSLHDSAKeypairInOffscreen: jest.fn(),
  signSLHDSAInOffscreen: jest.fn(async () => `0x${'11'.repeat(3856)}`),
}));

const mockChromeStorage = new Map<string, unknown>();

jest.mock('utils/storageAPI', () => ({
  chromeStorage: {
    getItem: jest.fn(async (key: string) => mockChromeStorage.get(key) ?? null),
    getItems: jest.fn(async (keys: string[]) =>
      Object.fromEntries(
        keys
          .filter((key) => mockChromeStorage.has(key))
          .map((key) => [key, mockChromeStorage.get(key)])
      )
    ),
    removeItem: jest.fn(async (key: string) => {
      mockChromeStorage.delete(key);
    }),
    setItem: jest.fn(async (key: string, value: unknown) => {
      mockChromeStorage.set(key, value);
    }),
  },
}));

import {
  SLH_DSA_ABSOLUTE_SIGNATURE_LIMIT,
  SLH_DSA_PARAMETER_SET,
  SLH_DSA_SHAKE_PARAMETER_SET,
  deriveSLHDSASeedMaterial,
  getSLHDSAKeyId,
  SLH_DSA_ROTATION_SIGNATURE_RESERVE,
  SLH_DSA_SIGNATURE_LIMIT,
  clearRuntimeSLHDSAStates,
  getSLHDSASessionGeneration,
  configureSLHDSASessionStateCrypto,
  createSLHDSAProvisionedState,
  getSLHDSADerivationLabel,
  getSLHDSAPrecomputeCacheKey,
  getSLHDSAStateStorageKey,
  registerRuntimeSLHDSAState,
  signSLHDSAActionHashLocal,
} from './index';

describe('slhDsa utilities', () => {
  beforeAll(() => {
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: webcrypto,
    });
  });

  afterEach(() => {
    clearRuntimeSLHDSAStates();
    mockChromeStorage.clear();
    jest.clearAllMocks();
  });

  it('uses versioned Pali derivation labels', () => {
    expect(getSLHDSADerivationLabel(7)).toBe(
      'PALI/SLH-DSA-SHA2-128-24/v1/account/7'
    );
  });

  it('derives separate keys from the same setup secret and preserves the original SHA2 derivation', async () => {
    const secret = '0x' + '07'.repeat(32);
    const legacy = await deriveSLHDSASeedMaterial(secret);
    const shake = await deriveSLHDSASeedMaterial(
      secret,
      SLH_DSA_SHAKE_PARAMETER_SET
    );
    expect(legacy.seed48Hex).toBe(
      '0xc05383996f97c700c73b004f6c300a9d1271e19ed039100a158f30193f0171c9b763511122841dc2df141d7f22005a44'
    );
    expect(shake.seed48Hex).toBe(
      '0x6e61d5045cc4fae94369b6978ce90a3c373e46927f3d40b3b584fbf085581f38825795cc4c80b775b679429ed04ae2b3'
    );
    const fields = {
      pkSeed: '0x' + '11'.repeat(32),
      pkRoot: '0x' + '22'.repeat(32),
    };
    const oldId = getSLHDSAKeyId(fields);
    const newId = getSLHDSAKeyId({
      ...fields,
      parameterSet: SLH_DSA_SHAKE_PARAMETER_SET,
    });
    expect(getSLHDSAStateStorageKey(newId)).not.toEqual(
      getSLHDSAStateStorageKey(oldId)
    );
    expect(getSLHDSAPrecomputeCacheKey(newId)).not.toEqual(
      getSLHDSAPrecomputeCacheKey(oldId)
    );
  });

  it('uses separated storage keys for encrypted state and public precompute', () => {
    const keyId = '570:0xseed:0xroot';

    expect(getSLHDSAStateStorageKey(keyId)).toBe(
      'pali-slh-dsa-state:v1:570:0xseed:0xroot'
    );
    expect(getSLHDSAPrecomputeCacheKey(keyId)).toBe(
      'pali-slh-dsa-precompute:v1:570:0xseed:0xroot'
    );
  });

  it('creates bounded provisioned state without plaintext Redux fields', () => {
    const state = createSLHDSAProvisionedState({
      accountIndex: 0,
      derivationLabel: getSLHDSADerivationLabel(0),
      keyId: '570:0xseed:0xroot',
      pkRoot: '0x' + '11'.repeat(32),
      pkSeed: '0x' + '22'.repeat(32),
    });

    expect(state.parameterSet).toBe(SLH_DSA_PARAMETER_SET);
    expect('setupSecretHex' in state).toBe(false);
    expect(state.signatureCount).toBe(0);
    expect(state.signatureLimit).toBe(SLH_DSA_SIGNATURE_LIMIT);
    expect(state.signatureLimit).toBe(
      SLH_DSA_ABSOLUTE_SIGNATURE_LIMIT - SLH_DSA_ROTATION_SIGNATURE_RESERVE
    );
  });

  it('fails closed when local signer state is not provisioned', async () => {
    await expect(
      signSLHDSAActionHashLocal(
        {
          actionHash: '0x' + 'aa'.repeat(32),
          keyId: 'missing',
          parameterSet: SLH_DSA_PARAMETER_SET,
          pkRoot: '0x' + '11'.repeat(32),
          pkSeed: '0x' + '22'.repeat(32),
        },
        getSLHDSASessionGeneration()
      )
    ).rejects.toThrow('not available in this unlocked session');
  });

  it('reserves an SLH-DSA signature budget for explicit validator rotation', async () => {
    configureSLHDSASessionStateCrypto({
      decrypt: (cipherText) => cipherText,
      encrypt: (plainText) => plainText,
    });
    const state = createSLHDSAProvisionedState({
      accountIndex: 0,
      derivationLabel: getSLHDSADerivationLabel(0),
      keyId: '570:0xseed:0xroot',
      pkRoot: '0x' + '11'.repeat(32),
      pkSeed: '0x' + '22'.repeat(32),
      secretKeyHex: '0x' + '33'.repeat(64),
    });
    await registerRuntimeSLHDSAState(
      {
        ...state,
        signatureCount: SLH_DSA_SIGNATURE_LIMIT,
      },
      getSLHDSASessionGeneration()
    );

    const signParams = {
      actionHash: '0x' + 'aa'.repeat(32),
      keyId: state.keyId,
      parameterSet: SLH_DSA_PARAMETER_SET,
      pkRoot: state.pkRoot,
      pkSeed: state.pkSeed,
    };

    await expect(
      signSLHDSAActionHashLocal(signParams, getSLHDSASessionGeneration())
    ).rejects.toThrow('signature limit reached');
    await expect(
      signSLHDSAActionHashLocal(
        {
          ...signParams,
          allowReservedSignature: true,
        },
        getSLHDSASessionGeneration()
      )
    ).resolves.toMatch(/^0x/);
  });

  it('never signs past the absolute SLH-DSA signature limit', async () => {
    configureSLHDSASessionStateCrypto({
      decrypt: (cipherText) => cipherText,
      encrypt: (plainText) => plainText,
    });
    const state = createSLHDSAProvisionedState({
      accountIndex: 0,
      derivationLabel: getSLHDSADerivationLabel(0),
      keyId: '570:0xseed:0xroot',
      pkRoot: '0x' + '11'.repeat(32),
      pkSeed: '0x' + '22'.repeat(32),
      secretKeyHex: '0x' + '33'.repeat(64),
    });
    await registerRuntimeSLHDSAState(
      {
        ...state,
        signatureCount: SLH_DSA_ABSOLUTE_SIGNATURE_LIMIT,
      },
      getSLHDSASessionGeneration()
    );

    await expect(
      signSLHDSAActionHashLocal(
        {
          actionHash: '0x' + 'aa'.repeat(32),
          allowReservedSignature: true,
          keyId: state.keyId,
          parameterSet: SLH_DSA_PARAMETER_SET,
          pkRoot: state.pkRoot,
          pkSeed: state.pkSeed,
        },
        getSLHDSASessionGeneration()
      )
    ).rejects.toThrow('signature limit reached');
  });
});
