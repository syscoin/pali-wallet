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
      write('node_modules/both/index.js', 'module.exports = {count: 0};');
      write('node_modules/device/index.js', 'self.device = true');
      write('warm.js', 'self.warm = true');
      const use = "self.result = ++require('both').count;";
      const background = write(
        'background.js',
        use +
          (worker
            ? "void import(/* webpackChunkName: 'warm' */ './warm');"
            : '')
      );
      const pageModule = 'i18next/dist/esm/i18next.js';
      write('node_modules/' + pageModule, 'self.translated = true;');
      const pageUse = use + "require('" + pageModule + "');";
      const ledgerHost = write('ledger.js', pageUse + "require('device');");
      const app = write('app.js', pageUse);
      const { walletCore, walletPageVendors } =
        common.optimization.splitChunks.cacheGroups;
      await new Promise<void>((resolve, reject) =>
        webpack(
          {
            mode: 'production',
            context: dir,
            entry: {
              background: { import: background, chunkLoading },
              ledgerHost,
              app,
            },
            output: { filename: common.output.filename, path: output },
            optimization: {
              splitChunks: { cacheGroups: { walletCore, walletPageVendors } },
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
      if (worker) expect(calls).toEqual([shared, 'js/warm.bundle.js']);
      const ordinary = createContext({});
      ordinary.self = ordinary;
      runInContext(files(vendors), ordinary);
      runInContext(files('js/app.bundle.js'), ordinary);
      expect(ordinary.result).toBe(1);
      expect(ordinary.device).toBeUndefined();
      const page = createContext({});
      page.self = page;
      const scripts = [
        ...files('ledger.html').matchAll(/src="(js\/[^"]+.js)"/g),
      ].map((m) => m[1]);
      expect(scripts.slice(0, -1).sort()).toEqual([shared, vendors]);
      expect(scripts.at(-1)).toBe('js/ledgerHost.bundle.js');
      for (const file of scripts) runInContext(files(file), page);
      expect(page.result).toBe(1);
      expect(page.translated).toBe(true);
      expect(page.device).toBe(true);
      expect(context.device).toBeUndefined();
    } finally {
      fs.rmSync(dir, { force: true, recursive: true });
    }
  }
);
