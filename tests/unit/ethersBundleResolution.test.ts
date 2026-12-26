import { webcrypto } from 'crypto';
import fs from 'fs';
import NodePolyfillPlugin from 'node-polyfill-webpack-plugin';
import os from 'os';
import path from 'path';
import vm from 'vm';
import webpack from 'webpack';

import aliases from '../../source/config/ethersPublicAliases';
import common from '../../source/config/webpack.common';

const ethersRoot = path.dirname(path.dirname(require.resolve('ethers')));
const ethersPackage = JSON.parse(
  fs.readFileSync(path.join(ethersRoot, 'package.json'), 'utf8')
);
const requests = Object.keys(ethersPackage.exports).map((request) =>
  request === '.' ? 'ethers' : `ethers${request.slice(1)}`
);

// Exercise the actual issuer rules without booting wallet custody or Ledger.
const sdkImports = {
  'syscoinjs-lib/bip84-replacement.js': 'crypto',
  '@sidhujag/sysweb3-keyring/cjs/keyring-core.js': 'crypto',
  '@sidhujag/sysweb3-keyring/esm/ledger/dmk-evm.js': '@metamask/eth-sig-util',
};

// This fixture uses both syntaxes plus the installed SDK's real CommonJS
// provider/compatibility modules. Its only network responses are synthetic.
const entry = `
${requests
  .map(
    (request, index) =>
      `import * as esm${index} from ${JSON.stringify(request)};
       const cjs${index} = require(${JSON.stringify(request)});`
  )
  .join('\n')}
import { Transaction } from './source/wallet/utxoCompactDiscovery.ts';
import { Transaction as separate } from 'bitcoinjs-lib';
const bitcoin = require('bitcoinjs-lib');
export const parser = { Transaction, separate, common: bitcoin.Transaction };
export const scoped = [${Object.keys(sdkImports)
  .map((file) => `require('./node_modules/${file}')`)
  .join(',')}];
export { default as microFetch } from 'micro-ftch';
import axios from 'axios';
const rpc = require('axios');
const { getChecksumAddress, isValidChecksumAddress, isValidHexAddress } = require('@metamask/utils');
export const browser = { axios, rpc, getChecksumAddress, isValidChecksumAddress, isValidHexAddress };
export const changedHelper = require('./changed/node_modules/@metamask/utils/dist/hex.cjs');
import * as api from 'ethers';
const sdk = require('@sidhujag/sysweb3-keyring/cjs/ethers-v6');
const { CustomJsonRpcProvider } = require('@sidhujag/sysweb3-keyring/cjs/providers');
export const identity = [${requests
  .map(
    (_, index) =>
      `Object.keys(esm${index}).every(key => esm${index}[key] === cjs${index}[key])`
  )
  .join(',')}];
export const sdkIdentity = [
  sdk.Contract === api.Contract,
  sdk.JsonRpcProvider === api.JsonRpcProvider,
  sdk.getAddress === api.getAddress,
  sdk.keccak256 === api.keccak256,
  CustomJsonRpcProvider.prototype instanceof api.JsonRpcProvider
];
export const shape = [typeof cjs0.default, typeof sdk.Contract, typeof sdk.BigNumber.from];
export const cryptoApi = { randomBytes: api.randomBytes, keccak256: api.keccak256, sha256: api.sha256, lock: api.lock };
export const english = [Object.keys(api.wordlists), api.wordlists.en.getWord(0), api.wordlists.en.getWord(2047)];
export const normalizeEns = api.ensNormalize;
export function signSynthetic() {
  const wallet = new api.Wallet('0x' + '11'.repeat(32));
  const tx = { type: 2, chainId: 1, nonce: 7, to: '0x' + '22'.repeat(20), value: 123n,
    gasLimit: 21000, maxFeePerGas: 100, maxPriorityFeePerGas: 2 };
  const unsigned = sdk.serializeTransaction(tx);
  const nativeUnsigned = api.Transaction.from(tx).unsignedSerialized;
  const signed = sdk.serializeTransaction(tx, wallet.signingKey.sign(api.Transaction.from(unsigned).unsignedHash));
  const parsed = api.Transaction.from(signed);
  return { unsignedMatches: unsigned === nativeUnsigned, recovered: parsed.from,
    expected: wallet.address, chainId: String(parsed.chainId), nonce: parsed.nonce,
    value: String(parsed.value), fee: String(parsed.maxFeePerGas) };
}
export async function browserFetch() {
  const response = await new api.FetchRequest('https://fetch.invalid/synthetic').send();
  return response.bodyText;
}
export async function browserWebSocket() {
  const provider = new api.WebSocketProvider('wss://socket.invalid', 1, { staticNetwork: true });
  const socket = provider.websocket;
  await provider.destroy();
  return socket.url;
}
export async function sdkRead() {
  const controller = new AbortController();
  const provider = new CustomJsonRpcProvider(controller.signal, 'https://rpc.invalid', 1);
  try { return await provider.sendBatch('eth_getBalance', [['0x' + '22'.repeat(20), 'latest']]); }
  finally { provider.destroy(); }
}
export async function resolveSyntheticEns(extended) {
  const name = extended ? 'child.wildcard.eth' : 'direct.eth';
  const destination = '0x' + '22'.repeat(20);
  const resolver = '0x' + '44'.repeat(20);
  const controller = new AbortController();
  const provider = new CustomJsonRpcProvider(controller.signal, 'https://ens.invalid', 1);
  const network = await provider.getNetwork();
  const universal = network.getPlugin('org.ethers.plugins.network.Ens').universalResolver;
  const universalAbi = new api.Interface(['function requireResolver(bytes) view returns ((bytes name, uint256 offset, bytes32 node, address resolver, bool extended))']);
  const resolverAbi = new api.Interface(['function addr(bytes32) view returns (address)', 'function resolve(bytes, bytes) view returns (bytes)']);
  const reads = [];
  provider.call = async transaction => {
    const to = String(transaction.to).toLowerCase();
    if (to === universal.toLowerCase()) {
      const parsed = universalAbi.parseTransaction(transaction);
      if (parsed.name !== 'requireResolver' || parsed.args[0] !== api.dnsEncode(name)) throw new Error('Unexpected ENS lookup');
      reads.push(parsed.name);
      return universalAbi.encodeFunctionResult('requireResolver', [[api.dnsEncode(name), 0, api.namehash(name), resolver, extended]]);
    }
    if (to !== resolver.toLowerCase()) throw new Error('Unexpected ENS resolver');
    const parsed = resolverAbi.parseTransaction(transaction);
    const inner = extended ? resolverAbi.parseTransaction({ data: parsed.args[1] }) : parsed;
    if (inner.name !== 'addr' || inner.args[0] !== api.namehash(name) || (parsed.name === 'resolve') !== extended) throw new Error('Unexpected ENS record');
    reads.push(parsed.name);
    const result = resolverAbi.encodeFunctionResult('addr', [destination]);
    return extended ? resolverAbi.encodeFunctionResult('resolve', [result]) : result;
  };
  try { return { address: await provider.resolveName(name), destination, reads }; }
  finally { provider.destroy(); }
}
`;

describe('ethers public browser bundle resolution', () => {
  let directory: string;
  let bundle: string;
  let resources: string[];

  beforeAll(async () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pali-ethers-bundle-'));
    const input = path.join(directory, 'entry.js');
    fs.writeFileSync(input, entry);
    const wallet = path.join(directory, 'source/wallet');
    fs.mkdirSync(wallet, { recursive: true });
    fs.writeFileSync(
      path.join(wallet, 'utxoCompactDiscovery.ts'),
      "export { Transaction } from 'bitcoinjs-lib';"
    );
    for (const [issuer, request] of Object.entries(sdkImports)) {
      const file = path.join(directory, 'node_modules', issuer);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `module.exports = require('${request}');`);
    }
    const changed = path.join(directory, 'changed/node_modules');
    const hex = path.join(changed, '@metamask/utils/dist/hex.cjs');
    fs.mkdirSync(path.dirname(hex), { recursive: true });
    fs.writeFileSync(hex, "module.exports = require('lodash').VERSION;");
    fs.writeFileSync(
      path.join(changed, 'lodash.js'),
      "exports.VERSION = 'local';"
    );
    const compiler = webpack({
      mode: 'production',
      target: ['web', 'es2020'],
      entry: input,
      devtool: false,
      output: {
        path: path.join(directory, 'output'),
        filename: 'fixture.js',
        library: { type: 'commonjs2' },
      },
      module: {
        rules: common.module.rules.flatMap(({ test, resolve }) =>
          resolve ? [{ test, resolve }] : []
        ),
      },
      resolve: {
        ...(common.resolve as webpack.Configuration['resolve']),
        modules: [
          // Resolve dependencies next to their issuer before falling back to the fixture's installed packages.
          'node_modules',
          path.resolve(__dirname, '../../node_modules'),
        ],
      },
      optimization: { minimize: false, concatenateModules: false },
      plugins: [new NodePolyfillPlugin({ excludeAliases: ['console'] })],
    });
    const stats = await new Promise<webpack.Stats>((resolve, reject) => {
      compiler.run((error, result) => {
        compiler.close((closeError) => {
          if (error || closeError) reject(error || closeError);
          else if (!result || result.hasErrors())
            reject(new Error(result?.toString({ all: false, errors: true })));
          else resolve(result);
        });
      });
    });
    resources = Array.from(stats.compilation.modules)
      .map((module: any) => module.resource)
      .filter(Boolean);
    bundle = fs.readFileSync(path.join(directory, 'output/fixture.js'), 'utf8');
  });

  afterAll(() => {
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  });

  const runtime = (hasCrypto = true) => {
    const getRandomValues = jest.fn((value) =>
      webcrypto.getRandomValues(value)
    );
    const fetch = jest.fn<Promise<Response>, [string, any?]>(async () => {
      throw new Error('Unexpected network request in ethers bundle fixture');
    });
    const socket = { url: '', close: jest.fn(), send: jest.fn() };
    class WebSocket {
      constructor(url: string) {
        socket.url = url;
        return socket;
      }
    }
    const sandbox: any = {
      module: { exports: {} },
      crypto: hasCrypto ? { getRandomValues } : undefined,
      fetch,
      WebSocket,
      AbortController,
      Headers,
      Request,
      Response,
      URL,
      TextEncoder,
      TextDecoder,
      atob,
      btoa,
      Buffer,
      console,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    };
    sandbox.self = sandbox;
    new vm.Script(bundle).runInContext(vm.createContext(sandbox));
    return { api: sandbox.module.exports, fetch, getRandomValues, socket };
  };

  it('aliases only exact declared ethers requests to this package ESM exports', () => {
    expect(Object.keys(aliases)).toEqual(
      requests.map((request) => request + '$')
    );
    for (const [request, exportTarget] of Object.entries<any>(
      ethersPackage.exports
    )) {
      const key = `${
        request === '.' ? 'ethers' : `ethers${request.slice(1)}`
      }$`;
      expect(aliases[key]).toBe(path.resolve(ethersRoot, exportTarget.import));
      expect(common.resolve.alias[key]).toBe(aliases[key]);
    }
    expect(common.resolve.alias['ethers']).toBeUndefined();
    expect(
      Object.keys(aliases).some((name) => name.includes('@ethersproject'))
    ).toBe(false);
  });

  it('shares the SDK transaction parser only for compact history', () => {
    const { parser } = runtime().api;
    expect(parser.Transaction).toBe(parser.common);
    expect(parser.separate).not.toBe(parser.common);
    const raw =
      '0100000001' +
      '00'.repeat(32) +
      '0000000000ffffffff01e803000000000000225220' +
      '00'.repeat(32) +
      '00000000';
    const tx = parser.Transaction.fromHex(raw);
    expect(tx.toHex()).toBe(raw);
    expect(tx.outs[0].value).toBe(BigInt(1000));
  });

  it('retains the installed SDK crypto and Ledger APIs only at their scoped issuers', () => {
    const [bip84, keyring, ledger] = Object.keys(sdkImports).map((file) =>
      fs.readFileSync(require.resolve(file), 'utf8')
    );
    expect(bip84.match(/^.*require\(['"]crypto['"]\).*$/gm)).toEqual([
      "const { createHash } = require('crypto')",
    ]);
    expect(keyring.match(/require\(['"]crypto['"]\)/g)).toHaveLength(1);
    expect(keyring.match(/\bcrypto_1[\w.]*/g)).toEqual([
      'crypto_1',
      'crypto_1.default.randomBytes',
      'crypto_1.default.randomBytes',
    ]);
    expect(
      ledger.match(/^.*from ['"]@metamask\/eth-sig-util['"].*$/gm)
    ).toEqual(["import { TypedDataUtils } from '@metamask/eth-sig-util';"]);
    const { api, getRandomValues } = runtime();
    const [hash, crypto, typed] = api.scoped;
    expect(hash).toBe(crypto);
    for (const file of ['randombytes/browser.js', 'create-hash/browser.js'])
      expect(resources).toContain(require.resolve(file));
    expect(Object.keys(crypto).sort()).toEqual(['createHash', 'randomBytes']);
    expect(hash.createHash('sha256').update('abc').digest('hex')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
    expect(crypto.randomBytes(16)).toHaveLength(16);
    expect(getRandomValues).toHaveBeenCalledTimes(1);
    expect(() => runtime(false).api.scoped[1].randomBytes(16)).toThrow(
      /secure random/i
    );
    expect(typed.TypedDataUtils.eip712Hash).toEqual(expect.any(Function));
    expect(resources).not.toContain(require.resolve('@metamask/eth-sig-util'));
    expect(resources).toContain(
      require.resolve('@metamask/eth-sig-util/sign-typed-data')
    );
  });

  it('routes micro-ftch through browser fetch without Node transports', async () => {
    const { api, fetch } = runtime();
    fetch.mockResolvedValueOnce(new Response('{"ok":true}'));
    await expect(
      api.microFetch('https://read.invalid/', { type: 'json' })
    ).resolves.toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(1);
    fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(api.microFetch('https://read.invalid/')).rejects.toMatchObject(
      { statusCode: 503 }
    );
    for (const dep of [
      'stream-http',
      'https-browserify',
      'browserify-zlib',
      'url/',
    ])
      expect(resources).not.toContain(require.resolve(dep));
  });

  it('uses one browser Axios entry and an isolated client for wallet reads', async () => {
    const { api, fetch } = runtime();
    const { axios, rpc } = api.browser;
    expect(axios).toBe(rpc);
    expect(resources).not.toContain(require.resolve('axios'));
    fetch.mockResolvedValueOnce(new Response('{"ok":true}'));
    const client = axios.create({ headers: { 'X-Test': 'wallet' } });
    await expect(
      client.get('https://example.invalid/read')
    ).resolves.toMatchObject({
      data: { ok: true },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const request = fetch.mock.calls[0][0] as unknown as Request;
    expect(request.url).toBe('https://example.invalid/read');
    expect(request.headers.get('X-Test')).toBe('wallet');
    expect(rpc.defaults.headers['X-Test']).toBeUndefined();
  });

  it('keeps the SDK memoized address helpers without all of Lodash', () => {
    const { api } = runtime();
    const address = '0x' + 'ab'.repeat(20);
    const checksum = api.browser.getChecksumAddress(address);
    expect(checksum).toBe('0xABaBaBaBABabABabAbAbABAbABabababaBaBABaB');
    expect(api.browser.isValidHexAddress(address)).toBe(true);
    expect(api.browser.isValidChecksumAddress(checksum)).toBe(true);
    expect(api.browser.isValidChecksumAddress(address)).toBe(false);
    expect(resources).toContain(require.resolve('lodash/memoize'));
    expect(resources).not.toContain(require.resolve('lodash/function'));
    expect(resources).not.toContain(require.resolve('lodash'));
  });

  it('leaves changed MetaMask helpers on normal Lodash resolution', () => {
    expect(runtime().api.changedHelper).toBe('local');
  });

  it('bundles one ESM implementation for imports and installed SDK CommonJS callers', () => {
    const { api, fetch } = runtime();
    expect(api.identity).toEqual(requests.map(() => true));
    expect(api.sdkIdentity).toEqual([true, true, true, true, true]);
    expect(api.shape).toEqual(['undefined', 'function', 'function']);
    expect(
      resources.some((file) => file.includes('/ethers/lib.commonjs/'))
    ).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('retains every package browser mapping and its English-only wordlists', () => {
    for (const [original, replacement] of Object.entries<string>(
      ethersPackage.browser
    )) {
      expect(resources).toContain(path.resolve(ethersRoot, replacement));
      expect(resources).not.toContain(path.resolve(ethersRoot, original));
    }
    const { api } = runtime();
    expect(api.english).toEqual([['en'], 'abandon', 'zoo']);
  });

  it('uses native browser randomness and retains primitive locking and known hashes', () => {
    const { api, getRandomValues } = runtime();
    expect(api.cryptoApi.keccak256('0x')).toBe(
      '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470'
    );
    expect(api.cryptoApi.sha256('0x')).toBe(
      '0xe3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    );
    expect(api.cryptoApi.randomBytes(16)).toHaveLength(16);
    expect(getRandomValues).toHaveBeenCalledTimes(1);
    api.cryptoApi.lock();
    expect(() =>
      api.cryptoApi.randomBytes.register(() => new Uint8Array(16))
    ).toThrow('locked');
    expect(() =>
      api.cryptoApi.keccak256.register(() => new Uint8Array(32))
    ).toThrow('locked');
  });

  it('refuses randomness when secure browser crypto is absent', () => {
    const { api } = runtime(false);
    expect(() => api.cryptoApi.randomBytes(16)).toThrow('secure random');
  });

  it('keeps the SDK serializer compatible with native synthetic transaction signing', () => {
    const { api, fetch } = runtime();
    const signed = api.signSynthetic();
    expect(signed).toEqual({
      unsignedMatches: true,
      recovered: signed.expected,
      expected: signed.expected,
      chainId: '1',
      nonce: 7,
      value: '123',
      fee: '100',
    });
    expect(signed.expected).toBe('0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('routes fetch and WebSocket through the browser implementations', async () => {
    const { api, fetch, socket } = runtime();
    fetch.mockResolvedValueOnce(
      new Response('synthetic response', { status: 200 })
    );
    await expect(api.browserFetch()).resolves.toBe('synthetic response');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe('https://fetch.invalid/synthetic');
    await expect(api.browserWebSocket()).resolves.toBe('wss://socket.invalid');
    expect(socket.close).toHaveBeenCalledTimes(1);
  });

  it('keeps SDK RPC response correlation fail-closed after its bounded read retry', async () => {
    const { api, fetch } = runtime();
    fetch.mockImplementation(async (_url, options) => {
      expect(_url).toBe('https://rpc.invalid');
      expect(options.method).toBe('POST');
      const rpcRequests = JSON.parse(options.body);
      const replies = (
        Array.isArray(rpcRequests) ? rpcRequests : [rpcRequests]
      ).map((request) => {
        expect(request.method).toBe('eth_getBalance');
        expect(request.params).toEqual(['0x' + '22'.repeat(20), 'latest']);
        return {
          jsonrpc: '2.0',
          id: request.id + 1000,
          result: '0x1',
        };
      });
      return new Response(
        JSON.stringify(Array.isArray(rpcRequests) ? replies : replies[0]),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    await expect(api.sdkRead()).rejects.toThrow('SYSWEB3_RPC_RESPONSE_INVALID');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])(
    'keeps native ENS resolution and validation (wildcard=%s)',
    async (extended) => {
      const { api, fetch } = runtime();
      expect(api.normalizeEns('ExAmPle.eth')).toBe('example.eth');
      expect(() => api.normalizeEns('invalid..eth')).toThrow();
      await expect(api.resolveSyntheticEns(extended)).resolves.toEqual({
        address: '0x' + '22'.repeat(20),
        destination: '0x' + '22'.repeat(20),
        reads: ['requireResolver', extended ? 'resolve' : 'addr'],
      });
      expect(fetch).not.toHaveBeenCalled();
    }
  );
});
