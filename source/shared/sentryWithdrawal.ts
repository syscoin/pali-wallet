import type { ColdReceipt } from '../wallet/sentryColdWithdrawal.ts';

export function collateralUnits(
  satoshis: string,
  network: 'mainnet' | 'testnet'
) {
  if (!/^\d{1,14}$/.test(satoshis)) throw new Error('Invalid amount');
  const digits = satoshis.padStart(9, '0');
  return (
    digits.slice(0, -8) +
    '.' +
    digits.slice(-8) +
    ' ' +
    (network === 'mainnet' ? 'SYS' : 'TSYS')
  );
}

export const withdrawalStatus = (receipt: ColdReceipt) =>
  receipt.state === 'submitted'
    ? 'sentry.withdrawSent'
    : receipt.state === 'confirmed'
    ? 'sentry.withdrawConfirmed'
    : 'sentry.withdrawUnknown';
