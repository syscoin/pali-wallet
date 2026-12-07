// Package the isolated, offline Sentry signing worker for iOS and Android.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const webpack = require('webpack');
const TerserPlugin = require('terser-webpack-plugin');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'source/scripts/sentryCrypto');
const destination = path.join(
  root,
  'apps/mobile/modules/pali-sentry-crypto/generated'
);
const digest = (bytes) =>
  crypto.createHash('sha256').update(bytes).digest('hex');

async function build() {
  const { readQualificationSdkPin, verifyInstalledQualificationSdk } = require('../apps/mobile/scripts/qualification-sdk.cjs');
  verifyInstalledQualificationSdk(root, readQualificationSdkPin(root));
  const stage = await fs.mkdtemp(
    path.join(path.dirname(destination), '.sentry-package-')
  );
  const packageRoot = path.join(stage, 'package');
  const output = path.join(packageRoot, 'pali-sentry-crypto');
  try {
    const config = {
      mode: 'production',
      target: ['web', 'es2020'],
      entry: path.join(source, 'nativeEntry.ts'),
      output: {
        path: output,
        filename: 'host.js',
        chunkFilename: '[name].js',
        publicPath: 'auto',
        clean: true,
      },
      devtool: false,
      resolve: {
        extensions: ['.ts', '.js', '.json'],
        alias: {
          utils: path.join(root, 'source/utils'),
          scripts: path.join(root, 'source/scripts'),
        },
        fallback: { crypto: false, fs: false, path: false },
      },
      module: {
        rules: [
          {
            test: /\.ts$/,
            exclude: /node_modules/,
            use: {
              loader: require.resolve('babel-loader'),
              options: {
                babelrc: false,
                configFile: false,
                presets: [
                  [
                    require.resolve('@babel/preset-typescript'),
                    { allowDeclareFields: true },
                  ],
                ],
              },
            },
          },
        ],
      },
      optimization: {
        splitChunks: false,
        runtimeChunk: false,
        // Preserve dependency notices inline, without per-chunk license assets
        // expanding the native host's fixed manifest entry budget.
        minimizer: [new TerserPlugin({
          extractComments: false,
          terserOptions: { format: { comments: /@license|@preserve|^!/ } },
        })],
      },
      // The Sentry worker uses a fixed entry in the pinned package.
      // Keep lazy SDK crypto chunks within the native manifest's existing cap.
      plugins: [new webpack.optimize.LimitChunkCountPlugin({ maxChunks: 8 })],
      performance: false,
    };
    const compiler = webpack(config);
    await new Promise((resolve, reject) =>
      compiler.run((error, stats) => {
        compiler.close((closeError) => {
          if (error || closeError || stats?.hasErrors())
            reject(
              error ||
                closeError ||
                new Error(stats.toString({ all: false, errors: true }))
            );
          else resolve();
        });
      })
    );
    await fs.writeFile(
      path.join(output, 'index.html'),
      '<!doctype html><meta charset="utf-8"><script src="host.js"></script>'
    );
    const manifest = {};
    async function collect(directory) {
      for (const entry of await fs.readdir(directory, {
        withFileTypes: true,
      })) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          await collect(file);
          continue;
        }
        if (!entry.isFile()) throw new Error('Unexpected Sentry package entry');
        const name = path.relative(output, file).split(path.sep).join('/');
        const bytes = await fs.readFile(file);
        const mime = name.endsWith('.html')
          ? 'text/html'
          : name.endsWith('.js')
          ? 'text/javascript'
          : 'application/octet-stream';
        manifest[name] = { bytes: bytes.length, sha256: digest(bytes), mime };
      }
    }
    await collect(output);
    if (Object.keys(manifest).length > 16)
      throw new Error('Sentry package entry limit exceeded');
    await fs.writeFile(
      path.join(output, 'sentry-assets.json'),
      JSON.stringify(manifest, null, 2) + '\n'
    );
    // Only replace this script's generated package after compilation and all pin checks succeed.
    const old = await fs.lstat(destination).catch(() => undefined);
    if (old?.isSymbolicLink())
      throw new Error('Generated package cannot be a symlink');
    const previous = path.join(stage, 'previous');
    if (old) await fs.rename(destination, previous);
    try {
      await fs.rename(packageRoot, destination);
    } catch (error) {
      if (old) await fs.rename(previous, destination);
      throw error;
    }
    process.stdout.write(
      'Bundled Sentry signing worker packaged\n'
    );
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}

if (require.main === module) {
  build().catch(() => {
    process.stderr.write('Sentry worker packaging failed\n');
    process.exitCode = 1;
  });
}
