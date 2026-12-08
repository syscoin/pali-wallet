import { ZeroAddress, ZeroHash, getBytes, toBeHex, zeroPadValue } from 'ethers';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { NATIVE_ACCOUNT_FACTORY } from '../../source/wallet/eip8141NativeAccount.mjs';
import { pairPrivateFrameRpc } from '../../source/wallet/eip8141PrivateRpc.mjs';
import { createFixtureSigner } from './development-signer.mjs';

const genesis = '0x' + '01'.repeat(32);
const block = '0x' + '04'.repeat(32);
const marker =
  '0x9ce093d8469aca33737fb3f9d194c4e982319de91dc4f86237560fa12fd25662';
const impl = '0x9571232f062b6661f4259779cddb58654fd36469';
const proxy =
  '0x363d3d373d3d3d363d73' + impl.slice(2) + '5af43d82803e903d91602b57fd5bf3';
const runtime =
  '0x' +
  readFileSync(
    new URL('./eip8141-account-runtime.hex', import.meta.url),
    'utf8'
  ).trim();
const factory =
  '0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3';
const header = { number: '0x4', hash: block };
const recipient = '0x' + '50'.repeat(20);

function privateRpc(bad = {}) {
  const state = {
    deployed: false,
    nonce: '0x0',
    commitment: ZeroHash,
    rotation: 0n,
    validator: ZeroAddress,
    ...bad,
  };
  async function request(method, params) {
    if (method === 'eth_chainId') return state.chain ?? '0x7a69';
    if (method === 'eth_getBlockByNumber') {
      if (params[0] === '0x0')
        return { number: '0x0', hash: state.genesis ?? genesis };
      if (params[0] === 'latest') return header;
      assert.equal(params[0], header.number);
      return state.canonical ?? header;
    }
    if (method === 'eth_getBlockByHash') {
      assert.deepEqual(params, [block, false]);
      return header;
    }
    assert.deepEqual(params.at(-1), {
      blockHash: block,
      requireCanonical: true,
    });
    if (method === 'eth_getStorageAt') {
      assert.deepEqual(params.slice(0, 2), [
        '0x0000000000000000000000000000000000008001',
        '0x0678b576bbd3b9af1682ceb1adf154bbfad21b773c6a087fc156df41ec0645fc',
      ]);
      return state.marker ?? marker;
    }
    if (method === 'eth_getCode') {
      if (params[0] === NATIVE_ACCOUNT_FACTORY) return state.factory ?? factory;
      if (params[0].toLowerCase() === impl) return state.impl ?? runtime;
      return state.code ?? (state.deployed ? proxy : '0x');
    }
    if (method === 'eth_getTransactionCount') return state.nonce;
    if (method === 'eth_call') {
      const getters = {
        '0x91ee7961': state.commitment,
        '0xc5dbd5a7': toBeHex(state.rotation, 32),
        '0x3a5381b5': zeroPadValue(state.validator, 32),
      };
      assert.ok(params[0].data in getters);
      return getters[params[0].data];
    }
    assert.fail(method);
  }
  return { state, client: pairPrivateFrameRpc(request, genesis) };
}

test('paired private RPC binds the chain, code and ownership reads before a leaf is used', async () => {
  for (const [bad, message] of [
    [{ chain: '0x1' }, /paired private chain/],
    [{ genesis: block }, /paired private chain/],
    [{ marker: ZeroHash }, /profile is unavailable/],
    [{ impl: '0x' }, /profile is unavailable/],
    [{ factory: '0x' }, /profile is unavailable/],
    [{ code: '0x4141' }, /Unexpected native account bytecode/],
    [{ nonce: '0x1' }, /address is occupied/],
    [
      { deployed: true, rotation: 1n << 64n },
      /Malformed native account policy/,
    ],
    [{ canonical: { ...header, hash: genesis } }, /block changed/],
  ]) {
    await assert.rejects(
      privateRpc(bad).client.readAccount(recipient),
      message
    );
  }
  assert.throws(
    () => pairPrivateFrameRpc(() => assert.fail(), ZeroHash),
    /genesis hash/
  );
});

test('private RPC obtains the deployment state, signs a reviewed spend and checks its sealed rollover', async () => {
  const wasm = await WebAssembly.compile(
    readFileSync(new URL('./private-signer.wasm', import.meta.url))
  );
  const signer = await createFixtureSigner(
    wasm,
    Buffer.alloc(48, 0x91),
    true,
    'zksys'
  );
  const next = await createFixtureSigner(
    wasm,
    Buffer.alloc(48, 0x92),
    false,
    'zksys'
  );
  const initialOwner = {
    publicKey: signer.publicKey,
    salt: Buffer.alloc(32, 0x93),
  };
  const options = {
    userSalt: toBeHex(9, 32),
    initialOwner,
    owner: initialOwner,
    nextOwner: { publicKey: next.publicKey, salt: Buffer.alloc(32, 0x94) },
    limits: {
      deploy: { execution: 64000n, state: 300000n },
      proof: { execution: 250100n, state: 0n },
      verify: { execution: 65536n, state: 0n },
      rotate: { execution: 64000n, state: 100000n },
      send: { execution: 120000n, state: 250000n },
    },
    fees: { maxFee: 20n, tip: 1n },
    action: { kind: 'execute', target: recipient, value: 1n, data: '0x' },
    signatureBytes: 548,
  };
  const { client, state } = privateRpc();
  const stale = await client.prepare(options);
  await assert.rejects(
    stale.authorize({
      approve: () => {
        state.canonical = { ...header, hash: genesis };
        return true;
      },
      observe: () => assert.fail('caller cannot substitute chain state'),
      sign: () => assert.fail('reserved a leaf after a reorg'),
    }),
    /block changed/
  );
  delete state.canonical;
  const prepared = await client.prepare(options);
  const signed = await prepared.authorize({
    approve: (review) =>
      review.action.target === recipient && review.nonce === 0n,
    sign: (digest, n) =>
      signer.signPrepared((length) => {
        assert.equal(length, n);
        return getBytes(digest);
      }),
    verify: (digest, witness) =>
      signer.verifyProof(getBytes(digest), getBytes(witness)),
  });
  const receipt = {
    transactionHash: signed.id,
    blockHash: block,
    status: '0x0',
  };
  Object.assign(state, {
    deployed: true,
    nonce: '0x2',
    rotation: 1n,
    commitment: prepared.review.nextOwner,
  });
  assert.equal(await prepared.confirm(signed, receipt), 1n);
  state.canonical = { ...header, hash: genesis };
  await assert.rejects(prepared.confirm(signed, receipt), /block changed/);
  delete state.canonical;
  state.validator = recipient;
  await assert.rejects(client.prepare(options), /installed custom validator/);
});
