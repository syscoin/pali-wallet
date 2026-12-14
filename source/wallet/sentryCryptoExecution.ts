import { bytesToHex } from '@noble/hashes/utils';
import {
  importSentryAuthorityKey,
  isSentryOwnerDraft,
  reviewSentryOwnerDraft,
  signSentryManagementOperation,
  signSentryOperation,
  signSentryGovernanceVote,
  governanceVotingKeyIds,
  verifySentryGovernanceVote,
  validateSentryGovernanceVoteRequest,
  reviewSentryGovernanceVote,
  reviewSentryOperation,
  reviewSentryManagementOperation,
  verifySentryOperation,
  verifySentryManagementOperation,
} from '@sidhujag/sysweb3-sentry';
import {
  deriveSentryOwnerKey,
  SENTRY_SHRINCS_OWNER_SUITE,
  sentryP2MRRoot,
} from '@sidhujag/sysweb3-sentry/p2mr';

import { assertSynchronousEvmFeeGuard } from '../shared/evmFeeGuard.ts';
import {
  ownerBackupChecksum,
  CORE_OWNER_PREFIX,
  CORE_SHRINCS_OWNER_PREFIX,
  CORE_SHRINCS_MASTER_OFFSET,
  CORE_SHRINCS_MASTER_END,
  isCoreShrincsOwnerBackup,
  CORE_OWNER_MASTER_OFFSET,
  CORE_OWNER_MASTER_END,
  CORE_OWNER_PATH_BYTES,
  isCoreOwnerBackup,
} from '../shared/sentryOwnerBackup.ts';

import { signP2MRPaymentInWorker } from './p2mrPaymentWasm.ts';
import {
  regtestShrincsPaymentInWorker,
  verifyRegtestShrincsInWorker,
} from './regtestShrincsPayment.ts';
import type {
  SentryCryptoJob,
  SentryCryptoResult,
} from './sentryCryptoJobs.ts';
import {
  sentryOwnerSigningCrypto,
  sentryShrincsOwnerCrypto,
} from './sentryShrincsOwnerCrypto.ts';

/** Authenticate a Core export before returning the canonical master to the Sentry vault. */
async function importOwnerMaster(
  encoded: string,
  genesisHash: string,
  shrincs: boolean
) {
  const reverseHex = (hex: string) => hex.match(/../g)!.reverse().join('');
  const [offset, end] = shrincs
    ? ([CORE_SHRINCS_MASTER_OFFSET, CORE_SHRINCS_MASTER_END] as const)
    : ([CORE_OWNER_MASTER_OFFSET, CORE_OWNER_MASTER_END] as const);
  const portable = shrincs
    ? isCoreShrincsOwnerBackup(encoded)
    : isCoreOwnerBackup(encoded);
  const backup = portable
    ? encoded
        .slice((shrincs ? CORE_SHRINCS_OWNER_PREFIX : CORE_OWNER_PREFIX).length)
        .toLowerCase()
    : undefined;
  const master = backup
    ? backup.slice(offset * 2, end * 2)
    : encoded.toLowerCase();
  if (
    !/^[0-9a-f]{128}$/.test(master) ||
    !/^[0-9a-f]{64}$/.test(genesisHash) ||
    reverseHex(master.slice(64)) !== genesisHash
  )
    throw new Error('Invalid owner master network');
  // Portable SHRINCS keys never inherit a device's compact signing grant.
  let initialOwnerOpened = shrincs;
  let path: string | undefined;
  if (backup) {
    const payload = backup.slice(0, -8);
    const extra = payload.length / 2 - end;
    const opened =
      !shrincs && (extra === 1 || extra === CORE_OWNER_PATH_BYTES + 1);
    if (
      !payload.startsWith(shrincs ? '5350514b020202' : '5350514b010102') ||
      ownerBackupChecksum(payload) !== backup.slice(-8) ||
      (opened && !payload.endsWith('01'))
    )
      throw new Error('Invalid owner backup');
    if (extra >= CORE_OWNER_PATH_BYTES)
      path = payload.slice(end * 2, (end + CORE_OWNER_PATH_BYTES) * 2);
    initialOwnerOpened ||= opened || !!path;
  }
  const options = shrincs
    ? { scheme: 'shrincs-sha256' as const, crypto: sentryShrincsOwnerCrypto }
    : undefined;
  const signer = await deriveSentryOwnerKey(master, undefined, options);
  signer.secretKey = '';
  if (backup && signer.publicKey !== backup.slice(14, 2 * offset))
    throw new Error('Invalid owner backup identity');
  if (path) {
    const root = path.slice(0, 64);
    const proTxHash = reverseHex(path.slice(64, 128));
    const keyVersion = parseInt(reverseHex(path.slice(128, 136)), 16);
    const nonce = reverseHex(path.slice(136));
    if (/^0+$/.test(proTxHash) || /^0+$/.test(nonce) || keyVersion < 1)
      throw new Error('Invalid owner backup path');
    const child = await deriveSentryOwnerKey(
      master,
      { proTxHash, keyVersion, nonce },
      options
    );
    child.secretKey = '';
    const suite = shrincs ? SENTRY_SHRINCS_OWNER_SUITE : undefined;
    if (sentryP2MRRoot(genesisHash, 'owner', child.publicKey, suite) !== root)
      throw new Error('Invalid owner backup derivation');
  }
  return {
    ...signer,
    secretKey: master,
    ownerMaster: true as const,
    ...(shrincs && path && { ownerBackupPath: path }),
    ...(initialOwnerOpened && { initialOwnerOpened: true as const }),
  };
}

/** The existing SDK dispatcher; hosts own execution lifetime and private-key storage. */
export async function executeSentryCryptoJob<T extends SentryCryptoResult>(
  job: SentryCryptoJob,
  assertCurrent: () => void
): Promise<T> {
  const check = () => assertSynchronousEvmFeeGuard(assertCurrent);
  const complete = (result: SentryCryptoResult): T => {
    check();
    return result as T;
  };
  check();
  try {
    if (job.type === 'verifyRegtestShrincsPayment') {
      return complete({
        verified: await verifyRegtestShrincsInWorker(
          job.publicKey,
          job.digest,
          job.signature,
          job.domain
        ),
      });
    }
    if (job.type === 'deriveRegtestShrincsPayment') {
      const { publicKey } = await regtestShrincsPaymentInWorker(
        job.secretKey,
        undefined,
        job.domain
      );
      return complete({ publicKey });
    }
    if (job.type === 'signRegtestShrincsPayment') {
      const { signature } = await regtestShrincsPaymentInWorker(
        job.secretKey,
        job.digest,
        job.domain,
        job.reservedSlot,
        job.expectedPublicKey
      );
      if (!signature) throw new Error('Regtest payment signing failed');
      return complete({ signature });
    }
    if (job.type === 'signPayment') {
      return complete({
        signature: await signP2MRPaymentInWorker(job.secretKey, job.digest),
      });
    }
    if (job.type === 'deriveOwner') {
      return complete(
        await deriveSentryOwnerKey(
          job.secretKey,
          job.path,
          job.scheme
            ? { scheme: job.scheme, crypto: sentryShrincsOwnerCrypto }
            : undefined
        )
      );
    }
    if (job.type === 'importOwnerMaster') {
      const { scheme, secretKey, genesisHash } = job;
      return complete(
        await importOwnerMaster(
          secretKey,
          genesisHash,
          scheme === 'shrincs-sha256'
        )
      );
    }
    if (job.type === 'verifyFee' || job.type === 'reviewOperation') {
      const service = job.request.operation === 'updateService';
      if (job.type === 'reviewOperation' && isSentryOwnerDraft(job.request)) {
        return complete(reviewSentryOwnerDraft(job.request, job.context));
      }
      const valid =
        job.type === 'reviewOperation' ||
        (service
          ? await verifySentryOperation(job.request as any, job.context as any)
          : await verifySentryManagementOperation(
              job.request as any,
              job.context,
              sentryShrincsOwnerCrypto
            ));
      if (!valid) throw new Error('Incomplete or invalid Sentry authorization');
      const result = service
        ? reviewSentryOperation(job.request as any, job.context as any)
        : reviewSentryManagementOperation(job.request as any, job.context);
      return complete(result);
    }
    if (job.type === 'validateVote' || job.type === 'reviewVote') {
      const result =
        job.type === 'validateVote'
          ? validateSentryGovernanceVoteRequest(job.request)
          : reviewSentryGovernanceVote(job.request, job.context);
      return complete(result);
    }
    if (job.type === 'votingIdentities') {
      if (!Array.isArray(job.publicKeys) || job.publicKeys.length > 100)
        throw new Error('Invalid voting key list');
      const result = await Promise.all(
        job.publicKeys.map(async (publicKey) => ({
          publicKey,
          ...(await governanceVotingKeyIds(publicKey)),
        }))
      );
      return complete(result);
    }
    if (
      job.type === 'sign' &&
      (job.key.role !== 'operator' || job.key.scheme === 'secp256k1')
    )
      throw new Error('Service updates require the registered operator');
    if (job.type === 'import' && job.scheme === 'shrincs-sha256') {
      if (job.role !== 'owner' || !/^[0-9a-f]{96}$/.test(job.secretKey))
        throw new Error('Invalid owner seed');
      const seed = Uint8Array.from(job.secretKey.match(/../g)!, (byte) =>
        parseInt(byte, 16)
      );
      try {
        return complete({
          role: 'owner',
          scheme: 'shrincs-sha256',
          secretKey: job.secretKey,
          publicKey: bytesToHex(
            await sentryShrincsOwnerCrypto.derivePublicKey(seed)
          ),
        });
      } finally {
        seed.fill(0);
      }
    }
    const result =
      job.type === 'import'
        ? await importSentryAuthorityKey(job.role, job.scheme, job.secretKey)
        : job.type === 'sign'
        ? await signSentryOperation(job.request, job.context, {
            ...job.key,
            scheme: job.key.scheme as 'bls-basic' | 'slh-dsa-shake-128s',
          })
        : job.type === 'signManagement'
        ? await signSentryManagementOperation(
            job.request,
            job.context,
            job.key,
            job.authorizationId,
            sentryOwnerSigningCrypto(job.reservedOwnerPublicKey)
          )
        : job.type === 'signVote'
        ? await signSentryGovernanceVote(
            job.request,
            job.context,
            job.proTxHash,
            job.key
          )
        : undefined;
    if (!result) throw new Error('Unsupported Sentry operation');
    check();
    if (
      job.type === 'signVote' &&
      !(await verifySentryGovernanceVote(
        job.request,
        job.context,
        result as any
      ))
    )
      throw new Error('Generated vote failed verification');
    return complete(result);
  } catch {
    check();
    // Library exceptions can include secret caller input. Keep one public error.
    throw new Error('Sentry key validation or authorization failed');
  }
}
