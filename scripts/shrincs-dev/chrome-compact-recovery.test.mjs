import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { chromium } from '@playwright/test';
import webpack from 'webpack';

const require = createRequire(import.meta.url);
const here = dirname(import.meta.filename);
const config = require('../../source/config/webpack.common.js');

async function buildWorker(directory) {
  const compiler = webpack({
    mode: 'production',
    target: 'webworker',
    devtool: false,
    entry: join(here, 'chrome-compact-recovery.worker.js'),
    output: { path: directory, filename: 'worker.js' },
    resolve: config.resolve,
    module: {
      rules: config.module.rules.filter(
        (rule) => rule.loader === 'babel-loader' || rule.parser
      ),
    },
    plugins: config.plugins.filter((plugin) =>
      [
        'ProvidePlugin',
        'DefinePlugin',
        'NodePolyfillPlugin',
        'IgnorePlugin',
      ].includes(plugin.constructor.name)
    ),
    optimization: { minimize: false },
    performance: { hints: false },
  });
  try {
    const stats = await new Promise((resolve, reject) =>
      compiler.run((err, value) => (err ? reject(err) : resolve(value)))
    );
    if (stats.hasErrors())
      throw Error(stats.toString({ all: false, errors: true }));
  } finally {
    await new Promise((resolve) => compiler.close(resolve));
  }
  await writeFile(
    join(directory, 'manifest.json'),
    JSON.stringify({
      manifest_version: 3,
      name: 'Offline SYS recovery regression',
      version: '1.0',
      background: { service_worker: 'worker.js' },
      permissions: ['storage'],
      content_security_policy: {
        extension_pages:
          "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
      },
    })
  );
}

// Each call starts an entirely new Chromium process. The temporary Chrome profile is the only shared state.
async function runInNewBrowser(extension, profile, phase) {
  const browser = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      '--disable-background-networking',
      '--proxy-server=127.0.0.1:9',
    ],
  });
  try {
    const worker =
      browser.serviceWorkers()[0] ??
      (await browser.waitForEvent('serviceworker'));
    return await worker.evaluate((phase) => self.runRecovery(phase), phase);
  } finally {
    await browser.close();
  }
}

test(
  'a cold Chromium restart resumes SYS history past transaction 32 and reviews and signs the full restored MAX',
  { timeout: 180000 },
  async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'pali-restored-sys-max-'));
    try {
      const extension = join(tmp, 'mv3'),
        profile = join(tmp, 'profile');
      await mkdir(extension);
      await buildWorker(extension);
      const start = await runInNewBrowser(extension, profile, 'begin');
      assert.equal(start.pending, true);
      assert.equal(start.fetched, 32);
      assert.equal(start.includesLast, false);
      const done = await runInNewBrowser(extension, profile, 'resume');
      assert.notEqual(done.boot, start.boot);
      assert.equal(done.rescannedAll, false);
      assert.deepEqual(done.balance, {
        confirmedUnits: '250000',
        pendingDeltaUnits: '0',
      });
      assert.equal(BigInt(Math.round(Number(done.gross) * 1e8)), 250000n);
      assert.ok(done.feeUnits > 0);
      assert.equal(BigInt(done.sent) + BigInt(done.feeUnits), 250000n);
      assert.equal(done.inputCount, 1);
      assert.equal(done.spent, true);
      assert.equal(done.witness, 5777);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }
);
