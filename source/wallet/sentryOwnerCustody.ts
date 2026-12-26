import { SENTRY_NETWORKS } from '../shared/sentryNetworks.ts';
import {
  CORE_SHRINCS_OWNER_PREFIX,
  ownerBackupChecksum,
} from '../shared/sentryOwnerBackup.ts';

import type { RunSentryCrypto } from './sentryCryptoJobs.ts';
import type {
  createSentryKeyVault,
  SentryAuthorityKey,
} from './sentryKeyVault.ts';
import {
  generateSentryShrincsOwnerMaster,
  type SentryOwnerSlots,
} from './sentryOwnerSlots.ts';

type SaveKeys = ReturnType<typeof createSentryKeyVault>['saveSentryKeys'];

export async function createLocalSentryOwner(
  destination: Omit<Parameters<SaveKeys>[0], 'entries'>,
  label: string,
  runCrypto: RunSentryCrypto,
  save: SaveKeys,
  slots: SentryOwnerSlots,
  isActive: () => Promise<boolean>
) {
  if (destination.network === 'regtest')
    throw new Error('Select Syscoin mainnet or Tanenbaum');
  destination.assertCurrent();
  if (!(await isActive()))
    throw new Error(
      'SHRINCS owner creation requires active rules on the selected Syscoin network.'
    );
  destination.assertCurrent();
  const key = await generateSentryShrincsOwnerMaster(
    SENTRY_NETWORKS[destination.network].genesisHash,
    runCrypto,
    destination.assertCurrent
  );
  try {
    const [summary] = await save({ ...destination, entries: [{ label, key }] });
    destination.assertCurrent();
    // Saving first makes an interrupted creation recover as a stateless key.
    try {
      await slots.enroll(
        key.publicKey,
        { vaultId: destination.vaultId, id: summary!.id },
        destination.assertCurrent
      );
    } catch {
      destination.assertCurrent();
    }
    return summary!;
  } finally {
    key.secretKey = '';
  }
}

export async function retireImportedSentryOwner(
  key: Pick<SentryAuthorityKey, 'role' | 'scheme' | 'publicKey'>,
  slots: SentryOwnerSlots,
  check: () => void
) {
  if (key.role === 'owner' && key.scheme === 'shrincs-sha256')
    await slots.retireSigner(key.publicKey, check);
}

type Vault = ReturnType<typeof createSentryKeyVault>;

export async function exportLocalSentryOwner(
  request: Parameters<Vault['loadSentryKey']>[0],
  runCrypto: RunSentryCrypto,
  load: Vault['loadSentryKey'],
  slots: SentryOwnerSlots
): Promise<string> {
  const { assertCurrent, network } = request;
  assertCurrent();
  const key = await load(request);
  try {
    assertCurrent();
    const genesis = SENTRY_NETWORKS[network].genesisHash;
    if (
      key.role !== 'owner' ||
      key.scheme !== 'shrincs-sha256' ||
      !key.ownerMaster ||
      !/^[a-f0-9]{128}$/.test(key.secretKey) ||
      key.secretKey.slice(64).match(/../g)!.reverse().join('') !== genesis
    )
      throw new Error('Select a SHRINCS owner master to back up');
    const payload =
      '5350514b020202' +
      key.publicKey +
      key.secretKey +
      (key.ownerBackupPath ?? '');
    const backup =
      CORE_SHRINCS_OWNER_PREFIX + payload + ownerBackupChecksum(payload);
    const derived = await runCrypto<SentryAuthorityKey>(
      {
        type: 'importOwnerMaster',
        scheme: 'shrincs-sha256',
        genesisHash: genesis,
        secretKey: backup,
      },
      assertCurrent
    );
    derived.secretKey = '';
    assertCurrent();
    if (derived.publicKey !== key.publicKey)
      throw new Error('Owner backup identity mismatch');
    await slots.retireSigner(key.publicKey, assertCurrent);
    assertCurrent();
    return backup;
  } finally {
    key.secretKey = '';
  }
}
