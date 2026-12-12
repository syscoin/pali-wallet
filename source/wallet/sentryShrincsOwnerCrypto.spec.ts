import { sentryP2MRRoot } from '@sidhujag/sysweb3-sentry/p2mr';
import { createHash } from 'node:crypto';

import core from '../../scripts/shrincs-dev/sentry-owner-core-vector.json';
import vector from '../../scripts/shrincs-dev/sentry-owner-vector.json';

import { executeSentryCryptoJob } from './sentryCryptoExecution';
import type { SentryAuthorityKey } from './sentryKeyVault';
import { sentryShrincsOwnerCrypto as owner } from './sentryShrincsOwnerCrypto';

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
      await owner.verify(pk, digest, 'SYS_P2MR_SHRINCS_OWNER_DEV', proof)
    ).toBe(false);
    expect(await owner.verify(pk, digest, context, proof.subarray(1))).toBe(
      false
    );
  }
  await expect(owner.sign(seed, digest, '')).rejects.toThrow();
});

it('restores the Core backup only as opened and reproduces its owner root and signature', async () => {
  const genesisHash =
    '28a2c2d251f46fac05ade79085cbcb2ae4ec67ea24f1f1c7b40a348c00521194';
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
