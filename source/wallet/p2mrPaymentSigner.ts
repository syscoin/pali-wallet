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

export function bindRegtestShrincsPayment(
  execute: RunSentryCrypto | undefined,
  requireRegtestShrincsPayment: (
    network: { chainId: number; kind?: string; slip44: number; url: string },
    assertCurrent: () => void
  ) => Promise<void>
) {
  return {
    requireRegtestShrincsPayment,
    deriveRegtestShrincsPaymentPublicKey: bindRegtestShrincsPublicKey(execute),
    async verifyRegtestShrincsPayment(
      publicKey: string,
      digest: string,
      signature: string,
      assertCurrent: () => void
    ) {
      assertCurrent();
      if (!execute) throw new Error('Regtest payment worker unavailable');
      const result = await execute<{ verified: boolean }>(
        {
          type: 'verifyRegtestShrincsPayment',
          publicKey,
          digest,
          signature,
        },
        assertCurrent
      );
      assertCurrent();
      return result.verified === true;
    },
    async signReservedPaymentSuccessor(
      secretKey: string,
      digest: string,
      expectedPublicKey: string,
      assertCurrent: () => void
    ) {
      assertCurrent();
      if (!execute) throw new Error('Payment worker unavailable');
      const { signature } = await execute<{ signature: string }>(
        {
          type: 'signRegtestShrincsPayment',
          secretKey,
          digest,
          expectedPublicKey,
          reservedSlot: 0,
        },
        assertCurrent
      );
      assertCurrent();
      return signature;
    },
    async signRegtestShrincsPayment(
      secretKey: string,
      digest: string,
      assertCurrent: () => void
    ) {
      assertCurrent();
      if (!execute) throw new Error('Regtest payment worker unavailable');
      const { signature } = await execute<{ signature: string }>(
        { type: 'signRegtestShrincsPayment', secretKey, digest },
        assertCurrent
      );
      assertCurrent();
      return signature;
    },
  };
}

export function bindRegtestShrincsPublicKey(
  execute: RunSentryCrypto | undefined
) {
  return async (secretKey: string, assertCurrent: () => void) => {
    assertCurrent();
    if (!execute) throw new Error('Regtest payment worker unavailable');
    const { publicKey } = await execute<{ publicKey: string }>(
      { type: 'deriveRegtestShrincsPayment', secretKey },
      assertCurrent
    );
    assertCurrent();
    return publicKey;
  };
}
