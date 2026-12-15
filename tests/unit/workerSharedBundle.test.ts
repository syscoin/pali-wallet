import fs from 'fs';
import os from 'os';
import path from 'path';
import { createContext, runInContext } from 'vm';
import webpack from 'webpack';

import { MV2_OPTIONS, MV3_OPTIONS } from '../../source/config/consts';
import common from '../../source/config/webpack.common';

test.each(['import-scripts', 'jsonp'])(
  'initial wallet factories keep %s startup synchronous and isolated',
  async (chunkLoading) => {
    const dir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'pali-wallet-chunk-'))
    );
    try {
      const worker = chunkLoading === 'import-scripts';
      const output = path.join(dir, 'build');
      const write = (file: string, text: string) => {
        const name = path.join(dir, file);
        fs.mkdirSync(path.dirname(name), { recursive: true });
        fs.writeFileSync(name, text);
        return name;
      };
      write('node_modules/base/index.js', 'module.exports = {count: 0};');
      write('node_modules/core/index.js', 'self.core = true;');
      write('node_modules/state/index.js', 'self.state = true;');
      write('node_modules/device/index.js', 'self.device = true');
      write('warm.js', 'self.warm = true');
      write(
        'source/state/vault/index.ts',
        "let count = 0; export const view = () => 'page-' + ++count; export const read = () => 'worker-' + ++count;"
      );
      const vault = (action: 'read' | 'view') =>
        `import { ${action} } from './source/state/vault/index.ts'; self.vault = ${action}();`;
      const use = "self.result = ++require('base').count;";
      const state = "require('state');";
      const core = "require('core');";
      const background = write(
        'background.js',
        use +
          state +
          vault('read') +
          core +
          (worker
            ? "void import(/* webpackChunkName: 'warm' */ './warm');"
            : '')
      );
      const pageModule = 'i18next/dist/esm/i18next.js';
      write('node_modules/' + pageModule, 'self.translated = true;');
      const pageUse = use + "require('" + pageModule + "');";
      const ledgerHost = write(
        'ledger.js',
        pageUse + core + "require('device');"
      );
      const app = write('app.js', pageUse + state + vault('view'));
      const external = write('external.js', pageUse + state + vault('view'));
      const {
        walletBase,
        walletState,
        walletStartup,
        walletCore,
        walletPageVendors,
      } = common.optimization.splitChunks.cacheGroups;
      await new Promise<void>((resolve, reject) =>
        webpack(
          {
            mode: 'production',
            context: dir,
            entry: {
              background: { import: background, chunkLoading },
              ledgerHost,
              app,
              external,
            },
            output: { filename: common.output.filename, path: output },
            optimization: {
              splitChunks: {
                cacheGroups: {
                  walletBase,
                  walletState,
                  walletStartup,
                  walletCore,
                  walletPageVendors,
                },
              },
              minimize: false,
            },
            plugins: common.plugins.filter(
              (plugin: any) =>
                plugin.name === 'synchronousWorkerStartup' ||
                plugin.userOptions?.filename === 'ledger.html'
            ),
          },
          (err, stats) => {
            if (err || !stats || stats.hasErrors())
              reject(
                err || new Error(stats?.toString({ all: false, errors: true }))
              );
            else resolve();
          }
        )
      );
      const files = (file: string) =>
        fs.readFileSync(path.join(output, file), 'utf8');
      const base = 'js/wallet-base.bundle.js';
      const walletStateFile = 'js/wallet-state.bundle.js';
      const shared = 'js/wallet-core.bundle.js';
      const vendors = 'js/wallet-page-vendors.bundle.js';
      expect(files(shared)).not.toContain('self.device');
      const bg = MV3_OPTIONS.background.service_worker;
      const calls: string[] = [];
      const context = createContext({
        location: 'chrome-extension://test/' + bg,
        importScripts(url: string) {
          const file = new URL(url).pathname.slice(1);
          calls.push(file);
          runInContext(files(file), context);
        },
      });
      context.self = context;
      for (const file of worker ? [bg] : MV2_OPTIONS.background.scripts)
        runInContext(files(file), context);
      // A promise-delayed entry would defer listener setup and warm imports.
      const synchronousResult = context.result;
      await Promise.resolve();
      expect(synchronousResult).toBe(1);
      expect(context.device).toBeUndefined();
      expect(context.state).toBe(true);
      expect(context.vault).toBe('worker-1');
      expect(files(walletStateFile)).toContain('worker-');
      expect(files(walletStateFile)).toContain('page-');
      expect(context.core).toBe(true);
      expect(context.translated).toBeUndefined();
      if (worker) {
        expect(calls.slice(0, 3).sort()).toEqual([
          base,
          shared,
          walletStateFile,
        ]);
        expect(calls.slice(3)).toEqual(['js/warm.bundle.js']);
      }
      for (const name of ['app', 'external']) {
        const ordinary = createContext({});
        ordinary.self = ordinary;
        for (const file of [
          base,
          walletStateFile,
          vendors,
          'js/' + name + '.bundle.js',
        ])
          runInContext(files(file), ordinary);
        expect(ordinary.translated).toBe(true);
        expect(ordinary.state).toBe(true);
        expect(ordinary.vault).toBe('page-1');
        expect(ordinary.core).toBeUndefined();
        expect(ordinary.result).toBe(1);
        expect(ordinary.device).toBeUndefined();
      }
      const page = createContext({});
      page.self = page;
      const scripts = [
        ...files('ledger.html').matchAll(/src="(js\/[^"]+.js)"/g),
      ].map((m) => m[1]);
      expect(scripts.slice(0, -1).sort()).toEqual([base, shared, vendors]);
      expect(scripts.at(-1)).toBe('js/ledgerHost.bundle.js');
      for (const file of scripts) runInContext(files(file), page);
      expect(page.result).toBe(1);
      expect(page.vault).toBeUndefined();
      expect(page.translated).toBe(true);
      expect(page.core).toBe(true);
      expect(page.state).toBeUndefined();
      expect(page.device).toBe(true);
      expect(context.device).toBeUndefined();
    } finally {
      fs.rmSync(dir, { force: true, recursive: true });
    }
  }
);
