import { dataLength, dataSlice, isHexString } from 'ethers';

import type { RunSentryCrypto } from './sentryCryptoJobs';

export function guardianVerifier(run: RunSentryCrypto, check: () => void) {
  return async function verify(digest: string, witness: string) {
    check();
    if (
      !isHexString(digest, 32) ||
      !isHexString(witness, true) ||
      ![548, 564, 580, 5777].includes(dataLength(witness) - 48)
    )
      return false;
    const { verified } = await run<{ verified: boolean }>(
      {
        type: 'verifyRegtestShrincsPayment',
        domain: 'private-zksys',
        publicKey: dataSlice(witness, 0, 48).slice(2),
        signature: dataSlice(witness, 48).slice(2),
        digest: digest.slice(2),
      },
      check
    );
    check();
    return verified === true;
  };
}
