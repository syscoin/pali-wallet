/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Buffer } = require('node:buffer');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const yaml = require('js-yaml');

const root = path.resolve(__dirname, '../../..');

test('both mobile workflows cover shared proof code, vectors and asset packagers', () => {
  for (const file of ['mobile.yml', 'mobile-native-qualification.yml']) {
    const workflow = yaml.load(fs.readFileSync(path.join(root, '.github/workflows', file), 'utf8'));
    for (const dependency of ['source/scripts/privacyProver/**', 'source/utils/privacy/prover*',
      'scripts/build-native-private-prover.cjs', 'scripts/prepare-native-private-prover.cjs'])
      assert(workflow.on.pull_request.paths.includes(dependency), `${file} must include ${dependency}`);
  }
});

test('proof key preparation accepts only the fixed URL, bounded body and matching pin', async () => {
  const fixture = Buffer.from('abc');
  const pin = crypto.createHash('sha256').update(fixture).digest('hex');
  const output = { exports: {} };
  const load = name => {
    if (name === '../source/utils/privacy/proverArtifacts.ts') return {
      PRIVACY_PROVING_KEY_URL: 'https://fixed.invalid/pinned-key', PRIVACY_PROVING_KEY_BYTES: 3, PRIVACY_PROVING_KEY_SHA256: pin,
    };
    return require(name);
  };
  runInNewContext(fs.readFileSync(path.join(root, 'scripts/prepare-native-private-prover.cjs'), 'utf8'), {
    require: load, module: output, Buffer, AbortSignal, __dirname: path.join(root, 'scripts'),
  });
  const { downloadProvingKey } = output.exports;
  let cancelled = false;
  const fetch = bytes => async (url, options) => {
    assert.equal(url, 'https://fixed.invalid/pinned-key');
    assert.equal(options.redirect, 'error');
    let sent = false;
    return { ok: true, body: { getReader: () => ({ read: async () => sent ? { done: true } : (sent = true, { value: bytes, done: false }),
      cancel: async () => { cancelled = true; } }) } };
  };
  assert.deepEqual(await downloadProvingKey(fetch(fixture)), fixture);
  assert(cancelled);
  await assert.rejects(downloadProvingKey(fetch(Buffer.from('abcd'))), /KEY_INVALID/);
  await assert.rejects(downloadProvingKey(fetch(Buffer.from('xyz'))), /KEY_INVALID/);
});

test('private proof workflow remains opt-in, exclusive and within existing owned native jobs', () => {
  const workflow = yaml.load(fs.readFileSync(path.join(root, '.github/workflows/mobile-native-qualification.yml'), 'utf8'));
  assert.equal(workflow.on.workflow_dispatch.inputs.private_proof.type, 'boolean');
  assert.equal(workflow.on.workflow_dispatch.inputs.private_proof.default, false);
  assert.equal(workflow.env.PALI_NATIVE_PRIVATE_PROOF_QUALIFICATION, "${{ inputs.private_proof && '1' || '0' }}");
  assert.match(workflow.env.PALI_NATIVE_HTTP_QUALIFICATION, /inputs\.public_pool \|\| inputs\.private_proof/);
  assert.deepEqual(Object.keys(workflow.jobs), ['reviewed-sdk', 'ios', 'android']);
  assert.equal(workflow.jobs['reviewed-sdk'].uses, './.github/workflows/reviewed-sdk.yml');
  for (const job of [workflow.jobs.ios, workflow.jobs.android]) {
    assert.equal(job['timeout-minutes'], 90);
    assert.equal(job.defaults.run['working-directory'], 'apps/mobile');
    const steps = job.steps;
    const validate = steps.findIndex(step => step.name === 'Validate exclusive proof mode');
    const prepare = steps.findIndex(step => step.name === 'Package pinned local proof assets');
    const configure = steps.findIndex(step => step.run === 'node scripts/configure-native-qualification.cjs');
    assert(validate >= 0 && prepare > validate && configure > prepare);
    assert.match(steps[validate].run, /PALI_NATIVE_PUBLIC_POOL_QUALIFICATION/);
    assert.equal(steps[prepare].if, "env.PALI_NATIVE_PRIVATE_PROOF_QUALIFICATION == '1'");
    assert.equal(steps[prepare]['working-directory'], '.');
    assert.match(steps[prepare].run, /yarn install --frozen-lockfile --ignore-scripts/);
    const verifySdk = steps[prepare].run.indexOf('node apps/mobile/scripts/qualification-sdk.cjs');
    const buildAssets = steps[prepare].run.indexOf('node scripts/prepare-native-private-prover.cjs');
    assert(verifySdk >= 0 && verifySdk < buildAssets);
    assert(steps.some(step => step.run?.includes('qualification/run-native.cjs')));
    assert.equal(steps.filter(step => step.uses?.startsWith('actions/upload-artifact@')).length, 1);
    assert.equal(steps.find(step => step.uses?.startsWith('actions/upload-artifact@')).if, 'always()');
  }
  assert.equal(workflow.jobs.android.steps.filter(step => step.name === 'Start isolated API 35 emulator').length, 1);
  assert.equal(workflow.jobs.android.steps.find(step => step.name === 'Stop isolated emulator').if, 'always()');
});

test('ordinary native build wrapper packages pinned assets without a qualification flag', async () => {
  const mobile = JSON.parse(fs.readFileSync(path.join(root, 'apps/mobile/package.json'), 'utf8'));
  for (const platform of ['ios', 'android']) {
    assert.equal(mobile.scripts[platform], `node scripts/run-native-build.cjs ${platform}`);
    assert.equal(mobile.scripts[`pre${platform}`], undefined, 'asset preparation belongs inside the checkout lock');
  }
  assert.match(fs.readFileSync(path.join(root, 'apps/mobile/scripts/run-native-build.cjs'), 'utf8'), /\.\.\/\.\.\/scripts\/prepare-native-private-prover\.cjs/);
  const key = Buffer.from('abc');
  const hash = crypto.createHash('sha256').update(key).digest('hex');
  for (const status of [0, 1]) {
    const output = { exports: {} };
    let directory;
    let verified = 0;
    const load = name => {
      if (name === '../source/utils/privacy/proverArtifacts.ts') return {
        PRIVACY_PROVING_KEY_URL: 'https://fixed.invalid/pinned-key',
        PRIVACY_PROVING_KEY_BYTES: 3,
        PRIVACY_PROVING_KEY_SHA256: hash,
      };
      if (name === '../apps/mobile/scripts/qualification-sdk.cjs') return { readQualificationSdkPin() { return { version: '2.1.8', identity: '2.1.8' }; }, verifyInstalledQualificationSdk() { verified++; } };
      if (name === 'node:child_process') return { spawnSync(executable, args, options) {
        assert.equal(executable, process.execPath);
        assert.equal(path.basename(args[0]), 'build-native-private-prover.cjs');
        directory = path.dirname(args[1]);
        assert(fs.readFileSync(args[1]).equals(key));
        assert.equal(JSON.parse(fs.readFileSync(args[1] + '.json')).sha256, hash);
        assert.equal(options.timeout, 120000);
        return { status };
      } };
      return require(name);
    };
    runInNewContext(fs.readFileSync(path.join(root, 'scripts/prepare-native-private-prover.cjs'), 'utf8'), {
      require: load, module: output, Buffer, AbortSignal, __dirname: path.join(root, 'scripts'),
      process: { argv: [process.execPath, 'prepare-native-private-prover.cjs', '--app'], env: {}, execPath: process.execPath },
      fetch: async () => {
        let sent = false;
        return { ok: true, body: { getReader: () => ({
          read: async () => sent ? { done: true } : (sent = true, { done: false, value: Buffer.from(key) }),
          cancel: async () => undefined,
        }) } };
      },
    });
    if (status === 0) await output.exports.main();
    else await assert.rejects(output.exports.main(), /PACKAGING_FAILED/);
    assert.equal(verified, 1);
    assert(directory);
    assert.equal(fs.existsSync(directory), false);
  }
});
