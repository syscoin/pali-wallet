import { createRequire } from 'node:module';
import { createFreshP2mrCustody } from '../../../source/wallet/freshP2mrCustody.ts';
import { bindRegtestShrincsPayment } from '../../../source/wallet/p2mrPaymentSigner.ts';
import { deliverFreshNativeReply } from '../src/crypto/freshNativeReply.ts';
// Runs the shipped, fixed native signing page with its native message contract.
import assert from 'node:assert/strict';
import { randomBytes, webcrypto } from 'node:crypto';
import { chromium } from '@playwright/test';
import { concat } from 'ethers';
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
  async function openChannel() {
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
          .evaluate(
            (encoded) => (window as any).paliFreshInput(encoded),
            encoded
          )
          .catch(channel.onerror);
      },
    };
    page.on('request', (r) => {
      if (/^https?:/.test(r.url())) calls.push(r.url());
    });
    await page.exposeFunction('returnToMobile', (value: string) => {
      deliverFreshNativeReply(
        privateFreshUri,
        { url: privateFreshUri, data: value },
        { channel, ready, fail: () => channel.onerror() }
      );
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
    return { channel, calls };
  }
  const { channel, calls } = await openChannel();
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
  const freshUtxo = createFreshP2mrCustody();
  const { channel: paymentChannel } = await openChannel();
  const guard = () => {};
  const registration = {
    kind: 'syscoin',
    chainId: 31337,
    slip44: 1,
    url: 'http://127.0.0.1',
    currency: 'rsys',
  };
  const portablePorts = bindRegtestShrincsPayment(
    execute as RunSentryCrypto,
    async (_, g) => g()
  );
  const require = createRequire(import.meta.url);
  const entry = require.resolve(
    '@sidhujag/sysweb3-keyring/cjs/payment-p2mr.js'
  );
  const sdk = require(entry);
  const { Psbt, Transaction } = createRequire(entry)('bitcoinjs-lib');
  let backup = '',
    script = Buffer.alloc(0);
  const account = await freshUtxo.enroll(
    (key) => createRetainedPrivateSigner(key, paymentChannel, true),
    guard,
    async (encoded, publicKey) => {
      const desc = await sdk.regtestShrincsDescriptor(
        encoded,
        registration,
        portablePorts,
        guard
      );
      assert.equal(desc.publicKey, publicKey);
      backup = encoded;
      script = Buffer.from(desc.opening.scriptPubKey, 'hex');
      return {
        id: 8,
        address: desc.address,
        publicKey,
        genesisHash:
          '28a2c2d251f46fac05ade79085cbcb2ae4ec67ea24f1f1c7b40a348c00521194',
      };
    }
  );
  assert.equal(
    await freshUtxo.sign({ ...account, id: 3 }, 'ab'.repeat(32), guard),
    undefined
  );
  const parentTx = (i: number) => {
    const tx = new Transaction();
    tx.addInput(Buffer.alloc(32, i + 1), 0);
    tx.addOutput(script, 250000n);
    return tx;
  };
  async function spend(count: number, restore: boolean) {
    const psbt = new Psbt();
    psbt.setVersion(2);
    for (let i = 0; i < count; i++) {
      const parent = parentTx(i);
      psbt.addInput({
        hash: parent.getHash(),
        index: 0,
        nonWitnessUtxo: parent.toBuffer(),
      });
    }
    psbt.addOutput({ script, value: 248000n * BigInt(count) });
    await sdk.signRegtestShrincsPsbt(
      psbt,
      backup,
      registration,
      account.address,
      {
        ...portablePorts,
        signFreshRegtestShrincsPayment: restore
          ? createFreshP2mrCustody().sign
          : freshUtxo.sign,
      },
      guard,
      account.id
    );
    return psbt
      .extractTransaction()
      .ins.map((input: { witness: Uint8Array[] }) => input.witness[0]!.length);
  }
  assert.deepEqual(await spend(1, true), [5777]);
  assert.deepEqual(await spend(5, false), [548, 564, 580, 5777, 5777]);
  freshUtxo.clear();
  assert.deepEqual(await spend(1, false), [5777]);
  console.log(
    'Core-domain 5-input SDK finalizer verified 548,564,580,5777,5777; simultaneous restored clone and locked original both used 5777.'
  );
  console.log(
    'Offline mobile signer verified reservations 548, 564, 580, cancellation, digest mismatch, double-use refusal, exhaustion and stateless restoration.'
  );
} finally {
  await browser.close();
}
