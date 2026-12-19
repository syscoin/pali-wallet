import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import {
  HDNodeWallet,
  ZeroHash,
  concat,
  hexlify,
  id,
  toBeHex,
  toQuantity,
} from 'ethers';
import { readFileSync } from 'fs';
import { resolve } from 'path';

import { ownerCommitment } from '../../scripts/shrincs-dev/payment-frame.mjs';
import { EVM_NETWORK_DEFINITIONS } from '../shared/evmNetworks';
import { frameMessageMethod, parseFrameMessage } from '../shared/frameMessage';
import * as guardian from '../shared/guardianNetworkConfig';
import * as nevm from '../shared/nevmFrameNetwork';

import { frameHdRoot } from './frameHdRoot';
import { frameMessageDigest, openFrameMessage } from './frameMessageService';
import { guardianDeployment } from './guardianDeployment.mjs';
import { guardianRolePath } from './guardianRole.mjs';
import { guardianVerifier } from './guardianVerifier';
import { openNevmFrameReview } from './nevmFrameService';
import {
  regtestShrincsPaymentInWorker,
  runShrincsPaymentJob,
} from './regtestShrincsPayment';

const origin = 'https://bridge.invalid';
const phrase = 'test test test test test test test test test test test junk';
const address = HDNodeWallet.fromPhrase(phrase).address;
const first = id('local test 5757');
const nevmGenesis =
  '0x2112327cad6deec6ada8bd7e5d33d263b57742a8495f3b641faa326b55b1c666';
const network = (chainId: number) =>
  EVM_NETWORK_DEFINITIONS.find((entry) => entry.network.chainId === chainId)!
    .network;
const implementation = readFileSync(
  resolve(
    __dirname,
    '../../scripts/shrincs-dev/eip8141-guardian-implementation.hex'
  ),
  'utf8'
).trim();
const factory =
  '0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3';
const proxy =
  '0x363d3d373d3d3d363d73' +
  guardianDeployment.implementation.slice(2) +
  '5af43d82803e903d91602b57fd5bf3';
const challenge = id('one-time request');
const block = {
  hash: id('block one'),
  number: '0x1',
  timestamp: '0x5',
  baseFeePerGas: '0x1',
};
const deploymentMarker =
  '0xf720218fa28ba623de48c9dcd9154cc40bbd14e2ece3b88479e0ea898b23f720';
const word = (n: number) => toBeHex(n, 32);
const input = (chainId: number) => ({
  purpose: 'receive',
  chainId,
  challenge,
  expiresAt: Math.floor(Date.now() / 1000) + 240,
});

function fixture(chainId: 57 | 5757) {
  const genesis = chainId === 5757 ? first : nevmGenesis;
  jest
    .spyOn(guardian, 'guardianNetworkConfig')
    .mockReturnValue({ genesis: first, url: network(5757).url });
  jest.spyOn(nevm, 'nevmWalletNetwork').mockReturnValue({
    pins: { chainId: 57, enabled: true, genesisHash: nevmGenesis },
    url: network(57).url,
  });
  const methods: string[] = [];
  const state = { deployed: false, rotation: 0, commitment: ZeroHash };
  function rpc(method: string, params: any[]) {
    methods.push(method);
    switch (method) {
      case 'eth_chainId':
        return toQuantity(chainId);
      case 'eth_getFrameStatus':
        return {
          active: true,
          blockHash: block.hash,
          blockNumber: block.number,
          chainId: '0x39',
          genesisHash: genesis,
          type: '0x6',
          frameProfile: 'eip8141',
          frameFeeAsset: { kind: 'nativeSys' },
        };
      case 'eth_getBlockByNumber':
        return params[0] === '0x0' ? { number: '0x0', hash: genesis } : block;
      case 'eth_getBlockByHash':
        return block;
      case 'eth_getStorageAt':
        return deploymentMarker;
      case 'eth_getTransactionCount':
        return state.deployed ? toQuantity(state.rotation + 1) : '0x0';
      case 'eth_getBalance':
        return '0x0';
      case 'eth_getCode':
        if (params[0].toLowerCase() === guardianDeployment.implementation)
          return implementation;
        if (
          params[0].toLowerCase() ===
          '0x4e59b44847b379578588920ca78fbf26c0b4956c'
        )
          return factory;
        return state.deployed ? proxy : '0x';
      case 'eth_call':
        if (params[0].data === id('ownerCommitment()').slice(0, 10))
          return state.commitment;
        if (params[0].data === id('ownerRotation()').slice(0, 10))
          return word(state.rotation);
        return ZeroHash;
      default:
        throw Error(method);
    }
  }
  const fetch = jest.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe(network(chainId).url);
    const body = JSON.parse(init.body as string);
    const reply = (wire: any) => ({
      jsonrpc: '2.0',
      id: wire.id,
      result: rpc(wire.method, wire.params),
    });
    return new Response(
      JSON.stringify(Array.isArray(body) ? body.map(reply) : reply(body)),
      { headers: { 'Content-Type': 'application/json' } }
    );
  });
  const jobs: string[] = [];
  const run: typeof runShrincsPaymentJob = (job, check) => {
    jobs.push(job.type);
    return runShrincsPaymentJob(job, check);
  };
  const options = {
    origin,
    phrase,
    address,
    index: 0,
    network: network(chainId === 5757 ? 57 : 5757),
    params: [input(chainId)],
    method: frameMessageMethod,
    checkDocument: jest.fn(async () => undefined),
    current: jest.fn(),
    run,
    fetch,
    onBroadcast: jest.fn(),
  };
  async function rotate() {
    state.deployed = true;
    state.rotation = 1;
    const key =
      chainId === 5757
        ? guardianRolePath(BigInt(chainId), 'owner', BigInt(0), BigInt(1))
        : { key: 'owner/1/key', salt: 'owner/1/salt' };
    const root = frameHdRoot(phrase, 0, address, chainId, genesis);
    const seed = hkdf(sha256, root, 'shrincs-private-v1', key.key, 48);
    const salt = hexlify(
      hkdf(sha256, root, 'shrincs-private-v1', key.salt, 32)
    );
    const { publicKey } = await regtestShrincsPaymentInWorker(
      hexlify(seed).slice(2),
      undefined,
      'private-zksys'
    );
    root.fill(0);
    seed.fill(0);
    state.commitment = ownerCommitment(
      BigInt(chainId),
      BigInt(1),
      salt,
      '0x' + publicKey
    );
  }
  return { options, genesis, methods, state, jobs, rotate };
}

afterEach(() => jest.restoreAllMocks());
it.each([57, 5757] as const)(
  'uses the destination HD key before deployment and after rotation on %d',
  async (chainId) => {
    const { options, genesis, methods, state, jobs, rotate } = fixture(chainId);
    const session = await openNevmFrameReview(options);
    expect(jobs).toEqual(['deriveRegtestShrincsPayment']);
    const result = await session.confirm();
    expect(session.view.rows).toContainEqual({
      label: 'Frame account',
      value: result.address,
    });
    expect(session.view.rows).toContainEqual({
      label: 'Signing key changes',
      value: '0 (original key)',
    });
    expect(result).toMatchObject({
      chainId,
      origin,
      genesis,
      challenge,
      rotation: '0',
      purpose: 'receive',
    });
    expect(result.address).not.toEqual(address);
    expect(result.signature.length).toBe(2 + 5777 * 2);
    expect(result.signature.startsWith('0xff')).toBe(true);
    await expect(session.confirm()).rejects.toThrow(/already/);
    await rotate();
    const next = await openFrameMessage(options);
    expect(next.view.rows).toContainEqual({
      label: 'Signing key changes',
      value: '1',
    });
    const rotated = await next.confirm();
    expect(rotated.address).toBe(result.address);
    expect(rotated.rotation).toBe('1');
    expect(rotated.publicKey).not.toEqual(result.publicKey);
    expect(
      ownerCommitment(
        BigInt(chainId),
        BigInt(1),
        rotated.salt,
        rotated.publicKey
      )
    ).toBe(state.commitment);
    expect(jobs.filter((job) => job.startsWith('sign'))).toEqual([
      'signRegtestShrincsPayment',
      'signRegtestShrincsPayment',
    ]);
    expect(methods).not.toContain('eth_sendRawTransaction');
    expect(options.onBroadcast).not.toHaveBeenCalled();
  }
);
it('signs the exact site text without permitting a receiving challenge to act as a general message', async () => {
  const { options } = fixture(5757);
  const params = [
    {
      ...input(5757),
      purpose: 'message',
      message: 'Confirm my account with Example',
    },
  ];
  const session = await openFrameMessage({
    ...options,
    params,
    network: network(5757),
  });
  expect(session.view.rows).toContainEqual({
    label: 'Message',
    value: params[0].message,
  });
  params[0].message = 'Updated note';
  const result = await session.confirm();
  expect(result).toMatchObject({ message: 'Confirm my account with Example' });
  const parsed = parseFrameMessage(
    [{ ...params[0], message: 'Confirm my account with Example' }],
    network(5757),
    origin
  );
  const digest = frameMessageDigest(parsed, origin, first, {
    address: result.address,
    rotation: BigInt(0),
    commitment: null,
  });
  expect(result.digest).toEqual(digest);
  expect(
    await guardianVerifier(runShrincsPaymentJob, () => undefined)(
      digest,
      concat([result.publicKey, result.signature])
    )
  ).toBe(true);
});
it('requires a fresh review if the owner changes or the page closes', async () => {
  const { options, jobs, rotate } = fixture(5757);
  const a = await openFrameMessage(options);
  await rotate();
  await expect(a.confirm()).rejects.toThrow(/owner changed/);
  const b = await openFrameMessage(options);
  b.close();
  await expect(b.confirm()).rejects.toThrow();
  const c = await openFrameMessage(options);
  options.checkDocument.mockRejectedValueOnce(Error('Site closed'));
  await expect(c.confirm()).rejects.toThrow('Site closed');
  expect(jobs.filter((job) => job.startsWith('sign'))).toHaveLength(0);
});
it('requires local registration and keeps a destination separate from ordinary site signing', () => {
  expect(() => parseFrameMessage([input(5757)], network(57), origin)).toThrow();
  fixture(5757);
  expect(() =>
    parseFrameMessage(
      [{ ...input(5757), purpose: 'message', message: 'Hello' }],
      network(57),
      origin
    )
  ).toThrow();
  expect(() =>
    parseFrameMessage([{ ...input(5757), expiresAt: 1 }], network(57), origin)
  ).toThrow();
});
