import { sentryP2MRRoot } from '@sidhujag/sysweb3-sentry/p2mr';
import { createHash } from 'node:crypto';

import core from '../../scripts/shrincs-dev/sentry-owner-core-vector.json';
import vector from '../../scripts/shrincs-dev/sentry-owner-vector.json';
import { SENTRY_NETWORKS } from '../shared/sentryNetworks';
import { ownerBackupChecksum } from '../shared/sentryOwnerBackup';

import { executeSentryCryptoJob } from './sentryCryptoExecution';
import type { SentryAuthorityKey } from './sentryKeyVault';
import { exportLocalSentryOwner } from './sentryOwnerCustody';
import { sentryOwnerSlots } from './sentryOwnerSlots';
import {
  sentryOwnerSigningCrypto,
  sentryShrincsOwnerCrypto as owner,
} from './sentryShrincsOwnerCrypto';

const context = 'SYS_SENTRY_SHRINCS_OWNER_V1';
const seed = Uint8Array.from({ length: 48 }, (_, i) => i);
const digest = Uint8Array.from({ length: 32 }, (_, i) => i);

it('matches draft Python owner signatures and refuses payment contexts and changed inputs', async () => {
  const pk = await owner.derivePublicKey(seed);
  expect(Buffer.from(pk).toString('hex')).toBe(vector.publicKey);
  const stateless = await owner.sign(seed, digest, context);
  expect(stateless.length).toBe(5777);
  expect(stateless[0]).toBe(255);
  expect(createHash('sha256').update(stateless).digest('hex')).toBe(
    vector.statelessHash
  );
  for (const proof of [stateless, Buffer.from(vector.short, 'hex')]) {
    expect(await owner.verify(pk, digest, context, proof)).toBe(true);
    expect(await owner.verify(pk, new Uint8Array(32), context, proof)).toBe(
      false
    );
    expect(
      await owner.verify(pk, digest, 'SYS_P2MR_SHRINCS_OWNER_SPEND_V1', proof)
    ).toBe(false);
    expect(await owner.verify(pk, digest, context, proof.subarray(1))).toBe(
      false
    );
  }
  await expect(owner.sign(seed, digest, '')).rejects.toThrow();
});

it('restores the Core backup only as opened and reproduces its owner root and signature', async () => {
  const genesisHash = SENTRY_NETWORKS.testnet.genesisHash;
  const job = {
    type: 'importOwnerMaster' as const,
    scheme: 'shrincs-sha256' as const,
    genesisHash,
    secretKey: core.backup,
  };
  const imported = await executeSentryCryptoJob<SentryAuthorityKey>(
    job,
    () => undefined
  );
  expect(imported.initialOwnerOpened).toBe(true);
  expect(imported.publicKey).toBe(core.opening);
  expect(sentryP2MRRoot(genesisHash, 'owner', imported.publicKey, 0xc6)).toBe(
    core.root
  );
  const signer = await executeSentryCryptoJob<SentryAuthorityKey>(
    { type: 'deriveOwner', scheme: job.scheme, secretKey: imported.secretKey },
    () => undefined
  );
  const message = Buffer.from(core.digest, 'hex');
  const proof = await owner.sign(
    Buffer.from(signer.secretKey, 'hex'),
    message,
    context
  );
  expect(createHash('sha256').update(proof).digest('hex')).toBe(
    core.statelessSha256
  );
  expect(
    await owner.verify(
      Buffer.from(signer.publicKey, 'hex'),
      message,
      context,
      Buffer.from(core.short, 'hex')
    )
  ).toBe(true);
  await expect(
    executeSentryCryptoJob(
      {
        ...job,
        secretKey:
          core.backup.slice(0, -1) + (core.backup.endsWith('0') ? '1' : '0'),
      },
      () => undefined
    )
  ).rejects.toThrow();
});

it('validates the rotated address even with a correct transport checksum', async () => {
  const job = {
    type: 'importOwnerMaster' as const,
    scheme: 'shrincs-sha256' as const,
    genesisHash: SENTRY_NETWORKS.testnet.genesisHash,
  };
  const payload =
    core.backup.slice('syspqkey2:'.length, -8) +
    core.retiredPathAndChecksum.slice(0, -8);
  for (const index of [119, 151, 183, 187]) {
    const bytes = Buffer.from(payload, 'hex');
    bytes[index] ^= 1;
    const altered = bytes.toString('hex');
    await expect(
      executeSentryCryptoJob(
        {
          ...job,
          secretKey: 'syspqkey2:' + altered + ownerBackupChecksum(altered),
        },
        () => undefined
      )
    ).rejects.toThrow(/validation/);
  }
});

it('signs slot zero exactly once in the owner context for the reserved public key', async () => {
  const authorized = sentryOwnerSigningCrypto(vector.publicKey);
  const proof = await authorized.sign(seed, digest, context);
  expect(Buffer.from(proof).toString('hex')).toBe(vector.short);
  await expect(authorized.sign(seed, digest, context)).rejects.toThrow();
  const otherKey = sentryOwnerSigningCrypto('ab'.repeat(48));
  await expect(otherKey.sign(seed, digest, context)).rejects.toThrow();
  await expect(
    sentryOwnerSigningCrypto(vector.publicKey).sign(seed, digest, '')
  ).rejects.toThrow();
});

const records = [
  ['initial', core.backup],
  ['retired', core.backup.slice(0, -8) + core.retiredPathAndChecksum],
] as const;

it.each(records)('exports %s after retiring slots', async (_, backup) => {
  const guard = () => undefined;
  const request = {
    vaultId: 'fixture',
    network: 'testnet' as const,
    seed: 'fixture',
    id: 'owner',
    assertCurrent: guard,
  };
  const load = async () =>
    executeSentryCryptoJob<SentryAuthorityKey>(
      {
        type: 'importOwnerMaster',
        scheme: 'shrincs-sha256',
        secretKey: backup,
        genesisHash: SENTRY_NETWORKS.testnet.genesisHash,
      },
      guard
    );
  const rows = new Map<string, string>();
  const slots = sentryOwnerSlots({
    async update(key, decide) {
      const next = decide(rows.get(key));
      if (next === undefined) return false;
      rows.set(key, next);
      return true;
    },
  });
  await slots.enroll(core.opening, request, guard);
  const successor = '78'.repeat(48);
  await slots.recordSuccessor(core.opening, successor, request, guard);
  expect(
    await exportLocalSentryOwner(request, executeSentryCryptoJob, load, slots)
  ).toBe(backup);
  expect(await slots.reserve(core.opening, core.opening, request, guard)).toBe(
    false
  );
  expect(await slots.reserve(core.opening, successor, request, guard)).toBe(
    false
  );
  await expect(
    exportLocalSentryOwner(request, executeSentryCryptoJob, load, {
      ...slots,
      retireSigner: async () => {
        throw Error('device storage unavailable');
      },
    })
  ).rejects.toThrow('device storage unavailable');
  let locked = false;
  await expect(
    exportLocalSentryOwner(
      {
        ...request,
        assertCurrent: () => {
          if (locked) throw Error('locked');
        },
      },
      executeSentryCryptoJob,
      load,
      {
        ...slots,
        retireSigner: async () => {
          locked = true;
          return true;
        },
      }
    )
  ).rejects.toThrow('locked');
});
