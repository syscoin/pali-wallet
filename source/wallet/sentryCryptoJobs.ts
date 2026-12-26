import type { SentryAuthorityKey } from './sentryKeyVault.ts';
import type {
  SentryAuthorityRole,
  SentryAuthorityScheme,
  SentryManagementRequest,
  SentryManagementContext,
  SentryManagementResponse,
  SentryRequiredAuthorization,
  SentryOperationRequest,
  SentryOperationResponse,
  SentryReviewContext,
  SentryGovernanceVoteContext,
  SentryGovernanceVoteRequest,
  SentryGovernanceVoteResponse,
  SentryGovernanceVoteReview,
  SentryOperationReview,
  SentryManagementReview,
} from '@sidhujag/sysweb3-sentry';

export type SentryCryptoJob =
  | {
      collateralAddress: string;
      digest: string;
      key: SentryAuthorityKey;
      network: 'mainnet' | 'testnet';
      type: 'signColdCollateral';
    }
  | {
      digest: string;
      publicKey: string;
      signature: string;
      type: 'verifyColdCollateral';
    }
  | { secretKey: string; type: 'deriveFourShrincsPaymentKeys' }
  | {
      digest: string;
      domain?: 'private-zksys';
      publicKey: string;
      signature: string;
      type: 'verifyRegtestShrincsPayment';
    }
  | {
      domain?: 'private-zksys';
      secretKey: string;
      type: 'deriveRegtestShrincsPayment';
    }
  | {
      digest: string;
      domain?: 'private-zksys';
      expectedPublicKey?: string;
      reservedSlot?: 0;
      secretKey: string;
      type: 'signRegtestShrincsPayment';
    }
  | {
      digest: string;
      expectedPublicKey: string;
      reservedSlot: 0;
      secretKey: string;
      type: 'signGuardianFrame';
    }
  | {
      genesisHash: string;
      scheme?: 'shrincs-sha256';
      secretKey: string;
      type: 'importOwnerMaster';
    }
  | {
      path?: { keyVersion: number; nonce: string; proTxHash: string };
      scheme?: 'shrincs-sha256';
      secretKey: string;
      type: 'deriveOwner';
    }
  | {
      context: SentryManagementContext;
      request: SentryOperationRequest | SentryManagementRequest;
      type: 'verifyFee' | 'reviewOperation';
    }
  | { request: unknown; type: 'validateVote' }
  | {
      context: SentryGovernanceVoteContext;
      request: SentryGovernanceVoteRequest;
      type: 'reviewVote';
    }
  | { publicKeys: string[]; type: 'votingIdentities' }
  | {
      genesisHash?: string;
      role: SentryAuthorityRole;
      scheme: SentryAuthorityScheme;
      secretKey: string;
      type: 'import';
    }
  | {
      context: SentryReviewContext;
      key: SentryAuthorityKey;
      request: SentryOperationRequest;
      type: 'sign';
    }
  | {
      authorizationId: SentryRequiredAuthorization['id'];
      context: SentryManagementContext;
      key: SentryAuthorityKey;
      request: SentryManagementRequest;
      reservedOwnerPublicKey?: string;
      type: 'signManagement';
    }
  | {
      context: SentryGovernanceVoteContext;
      key: SentryAuthorityKey;
      proTxHash: string;
      request: SentryGovernanceVoteRequest;
      type: 'signVote';
    };

export type SentryCryptoResult =
  | { verified: boolean }
  | { publicKey: string }
  | { signature: string }
  | SentryAuthorityKey
  | SentryOperationResponse
  | SentryManagementResponse
  | SentryGovernanceVoteResponse
  | SentryGovernanceVoteRequest
  | SentryGovernanceVoteReview
  | SentryOperationReview
  | SentryManagementReview
  | Array<{ compressed: string; publicKey: string; uncompressed: string }>;

// A block has at most 1,000,000 non-witness bytes. The wallet sends only the
// non-witness serialization of a separate, registered collateral transaction.
export const MAX_SENTRY_COLLATERAL_HEX_LENGTH = 2_000_000;
export const SENTRY_JOB_BYTES = 4 * 1024 * 1024;
export function sentryCollateralJobAllowance(job: SentryCryptoJob): number {
  if (
    job.type !== 'verifyFee' &&
    job.type !== 'reviewOperation' &&
    job.type !== 'signManagement'
  )
    return 0;
  const operation = job.request?.operation;
  if (
    operation !== 'register' &&
    operation !== 'updateRegistrar' &&
    operation !== 'registerOperator' &&
    operation !== 'rotateOperator'
  )
    return 0;
  const raw =
    operation === 'register'
      ? job.context?.registration?.collateralTransactionHex
      : job.context?.registeredCollateralTransactionHex;
  return typeof raw === 'string' &&
    raw.length <= MAX_SENTRY_COLLATERAL_HEX_LENGTH
    ? raw.length
    : 0;
}

export type RunSentryCrypto = <T extends SentryCryptoResult>(
  job: SentryCryptoJob,
  assertCurrent: () => void
) => Promise<T>;
