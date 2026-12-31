import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';

// Load a private copy of just the site policy and its two registration tables.
// Other tests in this process must continue to see the dormant public networks.
export async function frameSiteController() {
  const scope = '?test-frame-registrations';
  const hook = registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context);
      if (context.parentURL?.endsWith(scope) &&
          /\/(frameSession|frameSite|frameBatch|nevmFrameNetwork|guardianNetworkConfig)\.ts$/.test(result.url))
        return { ...result, url:result.url + scope };
      return result;
    },
    load(url, context, next) {
      if (!url.endsWith(scope) || !/(nevmFrameNetwork|guardianNetworkConfig)\.ts\?/.test(url))
        return next(url, context);
      const source = readFileSync(new URL(url), 'utf8');
      const table = [57, 5700].map(chainId => ({chainId, enabled: true, genesisHash:'0x' + '13'.repeat(32)}));
      const installed = source
        .replace('const walletDeployments: readonly WalletDeployment[] = [];', 'const walletDeployments = ' + JSON.stringify(table) + ';')
        .replace('const genesisByChain: Readonly<Partial<Record<number, string>>> = {};', 'const genesisByChain = {5757:"0x' + '23'.repeat(32) + '"};');
      if (source === installed) throw Error('Review the selected test registration');
      return { shortCircuit:true, format:'module-typescript', source:installed };
    },
  });
  try {
    const url = new URL('../../src/connections/controller.ts' + scope, import.meta.url);
    return (await import(url.href) as typeof import('../../src/connections/controller.ts')).NativeConnectionsController;
  } finally { hook.deregister(); }
}
