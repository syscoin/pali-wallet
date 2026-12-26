import { getEvmHistoryDirection, isSuccessfulFramePayment, type EvmHistoryDirection } from '../../../../source/shared/evmHistory.ts';
import type { ActivityRow } from './nativeActivity.ts';
import type { ActivityViewState } from './types.ts';

/** A single receipt payment can have different endpoints from the outer call. */
export function singleNativeTransfer(row: ActivityRow) {
  if (row.local || row.indexed || row.observation?.events.length !== 1) return;
  const event = row.observation.events[0];
  return event?.contractAddress === null ? event : undefined;
}

export function activityRowDirection(row: ActivityRow, owner: string) {
  const collectible = row.local?.collectibleTransfer;
  if (collectible) return getEvmHistoryDirection({ from: collectible.from, to: collectible.recipient }, owner);
  if (row.indexed) return getEvmHistoryDirection(row.indexed, owner);
  if (row.local) return getEvmHistoryDirection({ from: owner, to: row.local.recipient }, owner);
  if (row.smartAuthorizations?.length) return 'sent';
  const payment = singleNativeTransfer(row);
  if (payment) return getEvmHistoryDirection(payment, owner);
  return row.observation ? getEvmHistoryDirection(row.observation, owner, row.observation.events) : 'unknown';
}

// One Frame can credit SYS and debit a token. Match both filters without
// changing the sign of the displayed native amount or counting a second row.
export function frameTokenSide(row: ActivityRow, owner: string, native: EvmHistoryDirection) {
  const tx = row.indexed;
  if (row.local || !tx?.nativeTransfers?.length || !tx.tokenTransfer || !isSuccessfulFramePayment(tx)) return;
  const value = tx.tokenTransfer.value;
  if (typeof value !== 'string' || !/^[1-9]\d{0,77}$/.test(value) || BigInt(value) >= (1n << 256n)) return;
  const from = tx.tokenSender?.toLowerCase(), to = tx.tokenRecipient?.toLowerCase();
  if (!from || !to || from === to) return;
  if (native === 'received' && from === owner.toLowerCase()) return 'sent';
  if (native === 'sent' && to === owner.toLowerCase()) return 'received';
}

export const zeroOnlyActivity = (row: ActivityRow): boolean => row.indexed ? row.zeroValueToken === true
  : !row.local && row.observation?.valueUnits === '0' && row.observation.events.length > 0 && row.observation.events.every(event => event.amountUnits === '0');

export function matchesActivityView(row: ActivityRow, owner: string, view: ActivityViewState, unknown: 'include' | 'exclude'): boolean {
  if (!view.showZero && zeroOnlyActivity(row)) return false;
  const direction = activityRowDirection(row, owner);
  return view.filter === 'all' || direction === 'self' || direction === view.filter ||
    frameTokenSide(row, owner, direction) === view.filter || (unknown === 'include' && direction === 'unknown');
}
