import type { BrowserContext, Request } from '@playwright/test';

// Fixed chain identities for the offline Blockbook registration fixtures.
const genesis = {
  Bitcoin: '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f',
  Litecoin: '12a765e31ffd4059bada1e25190f6e98c99d9714d334efa41a195a7e7e04bfe2',
  Syscoin: '0000022642db0346b6e01c2a397471f4f12e65d4f4251ec96c1f85367a61a7ab',
};

export const blockbookRegistrationProof = (coin: keyof typeof genesis) =>
  new Map<string, unknown>([
    [
      '/api/v2/',
      {
        blockbook: { coin, inSync: true, bestHeight: 1 },
        backend: { chain: 'main', blocks: 1 },
      },
    ],
    ['/api/v2/block-index/0', { blockHash: genesis[coin] }],
  ]);

// The response reader can cancel its stream after receiving the result.
// A URL match by itself must never excuse an offline network failure.
const answeredImports = new WeakSet<Request>();
export function isAnsweredImportAbort(request: Request) {
  return (
    request.failure()?.errorText === 'net::ERR_ABORTED' &&
    answeredImports.has(request)
  );
}

// Import probes the default HD account before these journeys select a network.
// Leave all later reads, including explicit network checks, to the scenario.
export async function installImportStatus(context: BrowserContext) {
  let probe: Request | undefined;
  context.on('response', (response) => {
    if (probe && response.request() === probe && response.status() === 200)
      answeredImports.add(probe);
  });
  await context.route(
    'https://blockbook.syscoin.org/api/v2/',
    async (route, request) => {
      if (request.method() !== 'GET' || request.postData() !== null)
        return route.fallback();
      probe = request;
      await route.fulfill({
        headers: {
          'access-control-allow-origin': '*',
          'cache-control': 'no-store',
        },
        json: blockbookRegistrationProof('Syscoin').get('/api/v2/'),
      });
    },
    { times: 1 }
  );
}
