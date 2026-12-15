// Exercise the actual bundled native signer and count key initializations.
// Node exercises the shipped HTML/bytecode and bridge; hosted Chromium covers the real page.
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { ZeroHash, concat, dataLength } from 'ethers';
import { bytes, fixture, user } from './eip8141-guardian-recovery-fixture.mjs';
import { ownerCommitment } from './payment-frame.mjs';
import { enrollmentChallenge } from '../../source/wallet/guardianEnrollmentProof.mjs';
import { privateFreshUri } from '../../apps/mobile/src/crypto/privateFreshPage.generated.ts';
import { prepareNativeAccountAction } from '../../source/wallet/eip8141NativeAccount.mjs';
import { checkedGuardianJob, packGuardian } from '../../source/wallet/guardianCustody.mjs';
import { guardianVerifier } from '../../source/wallet/guardianVerifier.ts';
import { runShrincsPaymentJob } from '../../source/wallet/regtestShrincsPayment.ts';
import { privateFrameAccountProfile } from '../../source/wallet/eip8141PrivateRpc.mjs';

const html = Buffer.from(privateFreshUri.split(',')[1], 'base64').toString();
const script = html.match(/<script>([\s\S]*)<\/script>$/)?.[1];
assert.ok(script);
const hash = createHash('sha256').update(script).digest('base64');
assert.ok(html.includes(`script-src &#39;sha256-${hash}&#39;`));

let instances = 0;
let booted = false;
let pending;
const context = {
  AbortController,
  TextDecoder,
  TextEncoder,
  Uint8Array,
  URL,
  atob,
  crypto: webcrypto,
  document: { baseURI: privateFreshUri },
  fetch(url, opts) {
    assert.equal(new URL(url).protocol, 'data:');
    return fetch(url, opts);
  },
  WebAssembly: Object.assign(Object.create(WebAssembly), {
    instantiate(...args) {
      instances++;
      return WebAssembly.instantiate(...args);
    },
  }),
  ReactNativeWebView: {
    postMessage(encoded) {
      const reply = JSON.parse(encoded);
      if (reply.ready) {
        booted = true;
        return;
      }
      const { id, resolve, reject } = pending;
      assert.equal(reply.id, id);
      pending = undefined;
      if (reply.error) reject(Error('Signer refused request'));
      else resolve(reply.value);
    },
  },
};
context.self = context;
runInNewContext(script, context);
assert.ok(booted);
let serial = 0;
const request = (msg) =>
  new Promise((resolve, reject) => {
    const id = ++serial;
    assert.equal(pending, undefined);
    pending = { id, resolve, reject };
    context.paliFreshInput(
      Buffer.from(
        JSON.stringify({ id, ...msg }, (_, value) =>
          typeof value === 'bigint' ? value.toString() : value
        )
      ).toString('base64')
    );
  });
const count = () => instances;
const opening = (rotation) => request({ op: 'frameOwner', rotation });
await request({
  op: 'create',
  password: 'public test wallet only - never reuse',
});
const birth = await opening(0);
const next = await opening(1);
assert.notEqual(birth.publicKey, next.publicKey);
assert.equal(await count(), 2);
assert.deepEqual(await opening(0), birth);
assert.deepEqual(await opening(1), next);
assert.equal(await count(), 2);

const review = prepareNativeAccountAction({
  profile: privateFrameAccountProfile,
  userSalt: ZeroHash,
  initialOwner: birth,
  owner: birth,
  nextOwner: next,
  state: { nonce: 0n, rotation: 0n, commitment: null, deployed: false },
  signatureBytes: 548,
  action: {
    kind: 'execute',
    target: '0x' + '66'.repeat(20),
    value: 42n,
    data: '0x',
  },
  limits: {
    deploy: { execution: 64000n, state: 300000n },
    proof: { execution: 250100n, state: 0n },
    verify: { execution: 65536n, state: 0n },
    rotate: { execution: 64000n, state: 100000n },
    send: { execution: 120000n, state: 250000n },
  },
  fees: { maxFee: 1000000000n, tip: 1n },
}).review;
const reserve = (r) =>
  request({ op: 'reserveFrame', review: r, userSalt: ZeroHash, index: 0 });
// A differently labeled chain is refused before another WASM instance is
// created, even if all the other inputs describe the existing private review.
await assert.rejects(reserve({ ...review, chainId: 5757n }), /refused/);
await assert.rejects(reserve({ ...review, chainId: undefined }), /refused/);
assert.equal(await count(), 2);
await assert.rejects(reserve({ ...review, nextOwner: ZeroHash }), /refused/);
assert.equal(await count(), 2);
const reservation = await reserve(review);
assert.equal(
  await count(),
  3,
  'review reuses both openings but creates a fresh signing instance'
);
const signed = await request({
  op: 'sign',
  token: reservation.token,
  digest: reservation.digest,
});
assert.equal(signed.length, 548 * 2);
await assert.rejects(
  request({ op: 'sign', token: reservation.token, digest: reservation.digest }),
  /refused/
);

const two = await opening(2);
await opening(3);
assert.deepEqual(await opening(0), birth, 'birth opening stays cached');
assert.deepEqual(await opening(2), two, 'recent rotation stays cached');
assert.equal(await count(), 5);
assert.deepEqual(
  await opening(1),
  next,
  'evicted opening is re-derived identically'
);
assert.equal(await count(), 6);

const roleOpening = (role) =>
  request({
    op: 'guardianOpening',
    key: packGuardian({ role, generation: 0n, rotation: 0n }),
  });
const owner = await roleOpening('owner');
const approver = await roleOpening('approver');
assert.notEqual(owner.publicKey, birth.publicKey);
assert.notEqual(owner.publicKey, approver.publicKey);
assert.deepEqual(await roleOpening('owner'), owner);

// This must pass in the shipped WebView, even if only a worker dependency changed.
const { pair } = fixture({ approval: ZeroHash, installed: false, requireKey: false });
const state = await pair.client.readAccount(user.address);
const key = { role: 'approver', generation: 0n, rotation: state.nonce };
const target = await request({ op: 'guardianOpening', key: packGuardian(key) });
const identity = { ...user, pinnedRecovery: pair.recovery };
const enrollment = enrollmentChallenge(identity, state, {
  kind: 'setGuardianPolicy', recovery: pair.recovery, requireSpendingKey: true,
  approver: target, approvalRotation: key.rotation, delay: 3600n, maxSingleFee: 1_000_000_000_000n,
  approvalCommitment: ownerCommitment(user.chainId, key.rotation, target.salt, target.publicKey),
}, bytes(22));
const confirmKey = index => request({
  op: 'guardianAuthorize', job: packGuardian({ identity, enrollment, key, state, index }),
});
await assert.rejects(confirmKey(0), /refused/);
assert.equal(dataLength(await confirmKey(null)), 5777);

// A private replacement challenge is a stateless proof, even on the fresh signer.
const { guardian } = await fixture().pair.client.readAccount(user.address);
const receiving = { ...key, rotation: guardian.approvalRotation + 2n };
const peer = await request({ op: 'guardianOpening', key: packGuardian(receiving) });
const replacement = {
  nextCommitment: bytes(30), newRotation: 2n, epoch: guardian.recoveryEpoch, salt: bytes(31),
  nextApproval: ownerCommitment(user.chainId, receiving.rotation, peer.salt, peer.publicKey),
  approvalRotation: receiving.rotation,
};
const job = {
  address: user.address, genesis: user.genesis, challenge: bytes(32), key: receiving,
  guardian, replacement, index: null,
};
const confirm = changes => request({ op: 'guardianAuthorize', job: packGuardian({ ...job, ...changes }) });
await assert.rejects(confirm({ index: 0 }), /refused/);
await assert.rejects(confirm({ replacement: { ...replacement, nextApproval: bytes(33) } }), /refused/);
const proof = await confirm({});
assert.match(proof, /^0xff[0-9a-f]{11552}$/);
const verify = guardianVerifier(runShrincsPaymentJob, () => {});
const check = async challenge => {
  const { signingHash } = await checkedGuardianJob({ ...job, challenge }, async () => peer);
  return verify(signingHash, concat([peer.publicKey, proof]));
};
assert.equal(await check(job.challenge), true);
assert.equal(await check(bytes(34)), false);

console.log(
  'Native bundle: bounded opening cache, tampered review refusal, and one-use compact signing passed.'
);
