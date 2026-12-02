const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const lock = require('../../apps/mobile/package-lock.json');

for (const name of ['sysweb3-sentry', 'sysweb3-utils', 'sysweb3-keyring']) {
  const { version, integrity } = lock.packages['node_modules/@sidhujag/' + name];
  const file = resolve(process.argv[2], 'sidhujag-' + name + '-' + version + '.tgz');
  const digest = createHash('sha512').update(readFileSync(file)).digest('base64');
  if ('sha512-' + digest !== integrity) throw new Error('SDK artifact differs from the mobile lock for ' + name);
  execFileSync('npm', ['cache', 'add', file], { stdio: 'inherit' });
}
