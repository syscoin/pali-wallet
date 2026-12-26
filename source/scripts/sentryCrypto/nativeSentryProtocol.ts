import { PQ_FUNDING_VOTE_BYTES } from '@sidhujag/sysweb3-sentry/p2mr';

import { assertJsonTextBudget } from '../../shared/jsonTextBudget.ts';
import {
  isCoreShrincsVotingBackup,
  isCoreShrincsCollateralBackup,
  isCoreShrincsOwnerBackup,
} from '../../shared/sentryOwnerBackup.ts';
import {
  SENTRY_JOB_BYTES,
  MAX_SENTRY_COLLATERAL_HEX_LENGTH,
  sentryCollateralJobAllowance,
} from '../../wallet/sentryCryptoJobs.ts';
import {
  isAllowedSentryKeyRoleScheme,
  isSentryAuthorityKey,
} from '../../wallet/sentryKeyVault.ts';

import { SENTRY_CRYPTO_JOB } from './nativeJobId.ts';
import type {
  SentryCryptoJob,
  SentryCryptoResult,
} from '../../wallet/sentryCryptoJobs.ts';

export const NATIVE_SENTRY_MESSAGE_LIMIT = SENTRY_JOB_BYTES;
// Bound the bridge message before accepting a result from the signing worker.
const PQ_FUNDING_BASE64_LENGTH = 4 * Math.ceil(PQ_FUNDING_VOTE_BYTES / 3);
const failed = () => new Error('SENTRY_EXECUTION_FAILED');
const object = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const exact = (value: unknown, required: string[], optional: string[] = []) =>
  object(value) &&
  required.every((key) => Object.hasOwn(value, key)) &&
  Object.keys(value).every((key) => [...required, ...optional].includes(key));
const hex = (value: unknown, bytes?: number): value is string =>
  typeof value === 'string' &&
  (bytes === undefined
    ? /^(?:[0-9a-f]{2})+$/.test(value)
    : new RegExp(`^[0-9a-f]{${bytes * 2}}$`).test(value));
const authIds = ['collateral', 'owner', 'operator', 'newOwner', 'newOperator'];
const operations = [
  'register',
  'updateRegistrar',
  'revoke',
  'registerOperator',
  'rotateOperator',
];
function parse(json: string, limit = NATIVE_SENTRY_MESSAGE_LIMIT): any {
  if (typeof json !== 'string' || json.length > limit) throw failed();
  try {
    assertJsonTextBudget(json, {
      depth: 24,
      nodes: 32_000,
      tokenCharacters: limit,
      whitespace: true,
    });
    return JSON.parse(json);
  } catch {
    throw failed();
  }
}

/** This domain accepts the fixed SDK job union, never code, a URL or a worker name. */
export function captureNativeSentryInput(json: string): SentryCryptoJob {
  const envelope = parse(
    json,
    NATIVE_SENTRY_MESSAGE_LIMIT + MAX_SENTRY_COLLATERAL_HEX_LENGTH
  );
  if (
    !exact(envelope, ['version', 'kind', 'job']) ||
    envelope.version !== 1 ||
    envelope.kind !== 'sentry'
  )
    throw failed();
  const job = envelope.job;
  if (!object(job)) throw failed();
  if (job.type === 'deriveFourShrincsPaymentKeys' && !hex(job.secretKey, 192))
    throw failed();
  const fields: Record<SentryCryptoJob['type'], string[]> = {
    signColdCollateral: [
      'type',
      'key',
      'network',
      'digest',
      'collateralAddress',
    ],
    verifyColdCollateral: ['type', 'publicKey', 'digest', 'signature'],
    verifyFee: ['type', 'context', 'request'],
    reviewOperation: ['type', 'context', 'request'],
    validateVote: ['type', 'request'],
    reviewVote: ['type', 'request', 'context'],
    votingIdentities: ['type', 'publicKeys'],
    import: ['type', 'role', 'scheme', 'secretKey'],
    importOwnerMaster: ['type', 'secretKey', 'genesisHash'],
    deriveOwner: ['type', 'secretKey'],
    signGuardianFrame: [
      'type',
      'secretKey',
      'digest',
      'expectedPublicKey',
      'reservedSlot',
    ],
    verifyRegtestShrincsPayment: ['type', 'publicKey', 'digest', 'signature'],
    signRegtestShrincsPayment: ['type', 'secretKey', 'digest'],
    deriveRegtestShrincsPayment: ['type', 'secretKey'],
    deriveFourShrincsPaymentKeys: ['type', 'secretKey'],
    sign: ['type', 'context', 'request', 'key'],
    signManagement: ['type', 'context', 'request', 'key', 'authorizationId'],
    signVote: ['type', 'context', 'request', 'key', 'proTxHash'],
  };
  if (
    !Object.hasOwn(fields, job.type) ||
    !exact(
      job,
      fields[job.type as SentryCryptoJob['type']],
      job.type === 'import'
        ? ['genesisHash']
        : job.type === 'deriveOwner'
        ? ['path', 'scheme']
        : job.type === 'signManagement'
        ? ['reservedOwnerPublicKey']
        : job.type === 'importOwnerMaster'
        ? ['scheme']
        : job.type === 'signRegtestShrincsPayment'
        ? ['domain', 'expectedPublicKey', 'reservedSlot']
        : [
            'deriveRegtestShrincsPayment',
            'verifyRegtestShrincsPayment',
          ].includes(job.type)
        ? ['domain']
        : []
    )
  )
    throw failed();
  if ('context' in job && (!object(job.context) || !object(job.context.chain)))
    throw failed();
  if ('request' in job && job.type !== 'validateVote' && !object(job.request))
    throw failed();
  if (
    json.length >
    NATIVE_SENTRY_MESSAGE_LIMIT +
      sentryCollateralJobAllowance(job as SentryCryptoJob)
  )
    throw failed();
  if (
    'key' in job &&
    (!exact(
      job.key,
      ['publicKey', 'role', 'scheme', 'secretKey'],
      job.type === 'signColdCollateral' ? ['bootstrapOwnerRoot'] : []
    ) ||
      !isSentryAuthorityKey(job.key))
  )
    throw failed();
  if (
    job.type === 'import' &&
    (!isAllowedSentryKeyRoleScheme(job.role, job.scheme) ||
      (job.scheme === 'shrincs-sha256'
        ? !hex(job.genesisHash, 32) ||
          (!hex(job.secretKey, 48) &&
            !(
              (job.role === 'voting' &&
                isCoreShrincsVotingBackup(job.secretKey)) ||
              (job.role === 'collateral' &&
                isCoreShrincsCollateralBackup(job.secretKey))
            ))
        : job.genesisHash !== undefined || !hex(job.secretKey, 32)))
  )
    throw failed();
  if (
    job.type === 'importOwnerMaster' &&
    ((!hex(job.secretKey, 64) && !isCoreShrincsOwnerBackup(job.secretKey)) ||
      !hex(job.genesisHash, 32))
  )
    throw failed();
  if ('domain' in job && job.domain !== 'private-zksys') throw failed();
  if (
    job.type === 'signGuardianFrame' &&
    (job.reservedSlot !== 0 ||
      !hex(job.secretKey, 48) ||
      !hex(job.expectedPublicKey, 48) ||
      !hex(job.digest, 32))
  )
    throw failed();
  if (
    job.type === 'verifyRegtestShrincsPayment' &&
    (!hex(job.publicKey, 48) ||
      !hex(job.digest, 32) ||
      !(
        hex(job.signature, 5777) ||
        [548, 564, 580].some((n) => hex(job.signature, n))
      ))
  )
    throw failed();
  if (
    (job.type === 'signRegtestShrincsPayment' ||
      job.type === 'deriveRegtestShrincsPayment') &&
    !hex(job.secretKey, 48)
  )
    throw failed();
  if (
    job.type === 'signRegtestShrincsPayment' &&
    (!hex(job.digest, 32) ||
      (job.reservedSlot === undefined) !==
        (job.expectedPublicKey === undefined) ||
      (job.reservedSlot !== undefined &&
        (job.reservedSlot !== 0 ||
          !hex(job.expectedPublicKey, 48) ||
          job.domain !== undefined)))
  )
    throw failed();
  if (
    (job.type === 'deriveOwner' || job.type === 'importOwnerMaster') &&
    job.scheme !== 'shrincs-sha256'
  )
    throw failed();
  if (job.type === 'deriveOwner') {
    if (!hex(job.secretKey, 64)) throw failed();
    if (
      job.path !== undefined &&
      (!exact(job.path, ['proTxHash', 'keyVersion', 'nonce']) ||
        !hex(job.path.proTxHash, 32) ||
        !hex(job.path.nonce, 32) ||
        !Number.isSafeInteger(job.path.keyVersion) ||
        job.path.keyVersion < 1 ||
        job.path.keyVersion > 0xffffffff)
    )
      throw failed();
  }
  if (
    job.type === 'signManagement' &&
    job.reservedOwnerPublicKey !== undefined &&
    (!hex(job.reservedOwnerPublicKey, 48) ||
      job.key?.scheme !== 'shrincs-sha256' ||
      job.key?.role !== 'owner' ||
      job.key.publicKey !== job.reservedOwnerPublicKey)
  )
    throw failed();
  if (job.type === 'signManagement' && !authIds.includes(job.authorizationId))
    throw failed();
  if (
    job.type === 'signColdCollateral' &&
    (!hex(job.digest, 32) ||
      !['mainnet', 'testnet'].includes(job.network) ||
      typeof job.collateralAddress !== 'string' ||
      !/^(?:sys|tsys)1z[a-z0-9]{58}$/.test(job.collateralAddress) ||
      job.key.role !== 'collateral' ||
      job.key.scheme !== 'shrincs-sha256')
  )
    throw failed();
  if (
    job.type === 'verifyColdCollateral' &&
    (!hex(job.digest, 32) ||
      !hex(job.publicKey, 48) ||
      !hex(job.signature, 5777) ||
      !job.signature.startsWith('ff'))
  )
    throw failed();
  if (job.type === 'signVote' && !hex(job.proTxHash, 32)) throw failed();
  if (
    job.type === 'votingIdentities' &&
    (!Array.isArray(job.publicKeys) ||
      job.publicKeys.length > 100 ||
      !job.publicKeys.every((key: unknown) => hex(key, 33)))
  )
    throw failed();
  return job as SentryCryptoJob;
}

export function eraseNativeSentryInput(job: SentryCryptoJob | undefined) {
  if (
    job &&
    typeof job === 'object' &&
    'key' in job &&
    job.key &&
    typeof job.key === 'object'
  )
    job.key.secretKey = '';
  if (job && 'secretKey' in job) job.secretKey = '';
}

function assertResult(
  result: unknown,
  job: SentryCryptoJob
): asserts result is SentryCryptoResult {
  if (job.type === 'signColdCollateral') {
    if (
      !object(result) ||
      !exact(result, ['signature']) ||
      !hex(result.signature, 5777) ||
      !result.signature.startsWith('ff')
    )
      throw failed();
    return;
  }
  if (
    job.type === 'verifyColdCollateral' ||
    job.type === 'verifyRegtestShrincsPayment'
  ) {
    if (
      !object(result) ||
      !exact(result, ['verified']) ||
      typeof result.verified !== 'boolean'
    )
      throw failed();
    return;
  }
  if (
    job.type === 'deriveRegtestShrincsPayment' ||
    job.type === 'deriveFourShrincsPaymentKeys'
  ) {
    if (
      !object(result) ||
      !exact(result, ['publicKey']) ||
      !hex(
        result.publicKey,
        job.type === 'deriveFourShrincsPaymentKeys' ? 192 : 48
      )
    )
      throw failed();
    return;
  }
  if (
    job.type === 'signRegtestShrincsPayment' ||
    job.type === 'signGuardianFrame'
  ) {
    if (
      !object(result) ||
      !exact(result, ['signature']) ||
      !hex(result.signature, job.reservedSlot === 0 ? 548 : 5777) ||
      (job.reservedSlot === 0 && !result.signature.startsWith('fe'))
    )
      throw failed();
    return;
  }
  if (job.type === 'importOwnerMaster' || job.type === 'deriveOwner') {
    const master = job.type === 'importOwnerMaster';
    if (
      !exact(result, [
        'role',
        'scheme',
        'publicKey',
        'secretKey',
        ...(master ? ['ownerMaster'] : []),
        ...(master && object(result) && result.ownerBackupPath !== undefined
          ? ['ownerBackupPath']
          : []),
        ...(master && object(result) && result.initialOwnerOpened === true
          ? ['initialOwnerOpened']
          : []),
      ]) ||
      !isSentryAuthorityKey(result) ||
      result.role !== 'owner' ||
      result.scheme !== job.scheme ||
      (master && result.ownerMaster !== true)
    )
      throw failed();
    return;
  }
  if (job.type === 'import') {
    const binding =
      isCoreShrincsCollateralBackup(job.secretKey) &&
      job.secretKey.length === 320
        ? job.secretKey.slice(-72, -8)
        : undefined;
    if (
      !exact(result, [
        'publicKey',
        'role',
        'scheme',
        'secretKey',
        ...(binding ? ['bootstrapOwnerRoot'] : []),
      ]) ||
      !isSentryAuthorityKey(result) ||
      result.bootstrapOwnerRoot !== binding ||
      result.role !== job.role ||
      result.scheme !== job.scheme
    )
      throw failed();
    return;
  }
  const publicTree = (value: unknown, depth = 0): void => {
    if (depth > 24) throw failed();
    if (!value || typeof value !== 'object') return;
    if (Object.hasOwn(value, 'secretKey')) throw failed();
    for (const item of Object.values(value)) publicTree(item, depth + 1);
  };
  publicTree(result);
  if (job.type === 'votingIdentities') {
    if (
      !Array.isArray(result) ||
      result.length !== job.publicKeys.length ||
      !result.every(
        (item, index) =>
          exact(item, ['publicKey', 'compressed', 'uncompressed']) &&
          item.publicKey === job.publicKeys[index] &&
          hex(item.compressed, 20) &&
          hex(item.uncompressed, 20)
      )
    )
      throw failed();
    return;
  }
  if (!object(result)) throw failed();
  if (job.type === 'sign') {
    if (
      !exact(result, [
        'version',
        'operation',
        'transactionHex',
        'operatorPublicKey',
        'authorizationHash',
      ]) ||
      result.version !== 1 ||
      result.operation !== 'updateService' ||
      !hex(result.transactionHex) ||
      result.operatorPublicKey !== job.key.publicKey ||
      !hex(result.authorizationHash, 32)
    )
      throw failed();
  } else if (job.type === 'signManagement') {
    if (
      !exact(result, [
        'version',
        'operation',
        'transactionHex',
        'signedAuthorization',
        'complete',
      ]) ||
      result.version !== 1 ||
      result.operation !== job.request.operation ||
      !hex(result.transactionHex) ||
      result.signedAuthorization !== job.authorizationId ||
      typeof result.complete !== 'boolean'
    )
      throw failed();
  } else if (job.type === 'signVote') {
    const node = job.request.nodes.find(
      (item) => item.proTxHash === job.proTxHash
    );
    if (
      !exact(result, [
        'proTxHash',
        'collateralOutpoint',
        'voteSig',
        'signatureHash',
        'voteHash',
      ]) ||
      result.proTxHash !== job.proTxHash ||
      !node ||
      !exact(result.collateralOutpoint, ['txid', 'vout']) ||
      result.collateralOutpoint.txid !== node.collateralOutpoint.txid ||
      result.collateralOutpoint.vout !== node.collateralOutpoint.vout ||
      typeof result.voteSig !== 'string' ||
      !(job.request.chain.era === 'pq-v4'
        ? job.key.scheme === 'shrincs-sha256' &&
          result.voteSig.length === PQ_FUNDING_BASE64_LENGTH &&
          /^[A-Za-z0-9+/]+[AEIMQUYcgkosw048]=$/.test(result.voteSig)
        : job.key.scheme === 'secp256k1' &&
          /^[A-Za-z0-9+/]{87}=$/.test(result.voteSig)) ||
      !hex(result.signatureHash, 32) ||
      !hex(result.voteHash, 32)
    )
      throw failed();
  } else if (job.type === 'validateVote') {
    if (
      !exact(
        result,
        [
          'version',
          'chain',
          'proposalHash',
          'signal',
          'outcome',
          'timestamp',
          'nodes',
        ],
        ['signingBlock']
      ) ||
      result.version !== 1 ||
      !object(result.chain) ||
      !['legacy-v3', 'pq-v4'].includes(result.chain.era) ||
      !hex(result.chain.genesisHash, 32) ||
      !hex(result.proposalHash, 32) ||
      result.signal !== 'funding' ||
      !['yes', 'no', 'abstain'].includes(result.outcome) ||
      !Number.isSafeInteger(result.timestamp) ||
      !Array.isArray(result.nodes) ||
      result.nodes.length < 1 ||
      result.nodes.length > 20
    )
      throw failed();
  } else if (job.type === 'reviewVote') {
    if (
      !exact(
        result,
        ['request', 'nodes'],
        [
          'proposal',
          ...(job.request.chain.era === 'pq-v4' ? ['signingBlock'] : []),
        ]
      ) ||
      !object(result.request) ||
      !Array.isArray(result.nodes) ||
      result.request.proposalHash !== job.request.proposalHash ||
      result.nodes.length !== job.request.nodes.length
    )
      throw failed();
  } else if (job.request.operation === 'updateService') {
    if (
      !exact(result, [
        'operation',
        'scheme',
        'chain',
        'proTxHash',
        'changes',
        'feeSatoshis',
        'inputCount',
        'outputs',
        'authorizationHash',
      ]) ||
      result.operation !== 'updateService' ||
      !['bls-basic', 'shrincs-sha256'].includes(result.scheme) ||
      !hex(result.authorizationHash, 32)
    )
      throw failed();
  } else if (
    !exact(
      result,
      [
        'operation',
        'chain',
        'feeSatoshis',
        'outputs',
        'fields',
        'authorizations',
      ],
      ['proTxHash']
    ) ||
    !operations.includes(result.operation) ||
    result.operation !== job.request.operation ||
    !Array.isArray(result.authorizations)
  )
    throw failed();
}

export type NativeSentryMessage = { id: string; kind: 'sentry'; version: 1 } & (
  | { type: 'error' | 'disposed' | 'sdk-start' }
  | { result: SentryCryptoResult; type: 'success' }
);

/** The input job fixes the only accepted result shape; raw worker errors reject. */
export function readNativeSentryMessage(
  json: string,
  id: string,
  job: SentryCryptoJob
): NativeSentryMessage {
  if (!SENTRY_CRYPTO_JOB.test(id)) throw failed();
  const value = parse(json);
  if (
    !object(value) ||
    value.version !== 1 ||
    value.kind !== 'sentry' ||
    value.id !== id
  )
    throw failed();
  if (
    (value.type === 'error' ||
      value.type === 'disposed' ||
      value.type === 'sdk-start') &&
    exact(value, ['version', 'kind', 'id', 'type'])
  )
    return value as NativeSentryMessage;
  if (
    value.type !== 'success' ||
    !exact(value, ['version', 'kind', 'id', 'type', 'result'])
  )
    throw failed();
  assertResult(value.result, job);
  return value as NativeSentryMessage;
}
