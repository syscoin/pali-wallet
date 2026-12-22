const { spawnSync } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { createCommandRunner } = require('./command-runner.cjs');
const { prepareAndroidRoot } = require('./native-readiness.cjs');

function preparePaymentEmulator({ sdk, serial, port, record }, spawn = spawnSync) {
  if (!sdk || !/^emulator-[0-9]{4,5}$/.test(serial) ||
      !Number.isInteger(port) || port < 1 || port > 65535)
    throw Error('Expected an emulator on a local ADB server');

  // Use the same SDK, server and serial as the Python driver, including after
  // adbd restarts. Keep the serial in the command the readiness check verifies.
  const run = createCommandRunner((_command, args, options) =>
    spawn(join(sdk, 'platform-tools', 'adb'), ['-H', '127.0.0.1', '-P', String(port), ...args], options));
  prepareAndroidRoot((command, args, ...options) =>
    run(command, ['-s', serial, ...args], ...options), record, serial);
}

module.exports = { preparePaymentEmulator };

if (require.main === module) {
  const [serial, port, report] = process.argv.slice(2);
  if (!report) throw Error('Missing emulator setup report');
  preparePaymentEmulator({
    sdk: process.env.ANDROID_HOME, serial, port: Number(port),
    record: evidence => writeFileSync(report, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' }),
  });
}
