import { openNevmFrameReview } from '../../../wallet/nevmFrameService';
import { runShrincsPaymentJob } from '../../../wallet/regtestShrincsPayment';

export function prepareFrame(
  options: Omit<Parameters<typeof openNevmFrameReview>[0], 'run'>
) {
  return openNevmFrameReview({ ...options, run: runShrincsPaymentJob });
}
