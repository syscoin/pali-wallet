import { expect, test } from '@playwright/test';
import { Transaction } from 'ethers/transaction';

import en from '../../source/assets/locales/en.json';
import { E2E_CONFIG } from '../harness/config';
import {
  createIsolatedVaultFixture,
  installIsolatedVaultRoutes,
  isolatedVaultEvmResult,
} from '../harness/isolatedVaultFixture';
import { PaliWallet } from '../harness/pali';
import {
  startUtxoFixtureServer,
  UTXO_FIXTURE_SEED,
} from '../harness/utxoFixture';

test('an unconfirmed signed send stays visible without a second broadcast at 320px', async ({}, info) => {
  test.setTimeout(90_000);
  const previous = { ...E2E_CONFIG };
  const server = await startUtxoFixtureServer();
  const fixture = createIsolatedVaultFixture();
  const [payer, recipient] = fixture.evmAddresses;
  const posts: Transaction[] = [];
  Object.assign(E2E_CONFIG, {
    seedPhrase: UTXO_FIXTURE_SEED,
    password: 'ActivitySpeedUpSynthetic!2026',
    rpcUrl: server.url,
  });
  let wallet: PaliWallet | undefined;
  let status: 'passed' | 'failed' = 'failed';
  try {
    wallet = await PaliWallet.launch('activity-speed-up-320', {
      offlineHttpProxy: server.url,
      viewport: { width: 320, height: 620 },
      recordVideo: false,
    });
    const routes = await installIsolatedVaultRoutes(
      wallet.context,
      fixture,
      server.url
    );
    await wallet.context.route('https://rpc.tanenbaum.io/', async (route) => {
      const request = route.request();
      if (request.method() !== 'POST') return route.fallback();
      const payload = request.postDataJSON();
      const calls = Array.isArray(payload) ? payload : [payload];
      if (calls.length === 1 && calls[0]?.method === 'eth_sendRawTransaction') {
        const { params } = calls[0];
        expect(params).toHaveLength(1);
        const signed = Transaction.from(params[0]);
        expect(signed.from).toBe(payer);
        expect(signed.chainId.toString()).toBe('5700');
        posts.push(signed);
        return route.abort('failed');
      }
      const responses = new Map<string, string | null>([
        ['eth_getBalance', '0xde0b6b3a7640000'],
        ['eth_getTransactionReceipt', null],
        ['eth_getTransactionByHash', null],
        ['eth_estimateGas', '0x5208'],
      ]);
      const replies = calls.map((call) => ({
        jsonrpc: '2.0',
        id: call.id,
        result: responses.has(call.method)
          ? responses.get(call.method)
          : isolatedVaultEvmResult(call.method),
      }));
      if (replies.some((reply) => reply.result === undefined))
        return route.fallback();
      return route.fulfill({
        json: Array.isArray(payload) ? replies : replies[0],
      });
    });
    const page = wallet.page;
    await wallet.step(
      'save the signed spend while its synthetic acknowledgement is lost',
      async () => {
        await wallet!.importSeedAndCreatePassword();
        await wallet!.switchNetwork('Syscoin NEVM Testnet', 'EVM');
        await wallet!.ensureOnHome();
        await expect(page.locator('#home-balance')).toHaveText('1');
        await page.locator('#send-btn').click();
        await page
          .getByPlaceholder('Receiver', { exact: true })
          .fill(recipient);
        await page.getByPlaceholder('Amount', { exact: true }).fill('0.0005');
        await page.locator('#send-eth-next-btn').click();
        await page
          .getByRole('button', { name: en.buttons.confirm, exact: true })
          .click();
        await expect.poll(() => posts.length).toBe(1);
        expect(posts[0]?.to).toBe(recipient);
        expect(posts[0]?.value.toString()).toBe('500000000000000');
      }
    );
    await wallet.step(
      'the pending menu never offers unsupported replay or replacement',
      async () => {
        await wallet!.ensureOnHome();
        await page.locator('#activity-btn').click();
        const transaction = page
          .locator('#activity-panel-list')
          .locator(`[data-transaction-hash="${posts[0]!.hash}"]`);
        const openActions = () =>
          transaction
            .locator('#transaction-options')
            .getByRole('button')
            .click();
        const speedUp = page
          .getByRole('menuitem')
          .filter({ hasText: en.header.speedUp });
        await openActions();
        await expect(
          page.getByRole('menuitem', { name: /resend/i })
        ).toHaveCount(0);
        await expect(speedUp).toHaveCount(0);
        await expect(page.getByRole('menu').getByRole('menuitem')).toHaveText([
          en.transactions.seeDetails,
          en.transactions.seeOnBlockExplorer,
        ]);
        await info.attach('Unconfirmed Activity actions at 320px', {
          body: await page.screenshot({ animations: 'disabled' }),
          contentType: 'image/png',
        });
        await page.keyboard.press('Escape');
        await expect(page.getByRole('menu')).toHaveCount(0);
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(transaction).toBeVisible();
        expect(posts).toHaveLength(1);
      }
    );
    expect(routes.deniedWrites).toEqual([]);
    status = 'passed';
  } finally {
    try {
      await wallet?.dispose(status);
    } finally {
      await server.close();
      Object.assign(E2E_CONFIG, previous);
    }
  }
});
