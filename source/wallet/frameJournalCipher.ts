import { concat, getBytes, hexlify, toUtf8Bytes } from 'ethers';

export async function frameJournalCipher(
  host: { crypto: Crypto; current(): void },
  domain: string,
  derived: Uint8Array
) {
  let key: CryptoKey | undefined;
  try {
    key = await host.crypto.subtle.importKey(
      'raw',
      derived as BufferSource,
      'AES-GCM',
      false,
      ['encrypt', 'decrypt']
    );
  } finally {
    derived.fill(0);
  }
  function session() {
    host.current();
    if (!key) throw Error('Wallet is locked.');
    return key;
  }
  function algorithm(iv: Uint8Array, identity: string) {
    return {
      name: 'AES-GCM',
      iv: iv as BufferSource,
      additionalData: toUtf8Bytes(domain + '/' + identity) as BufferSource,
    };
  }
  return {
    async sealFrame(identity: string, raw: string) {
      const iv = host.crypto.getRandomValues(new Uint8Array(12));
      const encrypted = await host.crypto.subtle.encrypt(
        algorithm(iv, identity),
        session(),
        getBytes(raw) as BufferSource
      );
      session();
      return hexlify(concat([iv, new Uint8Array(encrypted)]));
    },
    async openFrame(identity: string, sealed: string) {
      const blob = getBytes(sealed);
      const plain = new Uint8Array(
        await host.crypto.subtle.decrypt(
          algorithm(blob.slice(0, 12), identity),
          session(),
          blob.slice(12)
        )
      );
      try {
        session();
        return hexlify(plain);
      } finally {
        plain.fill(0);
      }
    },
    close() {
      key = undefined;
    },
  };
}
