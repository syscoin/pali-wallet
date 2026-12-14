import {
  hexlify,
  id as journalId,
  isAddress,
  sha256,
  toUtf8Bytes,
  toUtf8String,
} from 'ethers';

import type { OrdinaryApproval } from './ordinaryZksysProfile';
import type { PrivateWalletAccount } from './privateZksysProfile';

export type PrivateFrameApproval = {
  currentOwner?: string;
  deployment: boolean;
  maxFee: string;
  nonce: string;
  replaces?: readonly string[];
  rotation: number;
  sender: string;
  signingHash: string;
  successor: string;
  validator?: string;
};
export type PrivateReceiptRef = {
  encryptedFrame?: string;
  expected?: OrdinaryApproval;
  frame?: PrivateFrameApproval;
  genesis: string;
  id: string;
  sealed?: true;
};
const prefix = 'pali.privatePayment.v1.';
const hash = /^0x[0-9a-f]{64}$/;
function isFrameApproval(value: PrivateFrameApproval) {
  return Boolean(
    value &&
      typeof value === 'object' &&
      typeof value.deployment === 'boolean' &&
      (value.replaces === undefined ||
        (Array.isArray(value.replaces) &&
          value.replaces.length > 0 &&
          value.replaces.every(
            (id) => typeof id === 'string' && hash.test(id)
          ) &&
          new Set(value.replaces).size === value.replaces.length)) &&
      (value.currentOwner === undefined || hash.test(value.currentOwner)) &&
      typeof value.nonce === 'string' &&
      /^(0|[1-9][0-9]{0,19})$/.test(value.nonce) &&
      BigInt(value.nonce) < BigInt(1) << BigInt(64) &&
      typeof value.maxFee === 'string' &&
      /^(0|[1-9][0-9]{0,77})$/.test(value.maxFee) &&
      BigInt(value.maxFee) < BigInt(1) << BigInt(256) &&
      Number.isSafeInteger(value.rotation) &&
      value.rotation >= 0 &&
      isAddress(value.sender) &&
      hash.test(value.signingHash) &&
      hash.test(value.successor) &&
      (value.validator === undefined || isAddress(value.validator))
  );
}
export function receiptStorageKey(ref: PrivateReceiptRef) {
  if (!hash.test(ref.genesis) || !hash.test(ref.id))
    throw Error('Invalid private receipt identity.');
  return prefix + ref.genesis + '.' + ref.id;
}
export type PaymentLock = <T>(
  key: string,
  task: () => Promise<T>
) => Promise<T>;
export function localPaymentLock(): PaymentLock {
  const tails = new Map<string, Promise<void>>();
  return async (key, task) => {
    const prior = tails.get(key);
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    tails.set(key, next);
    await prior;
    try {
      return await task();
    } finally {
      release();
      if (tails.get(key) === next) tails.delete(key);
    }
  };
}
export class PendingPayments extends Error {
  readonly ids: string[];
  constructor(ids: string[]) {
    super(
      'A signed payment already uses this rotation. The original or a replacement could seal.'
    );
    this.ids = ids;
  }
}
export function privateReceiptJournal(
  keys: () => Promise<readonly string[]>,
  write: (key: string, value: string) => Promise<void>,
  read: (key: string) => Promise<string | null>,
  lock: PaymentLock
) {
  async function list(): Promise<PrivateReceiptRef[]> {
    const records: PrivateReceiptRef[] = [];
    for (const key of await keys()) {
      if (!key.startsWith(prefix)) continue;
      const [genesis, id, ...rest] = key.slice(prefix.length).split('.');
      if (
        !genesis ||
        !id ||
        rest.length ||
        !hash.test(genesis) ||
        !hash.test(id)
      )
        continue;
      const value = await read(key);
      if (value === null) continue;
      if (value === '1') {
        records.push({ genesis, id });
        continue;
      }
      const { expected, frame, sealed, encryptedFrame } = JSON.parse(value);
      if (frame !== undefined) {
        if (
          expected !== undefined ||
          !isFrameApproval(frame) ||
          (encryptedFrame !== undefined &&
            (typeof encryptedFrame !== 'string' ||
              encryptedFrame.length < 60 ||
              encryptedFrame.length % 2 !== 0 ||
              !/^0x[0-9a-f]+$/.test(encryptedFrame) ||
              frame.currentOwner === undefined)) ||
          (sealed !== undefined && sealed !== true)
        )
          throw Error('Invalid stored private frame approval.');
        records.push({
          genesis,
          id,
          frame,
          ...(encryptedFrame ? { encryptedFrame } : {}),
          ...(sealed ? { sealed: true as const } : {}),
        });
        continue;
      }
      if (
        !expected ||
        !hash.test(expected.guestSha256) ||
        !hash.test(expected.successor) ||
        !/^0x[0-9a-f]{40}$/i.test(expected.sender) ||
        !/^0x[0-9a-f]{40}$/i.test(expected.recipient) ||
        !Number.isSafeInteger(expected.rotation) ||
        expected.rotation < 0 ||
        [expected.maxFeePerGas, expected.tipPerGas].some(
          (v) => v !== undefined && (typeof v !== 'string' || !/^\d+$/.test(v))
        ) ||
        typeof expected.feeLimit !== 'string' ||
        !/^\d+$/.test(expected.feeLimit) ||
        (sealed !== undefined && sealed !== true)
      )
        throw Error('Invalid stored private payment approval.');
      records.push({
        genesis,
        id,
        expected,
        ...(sealed ? { sealed: true as const } : {}),
      });
    }
    return records;
  }
  return {
    list,
    guardianVault(
      primary: Pick<PrivateWalletAccount, 'sealFrame' | 'openFrame'> &
        ({ journalId: string } | { backup: string }),
      current: () => void
    ) {
      // Keep opaque Guardian records out of the ordinary activity index. The
      // storage key also binds the ciphertext to this wallet and exact request.
      const wallet =
        'journalId' in primary
          ? primary.journalId
          : sha256('0x' + primary.backup);
      const slot = (key: string) => {
        current();
        if (typeof key !== 'string' || !key)
          throw Error('Invalid Guardian record.');
        return 'pali.guardian.v1.' + journalId(wallet + '/' + key);
      };
      return {
        async readSealed(key: string) {
          const k = slot(key);
          return lock(k, async () => {
            current();
            const sealed = await read(k);
            current();
            if (sealed === null) return null;
            const plain = await primary.openFrame(k, sealed);
            current();
            return toUtf8String(plain);
          });
        },
        async writeSealed(key: string, text: string) {
          const k = slot(key);
          const plain = hexlify(toUtf8Bytes(text));
          return lock(k, async () => {
            current();
            const sealed = await primary.sealFrame(k, plain);
            current();
            await write(k, sealed);
            const saved = await read(k);
            current();
            if (
              saved !== sealed ||
              (await primary.openFrame(k, saved)) !== plain
            )
              throw Error('Guardian record was not saved.');
            current();
            return true as const;
          });
        },
      };
    },
    async signed(ref: PrivateReceiptRef) {
      const key = receiptStorageKey(ref);
      const existing = await read(key);
      if (
        existing === null ||
        (existing === '1' && ref.frame && ref.encryptedFrame)
      )
        await write(
          key,
          ref.frame
            ? JSON.stringify({
                frame: ref.frame,
                encryptedFrame: ref.encryptedFrame,
              })
            : ref.expected
            ? JSON.stringify({ expected: ref.expected })
            : '1'
        );
    },
    async settled(ref: PrivateReceiptRef) {
      if (!ref.expected && !ref.frame) return;
      const key = receiptStorageKey(ref);
      await lock(key, async () => {
        const existing = await read(key);
        // Canonical inclusion can be reorganized. The original bytes remain
        // necessary for retry until irreversible inclusion can be verified.
        const encryptedFrame =
          existing && existing !== '1'
            ? JSON.parse(existing).encryptedFrame
            : undefined;
        await write(
          key,
          JSON.stringify({
            expected: ref.expected,
            frame: ref.frame,
            encryptedFrame,
            sealed: true,
          })
        );
      });
    },
    async pendingFrame(ref: PrivateReceiptRef) {
      const key = receiptStorageKey(ref);
      await lock(key, async () => {
        const stored = await read(key);
        if (!stored || stored === '1') return;
        const record = JSON.parse(stored);
        if (
          record.sealed &&
          record.encryptedFrame &&
          record.encryptedFrame === ref.encryptedFrame
        ) {
          delete record.sealed;
          await write(key, JSON.stringify(record));
        }
      });
    },
    async coordinate<T>(
      genesis: string,
      expected: Pick<OrdinaryApproval, 'sender' | 'rotation'>,
      replacements: readonly string[],
      task: () => Promise<T>
    ): Promise<T> {
      return lock(
        prefix +
          genesis +
          '.' +
          expected.sender.toLowerCase() +
          '.' +
          expected.rotation,
        async () => {
          const pending = (await list()).filter(
            (r) =>
              r.genesis === genesis &&
              (r.frame ?? r.expected)?.sender.toLowerCase() ===
                expected.sender.toLowerCase() &&
              (r.frame ?? r.expected)?.rotation === expected.rotation &&
              (!r.sealed || r.frame !== undefined)
          );
          if (pending.some((r) => !replacements.includes(r.id)))
            throw new PendingPayments(pending.map((r) => r.id));
          return task();
        }
      );
    },
  };
}
