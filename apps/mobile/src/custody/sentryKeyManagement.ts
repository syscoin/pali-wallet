import { utils as syscoinUtils } from 'syscoinjs-lib';
import type { RunSentryCrypto } from '../../../../source/wallet/sentryCryptoJobs.ts';
import { isSentryKeyValidationBusy } from '../core/sentryKeyValidation.ts';

import {
  CORE_SHRINCS_OWNER_PREFIX, CORE_SHRINCS_MASTER_OFFSET, CORE_SHRINCS_MASTER_END,
} from '../../../../source/shared/sentryOwnerBackup.ts';
import { SENTRY_NETWORKS, type SentryNetwork } from '../../../../source/shared/sentryNetworks.ts';
import {
  normalizeSentryKeyImportEntries,
  parseSentryKeyBatch,
  type SentryImportIssue,
} from '../../../../source/utils/sentry/importBatch.ts';
import {
  createSentryKeyVault,
  isAllowedSentryKeyRoleScheme,
  isSentryAuthorityPublicKey,
  type ISentryKeyVaultHost,
  type SentryAuthorityKey,
  type SentryAuthorityScheme,
  type SentryKeySummary,
} from '../../../../source/wallet/sentryKeyVault.ts';
import { assertSynchronousEvmFeeGuard } from '../../../../source/shared/evmFeeGuard.ts';
import { normalizeSentryServiceSettings, readSentryServiceSettings, type SentryServiceSettings } from '../../../../source/shared/sentrySettings.ts';

import { createLocalSentryOwner, exportLocalSentryOwner, retireImportedSentryOwner } from '../../../../source/wallet/sentryOwnerCustody.ts';
import { nativeSentryOwnerSlots } from './nativeSentryOwnerSlots.ts';

type Role = SentryAuthorityKey['role'];
type PublicKey = Readonly<SentryKeySummary>;
type Secret = Uint8Array<ArrayBuffer>;
type KeyDetails = Readonly<Omit<SentryAuthorityKey, 'secretKey' | 'ownerBackupPath' | 'initialOwnerOpened'>>;
type PreparedKey = Readonly<{
  key: KeyDetails;
  label: string;
  secret: Secret;
  owner?: Pick<SentryAuthorityKey, 'initialOwnerOpened' | 'ownerBackupPath'>;
}>;
export type SentryKeyImportReview = Readonly<{
  expiresAt: number;
  network: SentryNetwork;
  keys: readonly Readonly<Omit<SentryKeySummary, 'id' | 'network'>>[];
}>;
export type SentryKeyRemovalReview = Readonly<{ expiresAt: number; key: PublicKey }>;
/**
 * Borrow exact-sized input only until this call returns. The executor must
 * copy synchronously and settle only after any started native work has
 * drained and erased its copy, even after cancellation.
 */
export type DeriveSentryPublicKey = (
  role: Role,
  scheme: SentryAuthorityScheme,
  secretKey: Secret,
  signal: AbortSignal
) => Promise<string>;

export class NativeSentryKeysError extends Error {
  readonly code:
    | 'INVALID_INPUT'
    | 'DUPLICATE'
    | 'CANCELLED'
    | 'BUSY'
    | 'BACKUP_REQUIRED';
  readonly issues: readonly SentryImportIssue[];
  constructor(
    code: NativeSentryKeysError['code'],
    issues: readonly SentryImportIssue[] = []
  ) {
    super(code);
    this.name = 'NativeSentryKeysError';
    this.code = code;
    this.issues = Object.freeze(
      issues.map(({ line, reason }) => Object.freeze({ line, reason }))
    );
  }
}

const REVIEW_MS = 90_000;
const toSecretHex = (bytes: Uint8Array) =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('hex');
const changed = () => new NativeSentryKeysError('CANCELLED');
const invalid = (issues?: readonly SentryImportIssue[]) =>
  new NativeSentryKeysError('INVALID_INPUT', issues);
type Approval = Readonly<{
  controller: AbortController;
  deadline: number;
  secrets: Secret[];
}>;
type Pending = Readonly<{ approval: Approval }> &
  (
    | {
        kind: 'import';
        review: SentryKeyImportReview;
        keys: readonly PreparedKey[];
      }
    | { kind: 'remove'; review: SentryKeyRemovalReview }
  );

type Ports = Readonly<{
  assertCurrent(): void;
  authenticate(check: () => void, signal: AbortSignal): Promise<void>;
  derivePublicKey: DeriveSentryPublicKey;
  runCrypto?: RunSentryCrypto;
  ownerActive?(check: () => void, signal: AbortSignal): Promise<boolean>;
  lifetime: AbortSignal;
  network: SentryNetwork;
  readSeed(check: () => void, signal: AbortSignal): Promise<string>;
  run<T>(operation: () => Promise<T>): Promise<T>;
  vaultHost: ISentryKeyVaultHost;
  vaultId: string;
  readSettings(): Promise<unknown>;
  writeSettings(settings: SentryServiceSettings, assertCurrent: () => void): Promise<void>;
}>;

/** One foreground-owned local key review. No operation/signing or secret-return port. */
export function createNativeSentryKeyManagement(ports: Ports) {
  const { derivePublicKey, lifetime, network, vaultId } = ports;
  const vault = createSentryKeyVault(ports.vaultHost);
  let activeApproval: Approval | undefined;
  let pending: Pending | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let settingsOperation: AbortController | undefined;
  let authentication: { signal: AbortSignal } | undefined;
  async function authenticating<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    const owned = { signal };
    authentication = owned;
    try { return await work(); }
    finally { if (authentication === owned) authentication = undefined; }
  }

  function retire(approval = activeApproval) {
    if (approval !== activeApproval) return;
    activeApproval = undefined;
    pending = undefined;
    clearTimeout(expiry);
    expiry = undefined;
    if (approval) {
      eraseSecrets(approval);
      approval.controller.abort();
    }
  }

  function eraseSecrets({ secrets }: Approval) {
    for (const secret of secrets) secret.fill(0);
    secrets.length = 0;
  }

  function check(approval?: Approval) {
    const isCurrent = () =>
      !disposed &&
      !lifetime.aborted &&
      (!approval ||
        (approval === activeApproval && performance.now() < approval.deadline));
    try {
      if (!isCurrent()) throw changed();
      const result: unknown = ports.assertCurrent();
      if (result !== undefined) {
        if (result && (typeof result === 'object' || typeof result === 'function'))
          void Promise.resolve(result).catch(() => undefined);
        throw changed();
      }
      if (!isCurrent()) throw changed();
    } catch (error) {
      retire(approval);
      throw error;
    }
  }

  function dispose() {
    disposed = true;
    settingsOperation?.abort();
    lifetime.removeEventListener('abort', dispose);
    retire();
  }
  check();
  lifetime.addEventListener('abort', dispose, { once: true });

  async function prepare<T extends Pending>(
    review: (approval: Approval) => Promise<T>
  ): Promise<T['review']> {
    check();
    retire();
    const approval: Approval = {
      controller: new AbortController(),
      deadline: performance.now() + REVIEW_MS,
      secrets: [],
    };
    activeApproval = approval;
    expiry = setTimeout(() => retire(approval), REVIEW_MS);
    try {
      const next = await review(approval);
      check(approval);
      pending = next;
      return next.review;
    } catch (error) {
      retire(approval);
      throw error;
    }
  }
  async function inventory(approval?: Approval) {
    check(approval);
    const keys = await vault.listSentryKeys(vaultId, network);
    check(approval);
    return Object.freeze(keys.map((key) => Object.freeze(key)));
  }
  function take(
    kind: 'import',
    review: SentryKeyImportReview
  ): Extract<Pending, { kind: 'import' }>;
  function take(
    kind: 'remove',
    review: SentryKeyRemovalReview
  ): Extract<Pending, { kind: 'remove' }>;
  function take(kind: Pending['kind'], review: Pending['review']): Pending {
    check();
    const owned = pending;
    if (!owned || owned.kind !== kind || owned.review !== review)
      throw changed();
    pending = undefined;
    check(owned.approval);
    return owned;
  }
  const keyIdentity = ({
    role,
    scheme,
    publicKey,
  }: Pick<SentryAuthorityKey, 'role' | 'scheme' | 'publicKey'>) =>
    role + ':' + scheme + ':' + publicKey;

  function readEntries(
    input: string,
    scheme: SentryAuthorityScheme,
    approval: Approval,
    ownerMaster: boolean
  ) {
    const parsed = parseSentryKeyBatch(input, scheme, undefined, ownerMaster);
    if (!parsed.entries.length || parsed.issues.length)
      throw invalid(parsed.issues);
    try {
      return normalizeSentryKeyImportEntries(parsed.entries, scheme, (wif) => {
        const privateKey = syscoinUtils.bitcoinjs.ECPair.fromWIF(
          wif,
          network === 'regtest' ? syscoinUtils.bitcoinjs.networks.regtest : syscoinUtils.syscoinNetworks[network]
        ).privateKey;
        if (!privateKey) throw invalid();
        try {
          return toSecretHex(privateKey);
        } finally {
          privateKey.fill(0);
        }
      }, ownerMaster).map(({ label, secretKey }, index) => {
        const prefix = CORE_SHRINCS_OWNER_PREFIX;
        const portable = secretKey.startsWith(prefix);
        const hex = portable ? secretKey.slice(prefix.length) : secretKey;
        const secret = new Uint8Array(hex.length / 2);
        approval.secrets.push(secret);
        for (let offset = 0; offset < secret.length; offset++)
          secret[offset] = Number.parseInt(
            hex.slice(offset * 2, offset * 2 + 2),
            16
          );
        return { label, line: parsed.entries[index]!.line, secret, portable };
      });
    } catch {
      throw invalid();
    }
  }

  function derive(
    role: Role,
    scheme: SentryAuthorityScheme,
    secret: Secret,
    approval: Approval
  ) {
    const borrowed = secret.slice();
    try {
      return derivePublicKey(
        role,
        scheme,
        borrowed,
        approval.controller.signal
      );
    } finally {
      borrowed.fill(0);
    }
  }

  function checkSettings(assertCurrent: () => void) {
    check();
    try { assertSynchronousEvmFeeGuard(assertCurrent); }
    catch { throw changed(); }
    check();
  }

  return Object.freeze({
    network,
    isAuthenticating: () => !disposed && !lifetime.aborted && !!authentication && !authentication.signal.aborted,
    getSettings(assertCurrent: () => void) {
      checkSettings(assertCurrent);
      return ports.run(async () => {
        checkSettings(assertCurrent);
        const saved = await ports.readSettings();
        checkSettings(assertCurrent);
        return readSentryServiceSettings(saved, network);
      });
    },
    saveSettings(input: SentryServiceSettings, assertRequestCurrent: () => void) {
      const settings = normalizeSentryServiceSettings(input);
      checkSettings(assertRequestCurrent);
      return ports.run(async () => {
        const operation = new AbortController();
        settingsOperation = operation;
        const assertCurrent = () => {
          checkSettings(assertRequestCurrent);
          if (settingsOperation !== operation || operation.signal.aborted) throw changed();
        };
        try {
          assertCurrent();
          await authenticating(operation.signal, () => ports.authenticate(assertCurrent, operation.signal));
          assertCurrent();
          await ports.writeSettings(settings, assertCurrent);
          assertCurrent();
          return settings;
        } finally {
          operation.abort();
          if (settingsOperation === operation) settingsOperation = undefined;
        }
      });
    },
    list() {
      return ports.run(() => inventory());
    },
    exportOwner(id: string) {
      return ports.run(async () => {
        if (!ports.runCrypto) throw invalid();
        const assertCurrent = () => check();
        assertCurrent();
        const seed = await authenticating(lifetime, () => ports.readSeed(assertCurrent, lifetime));
        assertCurrent();
        return exportLocalSentryOwner({vaultId, network, seed, id, assertCurrent},
          ports.runCrypto, vault.loadSentryKey, nativeSentryOwnerSlots());
      });
    },
    generateOwner(label: string) {
      return ports.run(async () => {
        if (!ports.runCrypto) throw invalid();
        const assertCurrent = () => check();
        const seed = await authenticating(lifetime, () => ports.readSeed(assertCurrent, lifetime));
        assertCurrent();
        return createLocalSentryOwner({ vaultId, network, seed, assertCurrent }, label,
          ports.runCrypto, vault.saveSentryKeys, nativeSentryOwnerSlots(),
          () => ports.ownerActive?.(assertCurrent, lifetime) ?? Promise.resolve(false));
      });
    },
    prepareImport(input: string, role: Role, scheme: SentryAuthorityScheme, ownerMaster = false) {
      return ports.run(() =>
        prepare(async (approval) => {
          let entries: ReturnType<typeof readEntries>;
          try {
            if (
              typeof input !== 'string' ||
              (ownerMaster && (role !== 'owner' || scheme !== 'shrincs-sha256' || !ports.runCrypto)) ||
              (scheme === 'shrincs-sha256' && (network === 'regtest' || !ports.runCrypto)) ||
              !isAllowedSentryKeyRoleScheme(role, scheme)
            )
              throw invalid();
            entries = readEntries(input, scheme, approval, ownerMaster);
          } finally {
            input = '';
          }
          const known = new Map((await inventory(approval)).map(key => [keyIdentity(key), key]));
          const seen = new Set<string>();
          const keys: PreparedKey[] = [];
          for (const { label, line, secret, portable } of entries) {
            check(approval);
            let publicKey: unknown;
            let signingSecret = secret;
            let bootstrapOwnerRoot: string | undefined;
            let owner: PreparedKey['owner'];
            try {
              if (ownerMaster) {
                const key = await ports.runCrypto!<SentryAuthorityKey>({
                  type: 'importOwnerMaster',
                  scheme: 'shrincs-sha256',
                  secretKey: (portable ? CORE_SHRINCS_OWNER_PREFIX : '') + toSecretHex(secret),
                  genesisHash: SENTRY_NETWORKS[network].genesisHash,
                }, () => check(approval));
                publicKey = key.publicKey;
                owner = { initialOwnerOpened: key.initialOwnerOpened, ownerBackupPath: key.ownerBackupPath };
                key.secretKey = '';
              } else if (scheme === 'shrincs-sha256') {
                const key = await ports.runCrypto!<SentryAuthorityKey>({
                  type: 'import', role, scheme, genesisHash: SENTRY_NETWORKS[network].genesisHash,
                  secretKey: (portable ? CORE_SHRINCS_OWNER_PREFIX : '') + toSecretHex(secret),
                }, () => check(approval));
                try {
                  check(approval);
                  publicKey = key.publicKey;
                  bootstrapOwnerRoot = key.bootstrapOwnerRoot;
                  // A portable backup contains the master. Keep only its role-specific seed.
                  if (portable) {
                    if ((role !== 'voting' && role !== 'collateral') || !/^[0-9a-f]{96}$/.test(key.secretKey)) throw invalid();
                    signingSecret = new Uint8Array(48);
                    approval.secrets.push(signingSecret);
                    for (let i = 0; i < signingSecret.length; i++)
                      signingSecret[i] = Number.parseInt(key.secretKey.slice(2 * i, 2 * i + 2), 16);
                  }
                } finally {
                  key.secretKey = '';
                }
              } else {
                publicKey = await derive(role, scheme, secret, approval);
              }
            } catch (error) {
              check(approval);
              if (isSentryKeyValidationBusy(error)) throw new NativeSentryKeysError('BUSY');
              throw invalid([{ line, reason: 'key' }]);
            }
            check(approval);
            if (!isSentryAuthorityPublicKey(scheme, publicKey))
              throw invalid([{ line, reason: 'key' }]);
            const key = { role, scheme, publicKey, ...(bootstrapOwnerRoot && { bootstrapOwnerRoot }), ...(ownerMaster && { ownerMaster: true as const }) };
            const identity = keyIdentity(key);
            const existing = known.get(identity);
            if (seen.has(identity) || (existing && !(existing.ownerMaster && owner?.ownerBackupPath)))
              throw new NativeSentryKeysError('DUPLICATE');
            seen.add(identity);
            // Keep the authenticated path out of the public approval summary.
            if (ownerMaster && portable)
              signingSecret = secret.subarray(CORE_SHRINCS_MASTER_OFFSET, CORE_SHRINCS_MASTER_END);
            keys.push({ key, label: existing?.label ?? label, secret: signingSecret, owner });
          }
          const review: SentryKeyImportReview = Object.freeze({
            expiresAt: approval.deadline,
            network,
            keys: Object.freeze(
              keys.map(({ label, key }) =>
                Object.freeze({
                  label,
                  ...key,
                })
              )
            ),
          });
          return { approval, kind: 'import' as const, review, keys };
        })
      );
    },
    confirmImport(review: SentryKeyImportReview) {
      return ports.run(async () => {
        const owned = take('import', review);
        const assertCurrent = () => check(owned.approval);
        try {
          const seed = await authenticating(owned.approval.controller.signal, () => ports.readSeed(assertCurrent, owned.approval.controller.signal));
          assertCurrent();
          const entries = owned.keys.map(({ key, label, secret, owner }) => ({
            label,
            key: {
              ...key,
              ...owner,
              secretKey: toSecretHex(secret),
            },
          }));
          eraseSecrets(owned.approval);
          for (const { key } of entries)
            await retireImportedSentryOwner(key, nativeSentryOwnerSlots(), assertCurrent);
          const saved = await vault.saveSentryKeys({
            assertCurrent,
            entries,
            network,
            seed,
            vaultId,
          });
          assertCurrent();
          return Object.freeze(saved.map((key) => Object.freeze(key)));
        } finally {
          retire(owned.approval);
        }
      });
    },
    prepareRemoval(id: string) {
      return ports.run(() =>
        prepare(async (approval) => {
          const key = (await inventory(approval)).find(
            (item) => item.id === id
          );
          if (!key) throw changed();
          return {
            approval,
            kind: 'remove' as const,
            review: Object.freeze({ expiresAt: approval.deadline, key }),
          };
        })
      );
    },
    confirmRemoval(
      review: SentryKeyRemovalReview,
      hasBackup: boolean
    ) {
      return ports.run(async () => {
        if (hasBackup !== true)
          throw new NativeSentryKeysError('BACKUP_REQUIRED');
        const owned = take('remove', review);
        const assertCurrent = () => check(owned.approval);
        try {
          await authenticating(owned.approval.controller.signal, () => ports.authenticate(assertCurrent, owned.approval.controller.signal));
          assertCurrent();
          const { key } = owned.review;
          const fresh = (await inventory(owned.approval)).find(
            ({ id }) => id === key.id
          );
          if (
            !fresh ||
            keyIdentity(fresh) !== keyIdentity(key) ||
            fresh.bootstrapOwnerRoot !== key.bootstrapOwnerRoot ||
            fresh.label !== key.label
          )
            throw changed();
          await vault.removeSentryKey(vaultId, network, key.id, assertCurrent);
          assertCurrent();
          return Object.freeze({ removedKeyId: key.id });
        } finally {
          retire(owned.approval);
        }
      });
    },
    cancel() { settingsOperation?.abort(); retire(); },
    dispose,
  });
}

export type NativeSentryKeyManagement = ReturnType<
  typeof createNativeSentryKeyManagement
>;
