#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-var-requires */
// Run against an unpacked production ZIP: node scripts/check-bundle-size.js <directory>
const { createHash } = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const directory = path.resolve(process.argv[2] || 'build/chrome');
const budget = {
  app: 1600000,
  external: 1600000,
  // Include the worker's synchronous imports and all warm chunks.
  background: 4200000,
  walletCore: 1500000,
  contentScript: 16000,
  // The isolated device page loads only when a Ledger operation is requested.
  ledgerHost: 2650000,
  // The background and Ledger window share code but keep separate runtimes.
  package: 9000000,
};
const allFiles = (root) =>
  fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(root, entry.name);
    return entry.isDirectory() ? allFiles(file) : [file];
  });
const size = (files) =>
  [...new Set(files)].reduce((sum, file) => sum + fs.statSync(file).size, 0);
const pageScripts = (name) => {
  const html = fs.readFileSync(path.join(directory, `${name}.html`), 'utf8');
  return [...html.matchAll(/<script\b[^>]*\bsrc=["']?([^\s"'>]+)/g)].map(
    ([, source]) => path.join(directory, source.split('?')[0])
  );
};
// Either program can also load from lazy chunks with build-dependent names.
const guardian = path.join(directory, 'js/guardian-hd.bundle.js');
const background = path.join(directory, 'js/background.bundle.js');
const bundles = allFiles(path.join(directory, 'js'))
  .filter((file) => file.endsWith('.js'))
  .map((file) => [file, fs.readFileSync(file, 'utf8')]);
for (const asset of ['shrincs.wasm', 'sentry-shrincs.wasm']) {
  const loaders = bundles.filter(([, js]) => js.includes(`/assets/${asset}`));
  const bytes = fs.readFileSync(path.join(directory, 'assets', asset));
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (
    !WebAssembly.validate(bytes) ||
    !loaders.length ||
    (asset === 'shrincs.wasm' &&
      !loaders.some(([file]) => file === guardian)) ||
    !loaders.every(([, js]) => js.includes(digest))
  )
    throw new Error(`Invalid or mismatched program: ${asset}`);
}
const base = path.join(directory, 'js/wallet-base.bundle.js');
const state = path.join(directory, 'js/wallet-state.bundle.js');
const core = path.join(directory, 'js/wallet-core.bundle.js');
const scripts = {
  app: pageScripts('app'),
  external: pageScripts('external'),
  walletCore: [core],
  background: [
    base,
    state,
    core,
    background,
    guardian,
    // This packaged recovery chunk is preloaded when the worker evaluates.
    // Include it in startup cost, even though webpack emits a separate file.
    ...[
      'js/trezor-connect.bundle.js',
      'js/wallet-recovery.bundle.js',
      'js/smart-account.bundle.js',
      'js/sentry-controller.bundle.js',
      'js/sentry-sdk.bundle.js',
      // Required by the Sentry SDK's evaluation-time preload when present.
      'js/sentry-crypto-shared.bundle.js',
      'js/sentry-wallet-authority.bundle.js',
    ]
      .map((file) => path.join(directory, file))
      .filter((file) => fs.existsSync(file)),
  ],
  contentScript: [path.join(directory, 'js/contentScript.bundle.js')],
  ledgerHost: pageScripts('ledger'),
};
for (const name of ['app', 'external', 'ledgerHost']) {
  const files = scripts[name];
  const entry = files.indexOf(
    path.join(directory, 'js/' + name + '.bundle.js')
  );
  const ledger = name === 'ledgerHost';
  for (const file of [base, ledger ? core : state]) {
    const index = files.indexOf(file);
    if (index < 0 || index >= entry || index !== files.lastIndexOf(file))
      throw new Error('Unexpected shared script order for ' + name);
  }
  if (files.includes(ledger ? state : core))
    throw new Error('Unexpected shared script for ' + name);
}
const report = Object.fromEntries(
  Object.entries(scripts).map(([name, files]) => [
    name,
    {
      bytes: size(files),
      gzipBytes: files.reduce(
        (sum, file) => sum + zlib.gzipSync(fs.readFileSync(file)).length,
        0
      ),
      budgetBytes: budget[name],
    },
  ])
);
report.package = {
  bytes: size(allFiles(directory)),
  budgetBytes: budget.package,
};
console.log(JSON.stringify(report, null, 2));
const exceeded = Object.entries(report).filter(
  ([, value]) => value.bytes > value.budgetBytes
);
if (exceeded.length) {
  console.error(
    `Bundle budgets exceeded: ${exceeded.map(([name]) => name).join(', ')}`
  );
  process.exitCode = 1;
}
