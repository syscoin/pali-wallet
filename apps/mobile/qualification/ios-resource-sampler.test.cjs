/* global __dirname */
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const yaml = require('js-yaml');
const { processUsage, memoryUsage, MAX_BYTES, MAX_SAMPLES } = require('./ios-resource-sampler.cjs');

test('resource projection aggregates only fixed process names and never outputs paths or arguments', () => {
  const result = processUsage(' 12.3 2048 /private/worker/com.apple.WebKit.WebContent\n 20 1024 /private/worker/com.apple.WebKit.WebContent\n 0.1 30 /a/PaliQualification\n 90 2000 /private/SECRET\n 10 2000 /a/clang private-secret\n 20 30 toString\n');
  assert.deepEqual(result, [{ kind: 'web-content', count: 2, cpuPercent: 32.3, rssBytes: 3072 * 1024 }, { kind: 'qualification', count: 1, cpuPercent: 0.1, rssBytes: 30 * 1024 }]);
  assert(!JSON.stringify(result).includes('private'));
  assert.equal(processUsage('x'.repeat(512 * 1024 + 1)), null);
  assert.equal(processUsage('10001 1 /a/clang'), null);
  assert.equal(processUsage('1 9999999999999999999 /a/clang'), null);
});

test('memory projection preserves units and refuses malformed or missing numeric observations', () => {
  const vm = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 10.\nPages active: 20.\nPages inactive: 30.\nPages wired down: 40.\nPages occupied by compressor: 50.\nPageouts: 60.\n';
  const system = '8589934592\ntotal = 2048.00M  used = 100.50M  free = 1947.50M';
  assert.deepEqual(memoryUsage(vm, system), { physicalBytes: 8589934592, swapUsedBytes: 100.5 * 1024 ** 2,
    freeBytes: 10 * 16384, activeBytes: 20 * 16384, inactiveBytes: 30 * 16384, wiredBytes: 40 * 16384, compressedBytes: 50 * 16384, pageoutBytes: 60 * 16384 });
  for (const bad of [undefined, '', vm.replace('Pages free: 10.', 'Pages free: SECRET'), vm.replace('page size of 16384', 'page size of -1')])
    assert.equal(memoryUsage(bad, system), null);
  assert.equal(memoryUsage(vm, 'secret'), null);
  assert.equal(MAX_BYTES, 1048576); assert.equal(MAX_SAMPLES, 360);
});

test('CI bounds build parallelism and sampler cleanup preserves the qualification exit status', () => {
  const workflow = yaml.load(fs.readFileSync(path.resolve(__dirname, '../../../.github/workflows/mobile-native-qualification.yml'), 'utf8'));
  const build = workflow.jobs['ios-build'].steps.find(step => step.name === 'Build real iOS simulator binary');
  const run = workflow.jobs.ios.steps.find(step => step.env?.QUALIFICATION_ARTIFACTS).run;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pali-resource-cleanup-'));
  try {
    const capture = 'node() { :; }\nxcodebuild() { printf "%s\\n" "$@"; }\n';
    for (const history of ['0', '1']) {
      const result = spawnSync('/bin/bash', ['-e', '-c', capture + build.run], {
        cwd: directory, encoding: 'utf8', env: { ...process.env, RUNNER_TEMP: directory, PALI_PAYMENT_HISTORY_QUALIFICATION: history },
      });
      assert.equal(result.status, 0, result.stderr);
      const args = result.stdout.trim().split('\n');
      const signing = history === '0' ? ['CODE_SIGNING_ALLOWED=NO'] : [
        'CODE_SIGNING_ALLOWED=YES', 'CODE_SIGNING_REQUIRED=NO', 'CODE_SIGN_IDENTITY=-',
        'DEVELOPMENT_TEAM=PALIQADEMO', `CODE_SIGN_ENTITLEMENTS=${fs.realpathSync(directory)}/qualification/payment-history-simulator.entitlements`,
      ];
      assert.deepEqual(args.slice(args.indexOf('-jobs')), ['-jobs', '2', ...signing, 'build']);
    }
    fs.writeFileSync(path.join(directory, 'node'), '#!/bin/sh\nif [ "$1" = "qualification/ios-resource-sampler.cjs" ]; then if [ "$SAMPLER_FAIL" = 1 ]; then exit 55; fi; trap "exit 0" TERM; while :; do sleep 0.05; done; fi\nexit "$QUALIFICATION_EXIT"\n', { mode: 0o700 });
    for (const code of [0, 37]) for (const samplerFailure of ['0', '1']) {
      const result = spawnSync('/bin/bash', ['-e', '-c', run], {
        env: { ...process.env, PALI_NATIVE_FULL_SLH_QUALIFICATION: '0',
          PALI_CI_IMPORT_DEVICE: '11111111-2222-3333-4444-555555555555', PATH: `${directory}:${process.env.PATH}`, QUALIFICATION_EXIT: String(code), SAMPLER_FAIL: samplerFailure, QUALIFICATION_ARTIFACTS: directory, RUNNER_TEMP: directory }, timeout: 5000,
      });
      assert.equal(result.error, undefined);
      assert.equal(result.status, code);
    }
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('the simulator runner restores the exact executable and rejects a changed archive before extraction', () => {
  const workflow = yaml.load(fs.readFileSync(path.resolve(__dirname, '../../../.github/workflows/mobile-native-qualification.yml'), 'utf8'));
  const archive = workflow.jobs['ios-build'].steps.find(step => step.id === 'bundle');
  const restore = workflow.jobs.ios.steps.find(step => step.env?.EXPECTED_APP_DIGEST);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pali-ios-artifact-'));
  try {
    const build = path.join(directory, 'build');
    const runtime = path.join(directory, 'runtime');
    const app = 'PaliQualification.app';
    const products = path.join(build, 'pali-native-ios-build/Build/Products/Release-iphonesimulator');
    const output = path.join(directory, 'output');
    fs.mkdirSync(path.join(products, app), { recursive: true });
    fs.mkdirSync(path.join(build, 'pali-native-ios'));
    fs.mkdirSync(runtime);
    const worker = path.join(products, app, 'worker');
    fs.writeFileSync(worker, 'compiled worker', { mode: 0o755 });
    // A private build umask can create a 0700 worker. Preserve its exact permissions.
    const permissions = fs.statSync(worker).mode & 0o777;
    assert.equal(permissions & 0o700, 0o700);
    fs.symlinkSync('worker', path.join(products, app, 'link'));
    const bundled = spawnSync('bash', ['-c', archive.run], { env: { ...process.env, RUNNER_TEMP: build, GITHUB_OUTPUT: output } });
    assert.equal(bundled.status, 0, bundled.stderr.toString());
    const digest = /^sha256=([a-f0-9]{64})\n$/.exec(fs.readFileSync(output, 'utf8'))[1];
    const extract = expected => spawnSync('bash', ['-c', restore.run], { cwd: build, env: { ...process.env, RUNNER_TEMP: runtime, EXPECTED_APP_DIGEST: expected } });
    assert.notEqual(extract('0'.repeat(64)).status, 0);
    assert(!fs.existsSync(path.join(runtime, app)));
    assert.equal(extract(digest).status, 0);
    assert.equal(fs.readFileSync(path.join(runtime, app, 'worker'), 'utf8'), 'compiled worker');
    assert.equal(fs.statSync(path.join(runtime, app, 'worker')).mode & 0o777, permissions);
    assert.equal(fs.readlinkSync(path.join(runtime, app, 'link')), 'worker');
    fs.appendFileSync(path.join(build, 'ios-qualification.tar'), 'changed');
    assert.notEqual(extract(digest).status, 0);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('a failed simulator build fails the named iOS qualification gate', () => {
  const workflow = yaml.load(fs.readFileSync(path.resolve(__dirname, '../../../.github/workflows/mobile-native-qualification.yml'), 'utf8'));
  const gate = workflow.jobs.ios;
  assert.equal(gate.needs, 'ios-build');
  assert.equal(gate.if, '${{ !cancelled() }}');
  const [requireBuild] = gate.steps;
  assert.equal(requireBuild.if, "needs.ios-build.result != 'success'");
  assert.equal(requireBuild['working-directory'], '${{ runner.temp }}');
  assert.equal(spawnSync('bash', ['-c', requireBuild.run]).status, 1);
});
