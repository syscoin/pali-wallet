const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { getEventListeners } = require('node:events');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../../../docs/portal');
const translations = fs.readdirSync(path.join(root, 'i18n'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map(({ name }) => `i18n/${name}/docusaurus-plugin-content-docs/current`);

for (const folder of ['docs', ...translations]) {
  test(`Pali discovery stays bound to the selected provider in ${folder}`, async () => {
    const read = (name) => fs.readFileSync(path.join(root, folder, 'developers', name + '.md'), 'utf8');
    const example = read('provider-discovery').split('\x60\x60\x60js')[1].split('\x60\x60\x60')[0];
    const window = new EventTarget();
    const other = { request() {} };
    const stable = { request() {} };
    const canary = { request() {} };
    window.ethereum = other;
    const discover = vm.runInNewContext(example.replace('export ', '') + '\ngetPaliEthereumProvider',
      { window, Event, setTimeout });
    const choices = [];
    const eventName = 'eip6963:announceProvider';
    window.addEventListener('eip6963:requestProvider', () => {
      for (const detail of choices) window.dispatchEvent(Object.assign(new Event(eventName), { detail }));
    });
    const announce = (rdns, provider) => choices.push({ info: { name: 'Pali Wallet', rdns }, provider });
    assert.equal(await discover(0), null);
    choices.push(null);
    announce('com.paliwallet.other', other);
    announce('com.paliwallet', {});
    announce('com.paliwallet.canary', canary);
    assert.equal(await discover(0), null);
    assert.equal(await discover(0, 'canary'), canary);
    announce('com.paliwallet', stable);
    announce('com.paliwallet', stable);
    assert.equal(await discover(0), stable);
    announce('com.paliwallet', other);
    assert.equal(await discover(0), null);
    assert.equal(getEventListeners(window, eventName).length, 0);
    for (const page of ['connect-accounts', 'network-switching', 'events-and-state', 'errors'])
      assert.doesNotMatch(read(page), /window\.ethereum\.(request|on)\(/);
    assert.match(read('connect-accounts'), /if \(!paliEvm\) throw/);
  });
}
