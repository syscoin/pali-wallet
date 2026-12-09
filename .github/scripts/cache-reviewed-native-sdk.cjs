const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { appendFileSync, copyFileSync, readFileSync } = require('node:fs');
const { isAbsolute, resolve } = require('node:path');
const lock = require('../../apps/mobile/package-lock.json');

const artifactDir = resolve(process.argv[2]);
const manager = process.argv[3] ?? 'npm';
if (!['npm', 'yarn', 'both'].includes(manager))
  throw new Error('Unsupported package manager');
const includeYarn = manager !== 'npm';
const yarnRc = process.env.SDK_YARN_RC || resolve('.yarnrc');
if (includeYarn && !isAbsolute(yarnRc))
  throw new Error(
    'Expected an absolute path for the reviewed SDK Yarn config.'
  );
const yarnStanzas = includeYarn
  ? readFileSync(resolve(__dirname, '../../yarn.lock'), 'utf8').split(/\n\s*\n/)
  : [];

for (const name of [
  'sysweb3-network',
  'sysweb3-sentry',
  'sysweb3-utils',
  'sysweb3-keyring',
]) {
  const packageName = '@sidhujag/' + name;
  const { version, integrity } = lock.packages['node_modules/' + packageName];
  const tarballName = name + '-' + version + '.tgz';
  const file = resolve(artifactDir, 'sidhujag-' + tarballName);
  const actual =
    'sha512-' +
    createHash('sha512').update(readFileSync(file)).digest('base64');
  if (actual !== integrity)
    throw new Error(
      `SDK artifact differs from the mobile lock for ${name}. Expected ${integrity}, received ${actual}.`
    );

  if (manager !== 'yarn') {
    execFileSync('npm', ['cache', 'add', file], { stdio: 'inherit' });
  }
  if (includeYarn) {
    const header = '"' + packageName + '@' + version + '":\n';
    const stanza = yarnStanzas.find((block) => block.startsWith(header));
    if (!stanza?.split('\n').includes('  integrity ' + actual))
      throw new Error(
        'SDK artifact differs from the extension lock for ' + name
      );
    copyFileSync(file, resolve(artifactDir, '@sidhujag-' + tarballName));
  }
}

if (includeYarn) {
  // Yarn v1 can read a partially written mirror tarball when an npm alias and
  // its regular package fetch the same file concurrently. Seed aliases first.
  for (const stanza of yarnStanzas) {
    const alias = stanza.split('\n', 1)[0].match(/@npm:((?:@[^/]+\/)?[^@]+)@/);
    if (!alias) continue;
    const version = stanza.match(/^  version "([^"]+)"$/m)?.[1];
    const url = stanza.match(
      /^  resolved "(https:\/\/[^"#]+)#[0-9a-f]{40}"$/m
    )?.[1];
    const integrity = stanza.match(/^  integrity (sha512-\S+)$/m)?.[1];
    if (!version || !url || !integrity)
      throw new Error('Incomplete Yarn alias lock for ' + alias[1]);
    const archive = execFileSync(
      'npm',
      [
        'pack',
        '--ignore-scripts',
        '--silent',
        '--pack-destination',
        artifactDir,
        url,
      ],
      { encoding: 'utf8' }
    ).trim();
    const file = resolve(artifactDir, archive);
    const actual =
      'sha512-' +
      createHash('sha512').update(readFileSync(file)).digest('base64');
    if (actual !== integrity)
      throw new Error(
        'Alias tarball differs from the extension lock for ' + alias[1]
      );
    const mirrorFile = resolve(
      artifactDir,
      alias[1].replace('/', '-') + '-' + version + '.tgz'
    );
    if (file !== mirrorFile) copyFileSync(file, mirrorFile);
  }
  appendFileSync(
    yarnRc,
    '\nyarn-offline-mirror ' + JSON.stringify(artifactDir) + '\n'
  );
}
