import { ZeroHash, dataSlice, getAddress, hexlify } from 'ethers';

import { ownerCommitment } from '../../scripts/shrincs-dev/payment-frame.mjs';

import { prepareNativeAccountDeployment } from './eip8141NativeAccount.mjs';
import { PRIVATE_FRAME_CHAIN_ID } from './privateFrameChain.mjs';
import {
  privateFrameAccountProfile,
  recoverSignedFrame,
  requirePrivateFrameCustodyClient,
} from './eip8141PrivateRpc.mjs';
import {
  cancelFrameAction,
  framePaymentTerms,
  frameReplacementFees,
} from './privateFrameReplacement.mjs';
import type {
  privateReceiptJournal,
  PrivateFrameApproval,
  PrivateReceiptRef,
} from './privateReceiptJournal';
import type {
  PrivateWalletAccount,
  PrivateWalletHost,
} from './privateZksysProfile.ts';

type Rpc = ReturnType<
  typeof import('./eip8141PrivateRpc.mjs').pairPrivateFrameRpc
>;
type Journal = ReturnType<typeof privateReceiptJournal>;
export type FrameReplacementKind = 'speed-up' | 'cancel';
type Options = {
  action:
    | { data: string; kind: 'execute'; target: string; value: bigint }
    | { kind: 'setValidator' | 'setRecoveryModule'; module: string };
  fees: { maxFee: bigint; tip: bigint };
  expectedSender?: string;
  checkRequest?: () => void;
  limits: Record<
    'deploy' | 'proof' | 'verify' | 'rotate' | 'send',
    { execution: bigint; state: bigint }
  >;
};

async function privateFrameBirth(account: PrivateWalletAccount) {
  const initialOwner = await account.frameOwner(0);
  // The CREATE2 init code already binds the initial owner. A fixed salt makes
  // the native address recoverable from the account backup alone.
  const { sender } = prepareNativeAccountDeployment(
    privateFrameAccountProfile,
    ZeroHash,
    initialOwner
  );
  return { initialOwner, sender };
}

export async function privateWalletFrameAddress(account: PrivateWalletAccount) {
  return (await privateFrameBirth(account)).sender;
}

async function requirePrivateFrameRecord(
  host: PrivateWalletHost,
  account: PrivateWalletAccount,
  rpc: Rpc,
  ref: PrivateReceiptRef
) {
  host.current();
  requirePrivateFrameCustodyClient(rpc);
  if (ref.genesis !== rpc.genesis || !ref.frame)
    throw Error('Receipt belongs to a different private Frame profile.');
  const birth = await privateFrameBirth(account);
  host.current();
  if (getAddress(ref.frame.sender) !== birth.sender)
    throw Error('Unlock the wallet that authorized this Frame.');
  return { approval: ref.frame, birth };
}

export async function preparePrivateWalletFrame(
  host: PrivateWalletHost,
  account: PrivateWalletAccount,
  rpc: Rpc,
  options: Options
) {
  return prepareFrame(host, account, rpc, options);
}

async function prepareFrame(
  host: PrivateWalletHost,
  account: PrivateWalletAccount,
  rpc: Rpc,
  options: Options,
  replaces?: readonly string[],
  verifiedBirth?: Awaited<ReturnType<typeof privateFrameBirth>>
) {
  host.current();
  requirePrivateFrameCustodyClient(rpc);
  const checkRequest = options.checkRequest;
  checkRequest?.();
  const { initialOwner, sender } =
    verifiedBirth ?? (await privateFrameBirth(account));
  host.current();
  checkRequest?.();
  if (
    options.expectedSender !== undefined &&
    sender.toLowerCase() !== options.expectedSender.toLowerCase()
  )
    throw Error('Selected Frame account does not match this wallet.');
  const state = await rpc.readAccount(sender);
  if (state.rotation >= BigInt(Number.MAX_SAFE_INTEGER))
    throw Error('Unsupported private wallet key rotation.');
  const index = Number(state.rotation);
  const owner = index === 0 ? initialOwner : await account.frameOwner(index);
  const nextOwner = await account.frameOwner(index + 1);
  const signatureBytes =
    'nextSignatureBytes' in owner ? owner.nextSignatureBytes : 5777;
  const prepared = await rpc.prepare({
    ...options,
    userSalt: ZeroHash,
    initialOwner,
    owner,
    nextOwner,
    signatureBytes,
  });
  host.current();
  // prepare binds the local key to the actual owner at a canonical block.
  // Quoting a possible successor or receiving a pool ID does not do this.
  checkRequest?.();
  await account.noteCanonicalFrameOwner?.(Number(prepared.review.rotation));
  host.current();
  checkRequest?.();
  const approval: PrivateFrameApproval = {
    sender,
    deployment: prepared.review.factory !== null,
    currentOwner: prepared.review.currentOwner,
    rotation: index,
    nonce: prepared.review.nonce.toString(),
    signingHash: prepared.review.signingHash,
    successor: prepared.review.nextOwner,
    maxFee: prepared.review.maxFee.toString(),
    ...(replaces ? { replaces } : {}),
    ...(options.action.kind === 'setValidator'
      ? { validator: options.action.module }
      : {}),
  };
  const wallet = {
    review: prepared.review,
    async confirm(...args: Parameters<typeof prepared.confirm>) {
      const rotation = await prepared.confirm(...args);
      host.current();
      await account.noteCanonicalFrameOwner?.(Number(rotation));
      return rotation;
    },
    async lookup(...args: Parameters<typeof prepared.lookup>) {
      const result = await prepared.lookup(...args);
      host.current();
      if (result)
        await account.noteCanonicalFrameOwner?.(Number(result.rotation));
      return result;
    },
    broadcast: (
      signed: Awaited<ReturnType<typeof prepared.authorize>>,
      saveSigned: (record: typeof signed) => Promise<void>
    ) => {
      host.current();
      return prepared.broadcast(signed, async (record: typeof signed) => {
        await saveSigned(record);
        host.current();
      });
    },
    authorize: (
      approve: (review: typeof prepared.review) => Promise<boolean> | boolean
    ) =>
      prepared.authorize({
        approve: async (review: typeof prepared.review) => {
          host.current();
          checkRequest?.();
          const ok = await approve(review);
          host.current();
          checkRequest?.();
          return ok;
        },
        sign: async (digest: string, size: number) => {
          host.current();
          if (replaces) {
            await rpc.checkReplacementPool(
              sender,
              prepared.review.nonce,
              replaces
            );
            host.current();
          }
          checkRequest?.();
          const reserved = await account.reserveFrame(
            ZeroHash,
            prepared.review
          );
          checkRequest?.();
          if (reserved) {
            if (reserved.length !== size || '0x' + reserved.digest !== digest)
              throw Error(
                'Native signer reservation differs from the reviewed transaction.'
              );
            host.current();
            checkRequest?.();
            return '0x' + (await reserved.sign());
          }
          if (!('sign' in owner) || size !== 5777)
            throw Error('Restored native accounts require stateless signing.');
          return '0x' + (await owner.sign(digest.slice(2)));
        },
        verify: async (digest: string, witness: string) => {
          host.current();
          if (dataSlice(witness, 0, 48) !== hexlify(owner.publicKey))
            return false;
          const { verified } = await host.run<{ verified: boolean }>(
            {
              type: 'verifyRegtestShrincsPayment',
              domain: 'private-zksys',
              publicKey: owner.publicKey.slice(2),
              digest: digest.slice(2),
              signature: dataSlice(witness, 48).slice(2),
            },
            host.current
          );
          host.current();
          return verified;
        },
      }),
  };
  return {
    ...wallet,
    async submit(
      journal: ReturnType<typeof privateReceiptJournal>,
      approve: Parameters<typeof wallet.authorize>[0]
    ) {
      return journal.coordinate(
        rpc.genesis,
        approval,
        replaces ?? [],
        async () => {
          host.current();
          const signed = await wallet.authorize(approve);
          const identity = {
            genesis: rpc.genesis,
            id: signed.id,
            frame: approval,
          };
          const encryptedFrame = await account.sealFrame(
            frameCipherIdentity(identity),
            signed.raw
          );
          const record = { ...identity, encryptedFrame };
          await wallet.broadcast(signed, async () => journal.signed(record));
          return record;
        }
      );
    },
  };
}

function frameCipherIdentity(ref: {
  frame: PrivateFrameApproval;
  genesis: string;
  id: string;
}) {
  const f = ref.frame;
  return JSON.stringify([
    ref.genesis,
    ref.id,
    f.sender,
    f.deployment,
    f.currentOwner,
    f.nonce,
    f.rotation,
    f.successor,
    f.signingHash,
    f.maxFee,
    f.validator ?? null,
    ...(f.replaces === undefined ? [] : [f.replaces]),
  ]);
}

export async function preparePrivateFrameReplacement(
  host: PrivateWalletHost,
  account: PrivateWalletAccount,
  rpc: Rpc,
  journal: Journal,
  ref: Pick<PrivateReceiptRef, 'genesis' | 'id'>,
  kind: FrameReplacementKind,
  fees: Options['fees']
) {
  host.current();
  requirePrivateFrameCustodyClient(rpc);
  if (ref.genesis !== rpc.genesis || (kind !== 'cancel' && kind !== 'speed-up'))
    throw Error('Invalid private frame replacement.');
  const records = await journal.list();
  const original = records.find(
    (r) => r.genesis === ref.genesis && r.id === ref.id
  );
  if (!original?.frame?.currentOwner)
    throw Error('No recoverable signed frame for this replacement.');
  const { approval: f, birth } = await requirePrivateFrameRecord(
    host,
    account,
    rpc,
    original
  );
  const family = records.filter((r) => {
    const prior = r.frame ?? r.expected;
    return (
      r.genesis === ref.genesis &&
      prior?.sender.toLowerCase() === f.sender.toLowerCase() &&
      prior?.rotation === f.rotation &&
      (r.frame !== undefined || !r.sealed)
    );
  });
  if (family.some((r) => r.frame?.replaces?.includes(ref.id)))
    throw Error('Select the latest replacement for this rotation.');
  const ids = Object.freeze(family.map((r) => r.id).sort());
  if (family.some((r) => r.frame?.replaces?.some((id) => !ids.includes(id))))
    throw Error('Missing a signed competitor in the private frame journal.');
  const transactions = [];
  for (const r of family) {
    const prior = r.frame;
    if (
      !prior ||
      !r.encryptedFrame ||
      prior.currentOwner !== f.currentOwner ||
      prior.nonce !== f.nonce ||
      prior.deployment !== f.deployment ||
      prior.successor !== f.successor
    )
      throw Error(
        'Cannot authenticate every competing frame for this rotation.'
      );
    const raw = await account.openFrame(
      frameCipherIdentity({ ...r, frame: prior }),
      r.encryptedFrame
    );
    transactions.push(recoverSignedFrame(r, raw, rpc.genesis));
  }
  const source = transactions[family.indexOf(original)];
  if (!source) throw Error('Missing signed source frame.');
  const terms = framePaymentTerms(source, f.deployment);
  const action = kind === 'cancel' ? cancelFrameAction : terms.action;
  const prepared = await prepareFrame(
    host,
    account,
    rpc,
    {
      action: {
        kind: 'execute',
        target: action.target,
        value: action.value,
        data: action.data,
      },
      fees,
      limits: terms.limits,
    },
    ids,
    birth
  );
  const review = prepared.review;
  if (
    review.sender !== f.sender ||
    review.rotation !== BigInt(f.rotation) ||
    review.nonce !== BigInt(f.nonce) ||
    review.currentOwner !== f.currentOwner ||
    review.nextOwner !== f.successor ||
    (review.factory !== null) !== f.deployment
  )
    throw Error('Private frame state changed before replacement.');
  const minimum = frameReplacementFees(source, transactions, review);
  await rpc.checkReplacementPool(review.sender, review.nonce, ids);
  host.current();
  return {
    review,
    replacement: Object.freeze({
      kind,
      originalId: ref.id,
      originalAction: terms.action,
      competingIds: ids,
      previousMaxFee: source.maxFee,
      previousTip: source.tip,
      ...minimum,
    }),
    submit: prepared.submit,
  };
}

export async function lookupPrivateWalletFrame(
  host: PrivateWalletHost,
  account: PrivateWalletAccount,
  rpc: Rpc,
  ref: PrivateReceiptRef
) {
  const { approval } = await requirePrivateFrameRecord(host, account, rpc, ref);
  return lookupVerifiedPrivateWalletFrame(host, account, rpc, ref, approval);
}

async function lookupVerifiedPrivateWalletFrame(
  host: PrivateWalletHost,
  account: PrivateWalletAccount,
  rpc: Rpc,
  ref: PrivateReceiptRef,
  approval: PrivateFrameApproval
) {
  const result = await rpc.lookupSaved(ref);
  host.current();
  if (result) {
    const rotation = Number(result.rotation);
    if (!Number.isSafeInteger(rotation) || rotation < 1)
      throw Error('Unsupported private wallet key rotation.');
    const owner = await account.frameOwner(rotation);
    host.current();
    if (
      ownerCommitment(
        PRIVATE_FRAME_CHAIN_ID,
        result.rotation,
        owner.salt,
        owner.publicKey
      ) !== approval.successor
    )
      throw Error('Confirmed frame successor differs from this wallet.');
    await account.noteCanonicalFrameOwner?.(rotation);
  }
  return result;
}

export async function retryPrivateWalletFrame(
  host: PrivateWalletHost,
  account: PrivateWalletAccount,
  rpc: Rpc,
  journal: ReturnType<typeof privateReceiptJournal>,
  ref: Pick<PrivateReceiptRef, 'genesis' | 'id'>
) {
  host.current();
  requirePrivateFrameCustodyClient(rpc);
  if (ref.genesis !== rpc.genesis)
    throw Error('Receipt belongs to a different private frame profile');
  const saved = (await journal.list()).find(
    (r) => r.genesis === ref.genesis && r.id === ref.id
  );
  if (!saved?.frame) throw Error('Unknown private frame approval.');
  const approval = saved.frame;
  if (!saved.encryptedFrame || !approval.currentOwner)
    throw Error('No recoverable signed envelope for this approval.');
  // Authentication binds the exact signed bytes to this wallet and record.
  // A pending retry must not derive an opening or reserve another slot.
  let raw: string;
  try {
    raw = await account.openFrame(
      frameCipherIdentity({ ...saved, frame: approval }),
      saved.encryptedFrame
    );
  } catch {
    host.current();
    throw Error(
      'Unlock the wallet that authorized this Frame, or use an intact saved transaction.'
    );
  }
  host.current();
  return journal.coordinate(
    ref.genesis,
    approval,
    [ref.id, ...(approval.replaces ?? [])],
    async () => {
      host.current();
      if (
        await lookupVerifiedPrivateWalletFrame(
          host,
          account,
          rpc,
          saved,
          approval
        )
      ) {
        host.current();
        await journal.settled(saved);
        return saved.id;
      }
      const id = await rpc.resubmitExact(saved, raw, host.current);
      await journal.pendingFrame(saved);
      return id;
    }
  );
}
