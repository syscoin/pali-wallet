import {
  ZeroAddress,
  ZeroHash,
  hexlify,
  isHexString,
  toQuantity,
} from 'ethers';

import { normalizeFrameBatch } from '../shared/frameBatch.ts';
import {
  frameSiteCall,
  frameSiteNetwork,
  frameSiteOrigin,
  type FrameSiteNetwork,
} from '../shared/frameSite.ts';
import { assertJsonWorkBudget } from '../utils/requestPayloadBudget.ts';

import {
  prepareNativeAccountAction,
  prepareNativeAccountDeployment,
} from './eip8141NativeAccount.mjs';
import {
  guardianProfileFor,
  pairPrivateGuardianFrameRpc,
} from './eip8141PrivateRpc.mjs';
import {
  assertFrameBatchIdAvailable,
  reserveFrameBatch,
} from './frameBatchStatus.ts';
import { frameHdRoot } from './frameHdRoot.ts';
import { frameOwnerKeys } from './frameOwnerKeys.ts';
import { frameSiteJournal, previousFrameTerms } from './frameSiteJournal.ts';
import { frameSiteReview } from './frameSiteReview.ts';
import { guardianDeployment } from './guardianDeployment.mjs';
import { frameNetworkTransport } from './guardianNetwork.ts';
import type { guardianHdSlots } from './guardianOrigin.ts';
import { guardianVerifier, signHdFrame } from './guardianVerifier.ts';
import {
  normalizeNativeFrameCall,
  reviewNativeFrameBatch,
} from './nativeFrameCallRequest.mjs';
import {
  GuardianFundingShortfall,
  quoteFrameFunding,
} from './nativeFrameFunding.mjs';
import { pairNevmSiteRpc } from './nevmFrame.mjs';
import { openNevmBridgeReview } from './nevmFrameService.ts';
import type {
  NevmFrameReview,
  NevmHistoryJournal,
} from './nevmFrameService.ts';
import { frameSlotSize } from './privateFrameSlots.ts';
import type { RunSentryCrypto } from './sentryCryptoJobs.ts';
import type { NevmFrameNetwork } from '../shared/nevmFrameNetwork.ts';

type Account = {
  address: string;
  checkDocument(): Promise<void>;
  current(): void;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  index: number;
  network: NevmFrameNetwork;
  phrase: string;
  run: RunSentryCrypto;
};
type Submission = {
  guardianSlots?: ReturnType<ReturnType<typeof guardianHdSlots>>;
  journal: NevmHistoryJournal;
  method?: 'eth_sendTransaction' | 'wallet_sendCalls';
  onBroadcast?(hash: string): void;
  params: readonly unknown[];
  sender: string;
  slotsFor?: Parameters<typeof openNevmBridgeReview>[0]['slotsFor'];
};
type Request = (method: string, params: unknown[]) => Promise<unknown>;
type Keys = ReturnType<typeof frameOwnerKeys>;
type Birth = {
  initialOwner: Awaited<ReturnType<Keys['opening']>>;
  userSalt: string;
};
type Call = ReturnType<typeof frameSiteCall | typeof normalizeFrameBatch>;
type Previous = Awaited<ReturnType<typeof previousFrameTerms>>;
type Signed = { id: string; raw: string };
const zero = BigInt(0);
const one = BigInt(1);
const compactBytes = frameSlotSize(0);
const statelessBytes = frameSlotSize(null);

async function setup(
  target: FrameSiteNetwork,
  request: Request,
  keys: Keys,
  birth: Birth
) {
  const chain = BigInt(target.chainId);
  const owners = async (rotation: bigint) => ({
    ...birth,
    owner:
      rotation === zero ? birth.initialOwner : await keys.opening(rotation),
    nextOwner: await keys.opening(rotation + one),
    signatureBytes: statelessBytes,
  });
  if (target.chainId !== 5757) {
    const client = await pairNevmSiteRpc(request, target.pins);
    const { account, rotation, nonce } = await client.pairedOwner(birth);
    return {
      sender: account.sender as string,
      nonce,
      async prepare(call: Call, previous: Previous, submission: Submission) {
        const opening = await owners(rotation);
        const slots =
          'requests' in call
            ? submission.slotsFor?.(
                birth.initialOwner.publicKey,
                rotation,
                opening.owner.publicKey
              )
            : undefined;
        const position = !previous && slots?.next;
        const prepared = await client.prepare(
          {
            ...opening,
            ...('requests' in call
              ? { calls: call.requests }
              : { call: call.request, gasPrice: call.gasPrice }),
          },
          position || false,
          previous
        );
        if (
          prepared.review.rotation !== rotation ||
          prepared.review.nonce !== nonce
        )
          throw Error('The Frame account changed. Review it again.');
        return {
          ...prepared,
          compactKey:
            position && slots && prepared.review.signatureBytes === compactBytes
              ? { publicKey: opening.owner.publicKey, reserve: slots.reserve }
              : undefined,
          observeStateless: undefined,
          recheck: undefined,
          nominate:
            slots && (() => slots.recordSuccessor(opening.nextOwner.publicKey)),
          async submit(
            signed: Signed,
            save: (record: Signed) => Promise<void>
          ) {
            await save(signed);
            return client.broadcast(signed.raw);
          },
        };
      },
    };
  }

  const client = pairPrivateGuardianFrameRpc(request, {
    ...guardianDeployment,
    expectedGenesisHash: target.genesis,
  });
  const profile = guardianProfileFor(client);
  const { sender } = prepareNativeAccountDeployment(
    profile,
    birth.userSalt,
    birth.initialOwner,
    chain
  );
  const state = await client.readAccount(sender, undefined, true);
  if (
    state.validator !== ZeroAddress ||
    state.guardian.approvalCommitment !== ZeroHash ||
    state.guardian.frozen ||
    state.guardian.recovery !== ZeroAddress
  )
    throw Error(
      'Use the dedicated account policy flow for this protected account.'
    );
  // A finalized header is a prerequisite for a compact quote. It cannot
  // grant a slot. Only the wallet's shared HD ledger can do that.
  const confirmed = async () => {
    if (!state.deployed || state.rotation === zero) return false;
    const header = (await request('eth_getBlockByNumber', [
      'finalized',
      false,
    ])) as {
      hash: string;
      number: string;
    };
    if (
      !isHexString(header?.hash, 32) ||
      header.hash === ZeroHash ||
      typeof header.number !== 'string' ||
      !/^0x(0|[1-9a-f][0-9a-f]*)$/.test(header.number)
    )
      return false;
    const [stable, latest] = await Promise.all([
      client.readAccount(sender, header.hash),
      client.readAccount(sender),
    ]);
    // readAccount already rechecks the canonical hash at each height.
    return (
      stable.height === BigInt(header.number) &&
      stable.height <= latest.height &&
      (stable.height !== latest.height ||
        stable.blockHash === latest.blockHash) &&
      [stable, latest].every(
        (owner) =>
          owner.deployed &&
          owner.rotation === state.rotation &&
          owner.commitment === state.commitment &&
          owner.nonce === state.nonce &&
          owner.validator === ZeroAddress &&
          !owner.guardian.frozen &&
          owner.guardian.approvalCommitment === ZeroHash &&
          owner.guardian.recovery === ZeroAddress
      )
    );
  };
  const idle = async () => {
    if (
      (await request('eth_getTransactionCount', [sender, 'pending'])) !==
      toQuantity(state.nonce)
    )
      throw Error(
        'Check your pending Frame transaction before submitting another.'
      );
  };
  return {
    sender,
    nonce: state.nonce,
    async prepare(call: Call, previous: Previous, submission: Submission) {
      await idle();
      const action =
        'requests' in call
          ? reviewNativeFrameBatch(
              call.requests.map((req) => normalizeNativeFrameCall(req, sender)),
              sender
            )
          : Object.freeze(normalizeNativeFrameCall(call.request, sender));
      const slots = 'requests' in call ? submission.guardianSlots : undefined;
      // This key shares its position with Guardian owner signing, including
      // other proxies, origins and any other alias for this HD account.
      const key = {
        role: 'owner' as const,
        generation: zero,
        rotation: state.rotation,
      };
      const eligible =
        !previous && (await slots?.guardianNext(undefined, key)) === 0;
      const compact =
        'requests' in call &&
        (eligible || previous?.signatureBytes === compactBytes) &&
        (await confirmed().catch(() => false));
      const plan = {
        ...(await owners(state.rotation)),
        action,
        limits: {
          deploy: { execution: BigInt(120000), state: BigInt(500000) },
          verify: { execution: BigInt(150000), state: BigInt(500000) },
          rotate: { execution: BigInt(128000), state: BigInt(200000) },
          send: { execution: BigInt(2000000), state: BigInt(8000000) },
        },
      };
      // Size the complete type-6 envelope, including the first deployment,
      // proof witness and state gas. The wallet chooses a zero zkSYS tip.
      const quote = (signatureBytes: number) => {
        const candidate = prepareNativeAccountAction(
          {
            ...plan,
            signatureBytes,
            profile,
            state,
            fees: { maxFee: previous?.maxFee ?? one, tip: zero },
          },
          chain
        ).review;
        const { maxGas } = candidate;
        if (typeof maxGas !== 'bigint' || maxGas <= zero)
          throw Error('Invalid Frame gas budget.');
        const required = state.baseFee * maxGas;
        if (required <= zero)
          throw Error('The current Frame fee is unavailable.');
        if (
          previous &&
          previous.signatureBytes === signatureBytes &&
          previous.signingHash === candidate.signingHash &&
          previous.maxFee >= required
        ) {
          try {
            quoteFrameFunding(
              state,
              action.value,
              previous.maxFee,
              zero,
              maxGas
            );
            return { signatureBytes, maxGas, maxFee: previous.maxFee };
          } catch (err) {
            if (!(err instanceof GuardianFundingShortfall)) throw err;
          }
        }
        // A changed action or unaffordable cap is a new transaction. Never
        // reuse a compact position to sign it, even at the same nonce.
        if (previous && signatureBytes === compactBytes) return;
        return { signatureBytes, maxGas, maxFee: BigInt(2) * required };
      };
      const terms = (compact && quote(compactBytes)) || quote(statelessBytes);
      if (!terms) throw Error('Invalid Frame signing quote.');
      const prepared = await client.prepare({
        ...plan,
        signatureBytes: terms.signatureBytes,
        fees: { maxFee: terms.maxFee, tip: zero },
      });
      if (
        prepared.review.nonce !== state.nonce ||
        prepared.review.rotation !== state.rotation ||
        prepared.review.maxGas !== terms.maxGas ||
        prepared.review.signatureBytes !== terms.signatureBytes
      )
        throw Error('The Frame account changed. Review it again.');
      const recheck =
        terms.signatureBytes === compactBytes
          ? async () => {
              await idle();
              if (!(await confirmed()))
                throw Error('Frame owner finality changed. Review again.');
            }
          : undefined;
      return {
        ...prepared,
        compactKey:
          eligible && slots
            ? {
                publicKey: plan.owner.publicKey,
                reserve: () => slots.consumeGuardian(undefined, key, 0),
              }
            : undefined,
        observeStateless:
          slots && (() => slots.observeGuardian(undefined, key)),
        recheck,
        nominate: undefined,
        async submit(signed: Signed, save: (record: Signed) => Promise<void>) {
          if (recheck) await recheck();
          else await idle();
          return prepared.broadcast(signed, save);
        },
      };
    },
  };
}

export async function openFrameSite(
  options: Account & { origin: string; transaction?: Submission }
) {
  const { current, checkDocument, origin, network, run, transaction } = options;
  current();
  const target = frameSiteNetwork(network);
  if (!target || !frameSiteOrigin(network, origin))
    throw Error('Frame site requests are unavailable on this network.');
  if (transaction) {
    assertJsonWorkBudget(transaction.params);
    if (
      transaction.method !== undefined &&
      transaction.method !== 'eth_sendTransaction' &&
      transaction.method !== 'wallet_sendCalls'
    )
      throw Error('Unsupported Frame submission.');
  }
  const decode =
    transaction?.method === 'wallet_sendCalls'
      ? normalizeFrameBatch
      : frameSiteCall;
  const call =
    transaction &&
    decode(transaction.params, target.chainId, transaction.sender, {
      network,
      origin,
    });
  if (transaction && call && 'bridge' in call && call.bridge) {
    if (
      target.genesis !== call.bridge.pins.genesisHash ||
      target.url !== call.bridge.url
    )
      throw Error('Bridge profile does not match the selected NEVM network.');
    return openNevmBridgeReview(
      {
        ...options,
        journal: transaction.journal,
        onBroadcast: transaction.onBroadcast,
        slotsFor: transaction.slotsFor,
      },
      call.bridge,
      call.request
    );
  }
  const root = frameHdRoot(
    options.phrase,
    options.index,
    options.address,
    target.chainId,
    target.genesis
  );
  const expires = Date.now() + 300000;
  let closed = false,
    claimed = false;
  let dispatch:
    | {
        batch?: Parameters<typeof reserveFrameBatch>[0];
        signed: Signed;
      }
    | undefined;
  let batchId: string | undefined;
  const close = () => {
    closed = true;
    dispatch = undefined;
    root.fill(0);
  };
  const check = () => {
    current();
    if (closed || Date.now() >= expires) throw Error('Frame request expired.');
  };
  const live = async () => {
    check();
    await checkDocument();
    check();
  };
  const transport = frameNetworkTransport(
    target.genesis,
    target.url,
    options.fetch
  );
  const request = async (method: string, params: unknown[]) => {
    check();
    if (method === 'eth_sendRawTransaction') {
      const sent = dispatch;
      dispatch = undefined;
      if (
        !transaction ||
        !sent ||
        params.length !== 1 ||
        params[0] !== sent.signed.raw
      )
        throw Error('Unreviewed Frame.');
      // NEVM rechecks the account after saving the signature. Wait for
      // that check so a local failure cannot strand an unsent ID as pending.
      const reservation = sent.batch
        ? await reserveFrameBatch(sent.batch)
        : undefined;
      try {
        await live();
        transaction.onBroadcast?.(sent.signed.id);
        check();
        batchId = reservation?.id;
      } catch (error) {
        await reservation?.cancel();
        throw error;
      }
      // Keep the ID after handoff even if the RPC reply is lost.
    }
    return transport.request(method, params);
  };
  try {
    await live();
    const keys = frameOwnerKeys(root, BigInt(target.chainId), run, check);
    const initialOwner = await keys.opening(zero);
    const client = await setup(target, request, keys, {
      initialOwner,
      userSalt: ZeroHash,
    });
    const sender = client.sender;
    await live();
    if (!transaction || !call) {
      root.fill(0);
      const view: NevmFrameReview = {
        title: 'Connect your Frame account',
        description:
          'This site will see the address on the selected network and can request transactions. Each transaction requires your approval.',
        button: 'Connect',
        rows: [
          { label: 'Site', value: origin },
          {
            label: 'Network',
            value:
              target.chainId === 5757
                ? 'zkSYS (5757)'
                : target.chainId === 57
                ? 'Syscoin NEVM (57)'
                : 'Tanenbaum NEVM (5700)',
          },
          { label: 'Frame account', value: sender },
        ],
      };
      return {
        sharing: true as const,
        view,
        close,
        async confirm() {
          if (claimed) throw Error('Frame request already handled.');
          claimed = true;
          try {
            await live();
            return sender;
          } finally {
            close();
          }
        },
      };
    }
    if (transaction.sender.toLowerCase() !== sender.toLowerCase())
      throw Error('Connect the selected Frame account first.');
    const previous = await previousFrameTerms(
      transaction.journal,
      root,
      target.genesis,
      { chainId: BigInt(target.chainId), sender, nonce: client.nonce },
      check
    );
    await live();
    const prepared = await client.prepare(call, previous, transaction);
    const { review } = prepared;
    const batch =
      'requests' in call
        ? {
            origin,
            sender,
            network,
            journal: transaction.journal,
            id: call.id,
            lockHeld: true,
            appCount: call.requests.length,
            nonce: review.nonce,
            priorHash: previous?.id,
            deployed: review.factory === null,
          }
        : undefined;
    if (
      review.sender !== sender ||
      review.chainId !== BigInt(target.chainId) ||
      review.intent.kind !== 'native-frame' ||
      (review.signatureBytes !== statelessBytes &&
        !(
          batch &&
          review.signatureBytes === compactBytes &&
          (prepared.compactKey || previous?.signatureBytes === compactBytes)
        )) ||
      review.action.kind !== (batch ? 'batch' : 'execute')
    )
      throw Error('Unexpected Frame call.');
    const maxGas = review.maxGas;
    if (typeof maxGas !== 'bigint' || maxGas <= zero)
      throw Error('Invalid Frame gas budget.');
    const locked = frameSiteJournal(
      transaction.journal,
      root,
      target.genesis,
      review,
      check
    );
    const view = await locked(async (prior) => {
      if (prior?.id !== previous?.id)
        throw Error('Another submission was recorded. Review again.');
      if (batch) await assertFrameBatchIdAvailable(batch);
      return frameSiteReview(origin, { ...review, maxGas }, prior);
    });
    await live();
    return {
      sharing: false as const,
      view,
      close,
      async confirm() {
        if (claimed) throw Error('Frame request already handled.');
        claimed = true;
        try {
          return await locked(async (prior, save) => {
            await live();
            if (prior?.id !== previous?.id)
              throw Error('Another submission was recorded. Review again.');
            if (batch) await assertFrameBatchIdAvailable(batch);
            const signed = await prepared.authorize({
              async approve(reviewed: typeof review) {
                await live();
                return reviewed === review;
              },
              async sign(digest: string, size: number) {
                await live();
                if (
                  digest !== review.signingHash ||
                  size !== review.signatureBytes
                )
                  throw Error('Frame digest changed.');
                await prepared.recheck?.();
                await live();
                if (prior?.signature) return prior.signature;
                const compact = size === compactBytes;
                const grant = prepared.compactKey;
                if (compact) {
                  if (prior || !grant)
                    throw Error('Missing Frame reservation.');
                  // Losing the worker reply can still consume a one-time
                  // position. Commit the reservation before passing the key.
                  await grant.reserve();
                } else await prepared.observeStateless?.();
                await live();
                const secret = keys.key(review.rotation, 'key');
                try {
                  return await signHdFrame(
                    run,
                    check,
                    hexlify(secret).slice(2),
                    digest,
                    compact && grant
                      ? { index: 0, publicKey: grant.publicKey }
                      : null
                  );
                } finally {
                  secret.fill(0);
                }
              },
              verify: guardianVerifier(run, check),
            });
            await live();
            const hash = await prepared.submit(signed, async (approved) => {
              if (approved !== signed)
                throw Error('The Frame authorization changed.');
              await save(signed);
              if (!prior?.signature) await prepared.nominate?.();
              await live();
              dispatch = {
                signed,
                ...(batch && {
                  batch: { ...batch, hash: signed.id, lockHeld: true },
                }),
              };
            });
            await live();
            if (batch) {
              if (!batchId || hash !== signed.id)
                throw Error('Unexpected Frame batch acknowledgement.');
              return batchId;
            }
            return hash as string;
          });
        } finally {
          close();
        }
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
