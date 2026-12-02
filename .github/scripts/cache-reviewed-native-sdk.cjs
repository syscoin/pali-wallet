const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { appendFileSync, copyFileSync, readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const lock = require('../../apps/mobile/package-lock.json');

const artifactDir = resolve(process.argv[2]);
const manager = process.argv[3] ?? 'npm';
if (!['npm', 'yarn'].includes(manager)) throw new Error('Unsupported package manager');
const yarnStanzas = manager === 'yarn'
  ? readFileSync(resolve(__dirname, '../../yarn.lock'), 'utf8').split(/\n\s*\n/)
  : [];

for (const name of ['sysweb3-sentry', 'sysweb3-utils', 'sysweb3-keyring']) {
  const packageName = '@sidhujag/' + name;
  const { version, integrity } = lock.packages['node_modules/' + packageName];
  const tarballName = name + '-' + version + '.tgz';
  const file = resolve(artifactDir, 'sidhujag-' + tarballName);
  const actual = 'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64');
  if (actual !== integrity)
    throw new Error(`SDK artifact differs from the mobile lock for ${name}. Expected ${integrity}, received ${actual}.`);

  if (manager === 'npm') {
    execFileSync('npm', ['cache', 'add', file], { stdio: 'inherit' });
  } else {
    const header = '"' + packageName + '@' + version + '":\n';
    const stanza = yarnStanzas.find(block => block.startsWith(header));
    if (!stanza?.split('\n').includes('  integrity ' + actual))
      throw new Error('SDK artifact differs from the extension lock for ' + name);
    copyFileSync(file, resolve(artifactDir, '@sidhujag-' + tarballName));
  }
}

if (manager === 'yarn')
  appendFileSync(resolve('.yarnrc'), '\nyarn-offline-mirror ' + JSON.stringify(artifactDir) + '\n');
