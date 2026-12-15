const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');
const isMemoizeOnly = require('../../source/config/isMemoizeOnly');

const config = getDefaultConfig(__dirname);
const mobileRoot = __dirname;
const sharedSourceRoot = path.resolve(__dirname, '../../source') + path.sep;
// These three Ledger loaders use only the ABI exports. Keep their own ethers
// version while leaving its provider, wallet and contract code out of native bundles.
const ledgerAbiLoaders = new Set([
  'external-plugin/domain/ExternalPluginContextLoader.js',
  'uniswap/domain/UniswapContextLoader.js',
  'uniswap/data/EthersAbiDecoderDataSource.js',
].map(file => path.join(mobileRoot, 'node_modules/@ledgerhq/context-module/lib/esm/src/modules/ethereum', file)));
config.watchFolders = [path.resolve(__dirname, '../..')];
config.resolver.nodeModulesPaths = [path.resolve(__dirname, 'node_modules')];
config.resolver.resolveRequest = (context, moduleName, platform) => {
  // Only Network's RPC helper uses the extension's ID-only chain lookup.
  if (moduleName === 'eth-chains' &&
      context.originModulePath === path.join(mobileRoot, 'node_modules/@sidhujag/sysweb3-network/cjs/rpc.js')) {
    return { type: 'sourceFile', filePath: path.join(sharedSourceRoot, 'config/ethChainLookup.js') };
  }
  // The web preview reads P2MR addresses and status. Metro also follows the SDK's unused backup and signing imports.
  if (platform === 'web' && moduleName === './shrincs-verifier.js' &&
      context.originModulePath === path.join(mobileRoot, 'node_modules/@sidhujag/sysweb3-sentry/dist/p2mr.js')) {
    return { type: 'sourceFile', filePath: path.join(mobileRoot, 'src/platform/unsupportedSentryCustody.web.js') };
  }
  if (platform === 'ios' || platform === 'android') {
    if (moduleName === 'ethers' && ledgerAbiLoaders.has(context.originModulePath)) moduleName = 'ethers/abi';
    if (moduleName === 'lodash' && isMemoizeOnly(context.originModulePath)) {
      return { type: 'sourceFile', filePath: path.join(sharedSourceRoot, 'config/sdkMemoize.js') };
    }
    // Match SyscoinJS's React Native require export without changing other Axios callers.
    if (moduleName === 'axios' && context.originModulePath === path.join(sharedSourceRoot, 'utils/security/blacklistService.ts')) {
      moduleName = 'axios/dist/browser/axios.cjs';
    }
    if (moduleName === 'crypto' || moduleName === 'node:crypto') moduleName = 'react-native-quick-crypto';
    if (moduleName === 'buffer' || moduleName === 'node:buffer') moduleName = '@craftzdog/react-native-buffer';
    if (moduleName === 'stream' || moduleName === 'node:stream') moduleName = 'readable-stream';
    if (moduleName === 'assert' || moduleName === 'node:assert') moduleName = 'assert/';
    if (['http', 'https', 'zlib', 'url', 'node:http', 'node:https', 'node:zlib', 'node:url'].includes(moduleName)) {
      return { type: 'sourceFile', filePath: path.resolve(__dirname, 'src/platform/unsupportedNodeTransport.native.js') };
    }
  }
  // React and its renderers must be singletons even inside a hoisted package
  // such as react-i18next. The extension uses a different React installation.
  const renderer = ['react', 'react-dom', 'react-native'].some((name) => moduleName === name || moduleName.startsWith(`${name}/`));
  // Other package-internal imports retain their normal dependency hierarchy.
  if (renderer || !moduleName.startsWith('.') && !path.isAbsolute(moduleName) && context.originModulePath.startsWith(sharedSourceRoot)) {
    return context.resolveRequest({ ...context, originModulePath: path.join(mobileRoot, 'package.json') }, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};
module.exports = config;
