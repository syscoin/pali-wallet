/* eslint-disable @typescript-eslint/no-var-requires */

const CssMinimizerPlugin = require('css-minimizer-webpack-plugin');
const path = require('path');
const TerserPlugin = require('terser-webpack-plugin');
const { BundleAnalyzerPlugin } = require('webpack-bundle-analyzer');
const { WebpackManifestPlugin } = require('webpack-manifest-plugin');
const { merge } = require('webpack-merge');
const ZipPlugin = require('zip-webpack-plugin');

const { extensionBuildVersion } = require('./extensionBuildVersion.cjs');
const common = require('./webpack.common');

const { version } = extensionBuildVersion(
  process.env.NODE_ENV,
  require('../../package.json').version,
  process.env.PALI_CANARY_BUILD_NUMBER
);

const targetBrowser = process.env.TARGET_BROWSER || 'chrome';
const environment = process.env.NODE_ENV;
const preserveConsole =
  environment === 'canary' || process.env.PALI_DEBUG_CONSOLE === 'true';

module.exports = merge(common, {
  mode: 'production',
  devtool: false, // Disable source maps in production to reduce size

  optimization: {
    ...common.optimization,
    // Additional production optimizations
    usedExports: true,
    innerGraph: true,
    providedExports: true,
    concatenateModules: true,
    flagIncludedChunks: true,
    chunkIds: 'deterministic',
    moduleIds: 'deterministic',
    mangleExports: 'size',
    removeAvailableModules: true,
    removeEmptyChunks: true,
    mergeDuplicateChunks: true,

    // More aggressive minification
    minimize: true,
    minimizer: [
      new CssMinimizerPlugin(),
      new TerserPlugin({
        exclude: /assets[\\/]slh-dsa[\\/]slhdsa-sha2-128-24\.js$/,
        parallel: true,
        terserOptions: {
          parse: {
            ecma: 8,
          },
          compress: {
            ecma: 5,
            passes: 3,
            warnings: false,
            comparisons: false,
            inline: 2,
            drop_console: !preserveConsole,
            drop_debugger: true,
            pure_funcs: preserveConsole
              ? []
              : [
                  'console.log',
                  'console.info',
                  'console.debug',
                  'console.warn',
                ],
          },
          mangle: {
            safari10: true,
          },
          output: {
            ecma: 5,
            comments: false,
            // Supported browsers can parse UTF-8; escaping translations bloats chunks.
            ascii_only: false,
          },
        },
        extractComments: false,
      }),
    ],
  },

  plugins: [
    // Generate manifest for caching
    new WebpackManifestPlugin({
      // Build metadata is not shipped in the ZIP; keep it beside the analyzer report.
      fileName: `../${targetBrowser}-asset-manifest.json`,
      publicPath: '/',
      serialize: (manifest) => JSON.stringify(manifest),
      generate: (seed, files, entrypoints) => {
        const manifestFiles = files.reduce((manifest, file) => {
          manifest[file.name] = file.path;
          return manifest;
        }, seed);

        const entrypointFiles = entrypoints.app.filter(
          (fileName) => !fileName.endsWith('.map')
        );

        return {
          files: manifestFiles,
          entrypoints: entrypointFiles,
        };
      },
    }),

    new ZipPlugin({
      filename: `pali-wallet-${
        process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST === '1'
          ? 'regtest'
          : environment
      }-${targetBrowser}-${version}`,
      path: path.join(__dirname, '../../build'),
      extension: `${
        targetBrowser === 'opera'
          ? 'crx'
          : targetBrowser === 'firefox'
          ? 'xpi'
          : 'zip'
      }`,
    }),

    new BundleAnalyzerPlugin({
      analyzerMode: 'static',
      openAnalyzer: false,
      reportFilename: path.join(
        __dirname,
        '../../build',
        `${targetBrowser}-report.html`
      ),
    }),
  ],
});
