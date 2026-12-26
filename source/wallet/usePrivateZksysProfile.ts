import { formatUnits } from 'ethers/utils';
import { useEffect, useMemo, useRef, useState } from 'react';

import {
  inclusionNotice,
  UnverifiedFrameInclusion,
} from './frameReceiptStatus.mjs';
import { pairOrdinaryProfile, usesOrdinaryNode } from './ordinaryZksysProfile';
import {
  lookupPrivateWalletFrame,
  privateWalletFrameAddress,
  retryPrivateWalletFrame,
} from './privateFrameSigning';
import {
  pairNativeFrameNode,
  reviewPrivateFramePayment,
  reviewPrivateFrameReplacement,
  privateFrameGenesis,
} from './privateNativeFrameProfile';
import {
  PendingPayments,
  type privateReceiptJournal,
  type PrivateReceiptRef,
} from './privateReceiptJournal';
import {
  pairPrivateProfile,
  unlockPrivateProfile,
  usesPrivateWalletManifest,
} from './privateZksysProfile';
import type { RunSentryCrypto } from './sentryCryptoJobs';
type Account = Awaited<ReturnType<typeof unlockPrivateProfile>>;
type Review = Awaited<
  ReturnType<
    ReturnType<typeof pairPrivateProfile | typeof pairOrdinaryProfile>['review']
  >
>;
type Receipt = Awaited<ReturnType<Review['confirm']>>;
type FrameReplacement = {
  fees: Pick<PrivateFields, 'feeCap' | 'tip'>;
  kind: 'speed-up' | 'cancel';
  selected: Pick<PrivateReceiptRef, 'id' | 'genesis'>;
};
// The extension and mobile both render the result of this shared hook.
function formatFramePaidFee({
  fee,
  paidAsset,
}: {
  fee: bigint | null;
  paidAsset: 'SYS' | 'zkSYS' | null;
}) {
  if (
    typeof fee !== 'bigint' ||
    fee < BigInt(0) ||
    (paidAsset !== 'SYS' && paidAsset !== 'zkSYS')
  )
    return 'Fee not verified';
  // The pinned zkSYS tank and native SYS both settle in 18-decimal units.
  return 'Fee ' + formatUnits(fee, 18).replace(/\.0$/, '') + ' ' + paidAsset;
}
export const frameReplacementLabels = {
  'speed-up': {
    review: 'Review speed-up',
    approve: 'Approve speed-up',
    description: 'Keep the signed payment and offer a higher fee.',
  },
  cancel: {
    review: 'Review cancellation',
    approve: 'Approve cancellation',
    description:
      'Send zero value in place of the signed payment. If included, this uses the nonce, pays the fee, and rotates the owner.',
  },
};
export type PrivateFields = {
  amount: string;
  backup: string;
  calldata: string;
  feeCap: string;
  key: string;
  manifest: string;
  password: string;
  port: string;
  recipient: string;
  tip: string;
};
export const privateLabels: Record<keyof PrivateFields, string> = {
  backup: 'Encrypted backup (hex)',
  password: 'Private wallet password',
  manifest: 'Operator genesis JSON',
  port: 'Loopback port',
  key: 'Operator pairing key',
  recipient: 'Recipient',
  amount: 'Amount (base units)',
  calldata: 'Contract call data (hex)',
  feeCap: 'Maximum total fee (base units)',
  tip: 'Priority fee per gas (base units)',
};
const empty: PrivateFields = {
  backup: '',
  password: '',
  manifest: '',
  port: '19043',
  key: '',
  recipient: '',
  amount: '',
  calldata: '0x',
  feeCap: '',
  tip: '',
};
export function usePrivateZksysProfile(
  ports: () => Promise<{
    createFresh?: typeof import('./privateFreshClient').createFreshPrivateSigner;
    crypto: Crypto;
    fetch: typeof fetch;
    nativePost?: import('./privateZksysProfile').PrivateNativePost;
    run: RunSentryCrypto;
  }>,
  subscribeLock: (fn: () => void) => () => void,
  storage: {
    frameSlots?: import('./privateFrameSlots').PrivateFrameSlots;
    legacy(): Promise<string | undefined>;
    list(): Promise<PrivateReceiptRef[]>;
    read(): Promise<string | undefined>;
    save(backup: string, locallyGenerated?: boolean): Promise<void>;
  } & ReturnType<typeof privateReceiptJournal>
) {
  const [fields, setFields] = useState<PrivateFields>(empty),
    [account, setAccount] = useState<Account>(),
    [review, setReview] = useState<
      | Review
      | Awaited<
          ReturnType<
            | typeof reviewPrivateFramePayment
            | typeof reviewPrivateFrameReplacement
          >
        >
    >(),
    [receipt, setReceipt] = useState<Receipt & { genesis: string }>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const lifetime = useRef(new AbortController());
  const generation = useRef(0),
    owned = useRef<Account | undefined>(undefined),
    running = useRef(false);
  const [replacements, setReplacements] = useState<readonly string[]>([]);
  const [replacementDraft, setReplacementDraft] = useState<FrameReplacement>();
  const [lookupResult, setLookupResult] = useState('');
  const [included, setIncluded] = useState<ReadonlySet<string>>(new Set());
  const receiptKey = (ref: PrivateReceiptRef) => ref.genesis + ':' + ref.id;
  const clearPending = (ref: PrivateReceiptRef) =>
    setReceipt((current) =>
      current &&
      'pending' in current &&
      current.id === ref.id &&
      current.genesis === ref.genesis
        ? undefined
        : current
    );
  const [lookupIntent, setLookupIntent] =
    useState<
      NonNullable<
        Awaited<ReturnType<typeof lookupPrivateWalletFrame>>
      >['intent']
    >();
  const clearLookup = () => {
    setLookupResult('');
    setLookupIntent(undefined);
  };
  const [legacyId, setLegacyId] = useState('');
  const [showEnrollment, setShowEnrollment] = useState(false);
  const saved = useRef(''),
    [loaded, setLoaded] = useState(false),
    [entries, setEntries] = useState<PrivateReceiptRef[]>([]);
  useEffect(() => {
    let active = true;
    void Promise.all([storage.read(), storage.list(), storage.legacy()])
      .then(([value, id, legacy]) => {
        if (!active) return;
        if (value && !/^[0-9a-f]{216}$/.test(value)) throw Error();
        saved.current = value ?? '';
        setFields((old) => ({ ...old, backup: saved.current }));
        setEntries(id);
        if (legacy && /^0x[0-9a-f]{64}$/.test(legacy)) setLegacyId(legacy);
        setLoaded(true);
      })
      .catch(() => {
        if (active) setError('Could not read the saved private wallet.');
      });
    return () => {
      active = false;
    };
  }, [storage]);
  const lock = () => {
    generation.current++;
    lifetime.current.abort();
    lifetime.current = new AbortController();
    owned.current?.close();
    owned.current = undefined;
    setNativeSender(undefined);
    setShowEnrollment(false);
    setIncluded(new Set());
    setReplacementDraft(undefined);
    running.current = false;
    setReplacements([]);
    setAccount(undefined);
    clearLookup();
    setReview(undefined);
    setReceipt(undefined);
    setFields({ ...empty, backup: saved.current });
    setError('');
    setBusy(false);
  };
  useEffect(() => {
    const off = subscribeLock(lock);
    return () => {
      off();
      generation.current++;
      lifetime.current.abort();
      owned.current?.close();
    };
  }, [subscribeLock]);
  const operation = async (
    fn: (host: Parameters<typeof unlockPrivateProfile>[0]) => Promise<void>
  ) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    const token = generation.current;
    const current = () => {
      if (generation.current !== token)
        throw Error('Private wallet session ended.');
    };
    try {
      const host = await ports();
      current();
      await fn({
        ...host,
        frameSlots: storage.frameSlots,
        current,
        signal: lifetime.current.signal,
      });
      current();
    } catch (e) {
      if (generation.current === token)
        setError(
          e instanceof Error ? e.message : 'Private wallet operation failed.'
        );
    } finally {
      if (generation.current === token) {
        running.current = false;
        setBusy(false);
      }
    }
  };
  const ordinary = usesOrdinaryNode(fields.manifest);
  const native = privateFrameGenesis(fields.manifest);
  const [nativeSender, setNativeSender] = useState<{
    address: string;
    backup: string;
  }>();
  useEffect(() => {
    let current = true;
    if (native && account) {
      void privateWalletFrameAddress(account).then(
        (address) => {
          if (current) setNativeSender({ backup: account.backup, address });
        },
        () => {
          if (current) setError('Could not derive the native frame address.');
        }
      );
    }
    return () => {
      current = false;
    };
  }, [native, account]);
  const pairWithNode = (
    host: Parameters<typeof unlockPrivateProfile>[0],
    a: Account
  ) =>
    ordinary
      ? pairOrdinaryProfile(host, a, fields.manifest, fields.port)
      : pairPrivateProfile(host, a, fields.manifest, fields.port, fields.key);
  const senderAddress = nativeSender?.address.toLowerCase();
  const supersededIds = useMemo(
    () =>
      new Set(
        entries.flatMap((ref) =>
          ref.genesis === native &&
          ref.frame?.sender.toLowerCase() === senderAddress
            ? ref.frame?.replaces ?? []
            : []
        )
      ),
    [entries, native, senderAddress]
  );
  const canUseFrameRecord = (ref: PrivateReceiptRef) =>
    Boolean(
      account &&
        native &&
        !review &&
        !replacementDraft &&
        ref.frame &&
        ref.encryptedFrame &&
        nativeSender?.backup === account.backup &&
        senderAddress === ref.frame.sender.toLowerCase() &&
        ref.genesis === native &&
        !included.has(receiptKey(ref)) &&
        !supersededIds.has(ref.id)
    );
  async function readFrame(
    host: Parameters<typeof unlockPrivateProfile>[0],
    ref: PrivateReceiptRef,
    resubmit = false
  ) {
    if (!account) return;
    const rpc = pairNativeFrameNode(host, fields.manifest, fields.port);
    const key = receiptKey(ref);
    const markIncluded = () => {
      host.current();
      clearPending(ref);
      setIncluded((old) => new Set(old).add(key));
    };
    try {
      if (resubmit)
        await retryPrivateWalletFrame(host, account, rpc, storage, ref);
      const result = await lookupPrivateWalletFrame(host, account, rpc, ref);
      host.current();
      if (!result) {
        setIncluded((old) => {
          const next = new Set(old);
          next.delete(key);
          return next;
        });
        setLookupResult(ref.id + ' · Awaiting inclusion');
        return;
      }
      markIncluded();
      setLookupIntent(result.intent);
      setLookupResult(
        ref.id +
          ' · ' +
          (result.action === '0x1'
            ? 'Application succeeded'
            : result.action === '0x0'
            ? 'Application reverted'
            : 'Application skipped') +
          ' · Owner rotation ' +
          result.rotation +
          ' · ' +
          formatFramePaidFee(result)
      );
      await storage.settled(ref);
    } catch (failure) {
      if (
        !(failure instanceof UnverifiedFrameInclusion) ||
        failure.inclusion.id !== ref.id ||
        rpc.genesis !== ref.genesis
      )
        throw failure;
      // This is a display state only. The signed record must remain recoverable.
      markIncluded();
      setLookupResult(ref.id + ' · ' + inclusionNotice(failure.inclusion));
    } finally {
      const records = await storage.list();
      host.current();
      setEntries(records);
    }
  }
  const reviewedReplacement =
    review && 'replacement' in review ? review.replacement : undefined;
  const displayedFields = replacementDraft
    ? { ...fields, ...replacementDraft.fees }
    : fields;
  return {
    fields: displayedFields,
    replacements,
    replacementDraft,
    reviewedReplacement,
    beginReplacement: (
      ref: PrivateReceiptRef,
      kind: FrameReplacement['kind']
    ) => {
      if (running.current || ref.sealed || !canUseFrameRecord(ref)) return;
      setError('');
      clearLookup();
      setReceipt(undefined);
      setReplacementDraft({
        fees: { feeCap: '', tip: '' },
        selected: { id: ref.id, genesis: ref.genesis },
        kind,
      });
    },
    canShowEnrollment: Boolean(
      account && !fields.manifest.trim() && !showEnrollment
    ),
    enrollmentSender:
      !fields.manifest.trim() && showEnrollment ? account?.sender : undefined,
    showLegacyEnrollment: () => setShowEnrollment(true),
    sender: native
      ? nativeSender?.backup === account?.backup
        ? nativeSender?.address
        : undefined
      : ordinary ||
        (account && usesPrivateWalletManifest(fields.manifest, account.sender))
      ? account?.sender
      : undefined,
    connectionFields: (replacementDraft
      ? ['feeCap', 'tip']
      : native
      ? ['manifest', 'port', 'recipient', 'amount', 'calldata', 'feeCap', 'tip']
      : ordinary
      ? ['manifest', 'port', 'recipient', 'amount', 'calldata', 'feeCap']
      : [
          'manifest',
          'port',
          'key',
          'recipient',
          'amount',
        ]) as (keyof PrivateFields)[],
    account,
    review,
    receipt,
    error,
    busy: busy || !loaded,
    lookupResult,
    lookupIntent,
    refresh: () =>
      operation(async (host) => {
        const records = await storage.list();
        host.current();
        setEntries(records);
      }),
    legacyId,
    canRetry: canUseFrameRecord,
    canReplace: (ref: PrivateReceiptRef) =>
      !ref.sealed && canUseFrameRecord(ref),
    retry: (ref: PrivateReceiptRef) =>
      operation(async (host) => {
        if (!account || !canUseFrameRecord(ref)) return;
        clearLookup();
        await readFrame(host, ref, true);
      }),
    lookup: (ref: PrivateReceiptRef | 'legacy') =>
      operation(async (host) => {
        if (!account) return;
        clearLookup();
        if (native || (ref !== 'legacy' && ref.frame)) {
          if (!native || ref === 'legacy' || !ref.frame)
            throw Error('Select the frame payment and its paired genesis.');
          await readFrame(host, ref);
          return;
        }
        const pair = pairWithNode(host, account);
        const selected: PrivateReceiptRef =
          ref === 'legacy' ? { genesis: pair.genesis, id: legacyId } : ref;
        if (pair.genesis !== selected.genesis)
          throw Error('Select the genesis paired with this signed ID.');
        const result =
          'lookupStatus' in pair
            ? await pair.lookupStatus(selected.id, selected.expected)
            : { text: await pair.lookup(selected.id), sealed: false };
        if (result.sealed) {
          await storage.settled(selected);
          const records = await storage.list();
          host.current();
          setEntries(records);
          clearPending(selected);
        }
        const text = (selected.expected ? '' : 'ID only · ') + result.text;
        host.current();
        setLookupResult(selected.genesis + ' · ' + selected.id + ' · ' + text);
      }),
    entries,
    lock,
    set: (k: keyof PrivateFields, v: string) => {
      if (running.current || review) return;
      if (replacementDraft) {
        if (k === 'feeCap' || k === 'tip')
          setReplacementDraft(
            (draft) =>
              draft && {
                ...draft,
                fees: { ...draft.fees, [k]: v },
              }
          );
        return;
      }
      clearLookup();
      setReceipt(undefined);
      if (k === 'manifest') setShowEnrollment(false);
      setFields((old) => ({ ...old, [k]: v }));
    },
    unlock: (create: boolean) =>
      operation(async (host) => {
        if (!create && !fields.backup)
          throw Error('Enter the encrypted backup.');
        if (create && fields.backup)
          throw Error(
            'Clear the existing backup before creating another wallet.'
          );
        if (
          !loaded ||
          (saved.current && (create || saved.current !== fields.backup))
        )
          throw Error(
            'A different encrypted wallet is already stored in this profile.'
          );
        const a = await unlockPrivateProfile(
          {
            ...host,
            frameSlots: create || saved.current ? host.frameSlots : undefined,
          },
          fields.password,
          create ? '' : fields.backup
        );
        try {
          host.current();
          if (!saved.current) {
            await storage.save(a.backup, create && !!host.createFresh);
            saved.current = a.backup;
          }
          host.current();
        } catch (e) {
          a.close();
          throw e;
        }
        owned.current = a;
        setAccount(a);
        setFields((old) => ({ ...old, password: '', backup: a.backup }));
      }),
    prepare: () =>
      operation(async (host) => {
        if (!account) return;
        setReceipt(undefined);
        clearLookup();
        if (native) {
          const frame = replacementDraft
            ? await reviewPrivateFrameReplacement(
                host,
                account,
                displayedFields,
                storage,
                replacementDraft.selected,
                replacementDraft.kind
              )
            : await reviewPrivateFramePayment(
                host,
                account,
                fields,
                nativeSender?.backup === account.backup
                  ? nativeSender.address
                  : undefined
              );
          host.current();
          setReplacements(
            'replacement' in frame ? frame.replacement.competingIds : []
          );
          setReview(frame);
          return;
        }
        const pair = pairWithNode(host, account);
        const r = await pair.review(
          fields.recipient,
          fields.amount,
          fields.calldata,
          fields.feeCap,
          async (genesis, sender, rotation) =>
            (
              await storage.list()
            ).flatMap((ref) =>
              ref.genesis === genesis &&
              ref.expected?.sender.toLowerCase() === sender.toLowerCase() &&
              ref.expected.rotation === rotation
                ? [{ id: ref.id, expected: ref.expected }]
                : []
            )
        );
        host.current();
        setReplacements('replacementIds' in r ? r.replacementIds : []);
        setReview(r);
      }),
    cancel: () => {
      if (running.current) return;
      setReview(undefined);
      setReplacementDraft(undefined);
      setReplacements([]);
      setError('');
    },
    confirm: (replace = false) =>
      operation(async (host) => {
        if (!review) return;
        if ('prepared' in review) {
          if (Boolean(reviewedReplacement) !== replace)
            throw Error(
              'Review and explicitly approve the selected payment replacement.'
            );
          try {
            const record = await review.prepared.submit(
              storage,
              (approved) =>
                approved === review.prepared.review &&
                approved.signingHash === review.summary.signingHash
            );
            host.current();
            setReceipt({
              genesis: record.genesis,
              id: record.id,
              pending: true,
            });
          } finally {
            const records = await storage.list();
            host.current();
            setEntries(records);
            setReview(undefined);
            setReplacementDraft(undefined);
            setReplacements([]);
          }
          return;
        }
        const summary = review.summary;
        const expected =
          'guestSha256' in summary
            ? {
                guestSha256: summary.guestSha256,
                sender: summary.sender,
                recipient: summary.recipient,
                rotation: summary.rotation,
                feeLimit: summary.feeLimit,
                maxFeePerGas: summary.maxFeePerGas,
                tipPerGas: summary.tipPerGas,
                successor: summary.successor,
              }
            : undefined;

        try {
          const send = async () => {
            host.current();
            const onSigned = async (id: string) => {
              const record = { genesis: summary.genesis, id, expected };
              await storage.signed(record);
              host.current();
              clearLookup();
              setEntries((old) => [
                record,
                ...old.filter(
                  (e) => e.genesis !== record.genesis || e.id !== id
                ),
              ]);
            };
            const r = await review.confirm(
              onSigned,
              Boolean(expected && replace && replacements.length)
            );
            if (expected && !('pending' in r))
              await storage.settled({
                genesis: summary.genesis,
                id: r.id,
                expected,
              });
            const records = await storage.list();
            host.current();
            setEntries(records);
            setReceipt({ ...r, genesis: summary.genesis });
          };
          if (expected)
            await storage.coordinate(
              summary.genesis,
              expected,
              replace ? replacements : [],
              send
            );
          else await send();
        } catch (e) {
          if (e instanceof PendingPayments) {
            host.current();
            throw Error(
              'Another payment was signed during review. Review again to see the replacement fee and competing IDs.'
            );
          }
          throw e;
        } finally {
          setReview((active) => (active === review ? undefined : active));
        }
      }),
  };
}
