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
  importSentryVotingBackup,
  importSentryCollateralBackup,
  signSentryCollateralSpendDigest,
  SENTRY_SHRINCS_OWNER_SUITE,
  sentryP2MRRoot,
} from '@sidhujag/sysweb3-sentry/p2mr';

import { assertSynchronousEvmFeeGuard } from '../shared/evmFeeGuard.ts';
import { SENTRY_NETWORKS } from '../shared/sentryNetworks.ts';
import {
  ownerBackupChecksum,
  CORE_SHRINCS_OWNER_PREFIX,
  CORE_SHRINCS_MASTER_OFFSET,
  CORE_SHRINCS_MASTER_END,
  isCoreShrincsOwnerBackup,
  CORE_OWNER_PATH_BYTES,
  isCoreShrincsVotingBackup,
  isCoreShrincsCollateralBackup,
} from '../shared/sentryOwnerBackup.ts';

import {
  verifyStatelessColdSignature,
  runShrincsPaymentJob,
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
async function importOwnerMaster(encoded: string, genesisHash: string) {
  const reverseHex = (hex: string) => hex.match(/../g)!.reverse().join('');
  const offset = CORE_SHRINCS_MASTER_OFFSET;
  const end = CORE_SHRINCS_MASTER_END;
  const backup = isCoreShrincsOwnerBackup(encoded)
    ? encoded.slice(CORE_SHRINCS_OWNER_PREFIX.length).toLowerCase()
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
  let path: string | undefined;
  if (backup) {
    const payload = backup.slice(0, -8);
    const extra = payload.length / 2 - end;
    if (ownerBackupChecksum(payload) !== backup.slice(-8))
      throw new Error('Invalid owner backup');
    if (extra >= CORE_OWNER_PATH_BYTES)
      path = payload.slice(end * 2, (end + CORE_OWNER_PATH_BYTES) * 2);
  }
  const options = {
    scheme: 'shrincs-sha256' as const,
    crypto: sentryShrincsOwnerCrypto,
  };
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
    const suite = SENTRY_SHRINCS_OWNER_SUITE;
    if (sentryP2MRRoot(genesisHash, 'owner', child.publicKey, suite) !== root)
      throw new Error('Invalid owner backup derivation');
  }
  return {
    ...signer,
    secretKey: master,
    ownerMaster: true as const,
    ...(path && { ownerBackupPath: path }),
    initialOwnerOpened: true as const,
  };
}

/** The existing SDK dispatcher; hosts own execution lifetime and private-key storage. */
export async function executeSentryCryptoJob<T extends SentryCryptoResult>(
  job: SentryCryptoJob,
  assertCurrent: () => void
): Promise<T> {
  if (
    job.type === 'deriveFourShrincsPaymentKeys' ||
    job.type === 'deriveRegtestShrincsPayment' ||
    job.type === 'verifyRegtestShrincsPayment' ||
    job.type === 'signRegtestShrincsPayment' ||
    job.type === 'signGuardianFrame'
  )
    return runShrincsPaymentJob<T>(job, assertCurrent);
  const check = () => assertSynchronousEvmFeeGuard(assertCurrent);
  const complete = (result: SentryCryptoResult): T => {
    check();
    return result as T;
  };
  check();
  try {
    if (job.type === 'signColdCollateral') {
      if (job.network !== 'mainnet' && job.network !== 'testnet')
        throw new Error();
      const { genesisHash, encoding } = SENTRY_NETWORKS[job.network];
      const { witness } = await signSentryCollateralSpendDigest(
        job.key,
        genesisHash,
        encoding.bech32Hrp,
        job.digest,
        job.collateralAddress
      );
      if (!witness[0]) throw new Error();
      return complete({ signature: witness[0] });
    }
    if (job.type === 'verifyColdCollateral') {
      return complete({ verified: await verifyStatelessColdSignature(job) });
    }
    if (job.type === 'deriveOwner' || job.type === 'importOwnerMaster') {
      if (job.scheme !== 'shrincs-sha256')
        throw new Error('Invalid owner scheme');
      if (job.type === 'importOwnerMaster')
        return complete(
          await importOwnerMaster(job.secretKey, job.genesisHash)
        );
      return complete(
        await deriveSentryOwnerKey(job.secretKey, job.path, {
          scheme: job.scheme,
          crypto: sentryShrincsOwnerCrypto,
        })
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
    if (job.type === 'import' && isCoreShrincsCollateralBackup(job.secretKey)) {
      if (
        job.role !== 'collateral' ||
        job.scheme !== 'shrincs-sha256' ||
        !job.genesisHash
      )
        throw new Error('Invalid collateral key');
      return complete(
        await importSentryCollateralBackup(job.secretKey, job.genesisHash)
      );
    }
    if (job.type === 'import' && isCoreShrincsVotingBackup(job.secretKey)) {
      if (
        job.role !== 'voting' ||
        job.scheme !== 'shrincs-sha256' ||
        !job.genesisHash
      )
        throw new Error('Invalid voting key');
      return complete(
        await importSentryVotingBackup(job.secretKey, job.genesisHash)
      );
    }
    const result =
      job.type === 'import'
        ? await importSentryAuthorityKey(
            job.role,
            job.scheme,
            job.secretKey,
            sentryShrincsOwnerCrypto,
            job.genesisHash
          )
        : job.type === 'sign'
        ? await signSentryOperation(job.request, job.context, {
            ...job.key,
            scheme: job.key.scheme as 'bls-basic' | 'shrincs-sha256',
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
