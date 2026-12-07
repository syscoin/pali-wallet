import { useEffect, useRef, useState } from 'react';

import { pairOrdinaryProfile, usesOrdinaryNode } from './ordinaryZksysProfile';
import type { PrivateReceiptRef } from './privateReceiptJournal';
import {
  pairPrivateProfile,
  unlockPrivateProfile,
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
    signed(ref: PrivateReceiptRef): Promise<void>;
  }
) {
  const [fields, setFields] = useState<PrivateFields>(empty),
    [account, setAccount] = useState<Account>(),
    [review, setReview] = useState<Review>(),
    [receipt, setReceipt] = useState<Receipt>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const lifetime = useRef(new AbortController());
  const generation = useRef(0),
    owned = useRef<Account | undefined>(undefined),
    running = useRef(false);
  const [lookupResult, setLookupResult] = useState('');
  const [legacyId, setLegacyId] = useState('');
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
    running.current = false;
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
  const pairWithNode = (
    host: Parameters<typeof unlockPrivateProfile>[0],
    a: Account
  ) =>
    ordinary
      ? pairOrdinaryProfile(host, a, fields.manifest, fields.port)
      : pairPrivateProfile(host, a, fields.manifest, fields.port, fields.key);
  return {
    fields,
    connectionFields: (ordinary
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
    lookup: (ref: PrivateReceiptRef | 'legacy') =>
      operation(async (host) => {
        if (!account) return;
        setLookupResult('');
        const pair = pairWithNode(host, account);
        const selected =
          ref === 'legacy' ? { genesis: pair.genesis, id: legacyId } : ref;
        if (pair.genesis !== selected.genesis)
          throw Error('Select the genesis paired with this signed ID.');
        const text = await pair.lookup(selected.id);
        host.current();
        setLookupResult(selected.genesis + ' · ' + selected.id + ' · ' + text);
      }),
    entries,
    lock,
    set: (k: keyof PrivateFields, v: string) => {
      if (!running.current && !review) {
        setLookupResult('');
        setReceipt(undefined);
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
        const r = await pairWithNode(host, account).review(
          fields.recipient,
          fields.amount,
          fields.calldata,
          fields.feeCap
        );
        host.current();
        setReview(r);
      }),
    cancel: () => setReview(undefined),
    confirm: () =>
      operation(async (host) => {
        if (!review) return;
        try {
          const r = await review.confirm(async (id) => {
            const record = { genesis: review.summary.genesis, id };
            await storage.signed(record);
            host.current();
            setLookupResult('');
            setEntries((old) => [
              record,
              ...old.filter((e) => e.genesis !== record.genesis || e.id !== id),
            ]);
          });
          host.current();
          setReceipt(r);
        } finally {
          setReview((active) => (active === review ? undefined : active));
        }
      }),
  };
}
