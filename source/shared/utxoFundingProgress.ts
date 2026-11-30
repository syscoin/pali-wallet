import { PSBT_WORK_LIMITS } from '../utils/psbtWorkBudget.ts';

export const UTXO_FUNDING_PROGRESS = 'UTXO_FUNDING_PROGRESS';
export const MIN_FUNDING_PROGRESS_PARENTS = 8;
export type UtxoFundingProgress = Readonly<{
  completed: number;
  total: number;
}>;

type UtxoFundingProgressMessage = UtxoFundingProgress & {
  type: typeof UTXO_FUNDING_PROGRESS;
};

export function isUtxoFundingProgressMessage(
  value: unknown
): value is UtxoFundingProgressMessage {
  if (!value || typeof value !== 'object') return false;
  const message = value as Partial<UtxoFundingProgressMessage>;
  const { completed, total } = message;
  return (
    message.type === UTXO_FUNDING_PROGRESS &&
    typeof completed === 'number' &&
    Number.isSafeInteger(completed) &&
    typeof total === 'number' &&
    Number.isSafeInteger(total) &&
    total > 0 &&
    total <= PSBT_WORK_LIMITS.inputs &&
    completed >= 0 &&
    completed <= total
  );
}

export const isOwnedUtxoQuoteCall = (methods: unknown): boolean =>
  Array.isArray(methods) &&
  methods.length === 2 &&
  methods[0] === 'wallet' &&
  (methods[1] === 'getEstimateSysTransactionFee' ||
    methods[1] === 'prepareUtxoReplacement');
