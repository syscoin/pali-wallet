import { ZeroHash } from 'ethers';

import { prepareNativeAccountDeployment } from './eip8141NativeAccount.mjs';
import { guardianDeployment } from './guardianDeployment.mjs';
import {
  unlockPrivateProfile,
  type PrivateWalletAccount,
  type PrivateWalletHost,
} from './privateZksysProfile.ts';

export type GuardianAccountId = 'primary' | 'companion';
type Keys = Required<
  Pick<PrivateWalletAccount, 'guardianOpening' | 'guardianDevice'>
>;

async function describe(id: GuardianAccountId, keys: Keys) {
  // The address is bound to the birth key even after the installed owner rotates.
  const { publicKey, salt } = await keys.guardianOpening(
    'owner',
    BigInt(0),
    BigInt(0)
  );
  const initialOwner = Object.freeze({ publicKey, salt });
  const { sender: address, initCodeHash } = prepareNativeAccountDeployment(
    guardianDeployment,
    ZeroHash,
    initialOwner,
    guardianDeployment.chainId
  );
  return Object.freeze({
    id,
    address,
    initCodeHash,
    initialOwner,
    userSalt: ZeroHash,
  });
}

export function guardianAccounts(
  host: PrivateWalletHost,
  primary: PrivateWalletAccount
) {
  let closed = false;
  let unlocking = false;
  let first: ReturnType<typeof describe> | undefined;
  let companion:
    | {
        close(): void;
        info: Awaited<ReturnType<typeof describe>>;
        keys: Keys;
      }
    | undefined;

  function current() {
    if (closed || host.signal?.aborted)
      throw Error('Guardian account session ended.');
    host.current();
  }

  function close() {
    if (closed) return;
    closed = true;
    host.signal?.removeEventListener('abort', close);
    first = undefined;
    companion?.close();
    companion = undefined;
  }

  // The controller receives role operations only. Retained primary signers
  // belong to the host and must also stop serving this selector on close.
  function select({
    guardianOpening,
    guardianDevice,
  }: PrivateWalletAccount): Keys {
    if (!guardianOpening || !guardianDevice)
      throw Error('Frame signing is unavailable.');
    return Object.freeze({
      async guardianOpening(...args: Parameters<Keys['guardianOpening']>) {
        current();
        const result = await guardianOpening(...args);
        current();
        return result;
      },
      guardianDevice(client, options) {
        current();
        const check = options.current;
        if (typeof check !== 'function')
          throw Error('Missing Guardian permission check.');
        return guardianDevice(client, {
          ...options,
          async current(scope: unknown) {
            current();
            const ok = await check(scope);
            current();
            return ok;
          },
        });
      },
    });
  }

  current();
  const keys = select(primary);
  const birth = () => (first ??= describe('primary', keys));
  host.signal?.addEventListener('abort', close, { once: true });

  return Object.freeze({
    async list() {
      current();
      const info = await birth();
      current();
      return companion ? [info, companion.info] : [info];
    },
    get(id: GuardianAccountId = 'primary'): Keys {
      current();
      if (id === 'primary') return keys;
      if (id === 'companion' && companion) return companion.keys;
      throw Error('Select an unlocked Guardian account.');
    },
    async unlock(backup: string, password: string) {
      current();
      if (unlocking || companion)
        throw Error('A companion account is already selected.');
      if (typeof backup !== 'string' || !/^[0-9a-f]{216}$/.test(backup))
        throw Error('Enter an encrypted Frame backup.');
      unlocking = true;
      let temporary: PrivateWalletAccount | undefined;
      try {
        const existing = await birth();
        current();
        // Imported companions never share the primary's local slot journal.
        temporary = await unlockPrivateProfile(
          { ...host, current, createFresh: undefined, frameSlots: undefined },
          password,
          backup
        );
        const local = select(temporary);
        const info = await describe('companion', local);
        current();
        if (info.address === existing.address)
          throw Error('This is the primary Frame account.');
        companion = { keys: local, info, close: temporary.close };
        temporary = undefined;
        return info;
      } finally {
        unlocking = false;
        temporary?.close();
      }
    },
    close,
  });
}
