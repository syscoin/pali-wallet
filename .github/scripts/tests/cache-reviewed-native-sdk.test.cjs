const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const test = require('node:test');

function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), 'pali-reviewed-sdk-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const repo = join(temp, 'release-checkout');
  const artifacts = join(temp, 'reviewed-sdk');
  const yarnRc = join(temp, 'config outside checkout.yarnrc');
  mkdirSync(join(repo, '.github', 'scripts'), { recursive: true });
  mkdirSync(join(repo, 'apps', 'mobile'), { recursive: true });
  mkdirSync(artifacts);
  const path = join(
    repo,
    '.github',
    'scripts',
    'cache-reviewed-native-sdk.cjs'
  );
  copyFileSync(resolve(__dirname, '../cache-reviewed-native-sdk.cjs'), path);
  const packages = {};
  const stanzas = [];
  for (const name of ['network', 'sentry', 'utils', 'keyring']) {
    const buffer = Buffer.from('reviewed bytes for ' + name);
    const integrity =
      'sha512-' + createHash('sha512').update(buffer).digest('base64');
    const packageName = '@sidhujag/sysweb3-' + name;
    packages['node_modules/' + packageName] = { version: '0.0.1', integrity };
    stanzas.push(
      `"${packageName}@0.0.1":\n  version "0.0.1"\n  integrity ${integrity}\n`
    );
    writeFileSync(
      join(artifacts, 'sidhujag-sysweb3-' + name + '-0.0.1.tgz'),
      buffer
    );
  }
  writeFileSync(
    join(repo, 'apps', 'mobile', 'package-lock.json'),
    JSON.stringify({ packages })
  );
  writeFileSync(join(repo, 'yarn.lock'), stanzas.join('\n'));
  const stage = (rc = yarnRc) =>
    spawnSync(process.execPath, [path, artifacts, 'yarn'], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, SDK_YARN_RC: rc },
    });
  return { artifacts, repo, yarnRc, stage };
}

test('release staging writes Yarn config outside the checkout and keeps both SDK locks authoritative', (t) => {
  const { artifacts, repo, yarnRc, stage } = fixture(t);
  const output = stage();
  assert.equal(output.status, 0, output.stderr);
  assert.equal(existsSync(join(repo, '.yarnrc')), false);
  assert.equal(
    readFileSync(yarnRc, 'utf8'),
    '\nyarn-offline-mirror ' + JSON.stringify(artifacts) + '\n'
  );
  assert.deepEqual(
    readFileSync(join(artifacts, '@sidhujag-sysweb3-sentry-0.0.1.tgz')),
    readFileSync(join(artifacts, 'sidhujag-sysweb3-sentry-0.0.1.tgz'))
  );
});

test('release staging fails before exposing a Yarn mirror if SDK bytes or either lock disagrees', (t) => {
  const { artifacts, repo, yarnRc, stage } = fixture(t);
  const lock = join(repo, 'yarn.lock');
  const original = readFileSync(lock, 'utf8');
  writeFileSync(lock, original.replace(/sha512-\S+/, 'sha512-wrong'));
  let output = stage();
  assert.equal(output.status, 1);
  assert.match(
    output.stderr,
    /differs from the extension lock for sysweb3-network/
  );
  assert.equal(existsSync(yarnRc), false);
  writeFileSync(lock, original);
  writeFileSync(
    join(artifacts, 'sidhujag-sysweb3-sentry-0.0.1.tgz'),
    'mismatched registry bytes'
  );
  output = stage();
  assert.equal(output.status, 1);
  assert.match(
    output.stderr,
    /differs from the mobile lock for sysweb3-sentry/
  );
  assert.equal(existsSync(yarnRc), false);
});
