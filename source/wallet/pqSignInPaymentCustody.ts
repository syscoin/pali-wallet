import { bytesToHex } from '@noble/hashes/utils';
import {
  decodeRegtestShrincsBackup,
  deriveP2MRPaymentChildBackup,
  regtestShrincsPaymentOpening,
  sentryP2MRAddress,
} from '@sidhujag/sysweb3-sentry/p2mr';
import { parsePaymentWindow } from '@sidhujag/sysweb3-sentry/payment-window';

import { REGTEST_SHRINCS_GENESIS } from '../shared/p2mrPaymentAddress.ts';
import { signShrincsSignIn } from './pqSignInApproval.ts';
import type { RunSentryCrypto } from './sentryCryptoJobs.ts';

/** Capture only wallet-owned imported storage, never a descriptor from the dapp.
 * No account rotation, key discovery request, or mnemonic export is performed.
 */
export async function signImportedRegtestPqSignIn({
  backup,
  address,
  watchDescriptor,
  watchPages = [],
  digest,
  run,
  check,
}: {
  backup: string;
  address: string;
  watchDescriptor?: string;
  watchPages?: readonly string[];
  digest: string;
  run: RunSentryCrypto;
  check(): void;
}) {
  check();
  const genesis = REGTEST_SHRINCS_GENESIS;
  if (
    !backup.startsWith('sysshrincsdev1:') ||
    watchPages.length > 128 ||
    (!watchDescriptor && watchPages.length)
  )
    throw new Error('Unsupported SHRINCS payment account');

  let child: { branch: 0 | 1; index: number } | undefined;
  if (watchDescriptor) {
    for (const descriptor of new Set([watchDescriptor, ...watchPages])) {
      check();
      const { receive, change } = parsePaymentWindow(
        descriptor,
        genesis,
        'bcrt'
      );
      for (const [branch, records] of [
        [0, receive],
        [1, change],
      ] as const) {
        for (const record of records) {
          if (record.address !== address) continue;
          if (
            child &&
            (child.branch !== branch || child.index !== record.index)
          )
            throw new Error('Ambiguous SHRINCS payment child');
          child = { branch, index: record.index };
        }
      }
    }
  }
  const exactBackup = child
    ? await deriveP2MRPaymentChildBackup(
        backup,
        genesis,
        child.branch,
        child.index
      )
    : backup;
  check();
  const seed = decodeRegtestShrincsBackup(exactBackup);
  try {
    check();
    const secretKey = bytesToHex(seed);
    const { publicKey } = await run<{ publicKey: string }>(
      { type: 'deriveRegtestShrincsPayment', secretKey },
      check
    );
    check();
    const script = regtestShrincsPaymentOpening(
      genesis,
      publicKey
    ).scriptPubKey;
    if (sentryP2MRAddress(script.slice(4), 'bcrt') !== address)
      throw new Error(
        'The exact SHRINCS payment key does not match this address'
      );
    const signature = await signShrincsSignIn(
      (job, guard) => run<{ signature: string }>(job, guard),
      secretKey,
      digest,
      check
    );
    check();
    return {
      opening: { kind: 'syscoin-shrincs-payment-dev' as const, publicKey },
      signature,
    };
  } finally {
    seed.fill(0);
  }
}
