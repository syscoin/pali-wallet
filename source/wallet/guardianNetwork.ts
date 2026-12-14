import { CHAIN_IDS, EVM_NETWORK_DEFINITIONS } from '../shared/evmNetworks';

// Add the independent L2 block-zero hash only after the release deployment
// has been matched to the signed guest, tank and account manifest.
const genesisByChain: Readonly<Partial<Record<number, string>>> = {};

export function guardianNetwork() {
  const chain = CHAIN_IDS.ZKSYS_MAINNET;
  const genesis = genesisByChain[chain];
  const url = EVM_NETWORK_DEFINITIONS.find(
    ({ network }) => network.chainId === chain
  )?.network.url;
  if (!genesis || !url) return;
  let seq = 0;
  return {
    genesis,
    async request(method: string, params: unknown[]) {
      const id = ++seq;
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 20000);
      try {
        const response = await fetch(url, {
          method: 'POST',
          credentials: 'omit',
          redirect: 'error',
          signal: abort.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        });
        if (response.ok) {
          const body = await response.json();
          if (
            body?.id === id &&
            body.jsonrpc === '2.0' &&
            !body.error &&
            Object.prototype.hasOwnProperty.call(body, 'result')
          )
            return body.result;
        }
        throw Error('Could not verify the zkSYS response.');
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
