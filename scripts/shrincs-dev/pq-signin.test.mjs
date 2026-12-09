import { createExtensionPqSignInApprovals } from '../../source/wallet/pqSignInExtensionApprovals.ts';
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { bech32m } from 'bech32';
import {
  PALI_PQ_SIGN_IN,
  PALI_PQ_SIGN_IN_VERSION,
  acceptPqSignIn,
  pqSignInDigest,
  readPqSignInChallenge,
  verifyPqSignIn,
} from '../../source/shared/pqSignIn.ts';
import { requestPqSignIn } from '../../source/shared/pqSignInClient.ts';
import {
  handlePqSignIn,
  signShrincsSignIn,
  verifyShrincsSignIn,
} from '../../source/wallet/pqSignInApproval.ts';
import {
  regtestShrincsPaymentInWorker,
  verifyRegtestShrincsInWorker,
} from '../../source/wallet/regtestShrincsPayment.ts';
import { ownerCommitment } from './payment-frame.mjs';
import { paymentOpening } from './p2mr-payment.mjs';

const seed = 'ab'.repeat(48);
const origin = 'https://portal.example';
const timestamp = 1700000000;
const now = () => timestamp;
const base = {
  version: PALI_PQ_SIGN_IN_VERSION,
  origin,
  genesisHash: 'ab'.repeat(31) + 'cd',
  nonce: '91'.repeat(32),
  issuedAt: timestamp,
  expiresAt: timestamp + 60,
};
const evm = {
  ...base,
  chainId: 'eip155:31337',
  address: '0x' + '35'.repeat(20),
};
const salt = '01'.repeat(32),
  rotation = '4';
const evmOpening = (publicKey) => ({
  kind: 'zksys-owner-v1',
  publicKey,
  salt,
  rotation,
});
let evmAuthority, utxoAuthority, utxo, evmProof, utxoProof;
const proof = (opening, signature) => ({
  version: PALI_PQ_SIGN_IN_VERSION,
  opening,
  signature,
});
const workerSign = (challenge) =>
  regtestShrincsPaymentInWorker(seed, pqSignInDigest(challenge), 'pq-signin');
const verify = (challenge, p, authority) =>
  verifyPqSignIn(
    challenge,
    p,
    origin,
    async () => authority,
    verifyShrincsSignIn,
    now
  );

before(async () => {
  const { publicKey, signature } = await workerSign(evm);
  evmProof = proof(evmOpening(publicKey), signature);
  evmAuthority = {
    kind: 'zksys-owner-v1',
    chainId: evm.chainId,
    genesisHash: evm.genesisHash,
    address: evm.address,
    commitment: ownerCommitment(
      31337n,
      4n,
      '0x' + salt,
      '0x' + publicKey
    ).slice(2),
    rotation,
  };
  const { scriptPubKey } = paymentOpening(
    Buffer.from(base.genesisHash, 'hex').reverse(),
    Buffer.from(publicKey, 'hex')
  );
  utxo = {
    ...base,
    chainId: 'bip122:' + base.genesisHash.slice(0, 32),
    address: bech32m.encode('bcrt', [
      2,
      ...bech32m.toWords(scriptPubKey.subarray(2)),
    ]),
  };
  const u = await workerSign(utxo);
  utxoProof = proof(
    { kind: 'syscoin-shrincs-payment-dev', publicKey: u.publicKey },
    u.signature
  );
  utxoAuthority = {
    kind: 'syscoin-shrincs-payment-dev',
    chainId: utxo.chainId,
    genesisHash: utxo.genesisHash,
    address: utxo.address,
    hrp: 'bcrt',
  };
});
test('actual pinned WASM signs login and independently constructed EVM and UTXO commitments verify', async () => {
  assert.equal(evmProof.signature.length, 11554);
  assert.ok(await verify(evm, evmProof, evmAuthority));
  assert.ok(await verify(utxo, utxoProof, utxoAuthority));
});
test('login proof cannot verify in the EVM transaction, UTXO payment contexts', async () => {
  for (const domain of [undefined, 'private-zksys']) {
    assert.equal(
      await verifyRegtestShrincsInWorker(
        evmProof.opening.publicKey,
        pqSignInDigest(evm),
        evmProof.signature,
        domain
      ),
      false
    );
  }
  assert.equal(await verify(utxo, evmProof, utxoAuthority), false);
});
test('wrong nonce, origin, expiry, fork, owner, and rotation reject', async () => {
  assert.equal(
    await verify({ ...evm, nonce: 'bc'.repeat(32) }, evmProof, evmAuthority),
    false
  );
  assert.equal(
    await verify(
      { ...evm, origin: 'https://not-the-portal.example' },
      evmProof,
      evmAuthority
    ),
    false
  );
  assert.equal(
    await verify({ ...evm, expiresAt: timestamp }, evmProof, evmAuthority),
    false
  );
  assert.equal(
    await verify(
      { ...evm, genesisHash: 'dc'.repeat(32) },
      evmProof,
      evmAuthority
    ),
    false
  );
  assert.equal(
    await verify(evm, evmProof, {
      ...evmAuthority,
      commitment: 'bc'.repeat(32),
    }),
    false
  );
  assert.equal(
    await verify(evm, evmProof, { ...evmAuthority, rotation: '5' }),
    false
  );
  assert.equal(
    await verify(utxo, utxoProof, { ...utxoAuthority, hrp: 'sys' }),
    false
  );
});
test('rejects login using a compact signature and rejects non-canonical origin', async () => {
  assert.equal(
    await verify(
      evm,
      { ...evmProof, signature: '42'.repeat(548) },
      evmAuthority
    ),
    false
  );
  for (const url of [
    'https://portal.example/',
    'https://PORTAL.example',
    'http://portal.example',
    'https://portal.example?q=1',
  ]) {
    assert.throws(() =>
      readPqSignInChallenge({ ...evm, origin: url }, url, timestamp)
    );
  }
});
test('rotation during proof verification denies the proof', async () => {
  let checks = 0;
  const verified = await verifyPqSignIn(
    evm,
    evmProof,
    origin,
    async () =>
      ++checks === 1 ? evmAuthority : { ...evmAuthority, rotation: '5' },
    verifyShrincsSignIn,
    now
  );
  assert.equal(verified, false);
  assert.equal(checks, 2);
});
test('wallet requires exact origin, review and current request lifetime', async () => {
  let signed = 0,
    reviewed = 0,
    live = true;
  const host = {
    origin,
    assertCurrent() {
      if (!live) throw new Error('Session changed');
    },
    async readAuthority() {
      return evmAuthority;
    },
    async requestConsent() {
      reviewed++;
      return true;
    },
    async signStateless() {
      signed++;
      return evmProof;
    },
  };
  await assert.rejects(handlePqSignIn('personal_sign', [evm], host, now));
  await assert.rejects(
    handlePqSignIn(
      PALI_PQ_SIGN_IN,
      [evm],
      { ...host, origin: 'https://not-the-portal.example' },
      now
    )
  );
  await assert.rejects(
    handlePqSignIn(
      PALI_PQ_SIGN_IN,
      [evm],
      {
        ...host,
        async requestConsent() {
          return false;
        },
      },
      now
    )
  );
  assert.equal(signed, 0);
  assert.deepEqual(
    await handlePqSignIn(PALI_PQ_SIGN_IN, [evm], host, now),
    evmProof
  );
  assert.equal(signed, 1);
  assert.equal(reviewed, 1);
  await assert.rejects(
    handlePqSignIn(
      PALI_PQ_SIGN_IN,
      [evm],
      {
        ...host,
        async requestConsent() {
          live = false;
          return true;
        },
      },
      now
    )
  );
  assert.equal(signed, 1);
});
test('direct and WalletConnect send identical typed requests, only if that account and method were granted', async () => {
  let direct;
  await requestPqSignIn(
    {
      kind: 'direct',
      async request(r) {
        direct = r;
        return evmProof;
      },
    },
    evm,
    now
  );
  let grant = {
    topic: '12'.repeat(32),
    expiry: timestamp + 60,
    methods: [],
    accounts: [evm.chainId + ':' + evm.address],
  };
  let wire;
  const wc = {
    kind: 'walletconnect',
    approval: () => grant,
    async request(r) {
      wire = r;
      return evmProof;
    },
  };
  await assert.rejects(requestPqSignIn(wc, evm, now));
  assert.equal(wire, undefined);
  grant.methods = [PALI_PQ_SIGN_IN];
  assert.deepEqual(await requestPqSignIn(wc, evm, now), evmProof);
  assert.deepEqual(wire.request, direct);
  assert.equal(wire.expiry, 300);
  grant.accounts = [evm.chainId + ':0x' + 'aa'.repeat(20)];
  await assert.rejects(requestPqSignIn(wc, evm, now));
});

test('never consumes a failed challenge and rejects two competing uses of a valid proof', async () => {
  let available = true;
  let consumed = 0;
  const accept = (challenge, proof) =>
    acceptPqSignIn(
      challenge,
      proof,
      origin,
      async () => evmAuthority,
      verifyShrincsSignIn,
      async (value) => {
        if (!available || value.nonce !== evm.nonce) return false;
        available = false;
        consumed++;
        return true;
      },
      now
    );
  assert.equal(
    await accept({ ...evm, nonce: '00'.repeat(32) }, evmProof),
    false
  );
  const results = await Promise.all([
    accept(evm, evmProof),
    accept(evm, evmProof),
  ]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(consumed, 1);
  assert.equal(await accept(evm, evmProof), false);
});

test('a rotation during review requires fresh approval before signing', async () => {
  let current = evmAuthority;
  let signed = false;
  await assert.rejects(
    handlePqSignIn(
      PALI_PQ_SIGN_IN,
      [evm],
      {
        origin,
        assertCurrent() {},
        async readAuthority() {
          return current;
        },
        async requestConsent() {
          current = { ...current, rotation: '5' };
          return true;
        },
        async signStateless() {
          signed = true;
          return evmProof;
        },
      },
      now
    ),
    /authority changed/
  );
  assert.equal(signed, false);
});

test('both request adapters compose wallet consent, stateless WASM and server nonce consumption', async () => {
  for (const [index, kind] of ['direct', 'walletconnect'].entries()) {
    const state = index ? utxoAuthority : evmAuthority;
    const opening = index ? utxoProof.opening : evmProof.opening;
    const challenge = {
      ...(index ? utxo : evm),
      nonce: (index ? '36' : '23').repeat(32),
    };
    const issued = new Set([challenge.nonce]);
    const live = () => {};
    let calls = 0;
    const dispatch = ({ method, params }) =>
      handlePqSignIn(
        method,
        params,
        {
          origin,
          assertCurrent: live,
          async readAuthority() {
            return state;
          },
          async requestConsent(request) {
            assert.deepEqual(request, challenge);
            return true;
          },
          async signStateless(request, digest) {
            assert.deepEqual(request, challenge);
            const run = async (job, guard) => {
              guard();
              assert.equal(job.type, 'signRegtestShrincsPayment');
              assert.equal(job.domain, 'pq-signin');
              calls++;
              return regtestShrincsPaymentInWorker(
                job.secretKey,
                job.digest,
                job.domain
              );
            };
            return {
              opening,
              signature: await signShrincsSignIn(run, seed, digest, live),
            };
          },
        },
        now
      );
    const connection =
      kind === 'direct'
        ? { kind, request: dispatch }
        : {
            kind,
            approval: () => ({
              topic: '96'.repeat(32),
              expiry: timestamp + 300,
              methods: [PALI_PQ_SIGN_IN],
              accounts: [challenge.chainId + ':' + challenge.address],
            }),
            request(input) {
              return dispatch(input.request);
            },
          };
    const signed = await requestPqSignIn(connection, challenge, now);
    assert.equal(calls, 1);
    assert.equal(
      await acceptPqSignIn(
        challenge,
        signed,
        origin,
        async () => state,
        verifyShrincsSignIn,
        async (value) => issued.delete(value.nonce),
        now
      ),
      true
    );
    assert.equal(issued.size, 0);
  }
});

test('extension keeps proof in background and releases it only once after trusted approval', async () => {
  const store = createExtensionPqSignInApprovals(
    () => 'trusted-popup-ref',
    now
  );
  const controller = new AbortController();
  let signCalls = 0;
  const begin = () =>
    store.prepare(
      evm,
      origin,
      controller.signal,
      () => {},
      (password, guard) => ({
        async readAuthority() {
          guard();
          return evmAuthority;
        },
        async signStateless() {
          guard();
          assert.equal(password, 'test-password');
          signCalls++;
          return evmProof;
        },
      })
    );
  const pending = begin();
  assert.deepEqual(store.review(pending.id), evm);
  assert.equal('signature' in store.review(pending.id), false);
  assert.throws(() => pending.take(), /no longer available/);
  assert.equal(await store.approve(pending.id, 'test-password'), true);
  await assert.rejects(store.approve(pending.id, 'test-password'));
  assert.deepEqual(pending.take(), evmProof);
  assert.throws(() => pending.take(), /no longer available/);
  assert.equal(signCalls, 1);
  const closed = begin();
  controller.abort();
  assert.throws(() => store.review(closed.id));
  await assert.rejects(store.approve(closed.id, 'test-password'));
});

test('imported watch-window login signs only for an address reconstructed from the imported backup', async () => {
  const { bytesToHex } = await import('@noble/hashes/utils');
  const {
    decodeRegtestShrincsBackup,
    deriveP2MRPaymentChildBackup,
    encodeRegtestShrincsBackup,
    regtestShrincsPaymentOpening,
    sentryP2MRAddress,
  } = await import('@sidhujag/sysweb3-sentry/p2mr');
  const { REGTEST_SHRINCS_GENESIS: genesis } = await import(
    '../../source/shared/p2mrPaymentAddress.ts'
  );
  const { signImportedRegtestPqSignIn } = await import(
    '../../source/wallet/pqSignInPaymentCustody.ts'
  );
  const backup = encodeRegtestShrincsBackup(Buffer.from(seed, 'hex'));
  const child = await deriveP2MRPaymentChildBackup(backup, genesis, 0, 3);
  const childSeed = decodeRegtestShrincsBackup(child);
  const { publicKey } = await regtestShrincsPaymentInWorker(
    bytesToHex(childSeed)
  );
  childSeed.fill(0);
  const root = regtestShrincsPaymentOpening(
    genesis,
    publicKey
  ).scriptPubKey.slice(4);
  const address = sentryP2MRAddress(root, 'bcrt');
  const watch = `p2mrw1:${genesis}:3:0:${root}:${'b3'.repeat(32)}`;
  const challenge = {
    ...base,
    address,
    chainId: 'bip122:' + genesis.slice(0, 32),
    genesisHash: genesis,
  };
  const state = {
    kind: 'syscoin-shrincs-payment-dev',
    address,
    chainId: challenge.chainId,
    genesisHash: genesis,
    hrp: 'bcrt',
  };
  let signCalls = 0;
  const run = async (job, check) => {
    check();
    if (job.type === 'signRegtestShrincsPayment') signCalls++;
    return regtestShrincsPaymentInWorker(job.secretKey, job.digest, job.domain);
  };
  const args = {
    backup,
    address,
    digest: pqSignInDigest(challenge),
    run,
    check() {},
  };
  const claimed = await signImportedRegtestPqSignIn({
    ...args,
    watchDescriptor: watch,
  });
  assert.ok(
    await verify(challenge, proof(claimed.opening, claimed.signature), state)
  );
  assert.equal(signCalls, 1);
  await assert.rejects(
    signImportedRegtestPqSignIn({
      ...args,
      watchDescriptor: watch.replace(':3:0:', ':4:0:'),
    }),
    /does not match/
  );
  await assert.rejects(
    signImportedRegtestPqSignIn({ ...args, watchDescriptor: undefined }),
    /does not match/
  );
  assert.equal(signCalls, 1);
});
