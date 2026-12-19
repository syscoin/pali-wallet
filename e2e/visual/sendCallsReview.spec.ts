import { expect, test } from '@playwright/test';
import { createHash } from 'crypto';
import { Interface } from 'ethers';
import fs from 'fs';
import http from 'http';
import path from 'path';

import { E2E_CONFIG } from '../harness/config';
import {
  createIsolatedVaultFixture,
  installIsolatedVaultRoutes,
} from '../harness/isolatedVaultFixture';
import { PaliWallet } from '../harness/pali';
import {
  approve,
  extensionEvidence,
  rpcObservation,
  settle,
  startRequest,
} from '../harness/testDappConformance';
import {
  startUtxoFixtureServer,
  UTXO_FIXTURE_SEED,
} from '../harness/utxoFixture';

const ORIGIN = `https://${'batch-review-'.repeat(4)}synthetic.invalid`;
const CONTRACT = `0x${'22'.repeat(20)}`;
const RECIPIENT = `0x${'33'.repeat(20)}`;
const UNKNOWN_DATA = new Interface([
  'function ordinaryBatchMessage(bytes32 value)',
]).encodeFunctionData('ordinaryBatchMessage', [`0x${'a5'.repeat(32)}`]);
const KNOWN_DATA = new Interface([
  'function transfer(address to,uint256 amount)',
]).encodeFunctionData('transfer', [RECIPIENT, '17']);
const CALLS = [
  { to: CONTRACT, value: '0x1', data: UNKNOWN_DATA },
  { to: CONTRACT, value: '0x2', data: KNOWN_DATA },
];

const sourceHashes = () =>
  Object.fromEntries(
    [
      __filename,
      path.resolve(
        __dirname,
        '../../source/scripts/Background/controllers/message-handler/request-pipeline.ts'
      ),
      path.resolve(__dirname, '../harness/isolatedVaultFixture.ts'),
    ].map((file) => [
      path.basename(file),
      createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
    ])
  );

test('known and unknown batch calldata cannot prompt or sign before or after origin approval', async ({}, info) => {
  expect(info.config.workers).toBe(1);
  const extensionPath = process.env.PALI_TEST_DAPP_EXTENSION_PATH;
  expect(extensionPath).toBeTruthy();
  expect(path.isAbsolute(extensionPath!)).toBe(true);
  expect(process.env.PALI_TEST_DAPP_REVISION).toMatch(/^[a-f0-9]{40}$/);
  const runtime = extensionEvidence();
  const sources = sourceHashes();
  const previous = { ...E2E_CONFIG };
  const fixture = createIsolatedVaultFixture();
  const server = await startUtxoFixtureServer();
  Object.assign(E2E_CONFIG, {
    extensionPath,
    seedPhrase: UTXO_FIXTURE_SEED,
    password: 'SendCallsReviewSynthetic!2026',
    rpcUrl: server.url,
  });
  let wallet: PaliWallet | undefined;
  let status: 'passed' | 'failed' = 'failed';
  const errors: string[] = [];
  const forbiddenWrites: string[] = [];
  const observations: unknown[] = [];
  try {
    wallet = await PaliWallet.launch('send-calls-review', {
      offlineHttpProxy: server.url,
      viewport: { width: 400, height: 620 },
    });
    for (const page of wallet.context.pages())
      page.on('pageerror', (error) => errors.push(error.message));
    wallet.context.on('page', (page) =>
      page.on('pageerror', (error) => errors.push(error.message))
    );
    const routes = await installIsolatedVaultRoutes(
      wallet.context,
      fixture,
      server.url
    );
    // Reuse the existing inert local fixture document. Only its served origin
    // changes, so the real runtime sender supplies a long origin to the UI.
    // This request is to the explicitly started loopback server, never public.
    // APIRequestContext shares the browser's deny proxy and tunnels even this
    // fixture read. Fetch the exact started loopback document directly instead;
    // the browser's launch-time proxy and route fences remain unchanged.
    const documentBody = await new Promise<string>((resolve, reject) => {
      const request = http.get(`${server.url}/`, (response) => {
        if (
          response.statusCode !== 200 ||
          !response.headers['content-type']?.includes('text/html')
        ) {
          response.resume();
          reject(new Error('Local fixture document unavailable'));
          return;
        }
        const chunks: Buffer[] = [];
        response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        response.on('end', () =>
          resolve(Buffer.concat(chunks).toString('utf8'))
        );
        response.on('error', reject);
      });
      request.on('error', reject);
    });
    await wallet.context.route(`${ORIGIN}/`, async (route) => {
      expect(route.request().method()).toBe('GET');
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: documentBody,
      });
    });
    // Review must never enter a sender. Retain the lower fixture's unknown-IO
    // fence while recording any attempted signing/broadcast RPC independently.
    await wallet.context.route('**/*', async (route) => {
      const request = route.request();
      let payload: any;
      try {
        payload = request.postDataJSON();
      } catch {
        /* The document and read-only REST are handled by existing fixtures. */
      }
      const calls = Array.isArray(payload) ? payload : [payload];
      const writes = calls.filter((call) =>
        /^(?:eth_send|eth_sign|personal_|wallet_send|sys_sign|sendrawtransaction)/i.test(
          call?.method || ''
        )
      );
      if (writes.length || /\/sendtx(?:\/|$)/i.test(request.url())) {
        forbiddenWrites.push(
          `${request.url()}:${writes.map((call) => call.method).join(',')}`
        );
        return route.abort('blockedbyclient');
      }
      return route.fallback();
    });
    await wallet.step(
      'onboard a disposable wallet and select EVM through ordinary UI',
      async () => {
        await wallet!.importSeedAndCreatePassword();
        await wallet!.switchNetwork('Syscoin NEVM Testnet', 'EVM');
        await wallet!.ensureOnHome();
      }
    );
    const selection = await wallet.page.evaluate(async () => {
      const state = await chrome.runtime.sendMessage({
        type: 'getCurrentState',
      });
      const ref = state.vault.activeAccount;
      return {
        address: state.vault.accounts[ref.type][ref.id].address,
        type: ref.type,
        chainId: state.vault.activeNetwork.chainId,
        currency: state.vault.activeNetwork.currency,
        isBitcoinBased: state.vault.isBitcoinBased,
      };
    });
    expect(selection.type).toBe('HDAccount');
    expect(selection.isBitcoinBased).toBe(false);
    expect(selection.chainId).toBe(5700);
    expect(selection.address.toLowerCase()).toBe(
      fixture.evmAddresses[0].toLowerCase()
    );
    await wallet.page.goto('about:blank');
    const dapp = await wallet.context.newPage();
    await dapp.goto(`${ORIGIN}/`);
    await dapp.waitForFunction(() => Boolean((window as any).pali));
    const actualOrigin = new URL(dapp.url()).origin;
    expect(actualOrigin).toBe(ORIGIN);
    const refuse = async (connected: boolean) => {
      const opened: string[] = [];
      const track = () => opened.push('page');
      wallet!.context.on('page', track);
      try {
        const params = [
          {
            version: '2.0.0',
            chainId: '0x1644',
            from: selection.address,
            atomicRequired: false,
            calls: CALLS,
          },
        ];
        const request = await startRequest(dapp, 'wallet_sendCalls', params);
        const result = await settle(dapp, request);
        expect(result.error?.code).toBe(4200);
        expect(result.result).toBeUndefined();
        expect(opened).toEqual([]);
        const observation = await rpcObservation(dapp, request);
        expect(observation.params).toEqual(params);
        expect(observation.method).toBe('wallet_sendCalls');
        observations.push({ connected, observation });
      } finally {
        wallet!.context.off('page', track);
      }
    };
    await refuse(false);
    const connected = await wallet.step(
      'connect the actual injected provider at the synthetic origin',
      async (capture) =>
        approve(
          wallet!.context,
          dapp,
          await startRequest(dapp, 'eth_requestAccounts'),
          capture
        )
    );
    expect(connected.error).toBeUndefined();
    expect(
      connected.result.map((address: string) => address.toLowerCase())
    ).toEqual([selection.address.toLowerCase()]);
    await refuse(true);
    expect(errors).toEqual([]);
    expect(forbiddenWrites).toEqual([]);
    expect(routes.deniedWrites).toEqual([]);
    expect(extensionEvidence()).toEqual(runtime);
    expect(sourceHashes()).toEqual(sources);
    await info.attach('send-calls-review-observations', {
      body: JSON.stringify(
        {
          runtime,
          sources,
          documentSha256: createHash('sha256')
            .update(documentBody)
            .digest('hex'),
          actualOrigin,
          calls: CALLS,
          observations,
          fixtureReads: routes.reads,
          forbiddenWrites,
          controllerStateReplaced: false,
          controllerResultsReplaced: false,
          signingApproved: false,
        },
        null,
        2
      ),
      contentType: 'application/json',
    });
    status = 'passed';
  } finally {
    try {
      await wallet?.dispose(status);
    } finally {
      try {
        await server.close();
      } finally {
        Object.assign(E2E_CONFIG, previous);
      }
    }
  }
});
