/* eslint-disable @typescript-eslint/no-var-requires */
export {};

const shared =
  require('./webpack.common').optimization.splitChunks.cacheGroups
    .smartAccountExecutionShared;

describe('smart-account execution chunk isolation', () => {
  test.each([
    ['/repo/source/pages/Send/EditPriority.tsx', true],
    ['C:\\repo\\source\\pages\\Send\\EditPriority.tsx', true],
    ['/repo/source/pages/Settings/SmartAccountFeeConfirmation.tsx', true],
    [
      'C:\\repo\\source\\pages\\Settings\\SmartAccountFeeConfirmation.tsx',
      true,
    ],
    ['/repo/source/pages/Settings/SmartAccountFeeConfirmation.spec.tsx', false],
    [
      '/repo/node_modules/@sidhujag/sysweb3-keyring/cjs/transactions/evm-envelope.js',
      true,
    ],
    ['/repo/node_modules/@sidhujag/sysweb3-keyring/cjs/evm-fees.js', true],
    [
      '/repo/node_modules/@sidhujag/sysweb3-keyring/cjs/transactions/ethereum.js',
      false,
    ],
    ['/repo/source/utils/smartAccount/validatorSwitch.ts', true],
    ['/repo/source/pages/Send/SendEth.tsx', false],
    ['/repo/source/pages/Send/EditPriority.spec.tsx', false],
  ])('shares only the exact fee-review page %s', (resource, expected) => {
    expect(shared.test({ resource })).toBe(expected);
  });

  test.each([
    ['app', 'app', false, true],
    ['external', 'external', false, true],
    ['both UI runtimes', new Set(['app', 'external']), false, true],
    ['initial UI entry', new Set(['app', 'external']), true, false],
    ['worker', 'background', false, false],
    ['mixed worker and UI', new Set(['app', 'background']), false, false],
    ['Ledger', 'ledgerHost', false, false],
    ['mixed Ledger and UI', new Set(['external', 'ledgerHost']), false, false],
    ['independent async entry', new Set(['app', 'independent']), false, false],
    ['missing runtime', undefined, false, false],
    ['empty runtime set', new Set(), false, false],
  ])('%s', (_label, runtime, initial, expected) => {
    expect(shared.chunks({ runtime, canBeInitial: () => initial })).toBe(
      expected
    );
  });
});

test('Sentry shares async hashes without duplicating an initial worker hash', () => {
  const group =
    require('./webpack.common').optimization.splitChunks.cacheGroups
      .sentryCryptoShared;
  const crypto =
    '/repo/node_modules/@sidhujag/sysweb3-sentry/node_modules/@noble/';
  const test = (file: string, chunks: string[]) =>
    group.test(
      { resource: crypto + file },
      {
        chunkGraph: {
          getModuleChunksIterable: () => chunks.map((name) => ({ name })),
        },
      }
    );
  expect(test('hashes/sha3.js', ['background', 'sentry-sdk'])).toBe(false);
  expect(test('hashes/sha3.js', ['sentry-sdk', 'offscreen'])).toBe(true);
  expect(test('curves/bls12-381.js', ['background', 'offscreen'])).toBe(true);
});
