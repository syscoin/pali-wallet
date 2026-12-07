import type { ITransactionInfoUtxo } from '../types/utxoTransaction.ts';
import type { UtxoAcknowledgedReplacement } from '../utils/utxoAcknowledgedInputs.ts';

export const UTXO_SIGNED_RECORD_PREFIX = 'pali-utxo-signed-v1:';

export type UnconfirmedUtxoActivity = Readonly<{
  feeSatoshis: string;
  replacement?: UtxoAcknowledgedReplacement;
  txid: string;
}>;

export function pendingUtxoActivityRow(
  txid: string,
  blockTime: number,
  fees: string
) {
  return {
    txid,
    blockTime,
    confirmations: 0,
    blockHash: '',
    blockHeight: 0,
    fees,
    hex: '',
    value: '0',
    valueIn: '0',
    version: 0,
    vin: [],
    vout: [],
  } satisfies ITransactionInfoUtxo;
}
