import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { spawn,execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { chromium } from '@playwright/test';
const [server, native, guest, witnessDir] = process.argv.slice(2);
const ext = resolve('build/chrome'),
  tmp = await mkdtemp(join(tmpdir(), 'pali-app-test-'));
const pw = randomBytes(20).toString('hex'),
  key = randomBytes(32).toString('hex'),
  recipient = '0x' + '96'.repeat(20);
const id = 'cpjlbodmhnafakoacokaeiieacogimfo',
  origin = 'chrome-extension://' + id;
let proc, ctx;
try {
  const launch = () =>
    chromium.launchPersistentContext(join(tmp, 'browser'), {
      channel: 'chromium',
      headless: true,
      args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext],
    });
  ctx = await launch();
  const page = await ctx.newPage();
  page.on('pageerror', (e) => process.stderr.write(e.message + '\n'));
  await page.goto(origin + '/private-zksys.html');
  await page.getByRole('heading', { name: 'Private zkSYS payments', exact: true }).waitFor();
  await page.evaluate(() => chrome.storage.local.set({language:'de'}));
  await page.reload();
  await page.getByRole('heading', { name: 'Private zkSYS-Zahlungen', exact: true }).waitFor();
  await page.evaluate(() => chrome.storage.local.set({language:'en'}));
  await page.reload();
  await page.getByRole('heading', { name: 'Private zkSYS payments', exact: true }).waitFor();
  await page.getByLabel('Private wallet password').fill(pw);
  await page.getByRole('button', { name: 'Create private account' }).click();
  await page.exposeFunction('reportPrivateTestError', (message) =>
    process.stderr.write(String(message) + '\n')
  );
  await page.evaluate(() =>
    new MutationObserver(() => {
      const e = document.querySelector('[role="alert"]');
      if (e?.textContent) window.reportPrivateTestError(e.textContent);
    }).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    })
  );
  const sender = await page
    .getByText(/^Sender 0x/)
    .textContent({ timeout: 60000 });
  const backup = await page.locator('details output').textContent();
  const hash = async (path) =>
    '0x' +
    createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
  const genesis = {
    profile: 'shrincs-private-v1',
    chain_id: 31337,
    sender: sender.slice(7),
    balance: (10n ** 18n).toString(),
    network_salt: '0x' + randomBytes(32).toString('hex'),
    native_sha256: await hash(native),
    guest_sha256: await hash(guest),
  };
  await writeFile(join(tmp, 'genesis'), JSON.stringify(genesis));
  await writeFile(join(tmp, 'auth'), key, { mode: 0o600 });
  const start = async () => {
    proc = spawn(
      'python3',
      [
        server,
        '--datadir',
        join(tmp, 'ledger'),
        '--genesis',
        join(tmp, 'genesis'),
        '--auth-key',
        join(tmp, 'auth'),
        '--native',
        native,
        '--guest',
        guest,
        '--port',
        '0',
        '--allow-origin',
        origin,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] }
    );
    const lines = createInterface({ input: proc.stdout });
    for await (const line of lines) {
      return new URL(JSON.parse(line).url).port;
    }
    throw Error('Operator failed to start');
  };
  const stop = async () => {
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      const end = once(proc, 'exit');
      proc.kill();
      await end;
      proc = undefined;
    }
  };
  let port = await start();
  await page.getByLabel('Operator genesis JSON').fill(JSON.stringify(genesis));
  await page.getByLabel('Loopback port').fill(port);
  await page.getByLabel('Operator pairing key').fill(key);
  await page.getByLabel('Recipient').fill(recipient);
  for (const [amount, outcome, rotation] of [
    ['100', 'succeeded', 1],
    [genesis.balance, 'reverted', 2],
  ]) {
    await page.getByLabel('Amount (base units)').fill(amount);
    await page.getByRole('button', { name: 'Review payment' }).click();
    await page
      .getByRole('heading', { name: 'Review private payment' })
      .waitFor({ timeout: 60000 });
    if(rotation===1){
      await page.getByText('signatureBytes 548',{exact:true}).waitFor();
      await page.getByRole('button',{name:'Cancel'}).click();
      await page.getByRole('button',{name:'Review payment'}).click();
      await page.getByText('signatureBytes 564',{exact:true}).waitFor();
    }else{await page.getByText('signatureBytes 548',{exact:true}).waitFor();}
    const lost=rotation===2;
    if(lost) await page.route('http://127.0.0.1:'+port+'/',async route=>{
      if(route.request().method()==='POST' && JSON.parse(route.request().postData()).method==='zks_sendPrivatePayment'){
        const reply=await route.fetch();assert.equal(reply.status(),200);await route.abort();
      }else await route.continue();
    });
    await page.getByRole('button', { name: 'Approve payment' }).click();
    if(lost){
      await page.getByRole('alert').waitFor();
      await page.unroute('http://127.0.0.1:'+port+'/');
      await page.getByRole('button',{name:'Check stored receipt'}).first().click();
      console.log('Extension recovered '+await page.getByText(/Committed at height 2 · Action reverted/).textContent());
      continue;
    }
    const receipt = await page
      .getByText('Action ' + outcome + ' · Rotation ' + rotation, {
        exact: false,
      })
      .textContent({ timeout: 60000 });
    console.log('Extension ' + receipt);
  }
  await page.reload();
  await page.getByLabel('Private wallet password').fill(pw);
  await page.getByRole('button', { name: 'Unlock backup' }).click();
  assert.equal(
    await page.getByText(/^Sender 0x/).textContent({ timeout: 60000 }),
    sender
  );
  await ctx.close();
  ctx = undefined;
  await stop();
  port = await start();
  const mobile = spawn(
    process.execPath,
    [
      '--import',
      './scripts/register-shared-test-dependencies.mjs',
      'tests/privateZksysProfile.live.ts',
    ],
    { cwd: resolve('apps/mobile'), stdio: ['pipe', 'pipe', 'inherit'] }
  );
  mobile.stdin.end(
    JSON.stringify({ genesis, key, password: pw, backup, port, recipient })
  );
  let result = '';
  for await (const data of mobile.stdout) result += data;
  const code = mobile.exitCode ?? (await once(mobile, 'exit'))[0];
  assert.equal(code, 0);
  console.log('Mobile isolated worker ' + result.trim());
  await stop();
  if(witnessDir)for(const height of [1,2,3,4]){
    execFileSync('python3',[server,'--datadir',join(tmp,'ledger'),'--genesis',join(tmp,'genesis'),'--native',native,'--guest',guest,'--export-witness-height',String(height),'--export-witness-dir',join(witnessDir,String(height))],{stdio:'inherit'});
  }
} finally {
  await ctx?.close();
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    const end = once(proc, 'exit');
    proc.kill();
    await end;
  }
  await rm(tmp, { force: true, recursive: true });
}
