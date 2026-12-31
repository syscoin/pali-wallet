/* global __dirname */
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');

// UIKit/WebKit execution remains a separate native qualification gate.
const source = readFileSync(path.join(__dirname,
  '../modules/pali-sentry-crypto/ios/PaliSentryCryptoModule.swift'), 'utf8');
function section(start, end) {
  const first = source.indexOf(start), last = source.indexOf(end, first);
  assert(first >= 0 && last > first, `Missing lifecycle boundary: ${start}`);
  return source.slice(first, last);
}

test('iOS creates its isolated document in one owned foreground key window before loading', () => {
  const create = section('init(owner: PaliSentryHost, id: String)', 'func userContentController');
  assert.match(create, /UIApplication\.shared\.connectedScenes/);
  assert.match(create, /\$0 as\? UIWindowScene/);
  assert.match(create, /activationState == \.foregroundActive/);
  assert.match(create, /isKeyWindow/);
  assert.match(create, /!\$0\.isHidden/);
  assert.match(create, /windows\.count == 1/);
  assert.match(create, /width: 1, height: 1/);
  assert.match(create, /view\.isUserInteractionEnabled = false/);
  assert.match(create, /view\.accessibilityElementsHidden = true/);
  assert.match(create, /view\.isOpaque = false/);
  assert.match(create, /window\.insertSubview\(view, at: 0\)/);
  assert.doesNotMatch(create, /view\.isHidden = true|view\.alpha = 0|makeKeyAndVisible/);
  const run = section('func runSentry(', 'func close()');
  assert(run.indexOf('self.document = document') < run.indexOf('document.load()'));
});

test('the original window and scene fence new work and results while disposal can still drain', () => {
  assert.match(source, /private weak var hostingWindow: UIWindow\?/);
  assert.match(source, /private weak var hostingScene: UIWindowScene\?/);
  const owner = section('var ownsForegroundWindow: Bool', 'func userContentController');
  assert.match(owner, /view\.window === window/);
  assert.match(owner, /window\.windowScene === scene/);
  assert.match(owner, /scene\.activationState == \.foregroundActive/);
  const invoke = section('func invoke(', 'func retire(');
  assert.match(invoke, /operation == "startSentry"/);
  assert.match(invoke, /guard ownsForegroundWindow else/);
  const receive = section('fileprivate func receive(', 'fileprivate func fail(');
  assert(receive.indexOf('type == "disposed"') < receive.indexOf('document?.ownsForegroundWindow'));
  assert.match(receive, /guard document\?\.ownsForegroundWindow == true else/);
});

test('only a stopped simulator worker gets additional document retirement time', () => {
  const retire = section('private func requestRetirement(', 'fileprivate func finish(clean:');
  assert.match(retire, /if !retirementRequested \{[\s\S]*?#if targetEnvironment\(simulator\)[\s\S]*?let disposalSeconds = workerRetired \? 15 : 3\s*#else\s*let disposalSeconds = 3\s*#endif/);
  assert.equal(retire.match(/asyncAfter/g)?.length, 1);
  assert.match(retire, /self\.executionFailure = self\.document\?\.retirementTimeout \?\? \.disposalTimeout\s*self\.finish\(clean: false\)/);
});

test('window removal remains behind document retirement and outstanding resource-read drainage', () => {
  assert.equal((source.match(/removeFromSuperview\(\)/g) ?? []).length, 1);
  const retire = section('func retire(contentProcessTerminated:', 'func detach()');
  assert.match(retire, /resources\.retire/);
  assert.match(retire, /documentRetired && readsDrained/);
  assert.doesNotMatch(retire, /removeFromSuperview/);
  const finish = section('fileprivate func finish(clean:', 'override func sharedObjectDidRelease');
  assert(finish.indexOf('document?.detach()') < finish.indexOf('SentryAdmission.release'));
  assert.match(source, /func detach\(\)[\s\S]*view\.removeFromSuperview\(\)/);
});

test('attachment preserves the isolated origin, pins, deadlines and poisoning boundary', () => {
  assert.match(source, /pali-sentry-crypto:\/\/\\\(id\)\/index\.html/);
  assert.match(source, /hash == pin\.sha256/);
  assert.match(source, /worker-src/);
  assert.match(source, /\.now\(\) \+ \.seconds\(disposalSeconds\), execute: timeout/);
  assert.match(source, /poisoned = poisoned \|\| !clean/);
  assert.match(source, /message\.frameInfo\.isMainFrame/);
});

test('native SDK timeout evidence requires one exact observed entry and leaves both deadlines unchanged', () => {
  const android = readFileSync(path.join(__dirname,
    '../modules/pali-sentry-crypto/android/src/main/java/org/syscoin/pali/sentry/PaliSentryCryptoModule.kt'), 'utf8');
  for (const native of [source, android]) {
    assert.match(native, /ERR_PALI_NATIVE_SDK_JOB_TIMEOUT/);
    assert.match(native, /submitted && domain && type == "sdk-start" && keys == basic && !sdkStarted/);
    assert.match(native, /sdkStarted = true/);
  }
  const run = section('func runSentry(', 'func close()');
  assert.match(run, /self\.submitted \? \(self\.sdkStarted \? \.sdkJobTimeout : \.jobTimeout\) : \.readinessTimeout/);
  assert.equal((run.match(/asyncAfter\(deadline:/g) ?? []).length, 1);
  assert.match(run, /\.now\(\) \+ \.seconds\(120\), execute: timeout/);
  assert.doesNotMatch(run, /slh-dsa-shake|jobSeconds/);
  const receive = section('fileprivate func receive(', 'fileprivate func fail(');
  const entry = receive.indexOf('type == "sdk-start"');
  assert(receive.indexOf('guard !isRevoked') < entry);
  assert(receive.indexOf('document?.ownsForegroundWindow == true') < entry);
  const branch = receive.slice(entry, receive.indexOf('} else if', entry));
  assert.doesNotMatch(branch, /resolve|deadline|cancel|invoke|asyncAfter/);
  assert.match(branch, /emit\(event: "progress", payload: json\)/);
  assert.match(android, /!sdkStarted -> \{\s*sdkStarted = true\s*emit\("progress", json\)/);
  assert.match(android, /if \(submitted\) \{ if \(sdkStarted\) SentryFailure\.SDK_JOB_TIMEOUT else SentryFailure\.JOB_TIMEOUT \} else SentryFailure\.READINESS_TIMEOUT/);
  assert.match(android, /main\.postDelayed\(it, 120000\)/);
  assert.match(android, /main\.postDelayed\(it, 3000\)/);
});

test('native frame slots are not enrolled without acknowledged durable writes', () => {
  const screen = readFileSync(path.join(__dirname, '../src/screens/PrivateZksysProfile.tsx'), 'utf8');
  const factory = screen.indexOf('const frameSlots =');
  const storage = screen.indexOf('const storage =');
  assert(factory >= 0 && storage > factory);
  assert.match(screen.slice(factory, storage),
    /Platform\.OS === 'ios'\s*\? privateFrameSlots\(\{[\s\S]*?write: \(value\) => SecureStore\.setItemAsync\(frameSlotKey, value, prefs\),[\s\S]*?\}\)\s*:\s*undefined;/);
  assert.equal((screen.match(/privateFrameSlots\(\{/g) ?? []).length, 1);
  assert.match(screen, /keychainAccessible: SecureStore\.WHEN_UNLOCKED_THIS_DEVICE_ONLY/);
  assert.match(screen, /await frameSlots\?\.save\(value, true\)/);
  assert.match(screen, /await frameSlots\?\.save\(value, false\)/);
});

test('only public SYS watch records are available to background reads after first unlock', () => {
  const slots = section('private enum CompactSlots', 'public final class PaliSentryCryptoModule');
  assert.match(slots, /let watch = key\.hasPrefix\("sys-payment-watch-v1\."\)/);
  assert.match(slots, /row\[kSecAttrAccessible as String\] = watch\s*\? kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly\s*:\s*kSecAttrAccessibleWhenUnlockedThisDeviceOnly/);
  assert.match(slots, /kSecAttrSynchronizable as String: false/);
});

test('revocation schedules one cancellation even when the bridge fails during cancel', () => {
  const close = section('func close()', 'func dispose(');
  assert.match(close, /mutex\.lock\(\)\s*guard !revoked else \{ mutex\.unlock\(\); return \}\s*revoked = true\s*mutex\.unlock\(\)\s*DispatchQueue\.main\.async/);
  const retire = section('private func requestRetirement(', 'fileprivate func finish(clean:');
  assert.equal(retire.match(/invoke\("cancelSentry"/g)?.length, 1);
  assert.match(source, /workerRetired = true; requestRetirement\(\); return/);
  assert.match(source, /close\(\); requestRetirement\(contentProcessTerminated: true\)/);
});

test('only the issued blank navigation or process exit retires the document', () => {
  const finish = section('didFinish navigation:', 'didFail navigation:');
  assert.match(source, /retirementNavigation = view\.loadHTMLString/);
  assert.match(finish, /let blank = retirementNavigation,[\s\S]*?navigation === blank,[\s\S]*?about:blank/);
  assert(finish.indexOf('navigation === blank') < finish.indexOf('documentRetired = true'));
  assert.match(source, /if contentProcessTerminated \{ documentRetired = true \}/);
  assert.match(source, /return documentRetired \? \.drainTimeout : \.documentTimeout/);
});

test('iOS cancellation, navigation and read drainage through the Swift host', {
  skip: process.platform !== 'darwin',
}, () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'pali-sentry-retirement-'));
  try {
    const main = path.join(directory, 'Retirement.swift');
    const executable = path.join(directory, 'retirement-test');
    // Keep the real admission lock, host and document retirement methods in the
    // same Swift file so the harness can observe their private state.
    writeFileSync(main, [
      readFileSync(path.join(__dirname, 'sentry-native-retirement.swift'), 'utf8'),
      section('fileprivate enum SentryFailure', 'private struct SentryAsset'),
      'private final class SentryDocument: TestDocument {',
      section('  var retiring = false', '  private weak var hostingWindow'),
      section('  func webView(_ webView: WKWebView, didFinish', '  func webView(_ webView: WKWebView, createWebViewWith'),
      section('  func invoke(', 'private final class PrivateLoopbackPost'),
    ].join('\n'));
    const compiled = spawnSync('swiftc', ['-module-cache-path', path.join(directory, 'modules'),
      '-parse-as-library', main, '-o', executable], { encoding: 'utf8', timeout: 60000 });
    assert.equal(compiled.status, 0, compiled.error?.message || compiled.stderr);
    const result = spawnSync(executable, [], { encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 0, result.error?.message || result.stdout + result.stderr);
    assert.match(result.stdout, /4 retirement sequences passed/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
