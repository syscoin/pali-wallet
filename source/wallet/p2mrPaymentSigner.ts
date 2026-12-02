import type { RunSentryCrypto } from './sentryCryptoJobs.ts';

/** Only the keyring can provide the approved input digest and its session guard. */
export function bindP2MRPaymentSigner(execute: RunSentryCrypto | undefined) {
  return async (
    secretKey: string,
    digest: string,
    assertCurrent: () => void
  ): Promise<string> => {
    assertCurrent();
    if (!execute) throw new Error('P2MR payment signing worker is unavailable');
    const result = await execute<{ signature: string }>(
      { type: 'signPayment', secretKey, digest },
      assertCurrent
    );
    assertCurrent();
    return result.signature;
  };
}
