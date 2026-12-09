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
