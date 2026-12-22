import { sentryPrivateLabelParts } from '../shared/sentryKeyLabel.ts';
import { CORE_OWNER_PATH_BYTES } from '../shared/sentryOwnerBackup.ts';

import type { SentryNetwork } from '../shared/sentryNetworks.ts';

const roles = ['owner', 'operator', 'voting', 'collateral'] as const;
const schemes = ['bls-basic', 'shrincs-sha256', 'secp256k1'] as const;

/** The stored key representation produced by the Sentry SDK. */
export type SentryAuthorityKey = {
  /** Import-only metadata from a checked Core owner backup. */
  bootstrapOwnerRoot?: string;
  initialOwnerOpened?: true;
  ownerBackupPath?: string;
  ownerMaster?: true;
  publicKey: string;
  role: (typeof roles)[number];
  scheme: (typeof schemes)[number];
  secretKey: string;
};
export type SentryAuthorityScheme = SentryAuthorityKey['scheme'];
export function isAllowedSentryKeyRoleScheme(
  role: SentryAuthorityKey['role'],
  scheme: SentryAuthorityKey['scheme']
): boolean {
  return (
    roles.includes(role) &&
    schemes.includes(scheme) &&
    (role !== 'operator' || scheme !== 'secp256k1') &&
    (role === 'operator' || scheme !== 'bls-basic')
  );
}
export type SentryKeySummary = Omit<
  SentryAuthorityKey,
  'secretKey' | 'ownerBackupPath'
> & {
  id: string;
  label: string;
  network: SentryNetwork;
};

const publicKeyPatterns = {
  'bls-basic': /^[0-9a-f]{96}$/,
  secp256k1: /^[0-9a-f]{66}$/,
  'shrincs-sha256': /^[0-9a-f]{96}$/,
} satisfies Record<SentryAuthorityScheme, RegExp>;
export function isSentryAuthorityPublicKey(
  scheme: SentryAuthorityScheme,
  value: unknown
): value is string {
  return (
    typeof value === 'string' &&
    Object.hasOwn(publicKeyPatterns, scheme) &&
    publicKeyPatterns[scheme].test(value)
  );
}

const validColdBinding = (
  key: Pick<SentryAuthorityKey, 'role' | 'scheme' | 'bootstrapOwnerRoot'>
) =>
  key.bootstrapOwnerRoot === undefined ||
  (key.role === 'collateral' &&
    key.scheme === 'shrincs-sha256' &&
    typeof key.bootstrapOwnerRoot === 'string' &&
    /^(?!0+$)[a-f0-9]{64}$/.test(key.bootstrapOwnerRoot));

export function isSentryAuthorityKey(
  value: unknown
): value is SentryAuthorityKey {
  const key = value as SentryAuthorityKey | null;
  return (
    !!key &&
    validColdBinding(key) &&
    (key.initialOwnerOpened === undefined ||
      (key.initialOwnerOpened === true && key.ownerMaster === true)) &&
    (key.ownerBackupPath === undefined ||
      (key.ownerMaster === true &&
        key.scheme === 'shrincs-sha256' &&
        typeof key.ownerBackupPath === 'string' &&
        key.ownerBackupPath.length === CORE_OWNER_PATH_BYTES * 2 &&
        /^[0-9a-f]+$/.test(key.ownerBackupPath))) &&
    (key.ownerMaster === undefined ||
      (key.ownerMaster === true &&
        key.role === 'owner' &&
        key.scheme === 'shrincs-sha256')) &&
    isAllowedSentryKeyRoleScheme(key.role, key.scheme) &&
    isSentryAuthorityPublicKey(key.scheme, key.publicKey) &&
    typeof key.secretKey === 'string' &&
    new RegExp(
      `^[0-9a-f]{${
        key.ownerMaster ? 128 : key.scheme === 'shrincs-sha256' ? 96 : 64
      }}$`
    ).test(key.secretKey)
  );
}

const DOMAIN = 'Pali/Sentry/operator-vault/v1';
const utf8 = new TextEncoder();
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
export async function deriveSentryVaultId(
  rootPublicIdentity: string,
  sha256: (value: Uint8Array<ArrayBuffer>) => Promise<Uint8Array>
): Promise<string> {
  if (!rootPublicIdentity)
    throw new Error('Wallet public identity is unavailable');
  const digest = await sha256(utf8.encode(rootPublicIdentity));
  if (!(digest instanceof Uint8Array) || digest.byteLength !== 32)
    throw new Error('Invalid wallet public identity digest');
  return hex(digest);
}
const unhex = (value: string) => {
  if (!/^(?:[0-9a-f]{2})+$/.test(value))
    throw new Error('Invalid encrypted Sentry key');
  return Uint8Array.from(value.match(/../g)!, (byte) => parseInt(byte, 16));
};

export const sentryKeyVaultStoragePrefix = (vaultId: string) =>
  `sentry-operator-v1:${vaultId}:`;

export const sentryKeyVaultStorageKey = (
  vaultId: string,
  network: SentryNetwork
) => `${sentryKeyVaultStoragePrefix(vaultId)}${network}`;

interface ISentryKeyEnvelope {
  ciphertext: string;
  iv: string;
  summary: SentryKeySummary;
}
export type SentryBootstrapClaim = { intent: string; nonce: string };
type OwnerDisclosure = SentryBootstrapClaim | true;
export interface ISentryKeyStore {
  keys: ISentryKeyEnvelope[];
  network: SentryNetwork;
  ownerDisclosures?: Record<string, OwnerDisclosure>;
  vaultId: string;
  version: 1;
}

function validOwnerDisclosures(value: unknown): boolean {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  const hash = (v: unknown) =>
    typeof v === 'string' && /^[a-f0-9]{64}$/.test(v) && !/^0+$/.test(v);
  return (
    entries.length <= 1000 &&
    entries.every(
      ([id, row]) =>
        isSentryAuthorityPublicKey('shrincs-sha256', id) &&
        !/^0+$/.test(id) &&
        (row === true ||
          (row &&
            typeof row === 'object' &&
            Object.keys(row).length === 2 &&
            hash(row.intent) &&
            hash(row.nonce)))
    )
  );
}

const hasSentryStoreHeader = (
  value: ISentryKeyStore,
  vaultId: string,
  network: SentryNetwork
) =>
  value.version === 1 &&
  value.vaultId === vaultId &&
  value.network === network &&
  Array.isArray(value.keys);

/** Only the known empty record can be removed along with its wallet group. */
export function isEmptySentryKeyStore(
  value: unknown,
  vaultId: string,
  network: SentryNetwork
): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const store = value as ISentryKeyStore;
  return (
    hasSentryStoreHeader(store, vaultId, network) &&
    Object.keys(store).every((k) =>
      ['keys', 'network', 'vaultId', 'version', 'ownerDisclosures'].includes(k)
    ) &&
    validOwnerDisclosures(store.ownerDisclosures) &&
    store.keys.length === 0 &&
    Object.keys(store.keys).length === 0
  );
}

const deriveWrappingKey = async (
  seed: string,
  vaultId: string,
  crypto: SentryKeyCrypto
) => {
  const seedBytes = utf8.encode(seed.normalize('NFKD'));
  try {
    const material = await crypto.subtle.importKey(
      'raw',
      seedBytes,
      'HKDF',
      false,
      ['deriveKey']
    );
    return await crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: utf8.encode(vaultId),
        info: utf8.encode(DOMAIN),
      },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  } finally {
    seedBytes.fill(0);
  }
};
const aad = (vaultId: string, summary: SentryKeySummary) =>
  // Chrome storage dictionaries may return keys in a different insertion order.
  // Bind explicit fields in the same canonical order used when encrypting.
  utf8.encode(
    JSON.stringify({
      domain: DOMAIN,
      vaultId,
      id: summary.id,
      label: summary.label,
      network: summary.network,
      role: summary.role,
      scheme: summary.scheme,
      publicKey: summary.publicKey,
      ...(summary.bootstrapOwnerRoot && {
        bootstrapOwnerRoot: summary.bootstrapOwnerRoot,
      }),
      ...(summary.ownerMaster && { ownerMaster: true as const }),
    })
  );

type SentryKeyCrypto = Pick<
  Crypto,
  'subtle' | 'randomUUID' | 'getRandomValues'
>;

export interface ISentryKeyVaultHost {
  crypto(): SentryKeyCrypto;
  read(key: string): Promise<unknown>;
  // Replace only the exact prior store under the supplied live owner guard.
  write(
    key: string,
    expected: ISentryKeyStore | undefined,
    value: ISentryKeyStore,
    assertCurrent: () => void
  ): Promise<void>;
}

export function assertSentryKeyStore(
  value: unknown,
  vaultId: string,
  network: SentryNetwork
): asserts value is ISentryKeyStore {
  const store = value as ISentryKeyStore;
  if (
    !value ||
    typeof value !== 'object' ||
    !hasSentryStoreHeader(store, vaultId, network) ||
    !validOwnerDisclosures(store.ownerDisclosures) ||
    store.keys.length > 100 ||
    store.keys.some(
      (entry: ISentryKeyEnvelope) =>
        !entry?.summary ||
        entry.summary.network !== network ||
        !validColdBinding(entry.summary) ||
        (entry.summary.ownerMaster !== undefined &&
          (entry.summary.ownerMaster !== true ||
            entry.summary.role !== 'owner' ||
            entry.summary.scheme !== 'shrincs-sha256')) ||
        // Keep older classical metadata removable. Signing checks the role again after decryption.
        !roles.includes(entry.summary.role) ||
        typeof entry.summary.id !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(entry.summary.id) ||
        typeof entry.summary.label !== 'string' ||
        entry.summary.label.length > 80 ||
        !isSentryAuthorityPublicKey(
          entry.summary.scheme,
          entry.summary.publicKey
        ) ||
        typeof entry.iv !== 'string' ||
        typeof entry.ciphertext !== 'string'
    )
  )
    throw new Error('Invalid Sentry key storage');
}

/** Shared Sentry envelope operations; wallet authorization belongs to the caller. */
export function createSentryKeyVault(host: ISentryKeyVaultHost) {
  const getSentryVaultId = (rootPublicIdentity: string) =>
    deriveSentryVaultId(
      rootPublicIdentity,
      async (bytes) =>
        new Uint8Array(await host.crypto().subtle.digest('SHA-256', bytes))
    );

  const getStore = async (vaultId: string, network: SentryNetwork) => {
    const expected = await host.read(
      sentryKeyVaultStorageKey(vaultId, network)
    );
    if (expected === undefined || expected === null) {
      const store: ISentryKeyStore = { version: 1, vaultId, network, keys: [] };
      return { expected: undefined, store };
    }
    assertSentryKeyStore(expected, vaultId, network);
    return { expected, store: expected };
  };

  const ownerDisclosure = async (
    vaultId: string,
    network: SentryNetwork,
    publicKey: string,
    request: SentryBootstrapClaim | true,
    commit: boolean,
    assertCurrent: () => void
  ): Promise<string | undefined> => {
    const { expected, store } = await getStore(vaultId, network);
    assertCurrent();
    const prior = store.ownerDisclosures?.[publicKey];
    if (request !== true && prior) {
      if (prior === true || prior.intent !== request.intent)
        throw new Error(
          'This bootstrap owner has already authorized a different enrollment or disclosed its live key'
        );
      return prior.nonce;
    }
    if (commit && prior !== true) {
      const ownerDisclosures = {
        ...store.ownerDisclosures,
        [publicKey]: request,
      };
      if (!validOwnerDisclosures(ownerDisclosures))
        throw new Error('Invalid Sentry owner disclosure record');
      await host.write(
        sentryKeyVaultStorageKey(vaultId, network),
        expected,
        { ...store, ownerDisclosures },
        assertCurrent
      );
      assertCurrent();
    }
    return request === true ? undefined : request.nonce;
  };

  const listSentryKeys = async (vaultId: string, network: SentryNetwork) =>
    (await getStore(vaultId, network)).store.keys.map(({ summary }) => ({
      id: summary.id,
      label: summary.label,
      network: summary.network,
      role: summary.role,
      scheme: summary.scheme,
      publicKey: summary.publicKey,
      ...(summary.bootstrapOwnerRoot && {
        bootstrapOwnerRoot: summary.bootstrapOwnerRoot,
      }),
      ...(summary.ownerMaster && { ownerMaster: true as const }),
    }));

  const decryptKey = async (
    envelope: ISentryKeyEnvelope,
    vaultId: string,
    wrappingKey: CryptoKey,
    assertCurrent: () => void
  ): Promise<SentryAuthorityKey> => {
    assertCurrent();
    const plaintext = new Uint8Array(
      await host.crypto().subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: unhex(envelope.iv),
          additionalData: aad(vaultId, envelope.summary),
        },
        wrappingKey,
        unhex(envelope.ciphertext)
      )
    );
    try {
      assertCurrent();
      const { role, scheme, publicKey, ownerMaster, bootstrapOwnerRoot } =
        envelope.summary;
      // The authenticated summary binds identity. Store only the master and
      // optional Core derivation so even retired keys fit the native slot.
      const key: SentryAuthorityKey =
        ownerMaster &&
        scheme === 'shrincs-sha256' &&
        (plaintext.length === 64 ||
          plaintext.length === 64 + CORE_OWNER_PATH_BYTES)
          ? {
              role,
              scheme,
              publicKey,
              ownerMaster,
              secretKey: hex(plaintext.subarray(0, 64)),
              ...(plaintext.length > 64 && {
                ownerBackupPath: hex(plaintext.subarray(64)),
              }),
            }
          : bootstrapOwnerRoot && plaintext.length === 48
          ? {
              role,
              scheme,
              publicKey,
              bootstrapOwnerRoot,
              secretKey: hex(plaintext),
            }
          : JSON.parse(new TextDecoder().decode(plaintext));
      if (
        !isSentryAuthorityKey(key) ||
        key.ownerMaster !== envelope.summary.ownerMaster ||
        key.bootstrapOwnerRoot !== bootstrapOwnerRoot ||
        key.role !== envelope.summary.role ||
        key.scheme !== envelope.summary.scheme ||
        key.publicKey !== envelope.summary.publicKey
      )
        throw new Error(
          'Sentry key identity does not match its encrypted record'
        );
      return key;
    } finally {
      plaintext.fill(0);
    }
  };

  /** All entries are validated and encrypted before the one atomic storage write. */
  const saveSentryKeys = async (args: {
    assertCurrent: () => void;
    entries: Array<{ key: SentryAuthorityKey; label: string }>;
    network: SentryNetwork;
    seed: string;
    vaultId: string;
  }): Promise<SentryKeySummary[]> => {
    const { vaultId, network, seed, assertCurrent } = args;
    if (
      !Array.isArray(args.entries) ||
      !args.entries.length ||
      args.entries.length > 20
    )
      throw new Error('Import between 1 and 20 Sentry keys at a time');
    const entries = args.entries.map(({ label, key }, index) => {
      if (
        typeof label !== 'string' ||
        !label.trim() ||
        label.trim().length > 80
      )
        throw new Error(
          `Key ${index + 1}: enter a label of 1 to 80 characters`
        );
      if (!isSentryAuthorityKey(key))
        throw new Error(`Key ${index + 1}: invalid key metadata`);
      return { label: label.trim(), key };
    });
    const privateParts = entries.flatMap(({ key }) =>
      sentryPrivateLabelParts(key.secretKey)
    );
    if (
      entries.some(({ label }) =>
        privateParts.some((part) => label.toLowerCase().includes(part))
      )
    )
      throw new Error('Key labels must not contain private keys');
    assertCurrent();
    const { expected, store } = await getStore(vaultId, network);
    assertCurrent();
    const identity = ({
      role,
      scheme,
      publicKey,
    }: SentryKeySummary | SentryAuthorityKey) =>
      [role, scheme, publicKey].join(':');
    const keys = [...store.keys];
    const seen = new Set<string>();
    const crypto = host.crypto();
    const wrappingKey = await deriveWrappingKey(seed, vaultId, crypto);
    assertCurrent();
    const saved: SentryKeySummary[] = [];
    for (const [index, { label, key }] of entries.entries()) {
      const name = identity(key);
      const position = store.keys.findIndex(
        ({ summary }) => identity(summary) === name
      );
      const previous = store.keys[position];
      const duplicate = () =>
        new Error(
          `Key ${
            index + 1
          }: this key is already imported on this network or repeated in this batch`
        );
      if (seen.has(name)) throw duplicate();
      seen.add(name);
      if (previous) {
        if (
          !key.ownerBackupPath ||
          !key.initialOwnerOpened ||
          !previous.summary.ownerMaster
        )
          throw duplicate();
        // An authenticated Core restore can enrich an existing master, never
        // replace it, discard a previously saved path or create a second signer.
        const current = await decryptKey(
          previous,
          vaultId,
          wrappingKey,
          assertCurrent
        );
        try {
          if (current.secretKey !== key.secretKey || current.ownerBackupPath)
            throw duplicate();
        } finally {
          current.secretKey = '';
        }
      } else if (keys.length >= 100)
        throw new Error('Sentry key limit reached');
      const summary: SentryKeySummary = previous?.summary ?? {
        id: crypto.randomUUID(),
        label,
        network,
        role: key.role,
        scheme: key.scheme,
        publicKey: key.publicKey,
        ...(key.bootstrapOwnerRoot && {
          bootstrapOwnerRoot: key.bootstrapOwnerRoot,
        }),
        ...(key.ownerMaster && { ownerMaster: true as const }),
      };
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const plaintext =
        key.ownerMaster && key.scheme === 'shrincs-sha256'
          ? unhex(key.secretKey + (key.ownerBackupPath ?? ''))
          : key.bootstrapOwnerRoot
          ? unhex(key.secretKey)
          : utf8.encode(
              JSON.stringify({
                role: key.role,
                scheme: key.scheme,
                publicKey: key.publicKey,
                ...(key.ownerMaster && { ownerMaster: true as const }),
                secretKey: key.secretKey,
              })
            );
      try {
        const ciphertext = await crypto.subtle.encrypt(
          { name: 'AES-GCM', iv, additionalData: aad(vaultId, summary) },
          wrappingKey,
          plaintext
        );
        assertCurrent();
        keys[previous ? position : keys.length] = {
          summary,
          iv: hex(iv),
          ciphertext: hex(new Uint8Array(ciphertext)),
        };
        saved.push({ ...summary });
      } finally {
        plaintext.fill(0);
      }
    }
    assertCurrent();
    const next = { ...store, keys };
    for (const { key } of entries) {
      if (key.initialOwnerOpened)
        next.ownerDisclosures = {
          ...next.ownerDisclosures,
          [key.publicKey]: true,
        };
    }
    assertSentryKeyStore(next, vaultId, network);
    await host.write(
      sentryKeyVaultStorageKey(vaultId, network),
      expected,
      next,
      assertCurrent
    );
    assertCurrent();
    return saved;
  };

  const loadSentryKey = async (args: {
    assertCurrent: () => void;
    id: string;
    network: SentryNetwork;
    seed: string;
    vaultId: string;
  }): Promise<SentryAuthorityKey> => {
    const { vaultId, network, id, seed, assertCurrent } = args;
    assertCurrent();
    const envelope = (await getStore(vaultId, network)).store.keys.find(
      ({ summary }) => summary.id === id
    );
    if (!envelope) throw new Error('Sentry operator key not found');
    assertCurrent();
    const crypto = host.crypto();
    const wrappingKey = await deriveWrappingKey(seed, vaultId, crypto);
    return decryptKey(envelope, vaultId, wrappingKey, assertCurrent);
  };

  const removeSentryKey = async (
    vaultId: string,
    network: SentryNetwork,
    id: string,
    assertCurrent: () => void
  ) => {
    const { expected, store } = await getStore(vaultId, network);
    assertCurrent();
    if (!store.keys.some(({ summary }) => summary.id === id))
      throw new Error('Sentry operator key not found');
    await host.write(
      sentryKeyVaultStorageKey(vaultId, network),
      expected,
      { ...store, keys: store.keys.filter(({ summary }) => summary.id !== id) },
      assertCurrent
    );
    assertCurrent();
  };

  return {
    ownerDisclosure,
    getSentryVaultId,
    listSentryKeys,
    loadSentryKey,
    removeSentryKey,
    saveSentryKeys,
  };
}
