/* eslint-disable @typescript-eslint/no-var-requires */

const CopyWebpackPlugin = require('copy-webpack-plugin');
const ForkTsCheckerWebpackPlugin = require('fork-ts-checker-webpack-plugin');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const NodePolyfillPlugin = require('node-polyfill-webpack-plugin');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join, resolve } = require('path');
const { DefinePlugin, IgnorePlugin, ProvidePlugin } = require('webpack');

const ethersPublicAliases = require('./ethersPublicAliases');
const {
  createIdenticalDependencyDedupPlugins,
} = require('./plugins/deduplicateIdenticalDependencies');

const viewsPath = join(__dirname, '../../views');
const sourcePath = join(__dirname, '../../source');
const destPath = join(__dirname, '../../build');
const targetBrowser = process.env.TARGET_BROWSER || 'chrome';
const passkeyGuardianShortRecoveryDelaySeconds = Number(
  process.env.PASSKEY_GUARDIAN_SHORT_RECOVERY_DELAY_SECONDS || 0
);

// Only share modules already required at startup by every listed entry.
// Each page and worker still instantiates its own modules.
function sharedStartup(name, entries, priority) {
  return {
    test: /\.(?:[cm]?[jt]sx?|json)$/,
    chunks: (chunk) => entries.includes(chunk.name),
    name,
    priority,
    usedExports: true,
    minChunks: entries.length,
    enforce: true,
  };
}

function isLazyUiChunk(chunk) {
  const runtimes =
    typeof chunk.runtime === 'string'
      ? [chunk.runtime]
      : [...(chunk.runtime || [])];
  return (
    !chunk.canBeInitial() &&
    runtimes.length > 0 &&
    runtimes.every((runtime) => runtime === 'app' || runtime === 'external')
  );
}

module.exports = {
  entry: {
    ...(process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST === '1'
      ? {
          privateZksys: join(
            sourcePath,
            'pages/Settings/privateZksysEntry.tsx'
          ),
        }
      : {}),
    background: {
      import: join(sourcePath, 'scripts/Background', 'index.ts'),
      // Firefox MV3 uses a document for the background, Chrome uses a worker.
      chunkLoading:
        targetBrowser === 'firefox' || process.env.MANIFEST_TYPE === 'MV2'
          ? 'jsonp'
          : 'import-scripts',
    },
    inpage: join(sourcePath, 'scripts/ContentScript', 'inject/inpage.ts'),
    pali: join(sourcePath, 'scripts/ContentScript', 'inject/pali.ts'),
    handleWindowProperties: join(
      sourcePath,
      'scripts/ContentScript',
      'inject/handleWindowProperties.ts'
    ),
    contentScript: join(sourcePath, 'scripts/ContentScript', 'index.ts'),
    slhDsaOffscreen: join(sourcePath, 'scripts/slhDsa', 'offscreen.ts'),
    app: join(sourcePath, 'pages/App', 'index.tsx'),
    external: join(sourcePath, 'pages/External', 'index.tsx'),
    ledgerHost: join(sourcePath, 'scripts/ledger', 'host.ts'),
  },
  output: {
    path: join(destPath, targetBrowser),
    filename: 'js/[name].bundle.js',
    clean: true,
  },
  resolve: {
    extensions: ['.ts', '.tsx', '.js', '.json'],
    alias: {
      assets: resolve(__dirname, '../../source/assets'),
      components: resolve(__dirname, '../../source/components'),
      scripts: resolve(__dirname, '../../source/scripts'),
      containers: resolve(__dirname, '../../source/containers'),
      pages: resolve(__dirname, '../../source/pages'),
      routers: resolve(__dirname, '../../source/routers'),
      state: resolve(__dirname, '../../source/state'),
      constants: resolve(__dirname, '../../source/constants'),
      services: resolve(__dirname, '../../source/services'),
      hooks: resolve(__dirname, '../../source/hooks'),
      types: resolve(__dirname, '../../source/types'),
      utils: resolve(__dirname, '../../source/utils'),
      helpers: resolve(__dirname, '../../source/helpers'),
      // Reuse the SDK's browser transport without pulling in Axios twice.
      axios$: require.resolve('axios/dist/browser/axios.cjs'),
      ...ethersPublicAliases,
      // Ensure consistent process resolution across all modules
      'process/browser.js': require.resolve('process/browser.js'),
      'process/browser': require.resolve('process/browser.js'),
      process: require.resolve('process/browser.js'),
    },
    fallback: {
      fs: false,
      // Only polyfill what's absolutely necessary
      buffer: require.resolve('buffer/'),
      crypto: require.resolve('crypto-browserify'),
      stream: require.resolve('stream-browserify'),
      path: false,
      os: false,
      process: require.resolve('process/browser.js'),
    },
  },
  module: {
    rules: [
      {
        test: /[\\/]source[\\/]wallet[\\/]guardianDeployment\.mjs$/,
        use: join(__dirname, 'loaders/compactGuardian.js'),
      },
      {
        // Share only the transaction parser. Ledger's ESM address helpers
        // must keep their own ECC configuration.
        test: /[\\/]source[\\/]wallet[\\/]utxoCompactDiscovery\.ts$/,
        resolve: {
          alias: { 'bitcoinjs-lib$': require.resolve('bitcoinjs-lib') },
        },
      },
      {
        // micro-ftch selects browser fetch in both extension pages and workers.
        // Avoid shipping the HTTP and decompression shims for its Node branch.
        test: /[\\/]node_modules[\\/]micro-ftch[\\/]index\.js$/,
        resolve: {
          alias: Object.freeze({
            http$: false,
            https$: false,
            zlib$: false,
            url$: false,
          }),
        },
      },
      {
        // These SDK files use only randomBytes and createHash. Other callers
        // keep the full Node compatibility layer.
        test: /[\\/](?:syscoinjs-lib[\\/]bip84-replacement|@sidhujag[\\/]sysweb3-keyring[\\/]cjs[\\/]keyring-core)\.js$/,
        resolve: {
          alias: { crypto$: join(__dirname, 'sdkCrypto.js') },
        },
      },
      {
        // Ledger imports only TypedDataUtils from this package.
        test: /[\\/]@sidhujag[\\/]sysweb3-keyring[\\/]esm[\\/]ledger[\\/]dmk-evm\.js$/,
        resolve: {
          alias: {
            '@metamask/eth-sig-util$': '@metamask/eth-sig-util/sign-typed-data',
          },
        },
      },
      {
        test: /[\\/]@sidhujag[\\/]sysweb3-network[\\/]cjs[\\/]rpc\.js$/,
        resolve: {
          alias: { 'eth-chains$': join(__dirname, 'ethChainLookup.js') },
        },
      },
      {
        // Only the reviewed @metamask/utils 11.11.0 helper uses memoize alone.
        // A changed caller must retain its own Lodash resolution.
        test: (file) =>
          /[\\/]@metamask[\\/]utils[\\/]dist[\\/]hex\.cjs$/.test(file) &&
          createHash('sha256').update(readFileSync(file)).digest('hex') ===
            'c2cca8c2325ac441b85ea1bff89cdf51f12db4f6e7dec96a96c3659275c2b03c',
        resolve: { alias: { lodash$: join(__dirname, 'sdkMemoize.js') } },
      },
      {
        test: [
          /[\\/]wallet[\\/]shrincsProgram\.ts$/,
          /[\\/]@sidhujag[\\/]sysweb3-sentry[\\/]dist[\\/]shrincs-verifier\.js$/,
        ],
        enforce: 'pre',
        use: join(__dirname, 'loaders/packageShrincs.js'),
      },
      {
        // Payment key generation and backup import run in the installed MV3
        // worker, where Chrome seals importScripts after initial evaluation.
        test: /[\\/]@sidhujag[\\/]sysweb3-sentry[\\/]dist[\\/]p2mr\.js$/,
        parser: { dynamicImportMode: 'eager' },
      },
      {
        test: /\.json$/,
        include: join(sourcePath, 'assets/locales'),
        resourceQuery: /^(?:\?baseMessages)?$/,
        type: 'javascript/auto',
        use: join(__dirname, 'loaders/compactLocaleJson.js'),
      },
      {
        test: /\.json$/,
        include: join(sourcePath, 'assets/locales'),
        resourceQuery: /^\?(?:localeStructure|baseStructure)$/,
        type: 'javascript/auto',
        use: join(__dirname, 'loaders/localeStructure.js'),
      },
      {
        test: /\.json$/,
        include: join(sourcePath, 'assets/locales'),
        resourceQuery: /^\?notificationMessages$/,
        type: 'json',
        use: join(__dirname, 'loaders/notificationLocale.js'),
      },
      {
        test: (filename) =>
          filename
            .split(String.fromCharCode(92))
            .join('/')
            .endsWith('/eth-chains/dist/src/chains.js'),
        type: 'javascript/auto',
        use: join(__dirname, 'loaders/compactEthChains.js'),
      },
      {
        test: (filename) => {
          const path = filename.split(String.fromCharCode(92)).join('/');
          return (
            path.includes('@sidhujag/sysweb3-utils/cjs/abi/') &&
            ['erc20.json', 'erc721.json', 'erc1155.json'].includes(
              path.split('/').pop()
            )
          );
        },
        type: 'javascript/auto',
        use: join(__dirname, 'loaders/compactAbiJson.js'),
      },
      {
        test: (filename) =>
          filename
            .split(String.fromCharCode(92))
            .join('/')
            .endsWith('/bip39/src/wordlists/english.json'),
        type: 'javascript/auto',
        use: join(__dirname, 'loaders/compactEnglishWordlist.js'),
      },
      {
        test: /\.png$/i,
        resourceQuery: /inline/,
        type: 'asset/inline',
        exclude: /node_modules/,
      },
      {
        test: /\.(jpg|png|svg|webp|xlsx|xls|csv)$/i,
        resourceQuery: { not: [/inline/] },
        type: 'asset/resource',
        generator: {
          filename: 'assets/all_assets/[name][ext]',
        },
        exclude: /node_modules/,
      },
      {
        test: /\.(ttf|woff2)$/,
        type: 'asset/resource',
        generator: {
          filename: 'assets/fonts/[name][ext]',
        },
      },
      {
        test: /\.(sa|sc|c)ss$/,
        use: [
          MiniCssExtractPlugin.loader,
          'css-loader',
          'postcss-loader',
          'sass-loader',
        ],
      },
      {
        test: /\.(js|ts)x?$/,
        loader: 'babel-loader',
        exclude: /node_modules/,
        options: {
          cacheDirectory: true,
          cacheCompression: false,
        },
      },
      {
        test: /\.less$/,
        use: [
          'style-loader',
          'css-loader',
          {
            loader: 'less-loader',
            options: {
              lessOptions: {
                modifyVars: {
                  'primary-color': '#1DA57A',
                  'link-color': '#1DA57A',
                  'border-radius-base': '2rem',
                },
                javascriptEnabled: true,
              },
            },
          },
        ],
      },
    ],
  },
  plugins: [
    ...createIdenticalDependencyDedupPlugins(),
    function synchronousWorkerStartup(compiler) {
      // Classic MV3 must register listeners and warm imports during evaluation.
      // Webpack otherwise defers the entry to a promise even after importScripts.
      compiler.hooks.thisCompilation.tap('PaliWorkerStartup', (compilation) => {
        compilation.hooks.runtimeModule.tap(
          'PaliWorkerStartup',
          (mod, chunk) => {
            if (
              chunk.name === 'background' &&
              chunk.getEntryOptions()?.chunkLoading === 'import-scripts' &&
              mod.name === 'startup chunk dependencies'
            ) {
              if (typeof mod.asyncChunkLoading !== 'boolean')
                throw new Error('Unsupported Webpack worker startup');
              mod.asyncChunkLoading = false;
            }
          }
        );
      });
    },
    new ForkTsCheckerWebpackPlugin({
      typescript: {
        memoryLimit: 4096,
      },
    }),
    new DefinePlugin({
      NODE_ENV: JSON.stringify(process.env.NODE_ENV),
      'process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST': JSON.stringify(
        process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST === '1' ? '1' : ''
      ),
      'process.env.PALI_EXTENSION_CHANNEL': JSON.stringify(
        process.env.NODE_ENV === 'canary' ? 'canary' : 'stable'
      ),
      'process.env.PASSKEY_GUARDIAN_SHORT_RECOVERY_DELAY_SECONDS':
        JSON.stringify(
          Number.isFinite(passkeyGuardianShortRecoveryDelaySeconds) &&
            passkeyGuardianShortRecoveryDelaySeconds > 0
            ? String(Math.floor(passkeyGuardianShortRecoveryDelaySeconds))
            : ''
        ),
      TARGET_BROWSER: JSON.stringify(targetBrowser),
    }),
    new ProvidePlugin({
      Buffer: ['buffer', 'Buffer'],
      process: 'process/browser.js',
    }),
    // bip39 loads every wordlist inside try/catch specifically so bundlers can
    // drop the ones they don't need. We only support English mnemonics; with
    // only english.json present bip39 sets it as the default wordlist.
    // Saves ~265KB of JSON in the background bundle.
    new IgnorePlugin({
      resourceRegExp: /^\.\/wordlists\/(?!english\.json)/,
      contextRegExp: /bip39[/\\]src$/,
    }),
    new NodePolyfillPlugin({
      excludeAliases: ['console'],
    }),
    ...(process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST === '1'
      ? [
          new HtmlWebpackPlugin({
            template: join(viewsPath, 'private-zksys.html'),
            chunks: ['privateZksys'],
            filename: 'private-zksys.html',
          }),
        ]
      : []),
    new HtmlWebpackPlugin({
      template: join(viewsPath, 'app.html'),
      inject: 'body',
      chunks: ['vendor', 'sysweb3', 'app'],
      hash: true,
      filename: 'app.html',
      minify: {
        removeComments: true,
        collapseWhitespace: true,
        removeAttributeQuotes: true,
        minifyCSS: true,
      },
    }),
    new HtmlWebpackPlugin({
      template: join(viewsPath, 'offscreen.html'),
      inject: 'body',
      chunks: ['vendor', 'slhDsaOffscreen'],
      hash: true,
      filename: 'offscreen.html',
      minify: {
        removeComments: true,
        collapseWhitespace: true,
        removeAttributeQuotes: true,
      },
    }),
    new HtmlWebpackPlugin({
      template: join(viewsPath, 'external.html'),
      inject: 'body',
      chunks: ['vendor', 'sysweb3', 'external'],
      hash: true,
      filename: 'external.html',
      minify: {
        removeComments: true,
        collapseWhitespace: true,
        removeAttributeQuotes: true,
        minifyCSS: true,
      },
    }),

    new HtmlWebpackPlugin({
      template: join(viewsPath, 'ledger.html'),
      inject: 'body',
      chunks: ['ledgerHost'],
      filename: 'ledger.html',
      minify: { removeComments: true, collapseWhitespace: true },
    }),
    new MiniCssExtractPlugin({ filename: 'css/[name].css' }),
    // Copy assets, excluding only imported image files to prevent duplication
    new CopyWebpackPlugin({
      patterns: [
        {
          from: 'source/assets/all_assets',
          to: 'assets/all_assets',
          globOptions: {
            // These files are byte-identical to favicon-32.png. Keep the
            // canonical path used by saved token logos and share its payload.
            ignore: [
              '**/pali-canary-icon.svg',
              ...(process.env.NODE_ENV === 'canary'
                ? []
                : ['**/pali-canary-icon.png']),
              '**/favicon-16.png',
              '**/favicon-48.png',
              '**/favicon-128.png',
              // Only the unused NftImage component imports this old fallback.
              // A future real import still emits it through asset/resource.
              '**/placeholder.png',
              // Superseded input status icons have no runtime references.
              // A future import still emits them through asset/resource.
              '**/input_success_icon.svg',
              '**/input_error_icon.svg',
              // Legacy success artwork is unused; current states use inline
              // icons or faucet-success.svg. Imports still emit these files.
              '**/successIcon.svg',
              '**/successIconWhite.svg',
              // No current Icon call site selects this legacy provider logo.
              // A future explicit import still emits it as an asset.
              '**/metamask.svg',
              // Superseded controls have no direct URL or import in the wallet.
              // Keep the source art available to emit if a screen imports it.
              '**/errorIcon.svg',
              '**/close.svg',
              '**/greenChecked.svg',
              '**/arrowScrollUp.svg',
              '**/import.png',
              '**/add-user.svg',
              '**/Attention.svg',
              '**/errorIconWhite.svg',
            ],
          },
        },
        // Locale JSON is already emitted by i18n's static/dynamic imports.
        // Copying it here ships a second, unused copy of every translation.
        {
          from: 'source/assets/fonts/index.css',
          to: 'assets/fonts/index.css',
        },
        {
          from: 'source/assets/js',
          to: 'assets/js',
          globOptions: {
            ignore: [],
          },
        },
        {
          from: 'source/assets/slh-dsa',
          to: 'assets/slh-dsa',
          globOptions: {
            // Keep the runtime JS/WASM unchanged. Build sources and developer
            // notes belong in the repository, not every installed extension.
            ignore: ['**/*.c', '**/*.md'],
          },
        },
        {
          from: 'source/scripts/offscreen-setup.js',
          to: 'source/scripts/offscreen-setup.js',
        },
      ],
    }),
    new CopyWebpackPlugin({
      patterns: [
        {
          from: process.env.PALI_EXTENSION_MANIFEST || './manifest.json',
          to: join(__dirname, '../../build', targetBrowser),
          force: true,
          transform: function (content) {
            try {
              const manifestObject = JSON.parse(content.toString());
              return Buffer.from(JSON.stringify(manifestObject));
            } catch (e) {
              console.error('Error transforming manifest.json:', e);
              return content;
            }
          },
        },
      ],
    }),
  ],
  optimization: {
    splitChunks: {
      cacheGroups: {
        // Share modules that are already needed by multiple lazy approval or
        // settings pages. Webpack groups them by their actual consuming routes.
        lazyUiShared: {
          chunks: isLazyUiChunk,
          minChunks: 2,
          minSize: 8000,
          priority: -5,
          reuseExistingChunk: true,
        },
        walletBase: sharedStartup(
          'wallet-base',
          ['background', 'ledgerHost', 'app', 'external'],
          32
        ),
        walletState: sharedStartup(
          'wallet-state',
          ['background', 'app', 'external'],
          31
        ),
        // These modules already load in all three runtimes. Share their code
        // across different export subsets while keeping state local.
        walletStartup: {
          ...sharedStartup(
            'wallet-state',
            ['background', 'app', 'external'],
            30
          ),
          test: /[\\/]source[\\/](?:state[\\/](?:vault(?:Global)?[\\/]index|vaultCache)|utils[\\/]smartAccount[\\/](?:contracts|deploymentMetadata))\.ts$/,
          usedExports: false,
        },
        // Prefer the page-only vendor group when it also matches. Share
        // the remaining worker and Ledger imports across export subsets.
        walletCore: {
          test: /[\\/]node_modules[\\/].+\.(?:[cm]?js|json)$/,
          chunks: (chunk) =>
            chunk.name === 'background' || chunk.name === 'ledgerHost',
          name: 'wallet-core',
          priority: 10,
          usedExports: false,
          minChunks: 2,
          enforce: true,
        },
        // The wallet pages and the Ledger host already load these same modules.
        // Share their packaged bytes while each page keeps its own runtime.
        walletPageVendors: {
          test: /[\\/]node_modules[\\/](?:i18next[\\/]dist[\\/]esm[\\/]i18next\.js$|ethers[\\/]lib\.esm[\\/]abi[\\/])/,
          chunks: (chunk) =>
            ['app', 'external', 'ledgerHost'].includes(chunk.name),
          name: 'wallet-page-vendors',
          priority: 20,
          usedExports: false,
          minChunks: 2,
          enforce: true,
        },
        // These exact modules are duplicated in both initial UI bundles.
        // Share that group between the pages; the worker keeps its static copy.
        uiSharedVendors: {
          test: /[\\/]node_modules[\\/](?:lodash[\\/]lodash\.js|jdenticon[\\/]dist[\\/]jdenticon-module\.mjs|react-router[\\/]dist[\\/](?:development|production)[\\/]chunk-[^\\/]+\.mjs)$/,
          chunks(chunk) {
            return (
              chunk.canBeInitial() &&
              [...chunk.groupsIterable].some(
                (group) => group.name === 'app' || group.name === 'external'
              )
            );
          },
          name: 'ui-shared-vendors',
          priority: 20,
          // Share these dependencies across both UI runtimes without
          // partitioning the group by per-entrypoint export usage.
          usedExports: false,
          minChunks: 2,
          enforce: true,
        },
        // Share TypeScript modules already loaded by both initial UI pages.
        // The worker and lazy hardware routes keep their own module graphs.
        uiSharedViews: {
          test: /[\\/]source[\\/].*\.tsx?$/,
          chunks(chunk) {
            return (
              chunk.canBeInitial() &&
              [...chunk.groupsIterable].some(
                (group) => group.name === 'app' || group.name === 'external'
              )
            );
          },
          name: 'ui-shared-views',
          priority: 20,
          usedExports: false,
          minChunks: 2,
          enforce: true,
        },
        // The native-safe passkey helper no longer eagerly imports the browser
        // smart-account barrel. Share the execution graph across its lazy UI
        // routes instead of packaging a separate copy for every approval page.
        smartAccountExecutionShared: {
          test(module) {
            const resource = (module.resource || '')
              .split(String.fromCharCode(92))
              .join('/');
            return (
              // Review routes share their fee controls without duplicating the
              // dialog in each lazy approval and settings page.
              /\/source\/pages\/(?:Send\/EditPriority|Settings\/SmartAccountFeeConfirmation)\.tsx$/.test(
                resource
              ) ||
              /\/source\/utils\/smartAccount\/(?:adapter|aggregate|authenticatorDispatch|authenticators|capabilities|custom|erc7739|execution|gas|guardianPolicy|index|modules|ownerSigningIntent|recovery|signature|slhDsaPurpose|templates|userOperationHash|validatorSignability|validatorSwitch)\.ts$/.test(
                resource
              ) ||
              /\/source\/utils\/(?:evmTransactionContext|smartAccountErrors|slhDsa\/constants)\.ts$/.test(
                resource
              ) ||
              /\/node_modules\/@sidhujag\/sysweb3-keyring\/cjs\/(?:transactions\/evm-envelope|evm-fees)\.js$/.test(
                resource
              ) ||
              /\/node_modules\/ethers\/lib\.esm\/(?:crypto\/(?:signature|signing-key)|constants\/hashes|transaction\/(?:address|transaction))\.js$/.test(
                resource
              ) ||
              /\/node_modules\/ethers\/node_modules\/@noble\/(?:curves\/esm\/(?:secp256k1|_shortw_utils|abstract\/(?:modular|utils|weierstrass|curve))|hashes\/esm\/(?:hmac|sha256|_sha2))\.js$/.test(
                resource
              )
            );
          },
          chunks: isLazyUiChunk,
          name: 'smart-account-execution-shared',
          // Different approval routes use different exports of the same graph.
          usedExports: false,
          minChunks: 2,
          enforce: true,
        },
        // Configuration and management screens share the same lazy command
        // helpers. Keep one UI copy without moving the worker's initial graph.
        smartAccountModuleCommands: {
          test: /[\\/]source[\\/]utils[\\/]smartAccount[\\/]moduleCommands\.ts$/,
          chunks: isLazyUiChunk,
          name: 'smart-account-module-commands',
          usedExports: false,
          minChunks: 2,
          enforce: true,
        },
        // Only UI locale imports reference this structure/restorer. Worker
        // notifications use their separate, small JSON projection above.
        localeCatalog: {
          test(module) {
            const resource = (module.resource || '')
              .split(String.fromCharCode(92))
              .join('/');
            return (
              resource.endsWith('/source/utils/restoreLocale.ts') ||
              resource.endsWith(
                '/source/assets/locales/en.json?localeStructure'
              ) ||
              resource.endsWith('/source/assets/locales/en.json?baseStructure')
            );
          },
          chunks: 'all',
          name: 'locale-catalog',
          enforce: true,
        },
        // The same installed Sentry curve/hash modules serve several lazy
        // paths. Share identical modules without aliasing dependency versions.
        sentryCryptoShared: {
          test(module, { chunkGraph }) {
            if (
              !/[\\/]node_modules[\\/]@sidhujag[\\/]sysweb3-sentry[\\/]node_modules[\\/]@noble[\\/]/.test(
                module.resource
              )
            )
              return false;
            // The initial worker already provides these hash modules when loading
            // Sentry. Forcing them into an async shared chunk duplicates their bytes.
            if (/[\\/]@noble[\\/]hashes[\\/]/.test(module.resource))
              return ![...chunkGraph.getModuleChunksIterable(module)].some(
                (chunk) => chunk.name === 'background'
              );
            return true;
          },
          chunks: 'async',
          // The background review preloads hashes. Keep the lazy signing
          // workers' curves and SLH implementation out of that warm chunk.
          name(module) {
            if (/[\\/]@noble[\\/]curves[\\/]/.test(module.resource))
              return 'sentry-curves';
            if (/[\\/]@noble[\\/]post-quantum[\\/]/.test(module.resource))
              return 'sentry-slh';
            return 'sentry-crypto-shared';
          },
          minChunks: 2,
          enforce: true,
        },
        // Share copies used by lazy account/approval routes. Initial worker
        // modules stay static, preserving its separate chunk policy.
        accountReview: {
          test: /[\\/]source[\\/](?:(?:components[\\/]AccountIdenticon|pages[\\/]Transactions[\\/]EncryptionReview)\.tsx|state[\\/]dapp[\\/]accountScope\.ts)$/,
          chunks: 'async',
          name: 'account-review',
          enforce: true,
        },
        // The direct signing route and Transactions barrel already duplicate
        // this page. Keep one lazy copy without moving initial worker modules.
        signingReview: {
          test: /[\\/]source[\\/]pages[\\/]Transactions[\\/]SignEth\.tsx$/,
          chunks: 'async',
          name: 'signing-review',
          minChunks: 2,
          enforce: true,
        },
        // Extract only modules already duplicated across lazy UI chunks.
        transactionDetails: {
          test: /[\\/]source[\\/](?:components[\\/](?:TransactionDetails[\\/]|TransactionOptions[\\/]TransactionOptionsMenu\.tsx$)|pages[\\/]Send[\\/]components[\\/])/,
          chunks: 'async',
          name: 'transaction-details',
          minChunks: 2,
          enforce: true,
        },
        // Share labels and exact amount formatting across Activity, Details and fee reviews.
        transactionDisplay: {
          test: /[\\/]source[\\/]utils[\\/](?:transactionDisplay|formatSyscoinValue|bigNumberString|syscoinAssetAmount)\.ts$/,
          chunks: 'async',
          name: 'transaction-display',
          minChunks: 2,
          enforce: true,
        },
        // Activity and Details share their lazy UTXO cache and replacement review.
        utxoHistoryDetails: {
          test: /[\\/]source[\\/](?:shared[\\/]utxoTransactionDetailCache\.ts|utils[\\/]requestPayloadBudget\.ts|pages[\\/]Home[\\/]Panel[\\/]components[\\/]Transactions[\\/]UTXO[\\/](?:utxoTransactionDetails\.ts|utxoReplacementNavigation\.ts|UtxoReplacementActions\.tsx))$/,
          chunks: 'async',
          name: 'utxo-history-details',
          minChunks: 2,
          enforce: true,
        },
        assetViews: {
          test: /[\\/]source[\\/](?:pages[\\/]Home[\\/]Panel[\\/]components[\\/](?:Assets[\\/]|Nfts[\\/]EvmNftsList\.tsx$)|utils[\\/]nftQuantity\.ts$)/,
          chunks: 'async',
          name: 'asset-views',
          minChunks: 2,
          enforce: true,
        },
        antdTypography: {
          test: /[\\/]node_modules[\\/]antd[\\/]es[\\/]typography[\\/]/,
          chunks: 'async',
          name: 'antd-typography',
          minChunks: 2,
          enforce: true,
        },
        qrCode: {
          test: /[\\/]node_modules[\\/]qrcode\.react[\\/]lib[\\/]esm[\\/]index\.js$/,
          chunks: 'async',
          name: 'qr-code',
          minChunks: 2,
          enforce: true,
        },
        transactionErrors: {
          test: /[\\/]source[\\/](?:shared[\\/]utxoSendErrors|utils[\\/](?:errorHandling|commonMethodSignatures|syscoinErrorSanitizer|utxoRateLimitFeedback|validations))\.ts$/,
          chunks: 'async',
          name: 'transaction-errors',
          minChunks: 2,
          enforce: true,
        },
        incrementalList: {
          test: /[\\/]source[\\/](?:hooks[\\/]useIncrementalList\.ts|components[\\/]Loading[\\/]ListLoadMore\.tsx)$/,
          chunks: 'async',
          name: 'incremental-list',
          minChunks: 2,
          enforce: true,
        },
        warningModals: {
          test: /[\\/]source[\\/]components[\\/]Modal[\\/]WarningBaseModal\.tsx$/,
          chunks: 'async',
          name: 'warning-modals',
          minChunks: 2,
          enforce: true,
        },
        accountBalance: {
          test: /[\\/]source[\\/]components[\\/]AccountBalance[\\/](?:index\.ts|LazyAccountBalance\.tsx)$/,
          chunks: 'async',
          name: 'account-balance',
          minChunks: 2,
          enforce: true,
        },
      },
      chunks(chunk) {
        // Other initial entries must opt in through a scoped cache group.
        return (
          chunk.name === 'app' ||
          chunk.name === 'vendor' ||
          chunk.name === 'sysweb3' ||
          chunk.name === 'external'
        );
      },
    },
  },
  // Performance hints
  performance: {
    hints: 'warning',
    maxEntrypointSize: 512000,
    maxAssetSize: 512000,
  },
};
