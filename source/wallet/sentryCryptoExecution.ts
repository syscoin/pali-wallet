import { sha256 } from '@noble/hashes/sha256';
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
  sentryP2MRRoot,
} from '@sidhujag/sysweb3-sentry/p2mr';

import { assertSynchronousEvmFeeGuard } from '../shared/evmFeeGuard.ts';
import {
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
import { sentryShrincsOwnerCrypto } from './sentryShrincsOwnerCrypto.ts';

function ownerBackupChecksum(payload: string) {
  const bytes = Uint8Array.from(payload.match(/../g)!, (pair) =>
    parseInt(pair, 16)
  );
  try {
    return bytesToHex(sha256(sha256(bytes)).subarray(0, 4));
  } finally {
    bytes.fill(0);
  }
}

/** Authenticate a Core export before returning the canonical master to the Sentry vault. */
async function importOwnerMaster(encoded: string, genesisHash: string) {
  const reverseHex = (hex: string) => hex.match(/../g)?.reverse().join('');
  const backup = isCoreOwnerBackup(encoded)
    ? encoded.slice(CORE_OWNER_PREFIX.length).toLowerCase()
    : undefined;
  const master = backup
    ? backup.slice(CORE_OWNER_MASTER_OFFSET * 2, CORE_OWNER_MASTER_END * 2)
    : encoded;
  if (
    !/^[0-9a-f]{128}$/i.test(master) ||
    !/^[0-9a-f]{64}$/.test(genesisHash) ||
    reverseHex(master.slice(64).toLowerCase()) !== genesisHash
  )
    throw new Error('Invalid owner master network');
  let initialOwnerOpened = false;
  if (backup) {
    // SPQK, format 1, SHAKE-128s, owner role 2.
    const payload = backup.slice(0, -8);
    const opened =
      payload.length === 2 * (CORE_OWNER_MASTER_END + 1) ||
      payload.length ===
        2 * (CORE_OWNER_MASTER_END + CORE_OWNER_PATH_BYTES + 1);
    initialOwnerOpened =
      opened ||
      payload.length >= 2 * (CORE_OWNER_MASTER_END + CORE_OWNER_PATH_BYTES);
    if (
      !payload.startsWith('5350514b010102') ||
      ownerBackupChecksum(payload) !== backup.slice(-8) ||
      (opened && !payload.endsWith('01'))
    )
      throw new Error('Invalid owner backup');
  }
  const signer = await deriveSentryOwnerKey(master);
  signer.secretKey = '';
  if (
    backup &&
    signer.publicKey !== backup.slice(14, 2 * CORE_OWNER_MASTER_OFFSET)
  )
    throw new Error('Invalid owner backup identity');
  if (
    backup &&
    backup.length >= 2 * (CORE_OWNER_MASTER_END + CORE_OWNER_PATH_BYTES + 4)
  ) {
    const start = 2 * CORE_OWNER_MASTER_END;
    const root = backup.slice(start, start + 64);
    const proTxHash = reverseHex(backup.slice(start + 64, start + 128))!;
    const keyVersion = parseInt(
      reverseHex(backup.slice(start + 128, start + 136))!,
      16
    );
    const nonce = reverseHex(backup.slice(start + 136, start + 200))!;
    if (/^0+$/.test(proTxHash) || /^0+$/.test(nonce) || keyVersion < 1)
      throw new Error('Invalid owner backup path');
    const child = await deriveSentryOwnerKey(master, {
      proTxHash,
      keyVersion,
      nonce,
    });
    child.secretKey = '';
    if (sentryP2MRRoot(genesisHash, 'owner', child.publicKey) !== root)
      throw new Error('Invalid owner backup derivation');
  }
  return {
    ...signer,
    secretKey: master,
    ownerMaster: true as const,
    ...(initialOwnerOpened && { initialOwnerOpened: true as const }),
  };
}

async function importShrincsOwnerMaster(encoded: string, genesisHash: string) {
  const backup = isCoreShrincsOwnerBackup(encoded)
    ? encoded.slice(CORE_SHRINCS_OWNER_PREFIX.length).toLowerCase()
    : undefined;
  const master = backup
    ? backup.slice(2 * CORE_SHRINCS_MASTER_OFFSET, 2 * CORE_SHRINCS_MASTER_END)
    : encoded.toLowerCase();
  if (
    !/^[0-9a-f]{128}$/.test(master) ||
    master.slice(64).match(/../g)!.reverse().join('') !== genesisHash ||
    (backup &&
      (!backup.startsWith('5350514b020202') ||
        ownerBackupChecksum(backup.slice(0, -8)) !== backup.slice(-8)))
  ) {
    throw new Error('Invalid Core SHRINCS owner backup');
  }
  const initial = await deriveSentryOwnerKey(master, undefined, {
    scheme: 'shrincs-sha256',
    crypto: sentryShrincsOwnerCrypto,
  });
  initial.secretKey = '';
  if (
    backup &&
    initial.publicKey !== backup.slice(14, 2 * CORE_SHRINCS_MASTER_OFFSET)
  )
    throw new Error('Invalid Core SHRINCS owner identity');
  // Portable v2 records contain no authenticated proof that the initial owner is unopened.
  return {
    ...initial,
    secretKey: master,
    ownerMaster: true as const,
    initialOwnerOpened: true as const,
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
        job.domain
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
        scheme === 'shrincs-sha256'
          ? await importShrincsOwnerMaster(secretKey, genesisHash)
          : await importOwnerMaster(secretKey, genesisHash)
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
            sentryShrincsOwnerCrypto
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
