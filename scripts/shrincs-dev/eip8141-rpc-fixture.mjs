import { ZeroAddress, ZeroHash, toBeHex, zeroPadValue } from 'ethers';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NATIVE_ACCOUNT_FACTORY } from '../../source/wallet/eip8141NativeAccount.mjs';
import { pairPrivateFrameRpc } from '../../source/wallet/eip8141PrivateRpc.mjs';

export const genesis = '0x' + '01'.repeat(32);
export const block = '0x' + '04'.repeat(32);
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
export const header = { number: '0x4', hash: block };
export const recipient = '0x' + '50'.repeat(20);

export function privateRpc(bad = {}) {
  const state = {
    deployed: false,
    nonce: '0x0',
    commitment: ZeroHash,
    rotation: 0n,
    validator: ZeroAddress,
    ...bad,
  };
  async function request(method, params) {
    if (method === 'eth_sendRawTransaction') {
      if (typeof state.onSubmit === 'function')
        return state.onSubmit(params[0]);
      assert.equal(params[0], state.raw);
      state.sent = (state.sent ?? 0) + 1;
      return state.accepted;
    }
    if (method === 'eth_getTransactionReceipt') {
      assert.equal(params[0], state.accepted);
      return state.receipt ?? null;
    }
    if (method === 'eth_getRawTransactionByHash') {
      assert.equal(params[0], state.accepted);
      return state.raw ?? null;
    }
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
      return { ...header, transactions: state.transactions ?? [] };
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
    if (method === 'eth_getBalance')
      return state.balance ?? '0xffffffffffffffff';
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
  return { state, request, client: pairPrivateFrameRpc(request, genesis) };
}
