import { useEffect, useRef, useState } from 'react';

import { pairOrdinaryProfile, usesOrdinaryNode } from './ordinaryZksysProfile';
import {
  privateWalletFrameAddress,
  retryPrivateWalletFrame,
} from './privateFrameSigning';
import {
  pairNativeFrameNode,
  reviewPrivateFramePayment,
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
    legacy(): Promise<string | undefined>;
    list(): Promise<PrivateReceiptRef[]>;
    read(): Promise<string | undefined>;
    save(backup: string): Promise<void>;
  } & ReturnType<typeof privateReceiptJournal>
) {
  const [fields, setFields] = useState<PrivateFields>(empty),
    [account, setAccount] = useState<Account>(),
    [review, setReview] = useState<
      Review | Awaited<ReturnType<typeof reviewPrivateFramePayment>>
    >(),
    [receipt, setReceipt] = useState<Receipt & { genesis: string }>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const lifetime = useRef(new AbortController());
  const generation = useRef(0),
    owned = useRef<Account | undefined>(undefined),
    running = useRef(false);
  const [replacements, setReplacements] = useState<string[]>([]);
  const [lookupResult, setLookupResult] = useState('');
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
    running.current = false;
    setReplacements([]);
    setAccount(undefined);
    setLookupResult('');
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
      await fn({ ...host, current, signal: lifetime.current.signal });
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
  return {
    fields,
    replacements,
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
    connectionFields: (native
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
    refresh: () =>
      operation(async (host) => {
        const records = await storage.list();
        host.current();
        setEntries(records);
      }),
    legacyId,
    canRetry: (ref: PrivateReceiptRef) =>
      Boolean(
        native &&
          !review &&
          ref.encryptedFrame &&
          ref.frame &&
          nativeSender?.backup === account?.backup &&
          nativeSender?.address.toLowerCase() ===
            ref.frame.sender.toLowerCase() &&
          ref.genesis === native
      ),
    retry: (ref: PrivateReceiptRef) =>
      operation(async (host) => {
        if (!account || !native || review || !ref.frame) return;
        const rpc = pairNativeFrameNode(host, fields.manifest, fields.port);
        await retryPrivateWalletFrame(host, account, rpc, storage, ref);
        const receipt = await rpc.lookupSaved(ref);
        if (receipt) await storage.settled(ref);
        const records = await storage.list();
        host.current();
        setEntries(records);
        setLookupResult(
          ref.id + (receipt ? ' · Included' : ' · Awaiting inclusion')
        );
      }),
    lookup: (ref: PrivateReceiptRef | 'legacy') =>
      operation(async (host) => {
        if (!account) return;
        setLookupResult('');
        if (native || (ref !== 'legacy' && ref.frame)) {
          if (!native || ref === 'legacy' || !ref.frame)
            throw Error('Select the frame payment and its paired genesis.');
          const rpc = pairNativeFrameNode(host, fields.manifest, fields.port);
          if (
            (await privateWalletFrameAddress(account)).toLowerCase() !==
            ref.frame.sender.toLowerCase()
          )
            throw Error('Unlock the wallet that authorized this frame.');
          const result = await rpc.lookupSaved(ref);
          if (result) await storage.settled(ref);
          const records = await storage.list();
          host.current();
          setEntries(records);
          setLookupResult(
            result
              ? ref.id +
                  ' · ' +
                  (result.action === '0x1'
                    ? 'Application succeeded'
                    : result.action === '0x0'
                    ? 'Application reverted'
                    : 'Application skipped') +
                  ' · Owner rotation ' +
                  result.rotation +
                  ' · Fee ' +
                  result.fee
              : ref.id + ' · Awaiting inclusion'
          );
          if (result) setReceipt(undefined);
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
          setReceipt((current) =>
            current &&
            'pending' in current &&
            current.id === selected.id &&
            current.genesis === selected.genesis
              ? undefined
              : current
          );
        }
        const text = (selected.expected ? '' : 'ID only · ') + result.text;
        host.current();
        setLookupResult(selected.genesis + ' · ' + selected.id + ' · ' + text);
      }),
    entries,
    lock,
    set: (k: keyof PrivateFields, v: string) => {
      if (!running.current && !review) {
        setLookupResult('');
        setReceipt(undefined);
        if (k === 'manifest') setShowEnrollment(false);
        setFields((old) => ({ ...old, [k]: v }));
      }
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
          host,
          fields.password,
          create ? '' : fields.backup
        );
        try {
          host.current();
          if (!saved.current) {
            await storage.save(a.backup);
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
        setLookupResult('');
        if (native) {
          const frame = await reviewPrivateFramePayment(host, account, fields);
          host.current();
          setReplacements([]);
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
    cancel: () => setReview(undefined),
    confirm: (replace = false) =>
      operation(async (host) => {
        if (!review) return;
        if ('prepared' in review) {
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
              setLookupResult('');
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
