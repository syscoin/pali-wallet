import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { encodeRegtestShrincsBackup } from '@sidhujag/sysweb3-sentry';

import type { FreshP2mrChannel } from './freshP2mrHost';
export type P2mrFreshFactory = (
  key: string,
  signal?: AbortSignal
) => Promise<FreshP2mrChannel>;
type Identity = {
  address: string;
  genesisHash: string;
  id: number;
  publicKey: string;
};
const genesis =
  '28a2c2d251f46fac05ade79085cbcb2ae4ec67ea24f1f1c7b40a348c00521194';
export function createFreshP2mrCustody() {
  let active:
    | { current: () => void; host: FreshP2mrChannel; identity: Identity }
    | undefined;
  let opening: AbortController | undefined;
  let generation = 0;
  function clear() {
    generation++;
    opening?.abort();
    opening = undefined;
    active?.host.close();
    active = undefined;
  }
  return {
    clear,
    async enroll<T extends { address: string; id: number }>(
      create: P2mrFreshFactory,
      current: () => void,
      persist: (backup: string, publicKey: string) => Promise<T>,
      session = current
    ) {
      current();
      if (opening)
        throw Error('A fresh payment enrollment is already in progress.');
      clear();
      const lifetime = new AbortController();
      opening = lifetime;
      const ticket = generation;
      const key = crypto.getRandomValues(new Uint8Array(32));
      let host: FreshP2mrChannel | undefined;
      const stop = () => host?.close();
      lifetime.signal.addEventListener('abort', stop, { once: true });
      const guard = () => {
        current();
        if (generation !== ticket)
          throw Error('Fresh payment enrollment ended.');
      };
      try {
        host = await create(bytesToHex(key), lifetime.signal);
        guard();
        const wrapped = hexToBytes(host.wrapped);
        if (wrapped.length !== 76 || !/^[0-9a-f]{96}$/.test(host.publicKey))
          throw Error('Invalid fresh payment enrollment.');
        const wrappingKey = await crypto.subtle.importKey(
          'raw',
          key,
          { name: 'AES-GCM' },
          false,
          ['decrypt']
        );
        const seed = new Uint8Array(
          await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: wrapped.slice(0, 12) as BufferSource },
            wrappingKey,
            wrapped.slice(12) as BufferSource
          )
        );
        let backup: string;
        try {
          guard();
          backup = encodeRegtestShrincsBackup(seed);
        } finally {
          seed.fill(0);
        }
        const account = await persist(backup, host.publicKey);
        guard();
        active = {
          host,
          identity: {
            id: account.id,
            address: account.address,
            publicKey: host.publicKey,
            genesisHash: genesis,
          },
          current: session,
        };
        host = undefined;
        return account;
      } finally {
        lifetime.signal.removeEventListener('abort', stop);
        if (opening === lifetime) opening = undefined;
        key.fill(0);
        host?.close();
      }
    },
    async sign(account: Identity, digest: string, current: () => void) {
      current();
      const state = active;
      if (
        !state ||
        account.id !== state.identity.id ||
        account.address !== state.identity.address ||
        account.publicKey !== state.identity.publicKey ||
        account.genesisHash !== genesis
      )
        return undefined;
      try {
        state.current();
      } catch {
        clear();
        return undefined;
      }
      if (!state.host.available()) return undefined;
      let result: string | undefined;
      try {
        result = await state.host.sign(digest);
      } catch (error) {
        if (active === state) clear();
        throw error;
      }
      current();
      state.current();
      if (state !== active) throw Error('Fresh payment signing session ended.');
      return result;
    },
  };
}
