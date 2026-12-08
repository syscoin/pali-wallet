import { ZeroHash, dataSlice, hexlify } from 'ethers';

import { prepareNativeAccountDeployment } from './eip8141NativeAccount.mjs';
import { privateFrameAccountProfile } from './eip8141PrivateRpc.mjs';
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
type Options = {
  action:
    | { data: string; kind: 'execute'; target: string; value: bigint }
    | { kind: 'setValidator' | 'setRecoveryModule'; module: string };
  fees: { maxFee: bigint; tip: bigint };
  limits: Record<
    'deploy' | 'proof' | 'verify' | 'rotate' | 'send',
    { execution: bigint; state: bigint }
  >;
};

export async function privateWalletFrameAddress(account: PrivateWalletAccount) {
  const initialOwner = await account.frameOwner(0);
  // The CREATE2 init code already binds the initial owner. A fixed salt makes
  // the native address recoverable from the account backup alone.
  return prepareNativeAccountDeployment(
    privateFrameAccountProfile,
    ZeroHash,
    initialOwner
  ).sender;
}

export async function preparePrivateWalletFrame(
  host: PrivateWalletHost,
  account: PrivateWalletAccount,
  rpc: Rpc,
  options: Options
) {
  host.current();
  const initialOwner = await account.frameOwner(0);
  const { sender } = prepareNativeAccountDeployment(
    privateFrameAccountProfile,
    ZeroHash,
    initialOwner
  );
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
  const approval: PrivateFrameApproval = {
    sender,
    deployment: prepared.review.factory !== null,
    currentOwner: prepared.review.currentOwner,
    rotation: index,
    nonce: prepared.review.nonce.toString(),
    signingHash: prepared.review.signingHash,
    successor: prepared.review.nextOwner,
    maxFee: prepared.review.maxFee.toString(),
    ...(options.action.kind === 'setValidator'
      ? { validator: options.action.module }
      : {}),
  };
  const wallet = {
    review: prepared.review,
    confirm: prepared.confirm,
    lookup: prepared.lookup,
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
      approve: (review: typeof prepared.review) => Promise<boolean> | boolean,
      beforeSign?: () => Promise<void>
    ) =>
      prepared.authorize({
        approve: async (review: typeof prepared.review) => {
          host.current();
          const ok = await approve(review);
          host.current();
          return ok;
        },
        sign: async (digest: string, size: number) => {
          host.current();
          await beforeSign?.();
          host.current();
          const reserved = await account.reserveFrame(
            ZeroHash,
            prepared.review
          );
          if (reserved) {
            if (reserved.length !== size || '0x' + reserved.digest !== digest)
              throw Error(
                'Native signer reservation differs from the reviewed transaction.'
              );
            host.current();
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
      return journal.coordinate(rpc.genesis, approval, [], async () => {
        host.current();
        const signed = await wallet.authorize(approve, () =>
          journal.retireOldFrames(
            rpc.genesis,
            approval.sender,
            approval.rotation
          )
        );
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
      });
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
  ]);
}

export async function retryPrivateWalletFrame(
  host: PrivateWalletHost,
  account: PrivateWalletAccount,
  rpc: Rpc,
  journal: ReturnType<typeof privateReceiptJournal>,
  ref: Pick<PrivateReceiptRef, 'genesis' | 'id'>
) {
  host.current();
  if (ref.genesis !== rpc.genesis)
    throw Error('Receipt belongs to a different private frame profile');
  const saved = (await journal.list()).find(
    (r) => r.genesis === ref.genesis && r.id === ref.id
  );
  if (!saved?.frame) throw Error('Unknown private frame approval.');
  const approval = saved.frame;
  return journal.coordinate(ref.genesis, approval, [ref.id], async () => {
    host.current();
    if (await rpc.lookupSaved(saved)) {
      host.current();
      await journal.settled(saved);
      return saved.id;
    }
    if (!saved.encryptedFrame || !approval.currentOwner)
      throw Error('No recoverable signed envelope for this approval.');
    const raw = await account.openFrame(
      frameCipherIdentity({ ...saved, frame: approval }),
      saved.encryptedFrame
    );
    host.current();
    const id = await rpc.resubmitExact(saved, raw, host.current);
    await journal.pendingFrame(saved);
    return id;
  });
}
