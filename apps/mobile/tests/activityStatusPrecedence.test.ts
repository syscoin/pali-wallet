import assert from 'node:assert/strict';
import test from 'node:test';
import { screenFixture } from './screenFixture.ts';
import { nativeTranslationFixture } from './localizationFixture.ts';
import { formatBaseUnits } from '../src/core/amounts.ts';
import * as evmHistory from '../../../source/shared/evmHistory.ts';
import { formatTokenUnits } from '../../../source/shared/erc20.ts';
import { compactActivityAmountLabel } from '../src/activity/activityAmountLabel.ts';
import { activityRowDirection, frameTokenSide, singleNativeTransfer } from '../src/activity/activityFiltering.ts';
import { activityRowTimestamp } from '../src/activity/nativeActivity.ts';

function presentationFixture() {
  return screenFixture(
    new URL('../src/screens/NativeActivity.tsx', import.meta.url),
    'nativeActivityRowPresentation',
    {
      '../ui/WalletBackHandler': { WalletBackHandler: {} },
      '../platform/localization': nativeTranslationFixture,
      '../platform/balancePrivacy': {
        HIDDEN_BALANCE: 'hidden',
        useBalancePrivacy() {},
      },
      'react-native': {
        StyleSheet: { create: (v: unknown) => v, hairlineWidth: 1 },
      },
      'react-native-safe-area-context': { SafeAreaView: 'View' },
      '../core/amounts': { formatBaseUnits },
      '../../../../source/shared/evmHistory': evmHistory,
      '../../../../source/shared/erc20': { formatTokenUnits },
      '../activity/activityAmountLabel': { compactActivityAmountLabel },
      './ActivityListRow': {
        activityDate: () => ({ label: 'Today', time: '' }),
      },
      '../activity/activityFiltering': { activityRowDirection, frameTokenSide, singleNativeTransfer },
      '../activity/nativeActivity': { activityRowTimestamp },
      './TransactionDetailLayout': {},
      'expo-clipboard': {},
      '../activity/assetIcon': {},
      '../ui': { colors: {} },
    }
  );
}

for (const [indexed, outcome] of [
  ['confirmed', 'reverted'],
  ['failed', 'confirmed'],
] as const)
  test(`current retained ${outcome} status overrides indexed ${indexed}`, () => {
    const screen = presentationFixture();
    try {
      const row = {
        hash: '0x' + 'ab'.repeat(32),
        indexed: { from: '0x' + '11'.repeat(20), to: '0x' + '22'.repeat(20) },
        indexedStatus: indexed,
        retainedObservation: {
          status: 'mined',
          outcome,
          block: { hash: '0x' + 'cd'.repeat(32), number: '80' },
        },
        checking: false,
        unavailable: false,
      };
      const result = screen.render(row, {
        accountAddress: '0x' + '11'.repeat(20),
        nativeSymbol: 'ETH',
        networkName: 'Ethereum',
        hideBalances: false,
      }) as unknown as { status: string };
      assert.equal(
        result.status,
        outcome === 'confirmed'
          ? nativeTranslationFixture.nativeI18n.t('send.confirmed')
          : nativeTranslationFixture.nativeI18n.t('send.reverted')
      );
    } finally {
      screen.close();
    }
  });

for (const canonical of ['missing', 'reverted', 'confirmed'] as const) {
  test(`canonical Smart ${canonical} supersedes stale detail, indexed and authorization evidence`, () => {
    const screen = presentationFixture();
    try {
      const hash = '0x' + 'ab'.repeat(32);
      const from = '0x' + '11'.repeat(20);
      const oldBlock = { number: '80', hash: '0x' + 'cd'.repeat(32) };
      const result = screen.render({
        hash, checking: false, unavailable: false,
        local: { address: from, recipient: from, amountUnits: '1', nonce: 3, phase: 'confirmed',
          smartAccount: { payer: from, operations: [{ operationHash: hash, operationNonce: '0' }] } },
        indexedStatus: 'confirmed', observation: { status: 'confirmed', block: oldBlock, from, to: from },
        retainedObservation: canonical === 'missing' ? { status: 'missing', latestNonce: '3' }
          : { status: 'mined', outcome: canonical, block: { number: '80', hash: '0x' + 'ee'.repeat(32) } },
        smartAuthorizations: [{ observation: { kind: 'observed', success: canonical !== 'confirmed',
          transactionHash: hash, block: oldBlock } }],
      }, { accountAddress: from, nativeSymbol: 'ETH', networkName: 'Ethereum', hideBalances: false }) as unknown as { status: string };
      const expected = canonical === 'missing' ? 'mobile.activityViews.nativeActivity.submissionUnconfirmed'
        : canonical === 'reverted' ? 'send.reverted' : 'send.confirmed';
      assert.equal(result.status, nativeTranslationFixture.nativeI18n.t(expected));
    } finally { screen.close(); }
  });
}

test('an orphaned Smart placement cannot regain Confirmed from stale retained, local, indexed or linked evidence', () => {
  const screen = presentationFixture();
  try {
    const hash = '0x' + 'ab'.repeat(32), from = '0x' + '11'.repeat(20);
    const block = { number: '80', hash: '0x' + 'cd'.repeat(32) };
    const row = { hash, orphanedPlacement: true,
      local: { address: from, recipient: from, amountUnits: '1', nonce: 3, phase: 'confirmed',
        smartAccount: { payer: from, operations: [{ operationHash: hash, operationNonce: '0' }] } },
      indexedStatus: 'confirmed', observation: { status: 'confirmed', block, from, to: from },
      retainedObservation: { status: 'mined', outcome: 'confirmed', block },
      smartAuthorizations: [{ observation: { kind: 'observed', success: true, transactionHash: hash, block } }],
    };
    for (const unavailable of [false, true]) {
      const result = screen.render({ ...row, checking: !unavailable, unavailable },
        { accountAddress: from, nativeSymbol: 'ETH', networkName: 'Ethereum', hideBalances: false }) as unknown as { status: string };
      assert.equal(result.status, nativeTranslationFixture.nativeI18n.t('mobile.activityViews.nativeActivity.submissionUnconfirmed'));
    }
  } finally { screen.close(); }
});
