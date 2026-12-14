import {
  sentryBootstrapOwnerAnchor,
  sentryP2MRRootFromAddress,
  sentryP2MRAddress,
  sentryP2MRRoot,
} from '@sidhujag/sysweb3-sentry/p2mr';
import isEqual from 'lodash/isEqual.js';
import { utils as syscoinUtils } from 'syscoinjs-lib';

import { ResponseSizeLimitError } from '../shared/boundedHttp.ts';
import { assertSynchronousEvmFeeGuard } from '../shared/evmFeeGuard.ts';
import { SENTRY_NETWORKS } from '../shared/sentryNetworks.ts';

import type { SentryOperationHost } from './sentryApprovalHost.ts';
import type {
  SentryRequestScope,
  SentryRequestLifetime,
  SentryApproval,
  SentrySettings,
} from './sentryApprovalTypes.ts';
import type { SentryCollateralAdmission } from './sentryCollateral.ts';
import {
  SentryFeeAuthorizations,
  type SentryFeeReview,
} from './sentryFeeAuthorizations.ts';
import type { SentryAuthorityKey } from './sentryKeyVault.ts';
import { ownerSlotCreator } from './sentryOwnerSlots.ts';
import { readSentryOwnerActivation } from './shrincsActivation.ts';
import type { WalletAuthentication } from '../shared/walletAuthentication.ts';
import type {
  SentryOperationRequest,
  SentryManagementRequest,
  SentryManagementContext,
  SentryReviewContext,
  SentryOperationResponse,
  SentryManagementResponse,
  SentryRequiredAuthorization,
  SentryManagementReview,
} from '@sidhujag/sysweb3-sentry';

type Pending = {
  admission: SentryCollateralAdmission;
  context: SentryManagementContext;
  expiresAt: number;
  lifetime: SentryRequestLifetime;
  publicApproval: SentryApproval;
  scope: SentryRequestScope;
  signing: boolean;
};
const APPROVAL_TTL_MS = 10 * 60 * 1000;
const loadSdk = () =>
  import(
    /* webpackChunkName: "sentry-sdk", webpackExports: ["inspectSentryOperation", "inspectSentryManagementOperation", "validateSentryOperationRequest", "validateSentryManagementRequest", "sentryKeyId","isSentryOwnerDraft","validateSentryOwnerDraft","inspectSentryOwnerDraft","bindSentryOwnerDraft","stripSentryCollateralWitness"] */
    '@sidhujag/sysweb3-sentry'
  );

const inputIds = (
  request: SentryOperationRequest | SentryManagementRequest
) => {
  const transaction = syscoinUtils.bitcoinjs.Transaction.fromHex(
    request.transactionHex
  );
  if (!transaction.ins.length || transaction.ins.length > 32)
    throw new Error('Sentry updates require between 1 and 32 funding inputs');
  return [
    ...new Set<string>(
      transaction.ins.map((input: any) =>
        Buffer.from(input.hash).reverse().toString('hex')
      )
    ),
  ];
};

// Each read independently validates next-block activation. A new tip alone does not change consent.
function sameReviewedContext(
  current: SentryManagementContext,
  prior: SentryManagementContext
) {
  const previous = prior.shrincsOwnerReleaseProfile;
  const next = current.shrincsOwnerReleaseProfile;
  if (!previous || !next) return isEqual(current, prior);
  return isEqual(current, {
    ...prior,
    shrincsOwnerReleaseProfile: {
      ...previous,
      nextBlockHeight: next.nextBlockHeight,
    },
  });
}

/** Existing operation and exact fee-authorization lifecycle, shared by both hosts. */
export function assertReservedSentryChange(
  outputs: readonly { script: Uint8Array; value: bigint | number }[],
  collateralIndex: number,
  reservedScript?: string
) {
  const metadata = outputs.filter((output) => output.script[0] === 0x6a);
  if (metadata.length !== 1 || BigInt(metadata[0]!.value) !== BigInt(0))
    throw new Error(
      'HD Sentry funding requires exactly one zero-value metadata output'
    );
  const change = outputs.filter(
    (output, index) => index !== collateralIndex && output !== metadata[0]
  );
  if (
    change.length > 1 ||
    change.some(
      (output) =>
        !reservedScript ||
        Buffer.from(output.script).toString('hex') !== reservedScript
    )
  )
    throw new Error(
      'Sentry change must match the most recent reservation for this account'
    );
}

export class SharedSentryOperationApprovals {
  private readonly feeAuthorizations = new SentryFeeAuthorizations();
  private readonly approvals = new Map<string, Pending>();
  private readonly host: SentryOperationHost;
  constructor(host: SentryOperationHost) {
    this.host = host;
  }
  private assertCurrent(
    scope: SentryRequestScope,
    lifetime: SentryRequestLifetime
  ) {
    assertSynchronousEvmFeeGuard(() => this.host.assertCurrent(scope));
    assertSynchronousEvmFeeGuard(scope.assertRequestCurrent);
    if (
      !lifetime ||
      typeof lifetime.assertCurrent !== 'function' ||
      typeof lifetime.signal?.aborted !== 'boolean'
    )
      throw new Error('Sentry request lifetime is required');
    assertSynchronousEvmFeeGuard(lifetime.assertCurrent);
    if (lifetime.signal.aborted)
      throw new Error('Sentry request was cancelled');
  }
  public clear() {
    this.approvals.clear();
    this.feeAuthorizations.clear();
  }

  private async context(
    scope: SentryRequestScope,
    request: SentryOperationRequest | SentryManagementRequest,
    lifetime: SentryRequestLifetime,
    reviewed?: SentryManagementContext
  ): Promise<{
    context: SentryManagementContext;
    settings: SentrySettings;
  }> {
    const sdk = await loadSdk();
    this.assertCurrent(scope, lifetime);
    const settings = await this.host.getSettings(scope);
    this.assertCurrent(scope, lifetime);
    if (settings.network !== this.host.network(scope))
      throw new Error('Sentry network changed. Start the operation again.');
    if (
      request.chain.genesisHash !==
      SENTRY_NETWORKS[settings.network].genesisHash
    )
      throw new Error('Switch to the requested Syscoin network.');
    if (!settings.serviceUrl)
      throw new Error(
        'Configure a trusted Sentry data service in wallet settings first'
      );
    const inspection =
      request.operation === 'updateService'
        ? sdk.inspectSentryOperation(request)
        : sdk.isSentryOwnerDraft(request)
        ? sdk.inspectSentryOwnerDraft(request)
        : sdk.inspectSentryManagementOperation(request);
    const funded =
      'fundedCollateral' in inspection
        ? inspection.fundedCollateral
        : undefined;
    const rollover = 'rollover' in inspection ? inspection.rollover : undefined;
    const candidate = funded ?? rollover;
    if (
      scope.latestP2MRChangeScript &&
      (!funded ||
        rollover ||
        !('fundingOutpoint' in request) ||
        !request.fundingOutpoint)
    ) {
      throw new Error(
        'HD Sentry funding requires the single selected registration input'
      );
    }
    const query = new URLSearchParams({ network: settings.network });
    if (inspection.proTxHash) query.set('proTxHash', inspection.proTxHash);
    else if ('collateral' in inspection && inspection.collateral) {
      query.set('collateralTxid', inspection.collateral.txid);
      query.set('collateralVout', String(inspection.collateral.vout));
    } else if (!funded)
      throw new Error(
        'Sentry operation does not identify its node or collateral'
      );
    if (candidate) {
      if (!/^5220[0-9a-f]{64}$/.test(candidate.scriptHex))
        throw new Error(
          'The designated collateral output must use a P2MR address'
        );
      query.set(
        'collateralAddress',
        sentryP2MRAddress(
          candidate.scriptHex.slice(4),
          SENTRY_NETWORKS[settings.network].encoding.bech32Hrp
        )
      );
      query.set('collateralVout', String(candidate.outputIndex));
    }
    const check = () => this.assertCurrent(scope, lifetime);
    const needsOwnerRules =
      scope.latestP2MRChangeScript ||
      ('requiresShrincsOwner' in inspection && inspection.requiresShrincsOwner);
    const shrincsOwnerReleaseProfile = needsOwnerRules
      ? await readSentryOwnerActivation(
          SENTRY_NETWORKS[settings.network].chainId,
          (path) =>
            this.host.readJson(
              scope.network.url.replace(/\/+$/, '') + path,
              65536,
              scope,
              check,
              lifetime.signal
            ),
          check
        )
      : undefined;
    if (needsOwnerRules && !shrincsOwnerReleaseProfile)
      throw new Error(
        'SHRINCS owner authorization requires active rules on the selected Syscoin network.'
      );
    const observation = await this.host.readJson(
      `${settings.serviceUrl}/api/sentry/v1/context?${query}`,
      'collateral' in inspection && inspection.collateral ? 2_001_024 : 65536,
      scope,
      () => this.assertCurrent(scope, lifetime),
      lifetime.signal
    );
    this.assertCurrent(scope, lifetime);
    if (
      observation?.chain?.genesisHash !==
      SENTRY_NETWORKS[settings.network].genesisHash
    )
      throw new Error(
        'The Sentry data service returned a different network genesis'
      );
    if (
      'bootstrapOwnerRoot' in request &&
      request.bootstrapOwnerRoot &&
      observation.boundCollateralRegistration !== true
    )
      throw new Error('Bound collateral registration is not active');
    if (funded && observation.fundedRegistration !== true)
      throw new Error('Funded cold collateral registration is not active');
    if (
      'fundingOutpoint' in request &&
      request.fundingOutpoint &&
      observation.selectedFundingRegistration !== true
    )
      throw new Error('Selected P2MR funding is not active');
    if (
      'bootstrapOwnerRoot' in request &&
      request.bootstrapOwnerRoot &&
      observation.registration?.requiredCollateralSatoshis !==
        SENTRY_NETWORKS[settings.network].collateralSatoshis
    )
      throw new Error(
        'The registration collateral amount differs from the selected network'
      );
    const collateral =
      observation.node?.collateralOutpoint ||
      ('collateral' in inspection ? inspection.collateral : undefined);
    if (
      !funded &&
      (!collateral ||
        !/^[0-9a-f]{64}$/.test(collateral.txid) ||
        !Number.isSafeInteger(collateral.vout) ||
        collateral.vout < 0)
    )
      throw new Error(
        'The Sentry data service did not provide registered collateral'
      );
    const transaction = syscoinUtils.bitcoinjs.Transaction.fromHex(
      request.transactionHex
    );
    if (
      !rollover &&
      collateral &&
      transaction.ins.some(
        (input: any) =>
          Buffer.from(input.hash).reverse().toString('hex') ===
            collateral.txid && input.index === collateral.vout
      )
    )
      throw new Error('Sentry collateral cannot fund a service update');
    const ids = inputIds(request);
    const registeredTxid =
      'requiresRegisteredCollateral' in inspection &&
      inspection.requiresRegisteredCollateral
        ? observation.node?.collateralOutpoint?.txid
        : undefined;
    const rawById = new Map<string, string>();
    for (const raw of reviewed?.previousTransactions ?? [])
      rawById.set(syscoinUtils.bitcoinjs.Transaction.fromHex(raw).getId(), raw);
    if (reviewed?.registeredCollateralTransactionHex) {
      const raw = reviewed.registeredCollateralTransactionHex;
      rawById.set(syscoinUtils.bitcoinjs.Transaction.fromHex(raw).getId(), raw);
    }
    const txids = new Set(ids);
    if (registeredTxid) txids.add(registeredTxid);
    const readTransaction = (url: string) =>
      this.host.readJson(
        url,
        2 * 1024 * 1024,
        scope,
        () => this.assertCurrent(scope, lifetime),
        lifetime.signal
      );
    await Promise.all(
      [...txids].map(async (txid) => {
        if (rawById.has(txid)) return;
        let tx;
        try {
          tx = await readTransaction(
            `${scope.network.url.replace(/\/$/, '')}/api/v2/tx/${txid}`
          );
        } catch (error) {
          if (
            txid !== registeredTxid ||
            !inspection.proTxHash ||
            !(error instanceof ResponseSizeLimitError)
          )
            throw error;
          this.assertCurrent(scope, lifetime);
          const registeredQuery = new URLSearchParams({
            network: settings.network,
            proTxHash: inspection.proTxHash,
          });
          tx = await readTransaction(
            `${settings.serviceUrl}/api/sentry/v1/collateral-transaction?${registeredQuery}`
          );
        }
        const raw = tx?.hex;
        if (typeof raw !== 'string' || !/^(?:[0-9a-fA-F]{2})+$/.test(raw))
          throw new Error('The raw Sentry transaction is missing or malformed');
        if (txid === registeredTxid) {
          rawById.set(
            txid,
            sdk.stripSentryCollateralWitness(
              raw,
              observation.node.collateralOutpoint
            )
          );
        } else {
          if (syscoinUtils.bitcoinjs.Transaction.fromHex(raw).getId() !== txid)
            throw new Error(
              'The funding transaction does not match a Sentry input'
            );
          rawById.set(txid, raw);
        }
      })
    );
    const previousTransactions = ids.map((txid) => rawById.get(txid)!);
    this.assertCurrent(scope, lifetime);
    if (candidate) {
      const prev = new Map(
        previousTransactions.map((raw) => {
          const tx = syscoinUtils.bitcoinjs.Transaction.fromHex(raw);
          return [tx.getId(), tx] as const;
        })
      );
      const selected =
        'fundingOutpoint' in request ? request.fundingOutpoint : undefined;
      if (scope.latestP2MRChangeScript) {
        if (
          !selected ||
          !funded ||
          rollover ||
          transaction.ins.length !== 1 ||
          transaction.ins[0].index !== selected.vout ||
          Buffer.from(transaction.ins[0].hash).reverse().toString('hex') !==
            selected.txid
        )
          throw new Error(
            'HD Sentry funding requires the single selected registration input'
          );
        const reserved = await scope.latestP2MRChangeScript();
        this.assertCurrent(scope, lifetime);
        assertReservedSentryChange(
          transaction.outs,
          funded.outputIndex,
          reserved
        );
      }
      if (selected) {
        if (!scope.selectedPaymentAddress)
          throw new Error(
            'Select the P2MR payment account that owns the funding output'
          );
        const selectedScript = Buffer.from(
          '5220' +
            sentryP2MRRootFromAddress(
              scope.selectedPaymentAddress,
              SENTRY_NETWORKS[settings.network].encoding.bech32Hrp
            ),
          'hex'
        );
        for (const input of transaction.ins) {
          const previous = prev.get(
            Buffer.from(input.hash).reverse().toString('hex')
          )?.outs[input.index];
          if (
            !previous ||
            !Buffer.from(previous.script).equals(Buffer.from(selectedScript))
          )
            throw new Error(
              'The selected P2MR account must own every registration funding input'
            );
        }
      }
      if (rollover && collateral) {
        const registered = prev.get(collateral.txid)?.outs[collateral.vout];
        if (
          !registered ||
          !/^0014[0-9a-f]{40}$/.test(
            Buffer.from(registered.script).toString('hex')
          )
        )
          throw new Error('Pali can roll over native P2WPKH collateral');
      }
      // These reservations use the unsigned txid. Native witness inputs retain
      // that txid through fee signing. Legacy/P2SH inputs can change it.
      for (const input of transaction.ins) {
        const out = prev.get(Buffer.from(input.hash).reverse().toString('hex'))
          ?.outs[input.index];
        if (
          input.script.length ||
          !out ||
          !/^(0014[0-9a-f]{40}|(?:0020|5120|5220)[0-9a-f]{64})$/.test(
            Buffer.from(out.script).toString('hex')
          )
        )
          throw new Error(
            'Funding new Sentry collateral requires native witness inputs with a stable transaction ID'
          );
      }
    }
    return {
      settings,
      context: {
        chain: observation.chain,
        ...(shrincsOwnerReleaseProfile && { shrincsOwnerReleaseProfile }),
        node: observation.node,
        network: SENTRY_NETWORKS[settings.network].encoding,
        allowOperatorPreparation: observation.allowOperatorPreparation === true,
        allowOwnerPreparation: observation.allowOwnerPreparation === true,
        ...(candidate && { approvedCollateralScript: candidate.scriptHex }),
        ...(registeredTxid &&
          !ids.includes(registeredTxid) && {
            registeredCollateralTransactionHex: rawById.get(registeredTxid),
          }),
        registration: funded
          ? {
              collateralVout: funded.outputIndex,
              requiredCollateralSatoshis:
                SENTRY_NETWORKS[settings.network].collateralSatoshis,
            }
          : observation.registration,
        previousTransactions,
        maxFeeSatoshis: settings.maxFeeSatoshis,
      },
    };
  }

  public async prepare(
    rawRequest: unknown,
    origin: string,
    scope: SentryRequestScope,
    lifetime: SentryRequestLifetime
  ): Promise<string> {
    this.assertCurrent(scope, lifetime);
    const admission = await this.host.captureCollateralAdmission(scope);
    this.assertCurrent(scope, lifetime);
    const sdk = await loadSdk();
    const draft = sdk.isSentryOwnerDraft(rawRequest);
    const request =
      (rawRequest as { operation?: unknown })?.operation === 'updateService'
        ? sdk.validateSentryOperationRequest(rawRequest)
        : draft
        ? sdk.validateSentryOwnerDraft(rawRequest)
        : sdk.validateSentryManagementRequest(rawRequest);
    const { context, settings } = await this.context(scope, request, lifetime);
    const review = await this.host.runCrypto<SentryFeeReview>(
      { type: 'reviewOperation', request, context },
      () => this.assertCurrent(scope, lifetime)
    );
    if (
      review.operation === 'updateService' &&
      review.changes.nevmAddress.previous !== review.changes.nevmAddress.next
    ) {
      const status = context.node as typeof context.node & {
        confirmedHash?: string;
        poseBanHeight?: number;
      };
      if (
        !status?.confirmedHash ||
        !/^[0-9a-f]{64}$/i.test(status.confirmedHash) ||
        /^0+$/.test(status.confirmedHash) ||
        !Number.isSafeInteger(status.poseBanHeight) ||
        status.poseBanHeight! >= 0
      )
        throw new Error(
          'An NEVM address change requires a confirmed, non-banned Sentry node'
        );
    }
    const fundingOnly =
      review.operation === 'register' &&
      review.authorizations.length === 0 &&
      !!context.approvedCollateralScript;
    if (context.approvedCollateralScript && 'fields' in review) {
      review.fields.collateralAddress = sentryP2MRAddress(
        context.approvedCollateralScript.slice(4),
        context.network.bech32Hrp
      );
    }
    const keys: SentryApproval['keys'] =
      'authorizations' in review
        ? settings.keys.flatMap((key) =>
            review.authorizations
              .filter(
                (auth) =>
                  !auth.signed &&
                  (!draft || auth.role === 'owner') &&
                  (!draft ||
                    review.fields.ownerSuccessorMode !== 'automatic' ||
                    key.ownerMaster) &&
                  key.role === auth.role &&
                  key.scheme === auth.scheme &&
                  ((key.ownerMaster &&
                    auth.role === 'owner' &&
                    context.node?.pqOwnerRecord?.derivationNonce &&
                    !/^0+$/.test(context.node.pqOwnerRecord.derivationNonce)) ||
                    (key.scheme === 'secp256k1'
                      ? sdk.sentryKeyId(key.publicKey)
                      : draft && key.role === 'owner'
                      ? sentryP2MRRoot(
                          request.chain.genesisHash,
                          'owner',
                          key.publicKey,
                          key.scheme === 'shrincs-sha256' ? 0xc6 : undefined
                        )
                      : key.publicKey) === auth.keyIdentity)
              )
              .map((auth) => ({ ...key, authorizationId: auth.id }))
          )
        : settings.keys.filter(
            (key) =>
              key.role === 'operator' &&
              key.scheme === review.scheme &&
              key.publicKey === context.node!.operatorPublicKey
          );
    if ('authorizations' in review) {
      for (const auth of review.authorizations) {
        const address =
          auth.scheme === 'secp256k1'
            ? syscoinUtils.bitcoinjs.address.toBase58Check(
                Buffer.from(auth.keyIdentity, 'hex'),
                SENTRY_NETWORKS[settings.network].encoding.pubKeyHash
              )
            : '';
        if (
          !auth.signed &&
          auth.scheme === 'secp256k1' &&
          (await this.host.hasWalletAuthority(address, scope))
        )
          keys.push({
            id: `wallet-${auth.id}`,
            label: 'Selected wallet account',
            network: settings.network,
            role: auth.role,
            scheme: auth.scheme,
            publicKey: '',
            authorizationId: auth.id,
          });
      }
    }
    this.assertCurrent(scope, lifetime);
    for (const [id, pending] of this.approvals)
      if (
        pending.expiresAt <= Date.now() ||
        pending.scope.identity !== scope.identity
      )
        this.approvals.delete(id);
    if (this.approvals.size >= 8)
      throw new Error('Too many pending Sentry approvals');
    const id = crypto.randomUUID();
    this.approvals.set(id, {
      admission,
      scope,
      lifetime,
      context,
      expiresAt: Date.now() + APPROVAL_TTL_MS,
      signing: false,
      publicApproval: {
        ...(fundingOnly && { fundingOnly: true }),
        id,
        origin,
        serviceUrl: settings.serviceUrl,
        network: settings.network,
        request,
        review,
        keys,
      },
    });
    return id;
  }

  private pending(id: string) {
    const pending = this.approvals.get(id);
    if (!pending || pending.expiresAt <= Date.now()) {
      this.approvals.delete(id);
      throw new Error(
        'This Sentry approval expired. Start again from the dapp.'
      );
    }
    this.assertCurrent(pending.scope, pending.lifetime);
    return pending;
  }

  public getApproval(id: string): SentryApproval {
    return this.pending(id).publicApproval;
  }

  public cancel(id: string) {
    this.approvals.delete(id);
    this.feeAuthorizations.cancelUnpublished(id);
  }

  public publishFeeAuthorization(id: string) {
    this.feeAuthorizations.publish(id);
  }

  public revalidate() {
    this.feeAuthorizations.revalidate();
  }

  public prepareFeePsbt(transactionHex: string, origin: string): string {
    return this.feeAuthorizations.find(
      transactionHex,
      origin,
      this.host.captureScope().identity
    );
  }

  public getFeeParents(id: string, transactionHex: string): readonly string[] {
    const grant = this.feeAuthorizations.get(
      id,
      transactionHex,
      this.host.captureScope().identity
    );
    return grant.context.previousTransactions;
  }

  public beginFeeSigning(id: string, transactionHex: string) {
    return this.feeAuthorizations.acquire(
      id,
      transactionHex,
      this.host.captureScope().identity
    );
  }

  public async reviewFeePsbt(
    id: string,
    transactionHex: string,
    lifetime: SentryRequestLifetime
  ): Promise<SentryFeeReview> {
    const entry = this.feeAuthorizations.get(
      id,
      transactionHex,
      this.host.captureScope().identity
    );
    const scope = entry.scope;
    this.assertCurrent(scope, lifetime);
    const fresh = await this.context(
      scope,
      entry.request,
      lifetime,
      entry.context
    );
    if (
      !sameReviewedContext(fresh.context, entry.context) ||
      fresh.settings.serviceUrl !== entry.serviceUrl
    )
      throw new Error(
        'Sentry state changed after authorization. Authorize the operation again.'
      );
    const review = await this.host.runCrypto<SentryFeeReview>(
      { type: 'verifyFee', request: entry.request, context: fresh.context },
      () => this.assertCurrent(scope, lifetime)
    );
    this.feeAuthorizations.get(id, transactionHex, scope.identity);
    this.assertCurrent(scope, lifetime);
    if (fresh.context.approvedCollateralScript) {
      const sdk = await loadSdk();
      this.assertCurrent(scope, lifetime);
      const inspection = sdk.inspectSentryManagementOperation(entry.request);
      const cold = inspection.fundedCollateral ?? inspection.rollover;
      if (!cold || cold.scriptHex !== fresh.context.approvedCollateralScript)
        throw new Error(
          'The reviewed collateral output does not match the fee transaction'
        );
      if (inspection.rollover) {
        const prior = fresh.context.node?.collateralOutpoint;
        if (!prior) throw new Error('Missing reviewed collateral input');
        return {
          ...review,
          collateralOutput: cold,
          authorizedCollateralInput: { txid: prior.txid, vout: prior.vout },
        };
      }
      return { ...review, collateralOutput: cold };
    }
    return review;
  }

  private async bindOwner(
    key: SentryAuthorityKey,
    request: SentryManagementRequest,
    review: SentryManagementReview,
    context: SentryManagementContext,
    scope: SentryRequestScope,
    assertCurrent: () => void
  ) {
    const sdk = await loadSdk();
    assertCurrent();
    const node = context.node;
    const record = node?.pqOwnerRecord;
    const draft = sdk.isSentryOwnerDraft(request);
    const bootstrap =
      request.operation === 'register' && !!review.fields.bootstrapOwnerRoot;
    if (bootstrap && key.scheme === 'shrincs-sha256' && key.initialOwnerOpened)
      throw new Error(
        'A restored owner master cannot authorize a new bootstrap'
      );
    if (bootstrap && !draft)
      throw new Error(
        'Start bound registration with an unopened bootstrap owner draft'
      );
    const bootstrapPoint = bootstrap
      ? sdk.inspectSentryOwnerDraft(request).collateral
      : undefined;
    const automatic = draft && review.fields.ownerSuccessorMode === 'automatic';
    let nonce = automatic
      ? Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')
      : draft
      ? '0'.repeat(64)
      : review.fields.pqOwnerDerivationNonce ?? '';
    if (
      (bootstrap ? !bootstrapPoint || !key.ownerMaster : !node || !record) ||
      !/^[a-f0-9]{64}$/.test(nonce) ||
      (automatic && /^0+$/.test(nonce))
    )
      throw new Error('Missing Sentry owner rotation information');

    const generatedNonce = automatic ? nonce : undefined;
    const intent = review.fields.bootstrapEnrollmentIntent;
    if (bootstrap && !intent)
      throw new Error('Missing reviewed bootstrap enrollment');
    const claim = bootstrap && intent ? { intent, nonce } : undefined;
    if (claim) {
      if (!this.host.ownerDisclosure)
        throw new Error('Owner disclosure storage is unavailable');
      nonce = (await this.host.ownerDisclosure(
        scope,
        key.publicKey,
        claim,
        false,
        assertCurrent
      ))!;
      claim.nonce = nonce;
      assertCurrent();
    }
    let signer: SentryAuthorityKey | undefined;
    try {
      if (key.ownerMaster) {
        const parent = bootstrap ? undefined : record!.derivationNonce;
        const path =
          parent && !/^0+$/.test(parent)
            ? {
                proTxHash:
                  record!.keyVersion === 1
                    ? sentryBootstrapOwnerAnchor(node!.collateralOutpoint!)
                    : node!.proTxHash,
                keyVersion: record!.keyVersion,
                nonce: parent,
              }
            : undefined;
        signer = await this.host.runCrypto<SentryAuthorityKey>(
          {
            type: 'deriveOwner',
            secretKey: key.secretKey,
            path,
            ...(key.scheme === 'shrincs-sha256' ? { scheme: key.scheme } : {}),
          },
          assertCurrent
        );
        assertCurrent();
      } else signer = key;
      const root = sentryP2MRRoot(
        context.chain.genesisHash,
        'owner',
        signer.publicKey,
        key.scheme === 'shrincs-sha256' ? 0xc6 : undefined
      );
      if (
        root !==
          (bootstrap ? review.fields.bootstrapOwnerRoot : record!.commitment) ||
        (!draft &&
          signer.publicKey !==
            review.authorizations.find((auth) => auth.role === 'owner')
              ?.keyIdentity)
      )
        throw new Error(
          'The selected key does not control the registered Sentry owner'
        );
      let localSuccessor: string | undefined;
      let successor = review.fields.pqOwnerCommitment ?? '';
      if (!/^0+$/.test(nonce)) {
        if (!key.ownerMaster)
          throw new Error('Automatic rotation requires an owner master');
        const next = await this.host.runCrypto<SentryAuthorityKey>(
          {
            type: 'deriveOwner',
            ...(key.scheme === 'shrincs-sha256' ? { scheme: key.scheme } : {}),
            secretKey: key.secretKey,
            path: {
              proTxHash: bootstrap
                ? sentryBootstrapOwnerAnchor(bootstrapPoint!)
                : node!.proTxHash,
              keyVersion: bootstrap ? 1 : record!.keyVersion + 1,
              nonce,
            },
          },
          assertCurrent
        );
        try {
          assertCurrent();
          const derived = sentryP2MRRoot(
            context.chain.genesisHash,
            'owner',
            next.publicKey,
            key.scheme === 'shrincs-sha256' ? 0xc6 : undefined
          );
          if (!automatic && derived !== successor)
            throw new Error(
              'The proposed successor does not belong to this owner master'
            );
          successor = derived;
          if (nonce === generatedNonce) localSuccessor = next.publicKey;
        } finally {
          next.secretKey = '';
        }
      }
      let successorSuite = key.scheme === 'shrincs-sha256' ? 0xc6 : 0xc2;
      if (!bootstrap && /^0+$/.test(nonce)) {
        const settings = await this.host.getSettings(scope);
        assertCurrent();
        const recipients = settings.keys.filter(
          (recipient) =>
            recipient.network === settings.network &&
            recipient.role === 'owner' &&
            ['shrincs-sha256', 'slh-dsa-shake-128s'].includes(
              recipient.scheme
            ) &&
            sentryP2MRRoot(
              context.chain.genesisHash,
              'owner',
              recipient.publicKey,
              recipient.scheme === 'shrincs-sha256' ? 0xc6 : 0xc2
            ) === successor
        );
        if (recipients.length !== 1)
          throw new Error(
            'The successor owner suite is not authorized by a local recipient key'
          );
        successorSuite =
          recipients[0]!.scheme === 'shrincs-sha256' ? 0xc6 : 0xc2;
      }
      const reviewedSuite = Number(
        review.fields.nextOwnerLeafVersion ??
          (bootstrap ? review.fields.ownerLeafVersion : undefined) ??
          0xc2
      );
      if (successorSuite !== reviewedSuite)
        throw new Error(
          'The reviewed successor owner suite differs from the local authorization'
        );
      const bound = draft
        ? sdk.bindSentryOwnerDraft(request, context, {
            nextOwnerLeafVersion: successorSuite,
            pqOwnerOpening: signer.publicKey,
            pqOwnerCommitment: successor,
            pqOwnerDerivationNonce: nonce,
          })
        : request;
      if (claim) {
        if (
          (await this.host.ownerDisclosure!(
            scope,
            key.publicKey,
            claim,
            true,
            assertCurrent
          )) !== nonce
        )
          throw new Error(
            'The approved bootstrap enrollment changed before signing'
          );
      } else if (key.ownerMaster && record!.keyVersion === 1) {
        if (!this.host.ownerDisclosure)
          throw new Error('Owner disclosure storage is unavailable');
        await this.host.ownerDisclosure(
          scope,
          key.publicKey,
          true,
          true,
          assertCurrent
        );
      }
      assertCurrent();
      return {
        key: signer,
        request: bound,
        localSuccessor,
        master:
          key.ownerMaster && key.scheme === 'shrincs-sha256'
            ? key.publicKey
            : undefined,
      };
    } catch (error) {
      if (signer) signer.secretKey = '';
      throw error;
    } finally {
      if (key.ownerMaster) key.secretKey = '';
    }
  }

  public async sign(params: {
    authorizationId?: SentryRequiredAuthorization['id'];
    id: string;
    keyId: string;
    password: WalletAuthentication;
  }) {
    const pending = this.pending(params.id);
    if (pending.signing)
      throw new Error('This Sentry approval is already being signed');
    pending.signing = true;
    const assertPending = () => {
      if (this.pending(params.id) !== pending)
        throw new Error('Sentry approval was cancelled');
    };
    try {
      return await this.host.runExclusive(async () => {
        assertPending();
        const { scope, publicApproval, lifetime } = pending;
        const fresh = await this.context(
          scope,
          publicApproval.request,
          lifetime,
          pending.context
        );
        assertPending();
        if (
          !sameReviewedContext(fresh.context, pending.context) ||
          fresh.settings.serviceUrl !== publicApproval.serviceUrl
        )
          throw new Error(
            'Sentry state changed after review. Start the operation again.'
          );
        if (
          publicApproval.fundingOnly &&
          (params.keyId !== '' || params.authorizationId !== undefined)
        )
          throw new Error(
            'Funding-only registration cannot use a payload signing key'
          );
        if (
          !publicApproval.fundingOnly &&
          !publicApproval.keys.some(
            (key) =>
              key.id === params.keyId &&
              key.authorizationId === params.authorizationId
          )
        )
          throw new Error('Select the registered operator key');
        const selectedAuthority =
          params.keyId.startsWith('wallet-') &&
          'authorizations' in publicApproval.review
            ? publicApproval.review.authorizations.find(
                (candidate) =>
                  candidate.id === params.authorizationId &&
                  candidate.scheme === 'secp256k1'
              )
            : undefined;
        const walletAuthorities = selectedAuthority
          ? [
              {
                address: syscoinUtils.bitcoinjs.address.toBase58Check(
                  Buffer.from(selectedAuthority.keyIdentity, 'hex'),
                  SENTRY_NETWORKS[publicApproval.network].encoding.pubKeyHash
                ),
                purpose: 'management' as const,
              },
            ]
          : [];
        const collateral = fresh.context.node?.collateralOutpoint;
        const ownsCollateral =
          !!collateral && (await this.host.ownsCollateral(collateral, scope));
        assertPending();
        const signed = await this.host.withSigningMaterial(
          {
            authentication: params.password,
            scope,
            walletAuthorities,
            signal: lifetime.signal,
            assertCurrent: assertPending,
          },
          async (material) => {
            let key: SentryAuthorityKey | undefined;
            try {
              let response: SentryOperationResponse | SentryManagementResponse;
              if (publicApproval.fundingOnly) {
                await this.host.runCrypto(
                  {
                    type: 'verifyFee',
                    request: publicApproval.request,
                    context: fresh.context,
                  },
                  assertPending
                );
                response = {
                  version: 1,
                  operation: 'register',
                  signedAuthorization: null,
                  complete: true,
                  transactionHex: publicApproval.request.transactionHex,
                };
              } else {
                if (
                  params.keyId.startsWith('wallet-') &&
                  'authorizations' in publicApproval.review
                ) {
                  const auth = publicApproval.review.authorizations.find(
                    (candidate) =>
                      candidate.id === params.authorizationId &&
                      candidate.scheme === 'secp256k1'
                  );
                  if (!auth)
                    throw new Error('Invalid wallet authority selection');
                  const address = syscoinUtils.bitcoinjs.address.toBase58Check(
                    Buffer.from(auth.keyIdentity, 'hex'),
                    SENTRY_NETWORKS[publicApproval.network].encoding.pubKeyHash
                  );
                  const secret = material.resolveWalletAuthority({
                    address,
                    purpose: 'management',
                  });
                  if (!secret)
                    throw new Error(
                      'Selected wallet has no private Sentry authority key'
                    );
                  key = await this.host.runCrypto<SentryAuthorityKey>(
                    {
                      type: 'import',
                      role: auth.role,
                      scheme: 'secp256k1',
                      secretKey: secret.secretKey,
                    },
                    assertPending
                  );
                } else
                  key = await this.host.loadKey({
                    scope,
                    network: publicApproval.network,
                    id: params.keyId,
                    seed: material.seed,
                    assertCurrent: assertPending,
                  });
                assertPending();
                let signingRequest = publicApproval.request;
                let ownerMaster: string | undefined;
                let localSuccessor: string | undefined;
                if (
                  key.role === 'owner' &&
                  (key.scheme === 'slh-dsa-shake-128s' ||
                    key.scheme === 'shrincs-sha256') &&
                  signingRequest.operation !== 'updateService'
                ) {
                  const bound = await this.bindOwner(
                    key,
                    signingRequest,
                    publicApproval.review as SentryManagementReview,
                    fresh.context,
                    scope,
                    assertPending
                  );
                  key = bound.key;
                  signingRequest = bound.request;
                  ownerMaster = bound.master;
                  localSuccessor = bound.localSuccessor;
                  assertPending();
                }
                if (publicApproval.request.operation === 'register') {
                  const sdk = await loadSdk();
                  const registration =
                    sdk.inspectSentryManagementOperation(
                      signingRequest
                    ).collateral;
                  if (!registration)
                    throw new Error('Missing verified registration collateral');
                  await this.host.reserveCollateral(
                    scope,
                    {
                      admission: pending.admission,
                      reservation: {
                        ...registration,
                        pendingRegistration: true,
                      },
                    },
                    assertPending
                  );
                }
                // Importing an operator key does not import or prove ownership of collateral.
                // A separate account may own it; authorization must not depend on this check.
                if (collateral && ownsCollateral) {
                  assertPending();
                  await this.host.reserveCollateral(
                    scope,
                    {
                      admission: pending.admission,
                      reservation: {
                        ...collateral,
                        proTxHash: publicApproval.review.proTxHash!,
                      },
                    },
                    assertPending
                  );
                }
                let reservedOwnerPublicKey: string | undefined;
                const creator =
                  ownerMaster &&
                  ownerSlotCreator(scope.rootPublicIdentity, params.keyId);
                if (creator && ownerMaster && this.host.sentryOwnerSlots) {
                  try {
                    if (
                      await this.host.sentryOwnerSlots.reserve(
                        ownerMaster,
                        key.publicKey,
                        creator,
                        assertPending
                      )
                    )
                      reservedOwnerPublicKey = key.publicKey;
                  } catch {
                    assertPending();
                  } // An unavailable journal permits only stateless signing.
                }
                response = await this.host.runCrypto<
                  SentryOperationResponse | SentryManagementResponse
                >(
                  signingRequest.operation === 'updateService'
                    ? {
                        type: 'sign',
                        request: signingRequest,
                        context: fresh.context as SentryReviewContext,
                        key,
                      }
                    : {
                        type: 'signManagement',
                        ...(reservedOwnerPublicKey && {
                          reservedOwnerPublicKey,
                        }),
                        request: signingRequest,
                        context: fresh.context,
                        key,
                        authorizationId: params.authorizationId!,
                      },
                  assertPending
                );
                if (
                  ownerMaster &&
                  creator &&
                  localSuccessor &&
                  this.host.sentryOwnerSlots
                ) {
                  try {
                    await this.host.sentryOwnerSlots.recordSuccessor(
                      ownerMaster,
                      localSuccessor,
                      creator,
                      assertPending
                    );
                  } catch {
                    assertPending();
                  }
                }
              }
              assertPending();
              if (
                response.operation === 'updateService' ||
                ('complete' in response && response.complete)
              ) {
                const feeRequest = {
                  ...publicApproval.request,
                  transactionHex: response.transactionHex,
                };
                if (
                  !isEqual(
                    inputIds(feeRequest),
                    inputIds(publicApproval.request)
                  )
                )
                  throw new Error(
                    'Sentry funding inputs changed during signing'
                  );
                if (fresh.context.approvedCollateralScript) {
                  const sdk = await loadSdk();
                  assertPending();
                  const inspection =
                    sdk.inspectSentryManagementOperation(feeRequest);
                  const cold =
                    inspection.fundedCollateral ?? inspection.rollover;
                  if (
                    !cold ||
                    cold.scriptHex !== fresh.context.approvedCollateralScript
                  )
                    throw new Error(
                      'The approved collateral output changed during signing'
                    );
                  await this.host.reserveCollateral(
                    scope,
                    {
                      admission: pending.admission,
                      reservation: {
                        txid: syscoinUtils.bitcoinjs.Transaction.fromHex(
                          response.transactionHex
                        ).getId(),
                        vout: cold.outputIndex,
                        pendingRegistration: true,
                        ...(inspection.rollover && {
                          rolloverFor: inspection.proTxHash,
                        }),
                      },
                    },
                    assertPending
                  );
                  assertPending();
                }
                this.feeAuthorizations.remember({
                  parentId: params.id,
                  context: fresh.context,
                  origin: publicApproval.origin,
                  request: feeRequest,
                  scope,
                  serviceUrl: publicApproval.serviceUrl,
                });
              }
              return response;
            } finally {
              if (key) key.secretKey = '';
            }
          }
        );
        assertPending();
        this.approvals.delete(params.id);
        return signed;
      });
    } finally {
      pending.signing = false;
    }
  }
}
