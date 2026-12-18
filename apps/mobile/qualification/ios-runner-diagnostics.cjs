const { performance } = require('node:perf_hooks');
const { isAmbiguousCommandFailure } = require('./command-runner.cjs');

const DEFAULT_READINESS = { deadlineMs: 30000, probeMs: 10000 };
// CoreSimulator on a prebooted CI host can stall on inventory after install.
// Bound that wait independently of the app launch and qualification deadlines.
const HOSTED_IMPORT_READINESS = { deadlineMs: 90000, probeMs: 45000 };
const SERVICE_LIMIT = 65536;
const RUNTIME = /^com\.apple\.CoreSimulator\.SimRuntime\.iOS-\d+-\d+(?:-\d+)?$/;
const DEVICE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertOwnedIosDevice(device, runtime) {
  if (typeof device !== 'string' || typeof runtime !== 'string' || !DEVICE.test(device) || !RUNTIME.test(runtime))
    throw Error('Invalid owned iOS simulator identity');
}

function inspectIosServices(text) {
  const available = typeof text === 'string';
  const lines = available ? text.slice(0, SERVICE_LIMIT).split('\n') : [];
  const app = lines.filter((line) => line.includes('UIKitApplication:com.paliwallet.qualification['));
  const springboard = lines.filter((line) => /\tcom\.apple\.SpringBoard$/.test(line));
  const running = (values) => values.some((line) => /^[1-9][0-9]*\s/.test(line));
  return Object.freeze({ servicesAvailable: available, servicesTruncated: available && text.length > SERVICE_LIMIT,
    appServiceListed: app.length > 0, appPidPresent: running(app), springboardPidPresent: running(springboard) });
}

/** Readiness is evidence about the newly created simulator, never app success. */
async function prepareIosSimulator(run, device, runtime, record, options = {}) {
  const now = options.now ?? (() => performance.now());
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  assertOwnedIosDevice(device, runtime);
  const inventoryArgs = ['simctl', 'list', 'devices', '-j'];
  const serviceArgs = ['simctl', 'spawn', device, 'launchctl', 'list'];
  const { deadlineMs, probeMs } = options.hostedImport === true ? HOSTED_IMPORT_READINESS : DEFAULT_READINESS;
  const started = now(), deadline = started + deadlineMs;
  let status = 'failed', stage = 'inventory', probes = 0, deviceState = null, springboardPidPresent = false;
  let probeTimeout;
  const rememberTimeout = (error, args) => {
    if (!isAmbiguousCommandFailure(error, 'xcrun', args) || error.failure.errorCode !== 'ETIMEDOUT') throw error;
    probeTimeout ??= error;
  };
  const remaining = () => {
    const value = Math.floor(deadline - now());
    if (!Number.isFinite(value) || value <= 0 || value > deadlineMs)
      throw probeTimeout ?? Error('iOS simulator readiness deadline exceeded');
    return value;
  };
  try {
    while (true) {
      const inventoryTimeout = Math.min(probeMs, remaining());
      stage = 'inventory'; probes++;
      let raw;
      try { raw = run('xcrun', inventoryArgs, false, inventoryTimeout); }
      catch (error) {
        rememberTimeout(error, inventoryArgs);
        await sleep(Math.min(500, remaining()));
        continue;
      }
      let inventory;
      try { inventory = JSON.parse(raw); } catch { throw Error('Invalid iOS simulator inventory'); }
      if (!inventory?.devices || typeof inventory.devices !== 'object' || Array.isArray(inventory.devices)) throw Error('Invalid iOS simulator inventory');
      const matches = [];
      for (const [registeredRuntime, devices] of Object.entries(inventory.devices)) {
        if (!Array.isArray(devices)) throw Error('Invalid iOS simulator inventory');
        for (const item of devices) if (item?.udid === device) matches.push({ registeredRuntime, item });
      }
      if (matches.length !== 1 || matches[0].registeredRuntime !== runtime || matches[0].item.isAvailable !== true)
        throw Error('Owned iOS simulator is unavailable or has a different runtime');
      const state = matches[0].item.state;
      deviceState = ['Booted', 'Booting', 'Shutdown', 'Creating'].includes(state) ? state : 'unknown';
      if (deviceState === 'unknown') throw Error('Invalid iOS simulator state');
      if (deviceState === 'Booted') {
        stage = 'springboard';
        const timeout = Math.min(probeMs, remaining());
        try {
          const services = inspectIosServices(run('xcrun', serviceArgs, false, timeout));
          probeTimeout = undefined;
          if (services.servicesTruncated) throw Error('Incomplete iOS simulator service inventory');
          if (services.appPidPresent) throw Error('Qualification app is already running before launch');
          springboardPidPresent = services.springboardPidPresent;
          if (springboardPidPresent) { remaining(); status = 'ready'; stage = 'ready'; return; }
        } catch (error) {
          rememberTimeout(error, serviceArgs);
        }
      }
      await sleep(Math.min(500, remaining()));
    }
  } finally {
    const observedElapsedMs = now() - started;
    const elapsedMs = Math.max(0, Math.min(600000, observedElapsedMs));
    const evidence = Object.freeze({ version: 1, status, stage, device, runtime, deviceState,
      springboardPidPresent, probes, elapsedMs, deadlineMs,
      deadlineExceeded: observedElapsedMs >= deadlineMs, elapsedTruncated: observedElapsedMs > 600000 });
    if (status === 'ready') record(evidence);
    else { try { record(evidence); } catch { /* Preserve the original readiness failure. */ } }
  }
}

/** Persist running/completed stages without collecting command output or app data. */
function createIosStageRecorder(record, now = () => performance.now()) {
  const stages = [];
  const publish = () => record(Object.freeze({ version: 1, stages: Object.freeze(stages.map((row) => Object.freeze({ ...row }))) }));
  return async (stage, action) => {
    if (!/^(prebooted|create|boot|bootstatus|install|container|terminate|(?:readiness|launch|report)-(?:create|restart))$/.test(stage) || stages.length >= 16)
      throw Error('Invalid iOS qualification stage');
    const row = { stage, status: 'running', elapsedMs: null };
    stages.push(row); publish();
    const started = now();
    try { const result = await action(); row.status = 'complete'; return result; }
    catch (error) { row.status = 'failed'; throw error; }
    finally {
      row.elapsedMs = Math.max(0, Math.min(600000, now() - started));
      if (row.status === 'failed') { try { publish(); } catch { /* Preserve the original stage failure. */ } }
      else publish();
    }
  };
}

module.exports = { prepareIosSimulator, createIosStageRecorder, inspectIosServices, assertOwnedIosDevice };
