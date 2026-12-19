import assert from 'node:assert/strict';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, URL as NodeURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const mobileRoot = fileURLToPath(new NodeURL('../', import.meta.url));
const appRequire = createRequire(path.join(mobileRoot, 'package.json'));
const repository = path.resolve(mobileRoot, '../..');
function resolver(relative: string) {
  const file = path.join(mobileRoot, relative);
  const module = { exports: {} as { resolver: { resolveRequest: (context: any, name: string, platform: string) => any } } };
  runInNewContext(readFileSync(file, 'utf8'), {
    __dirname: path.dirname(file), module,
    require(name: string) {
      if (name === 'path' || name === 'node:path') return path;
      if (name === 'node:fs') return { realpathSync };
      if (name === '../../source/config/isMemoizeOnly') return appRequire(name);
      assert.equal(name, 'expo/metro-config');
      return { getDefaultConfig: () => ({ resolver: {} }) };
    },
  });
  return module.exports.resolver.resolveRequest;
}
const resolve = resolver('metro.config.js');
const fixtureResolve = resolver('tests/native-watch-ui/metro.config.js');

for (const [label, selected] of [['production', resolve], ['watch fixture', fixtureResolve]] as const)
for (const platform of ['android', 'ios', 'web']) test(`${label} ${platform} hoisted hook packages use the mobile React and renderer singletons`, () => {
  // Use real package resolution, including the installed translation hook's
  // origin: a second React dispatcher previously crashed Welcome here.
  const origin = appRequire.resolve('react-i18next');
  for (const name of ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom', 'react-dom/server', 'react-native']) {
    const actual = selected({ originModulePath: origin,
      resolveRequest(context: { originModulePath: string }, request: string) {
        assert.equal(context.originModulePath, path.join(mobileRoot, 'package.json'));
        return { filePath: createRequire(context.originModulePath).resolve(request) };
      },
    }, name, platform);
    assert.equal(actual.filePath, appRequire.resolve(name), name);
  }
});

test('only native WalletConnect utils CommonJS narrows ox to its two original namespaces', () => {
  const caller = appRequire.resolve('@walletconnect/utils');
  const adapter = path.join(mobileRoot, 'src/platform/walletConnectOx.native.js');
  const fromCaller = createRequire(caller);
  assert.equal(JSON.parse(readFileSync(path.resolve(caller, '../../package.json'), 'utf8')).version, '2.26.0');
  assert.equal(JSON.parse(readFileSync(path.resolve(fromCaller.resolve('ox'), '../../package.json'), 'utf8')).version, '0.9.3');
  const source = readFileSync(caller, 'utf8');
  const alias = source.match(/(\w+)=require\("ox"\)/)?.[1];
  assert.ok(alias);
  assert.deepEqual(source.match(new RegExp(`\\b${alias}\\b(?:\\.\\w+)?`, 'g')),
    [alias, `${alias}.Signature`, `${alias}.Secp256k1`]);
  const dispatch = (originModulePath: string, name: string, platform: string, isESMImport = false) =>
    resolve({ originModulePath, isESMImport,
      resolveRequest: (context: { originModulePath: string }, request: string) =>
        createRequire(context.originModulePath).resolve(request),
    }, name, platform);
  for (const platform of ['ios', 'android']) {
    assert.equal(dispatch(caller, 'ox', platform).filePath, adapter);
    assert.equal(dispatch(caller, 'ox', platform, true), fromCaller.resolve('ox'));
    assert.equal(dispatch(adapter, 'ox', platform), appRequire.resolve('ox'));
    for (const key of ['Signature', 'Secp256k1']) {
      assert.equal(dispatch(adapter, `ox/${key}`, platform), fromCaller.resolve(`ox/${key}`));
      assert.equal(appRequire(adapter)[key], fromCaller('ox')[key]);
    }
  }
  assert.equal(dispatch(caller, 'ox', 'web'), fromCaller.resolve('ox'));
});

test('nested non-renderer dependencies keep their own hierarchy, while shared modules use mobile dependencies', () => {
  const nested = path.join(repository, 'node_modules/nested-library/index.js');
  const shared = path.join(repository, 'source/utils/shared.ts');
  const dispatch = (originModulePath: string, name: string, platform: string) => resolve({ originModulePath,
    resolveRequest(context: { originModulePath: string }, request: string) {
      return { origin: context.originModulePath, request };
    },
  }, name, platform);
  for (const name of ['@noble/curves', 'react-native-quick-crypto', './child', '../child'])
    assert.equal(dispatch(nested, name, 'android').origin, nested);
  assert.equal(dispatch(shared, '@noble/curves', 'android').origin, path.join(mobileRoot, 'package.json'));
  assert.equal(dispatch(shared, './child', 'android').origin, shared);
  assert.equal(dispatch(nested, 'crypto', 'android').request, 'react-native-quick-crypto');
  assert.equal(dispatch(nested, 'crypto', 'web').request, 'crypto');
  const context = 'node_modules/@ledgerhq/context-module/lib/esm/src/modules/ethereum';
  for (const loader of ['external-plugin/domain/ExternalPluginContextLoader.js',
    'uniswap/domain/UniswapContextLoader.js', 'uniswap/data/EthersAbiDecoderDataSource.js']) {
    const file = path.join(mobileRoot, context, loader);
    const imports = readFileSync(file, 'utf8').split(';').filter(line => /from\s*['"]ethers['"]/.test(line));
    assert.equal(imports.length, 1, loader);
    assert.match(imports[0]!, /import\s*\{\s*(?:Interface|AbiCoder)(?:\s+as\s+\w+)?\s*\}\s*from\s*['"]ethers['"]/);
    for (const platform of ['ios', 'android']) {
      const { origin, request } = dispatch(file, 'ethers', platform);
      assert.equal(origin, file);
      assert.equal(request, 'ethers/abi');
      assert.equal(dispatch(nested, 'ethers', platform).request, 'ethers');
    }
    assert.equal(dispatch(file, 'ethers', 'web').request, 'ethers');
  }
  const feed = path.join(repository, 'source/utils/security/blacklistService.ts');
  for (const platform of ['android', 'ios']) {
    const { origin, request } = dispatch(feed, 'axios', platform);
    assert.equal(origin, path.join(mobileRoot, 'package.json'));
    assert.equal(createRequire(origin).resolve(request), appRequire.resolve('axios/dist/browser/axios.cjs'));
    assert.equal(dispatch(shared, 'axios', platform).request, 'axios');
  }
  assert.equal(dispatch(feed, 'axios', 'web').request, 'axios');
});

test('only the Ledger signer kit ESM call sites narrow ethers, using their own package resolution', () => {
  const kit = path.join(mobileRoot, 'node_modules/@ledgerhq/device-signer-kit-ethereum');
  const adapter = path.join(mobileRoot, 'src/platform/ledgerEthers.native.js');
  const kitPackage = path.join(kit, 'package.json');
  assert.equal(JSON.parse(readFileSync(kitPackage, 'utf8')).version, '1.18.2');
  assert.equal(createRequire(kitPackage)('ethers').version, '6.14.1');
  const dispatch = (originModulePath: string, name: string, platform: string, isESMImport = true) =>
    resolve({ originModulePath, isESMImport,
      resolveRequest: (context: { originModulePath: string }, request: string) =>
        createRequire(context.originModulePath).resolve(request),
    }, name, platform);
  for (const [relative, imports] of [
    ['transaction/service/mapper/EthersTransactionMapperService.js', ['ethers', 'getBytes']],
    ['app-binder/task/SendSignTransactionTask.js', ['decodeRlp', 'encodeRlp']],
    ['app-binder/task/SignTypedDataLegacyTask.js', ['TypedDataEncoder']],
  ] as const) {
    const file = path.join(kit, 'lib/esm/internal', relative);
    const source = readFileSync(file, 'utf8');
    const match = source.match(/import\s*\{([^}]+)\}\s*from\s*['"]ethers['"]/);
    assert.deepEqual(match?.[1]?.split(',').map(item => item.trim().split(/\s+as\s+/)[0]), imports);
    if (imports[0] === 'ethers') {
      const alias = match![1]!.split(',')[0]!.trim().split(/\s+as\s+/).pop();
      assert.deepEqual(source.match(new RegExp(`\\b${alias}\\.\\w+`, 'g')), [`${alias}.Transaction`]);
    }
    const nested = createRequire(file);
    for (const platform of ['ios', 'android']) {
      assert.equal(dispatch(file, 'ethers', platform).filePath, adapter);
      assert.equal(dispatch(file, 'ethers', platform, false), nested.resolve('ethers'));
      assert.equal(dispatch(path.join(kit, 'other.js'), 'ethers', platform), nested.resolve('ethers'));
      for (const entry of ['ethers/transaction', 'ethers/hash', 'ethers/utils'])
        assert.equal(dispatch(adapter, entry, platform), nested.resolve(entry));
    }
    assert.equal(dispatch(file, 'ethers', 'web'), nested.resolve('ethers'));
  }
});

test('Settings resolves the watch-only Guardian fallback on web and the HD screen on native', () => {
  const { resolve: metroResolve } = appRequire('@expo/metro/metro-resolver');
  const { sourceExts, resolveRequest } = appRequire('./metro.config.js').resolver;
  const screens = path.join(mobileRoot, 'src/screens');
  for (const platform of ['web', 'ios', 'android']) {
    const target = metroResolve({
      originModulePath: path.join(screens, 'RealSettings.tsx'),
      resolveRequest, sourceExts, preferNativePlatform: platform !== 'web',
      getPackageForModule: () => null,
      fileSystemLookup: (file: string) => statSync(file, { throwIfNoEntry: false })?.isFile()
        ? { exists: true, type: 'f', realPath: file } : { exists: false },
    }, './NativeGuardianHd', platform);
    const entry = platform === 'web' ? 'NativeGuardianHd.web.tsx' : 'NativeGuardianHd.tsx';
    assert.equal(target.filePath, path.join(screens, entry), platform);
  }
});

test('only Network RPC uses the deferred chain table from the mobile dependency graph', () => {
  const originModulePath = path.join(mobileRoot, 'node_modules/@sidhujag/sysweb3-network/cjs/rpc.js');
  const context = { originModulePath, resolveRequest: () => 'unchanged' };
  const lookup = path.join(repository, 'source/config/ethChainLookup.js');
  for (const platform of ['web', 'ios', 'android']) {
    assert.equal(resolve(context, 'eth-chains', platform).filePath, lookup);
    assert.equal(resolve(context, 'ethers/utils', platform), 'unchanged');
    assert.equal(resolve({ ...context, originModulePath: path.join(mobileRoot, 'other/rpc.js') }, 'eth-chains', platform), 'unchanged');
  }
  const port = {} as { chains: { getById: (id: number) => unknown } };
  const requests: string[] = [];
  runInNewContext(readFileSync(lookup, 'utf8'), {
    exports: port,
    require(name: string) {
      requests.push(name);
      return appRequire(name);
    },
  });
  assert.deepEqual(requests, []);
  assert.equal(port.chains.getById(1), appRequire('eth-chains').chains.getById(1));
  assert.deepEqual(requests, ['eth-chains/dist/src/chains.js']);
});

test('native builds narrow only the reviewed MetaMask helper to mobile Lodash memoize', () => {
  const originModulePath = path.join(mobileRoot, 'node_modules/@metamask/utils/dist/hex.cjs');
  const context = { originModulePath, resolveRequest: () => 'unchanged' };
  const bridge = path.join(repository, 'source/config/sdkMemoize.js');
  for (const platform of ['ios', 'android']) {
    assert.equal(resolve(context, 'lodash', platform).filePath, bridge);
    assert.equal(resolve(context, 'lodash/memoize', platform), 'unchanged');
    assert.equal(resolve({ ...context, originModulePath: path.join(mobileRoot, 'src/other.js') }, 'lodash', platform), 'unchanged');
    const port = { memoize: undefined as unknown };
    runInNewContext(readFileSync(bridge, 'utf8'), {
      exports: port,
      require(name: string) {
        const result = resolve({
          originModulePath: bridge,
          resolveRequest: (issuer: { originModulePath: string }, request: string) =>
            createRequire(issuer.originModulePath).resolve(request),
        }, name, platform);
        assert.equal(result, appRequire.resolve('lodash/memoize'));
        return appRequire(result);
      },
    });
    assert.equal(port.memoize, appRequire('lodash/memoize'));
  }
  assert.equal(resolve(context, 'lodash', 'web'), 'unchanged');
});

test('web preview keeps P2MR reads without shipping the native custody worker', () => {
  const originModulePath = path.join(mobileRoot, 'node_modules/@sidhujag/sysweb3-sentry/dist/p2mr.js');
  const request = './shrincs-verifier.js';
  const context = { originModulePath, resolveRequest: () => 'unchanged' };
  const target = resolve(context, request, 'web');
  assert.equal(target.filePath, path.join(mobileRoot, 'src/platform/unsupportedSentryCustody.web.js'));
  const port = appRequire(target.filePath);
  for (const method of [port.shrincsKeyOrSignature, port.verifyShrincs])
    assert.throws(method, /Native custody is unavailable on web/);
  for (const platform of ['ios', 'android'])
    assert.equal(resolve(context, request, platform), 'unchanged');
  assert.equal(resolve(context, './bytes.js', 'web'), 'unchanged');
  assert.equal(resolve({ ...context, originModulePath: path.join(repository, 'other/p2mr.js') }, request, 'web'), 'unchanged');
});

test('watch fixture retains scoped host aliases and normal non-renderer dependency hierarchy', () => {
  const nested = path.join(repository, 'node_modules/nested-library/index.js');
  const dispatch = (originModulePath: string, name: string) => fixtureResolve({originModulePath,
    resolveRequest(context: {originModulePath:string}, request:string) { return {origin:context.originModulePath,request}; }
  },name,'web');
  for (const name of ['@noble/curves','crypto','./child','../child']) assert.equal(dispatch(nested,name).origin,nested);
  assert.equal(dispatch(path.join(repository,'source/utils/shared.ts'),'@noble/curves').origin,path.join(mobileRoot,'package.json'));
  assert.equal(dispatch(path.join(mobileRoot,'src/screens/NativeWallet.native.tsx'),'../platform/nativeFactory').filePath,path.join(mobileRoot,'tests/native-watch-ui/nativeFactory.ts'));
  assert.equal(dispatch(path.join(mobileRoot,'src/screens/NativeWallet.native.tsx'),'../platform/security').filePath,path.join(mobileRoot,'tests/native-watch-ui/security.ts'));
  assert.equal(dispatch(path.join(mobileRoot,'src/screens/NativeWallet.native.tsx'),'../platform/portfolioFilter').filePath,path.join(mobileRoot,'tests/native-watch-ui/portfolioFilter.ts'));
});
