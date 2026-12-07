// Runs the shipped, fixed native signing page with its native message contract.
import assert from 'node:assert/strict';
import { randomBytes, webcrypto } from 'node:crypto';
import { chromium } from '@playwright/test';
import { concat, hexlify } from 'ethers';
import { privateFreshUri } from '../src/crypto/privateFreshPage.generated.ts';
import {
  createRetainedPrivateSigner,
  type PrivateChannel,
} from '../../../source/wallet/privateFreshCapability.ts';
import { unlockPrivateProfile } from '../../../source/wallet/privateZksysProfile.ts';
import { execute } from './fixtures/sentryWorker.ts';
import type { RunSentryCrypto } from '../../../source/wallet/sentryCryptoJobs.ts';
const browser = await chromium.launch({ channel: 'chromium', headless: true });
try {
  const page = await browser.newPage();
  const calls: string[] = [];
  let ready!: () => void;
  const boot = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const channel: PrivateChannel = {
    onerror: () => {},
    onmessage: null,
    terminate() {
      void page.close();
    },
    postMessage(data) {
      const encoded = Buffer.from(
        JSON.stringify(data, (_, v) =>
          typeof v === 'bigint' ? v.toString() : v
        )
      ).toString('base64');
      void page
        .evaluate((encoded) => (window as any).paliFreshInput(encoded), encoded)
        .catch(channel.onerror);
    },
  };
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) calls.push(r.url());
  });
  await page.exposeFunction('returnToMobile', (value: string) => {
    const data = JSON.parse(value);
    if (data.ready) ready();
    else channel.onmessage?.({ data });
  });
  await page.addInitScript(() => {
    (window as any).ReactNativeWebView = {
      postMessage: (window as any).returnToMobile,
    };
  });
  await page.goto(privateFreshUri);
  await Promise.race([
    boot,
    new Promise((_, reject) => {
      const timer = setTimeout(
        () => reject(Error('Offline native signer did not start')),
        8000
      );
      timer.unref();
    }),
  ]);
  const password = randomBytes(24).toString('hex');
  const fresh = await createRetainedPrivateSigner(password, channel);
  const host = {
    crypto: webcrypto as unknown as Crypto,
    run: execute as RunSentryCrypto,
    fetch,
    current() {},
  };
  const restored = await unlockPrivateProfile(host, password, fresh.backup);
  const owner = await restored.owner(0);
  const tx = {
    chainId: 31337n,
    nonce: 0n,
    sender: restored.sender,
    recipient: '0x' + '95'.repeat(20),
    value: 1n,
    calldata: '0x',
    maxFee: 4000000n,
    tip: 1000000000n,
    verifyStateGas: 183600n,
    authorization: concat([owner.salt, randomBytes(32)]),
  };
  assert.equal(await restored.reserve(0, owner.publicKey, null, tx), null);
  const [a, b] = await Promise.all([
    fresh.reserve(0, owner.publicKey, null, tx),
    fresh.reserve(0, owner.publicKey, null, tx),
  ]);
  assert.equal(a?.length, 548);
  assert.equal(b?.length, 564);
  await assert.rejects(fresh.sign(a!));
  await assert.rejects(fresh.sign({ ...b!, digest: '00'.repeat(32) }));
  await assert.rejects(fresh.sign(b!));
  const c = await fresh.reserve(0, owner.publicKey, null, tx);
  assert.equal(c?.length, 580);
  const signature = await fresh.sign(c!);
  assert.equal(signature.length, 1160);
  await assert.rejects(fresh.sign(c!));
  assert.deepEqual(
    await execute({
      type: 'verifyRegtestShrincsPayment',
      domain: 'private-zksys',
      publicKey: owner.publicKey.slice(2),
      signature,
      digest: c!.digest,
    }),
    { verified: true }
  );
  assert.deepEqual(await fresh.owner(0), {
    publicKey: owner.publicKey,
    salt: owner.salt,
  });
  const long = await fresh.reserve(0, owner.publicKey, null, tx);
  assert.equal(long?.length, 5777);
  assert.equal((await fresh.sign(long!)).length, 11554);
  assert.equal(calls.length, 0);
  fresh.close();
  restored.close();
  await assert.rejects(fresh.sign(c!));
  console.log(
    'Offline mobile signer verified reservations 548, 564, 580, cancellation, digest mismatch, double-use refusal, exhaustion and stateless restoration.'
  );
} finally {
  await browser.close();
}
