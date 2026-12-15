import {
  entropyToMnemonic,
  mnemonicToEntropy,
  mnemonicToSeedSync,
  validateMnemonic,
} from 'bip39';
import { spawnSync } from 'child_process';
import { webcrypto } from 'crypto';
import { Interface, JsonFragment, ParamType } from 'ethers/abi';
import { LangEn } from 'ethers/wordlists';
import fs from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';
import { runInNewContext } from 'vm';

import compactAbiJson from '../../source/config/loaders/compactAbiJson';
import compactEnglishWordlist from '../../source/config/loaders/compactEnglishWordlist';
import compactGuardian from '../../source/config/loaders/compactGuardian';
import packageShrincs from '../../source/config/loaders/packageShrincs';
import { SHRINCS_PAYMENT_BASE64 } from '../../source/wallet/regtestShrincsPaymentBytes';

it('preserves every byte of the packaged Guardian deployment', () => {
  const file = 'source/wallet/guardianDeployment.mjs';
  const original = fs.readFileSync(resolve(file), 'utf8');
  const packed = compactGuardian(original);
  expect(packed.length).toBeLessThan(original.length);
  const run = spawnSync(process.execPath, ['--input-type=module'], {
    encoding: 'utf8',
    input: `import {deepStrictEqual} from 'node:assert/strict';
      import {guardianDeployment as original} from './${file}';
      ${packed}
      deepStrictEqual(guardianDeployment, original);`,
  });
  expect([run.status, run.stderr]).toEqual([0, '']);
  expect(() => compactGuardian("recoveryInitCode: '0xabc'")).toThrow(/hex/);
});

it('counts both SHRINCS loaders and rejects missing or mismatched programs', () => {
  const dir = fs.mkdtempSync(resolve(tmpdir(), 'pali-guardian-budget-'));
  const guard = resolve(dir, 'js/guardian-hd.bundle.js');
  const program = resolve(dir, 'assets/shrincs.wasm');
  const sentry = resolve(dir, 'assets/sentry-shrincs.wasm');
  const sdk = resolve(require.resolve('@sidhujag/sysweb3-sentry'), '..');
  const resourcePath = resolve(sdk, 'shrincs-verifier.js');
  const check = () =>
    spawnSync(
      process.execPath,
      [resolve(__dirname, '../../scripts/check-bundle-size.js'), dir],
      { encoding: 'utf8' }
    );
  try {
    fs.mkdirSync(resolve(dir, 'js'));
    fs.mkdirSync(resolve(dir, 'assets'));
    fs.writeFileSync(resolve(dir, 'js/contentScript.bundle.js'), '');
    const base = '<script src="js/wallet-base.bundle.js"></script>';
    const state = '<script src="js/wallet-state.bundle.js"></script>';
    fs.writeFileSync(resolve(dir, 'js/wallet-base.bundle.js'), 'base');
    fs.writeFileSync(resolve(dir, 'js/wallet-state.bundle.js'), 'state');
    for (const name of ['app', 'external']) {
      fs.writeFileSync(resolve(dir, 'js/' + name + '.bundle.js'), name);
      fs.writeFileSync(
        resolve(dir, name + '.html'),
        base + state + '<script src="js/' + name + '.bundle.js"></script>'
      );
    }
    const ledger = resolve(dir, 'ledger.html');
    const preload = base + '<script src="js/wallet-core.bundle.js"></script>';
    const host = '<script src="js/ledgerHost.bundle.js"></script>';
    fs.writeFileSync(ledger, preload + host);
    fs.writeFileSync(resolve(dir, 'js/ledgerHost.bundle.js'), 'host');
    const files = {
      addDependency: jest.fn(),
      emitFile: (name: string, data: Buffer) =>
        fs.writeFileSync(resolve(dir, name), data),
    };
    const chunk = packageShrincs.call({
      ...files,
      context: resolve(__dirname, '../../source/wallet'),
    });
    const background = packageShrincs.call(
      { ...files, context: sdk, resourcePath },
      fs.readFileSync(resourcePath, 'utf8')
    );
    fs.writeFileSync(resolve(dir, 'js/background.bundle.js'), background);
    fs.writeFileSync(resolve(dir, 'js/wallet-core.bundle.js'), 'core');
    expect(check().status).toBe(1);
    fs.writeFileSync(guard, chunk);
    const result = check();
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).background.bytes).toBe(
      Buffer.byteLength(chunk) + Buffer.byteLength(background) + 13
    );
    expect(JSON.parse(result.stdout).ledgerHost.bytes).toBe(12);
    expect(JSON.parse(result.stdout).app.bytes).toBe(12);
    for (const scripts of [
      host,
      host + preload,
      preload + preload + host,
      preload + state + host,
    ]) {
      fs.writeFileSync(ledger, scripts);
      expect(check().status).toBe(1);
    }
    fs.writeFileSync(ledger, preload + host);
    const app = resolve(dir, 'app.html');
    const original = fs.readFileSync(app, 'utf8');
    for (const html of [
      original.replace(state, ''),
      original.replace(base, ''),
      state + original,
      preload + original,
    ]) {
      fs.writeFileSync(app, html);
      expect(check().status).toBe(1);
    }
    fs.writeFileSync(app, original);
    fs.unlinkSync(resolve(dir, 'js/wallet-core.bundle.js'));
    expect(check().status).toBe(1);
    fs.writeFileSync(resolve(dir, 'js/wallet-core.bundle.js'), 'core');
    const lazy = resolve(dir, 'js/1.bundle.js');
    fs.writeFileSync(lazy, background.replace(/'[0-9a-f]{64}'/, "'invalid'"));
    expect(check().status).toBe(1);
    fs.writeFileSync(lazy, background);
    fs.writeFileSync(resolve(dir, 'js/background.bundle.js'), '');
    expect(check().status).toBe(0);
    for (const path of [program, sentry]) {
      const bytes = fs.readFileSync(path);
      fs.writeFileSync(path, Buffer.from('0061736d01000000', 'hex'));
      expect(check().status).toBe(1);
      fs.unlinkSync(path);
      expect(check().status).toBe(1);
      fs.writeFileSync(path, bytes);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('loads the packaged SHRINCS program once and isolates each instance', async () => {
  const emitFile = jest.fn();
  const source = packageShrincs.call({
    context: resolve(__dirname, '../../source/wallet'),
    addDependency: jest.fn(),
    emitFile,
  });
  const bytes = Uint8Array.from(Buffer.from(SHRINCS_PAYMENT_BASE64, 'base64'));
  expect(emitFile).toHaveBeenCalledWith(
    'assets/shrincs.wasm',
    Buffer.from(bytes)
  );
  expect(source).not.toContain(SHRINCS_PAYMENT_BASE64);
  const fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: true, arrayBuffer: () => new ArrayBuffer(1) })
    .mockResolvedValue({ ok: true, arrayBuffer: () => bytes.buffer });
  const load = runInNewContext(
    source.replace('export ', '') + '\ninstantiateShrincs',
    {
      URL,
      WebAssembly,
      crypto: webcrypto,
      fetch,
      location: { href: 'chrome-extension://test/js/background.bundle.js' },
    }
  );
  expect(fetch).not.toHaveBeenCalled();
  await expect(load()).rejects.toThrow('Invalid SHRINCS worker');
  const [a, b] = await Promise.all([load(), load()]);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][0].href).toBe(
    'chrome-extension://test/assets/shrincs.wasm'
  );
  expect(a.exports.memory.buffer).not.toBe(b.exports.memory.buffer);
});

it('loads the exact Sentry program lazily and isolates concurrent SDK calls', async () => {
  const context = resolve(require.resolve('@sidhujag/sysweb3-sentry'), '..');
  const resourcePath = resolve(context, 'shrincs-verifier.js');
  const verifier = fs.readFileSync(resourcePath, 'utf8');
  const emitFile = jest.fn();
  const loader = { context, resourcePath, addDependency: jest.fn(), emitFile };
  const source = packageShrincs.call(loader, verifier);
  const [asset, bytes] = emitFile.mock.calls[0];
  expect(asset).toBe('assets/sentry-shrincs.wasm');
  expect(
    fs.readFileSync(resolve(context, 'shrincs-worker-bytes.js'), 'utf8')
  ).toContain(bytes.toString('base64'));
  expect(source).not.toContain('SHRINCS_WORKER_BASE64');
  const fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: true, arrayBuffer: () => new ArrayBuffer(1) })
    .mockResolvedValue({
      ok: true,
      arrayBuffer: () => Uint8Array.from(bytes).buffer,
    });
  const instantiate = jest.fn((module: WebAssembly.Module) =>
    WebAssembly.instantiate(module)
  );
  const verifyOwner = runInNewContext(
    source
      .slice(source.indexOf('async function compileShrincs'))
      .replace(/^export /gm, '') + '\nverifyShrincsOwner',
    {
      URL,
      WebAssembly: { compile: WebAssembly.compile, instantiate },
      crypto: webcrypto,
      fetch,
      nonzero: (data: Uint8Array) => data.some(Boolean),
      location: { href: 'moz-extension://test/js/background.bundle.js' },
    }
  );
  const verify = () =>
    verifyOwner(
      new Uint8Array(48).fill(1),
      new Uint8Array(32),
      new Uint8Array(548)
    );
  expect(fetch).not.toHaveBeenCalled();
  await expect(verify()).rejects.toThrow('Invalid SHRINCS worker');
  await expect(Promise.all([verify(), verify()])).resolves.toEqual([
    false,
    false,
  ]);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][0].href).toBe('moz-extension://test/' + asset);
  const [first, second] = await Promise.all(
    instantiate.mock.results.map((r) => r.value)
  );
  expect(first.exports.memory.buffer).not.toBe(second.exports.memory.buffer);
  expect(() => packageShrincs.call(loader, '')).toThrow('Unexpected Sentry');
});

type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

function readInstalledJson(modulePath: string): string {
  return fs.readFileSync(require.resolve(modulePath), 'utf8');
}

function executeGenerated<T>(source: string): T {
  const generatedModule = { exports: undefined as unknown };
  const scopedRequire = (modulePath: string) => {
    if (modulePath !== 'ethers/wordlists') {
      throw new Error(`Unexpected generated dependency: ${modulePath}`);
    }
    return jest.requireActual<typeof import('ethers/wordlists')>(modulePath);
  };
  // Execute only this build loader's locally generated fixture, outside production.
  const execute = new Function('module', 'require', source);
  execute(generatedModule, scopedRequire);
  return generatedModule.exports as T;
}

function expectExactMutableJson(
  original: JsonValue,
  emitted: JsonValue,
  references = new Set<object>()
): void {
  if (original === null || typeof original !== 'object') {
    expect(emitted).toBe(original);
    return;
  }
  expect(emitted).not.toBeNull();
  expect(typeof emitted).toBe('object');
  const emittedObject = emitted as object;
  expect(references.has(emittedObject)).toBe(false);
  references.add(emittedObject);
  expect(Object.getPrototypeOf(emitted)).toBe(Object.getPrototypeOf(original));
  expect(Reflect.ownKeys(emittedObject)).toEqual(Reflect.ownKeys(original));
  expect(Object.isExtensible(emitted)).toBe(Object.isExtensible(original));
  expect(Object.isSealed(emitted)).toBe(Object.isSealed(original));
  expect(Object.isFrozen(emitted)).toBe(Object.isFrozen(original));
  for (const key of Reflect.ownKeys(original)) {
    const expected = Object.getOwnPropertyDescriptor(original, key)!;
    const actual = Object.getOwnPropertyDescriptor(emittedObject, key)!;
    expect({ ...actual, value: undefined }).toEqual({
      ...expected,
      value: undefined,
    });
    expectExactMutableJson(expected.value, actual.value, references);
  }
}

function sampleAbiValue(parameter: ParamType): unknown {
  if (parameter.isArray()) {
    return Array.from(
      { length: parameter.arrayLength < 0 ? 2 : parameter.arrayLength },
      () => sampleAbiValue(parameter.arrayChildren)
    );
  }
  if (parameter.isTuple()) {
    return parameter.components.map(sampleAbiValue);
  }
  if (parameter.type === 'address') {
    return '0x1111111111111111111111111111111111111111';
  }
  if (parameter.type === 'bool') return true;
  if (parameter.type === 'string') return 'ABI parity fixture';
  if (/^u?int\d*$/.test(parameter.type)) return BigInt(7);
  const bytes = parameter.type.match(/^bytes(\d*)$/);
  if (bytes) return '0x' + '11'.repeat(Number(bytes[1]) || 3);
  throw new Error(`Unsupported fixture parameter: ${parameter.type}`);
}

const abiNames = ['erc20', 'erc721', 'erc1155'];
const englishSource = readInstalledJson('bip39/src/wordlists/english.json');
const englishOriginal: string[] = JSON.parse(englishSource);

describe('lossless compact contract ABI data', () => {
  it.each(abiNames)(
    'preserves every %s value, property order and independently mutable object',
    (name) => {
      const source = readInstalledJson(
        `@sidhujag/sysweb3-utils/cjs/abi/${name}.json`
      );
      const original: JsonValue[] = JSON.parse(source);
      const generated = compactAbiJson(source);
      const emitted = executeGenerated<JsonValue[]>(generated);

      expect(JSON.stringify(emitted)).toBe(JSON.stringify(original));
      expectExactMutableJson(original, emitted);
      (emitted[0] as Record<string, JsonValue>).mutation = true;
      emitted.push({ mutation: true });
      expect(JSON.stringify(original)).toBe(JSON.stringify(JSON.parse(source)));
      expect(executeGenerated<JsonValue[]>(generated)).toEqual(original);
    }
  );

  it.each(abiNames)(
    'preserves all %s fragments, selectors and encoded calls, results and events',
    (name) => {
      const source = readInstalledJson(
        `@sidhujag/sysweb3-utils/cjs/abi/${name}.json`
      );
      const original = new Interface(JSON.parse(source));
      const emitted = new Interface(
        executeGenerated<JsonFragment[]>(compactAbiJson(source))
      );

      expect(
        emitted.fragments.map((fragment) => fragment.format('json'))
      ).toEqual(original.fragments.map((fragment) => fragment.format('json')));
      for (const fragment of original.fragments) {
        if (fragment.type === 'function') {
          const signature = fragment.format('sighash');
          const expected = original.getFunction(signature)!;
          const actual = emitted.getFunction(signature)!;
          expect(actual.selector).toBe(expected.selector);
          const values = expected.inputs.map(sampleAbiValue);
          const data = original.encodeFunctionData(expected, values);
          expect(emitted.encodeFunctionData(actual, values)).toBe(data);
          expect(emitted.decodeFunctionData(actual, data)).toEqual(
            original.decodeFunctionData(expected, data)
          );
          const results = expected.outputs.map(sampleAbiValue);
          const result = original.encodeFunctionResult(expected, results);
          expect(emitted.encodeFunctionResult(actual, results)).toBe(result);
          expect(emitted.decodeFunctionResult(actual, result)).toEqual(
            original.decodeFunctionResult(expected, result)
          );
        }
        if (fragment.type === 'event') {
          const signature = fragment.format('sighash');
          const expected = original.getEvent(signature)!;
          const actual = emitted.getEvent(signature)!;
          expect(actual.topicHash).toBe(expected.topicHash);
          expect(actual.anonymous).toBe(expected.anonymous);
          expect(actual.inputs.map((input) => input.indexed)).toEqual(
            expected.inputs.map((input) => input.indexed)
          );
          const values = expected.inputs.map(sampleAbiValue);
          const event = original.encodeEventLog(expected, values);
          expect(emitted.encodeEventLog(actual, values)).toEqual(event);
          expect(
            emitted.decodeEventLog(actual, event.data, event.topics)
          ).toEqual(
            original.decodeEventLog(expected, event.data, event.topics)
          );
        }
        if (fragment.type === 'error') {
          const signature = fragment.format('sighash');
          const expected = original.getError(signature)!;
          const actual = emitted.getError(signature)!;
          expect(actual.selector).toBe(expected.selector);
          const values = expected.inputs.map(sampleAbiValue);
          expect(emitted.encodeErrorResult(actual, values)).toBe(
            original.encodeErrorResult(expected, values)
          );
        }
      }
    }
  );

  it('creates fresh nested constants and preserves own prototype-looking keys', () => {
    const source = JSON.stringify(
      [1, 2, 3].map((id) => ({
        id,
        constant: JSON.parse(
          '{"__proto__":{"polluted":true},"constructor":{"value":1},"items":[{"name":"same"}]}'
        ),
      }))
    );
    const original: JsonValue[] = JSON.parse(source);
    const emitted = executeGenerated<JsonValue[]>(compactAbiJson(source));

    expect(JSON.stringify(emitted)).toBe(source);
    expectExactMutableJson(original, emitted);
    const first = emitted[0] as Record<string, Record<string, JsonValue>>;
    expect(Object.hasOwn(first.constant, '__proto__')).toBe(true);
    expect('polluted' in first.constant).toBe(false);
    (first.constant.items as JsonValue[]).push('changed');
    expect(emitted[1]).toEqual(original[1]);
    expect(emitted[2]).toEqual(original[2]);
  });

  it('pools repeated strings without sharing arrays or objects', () => {
    const repeated = 'repeated immutable ABI string';
    const source = JSON.stringify(
      Array.from({ length: 8 }, (_, id) => ({
        id,
        first: repeated,
        second: repeated,
        nested: [{ value: repeated }],
      }))
    );
    const original: JsonValue[] = JSON.parse(source);
    const generated = compactAbiJson(source);
    const emitted = executeGenerated<JsonValue[]>(generated);

    expect(generated.split(JSON.stringify(repeated))).toHaveLength(2);
    expect(JSON.stringify(emitted)).toBe(source);
    expectExactMutableJson(original, emitted);
    const first = emitted[0] as Record<string, JsonValue>;
    (first.nested as JsonValue[]).push('changed');
    expect(emitted[1]).toEqual(original[1]);
    expect(executeGenerated<JsonValue[]>(generated)).toEqual(original);
  });

  it('preserves pooled escaped strings and prototype-looking property names', () => {
    const escaped =
      'quotes " \\ newline\n tab\t Unicode 😀 lone surrogate \ud800';
    const source = JSON.stringify(
      Array.from({ length: 8 }, (_, id) =>
        JSON.parse(
          JSON.stringify({
            ['__proto__']: { value: escaped },
            constructor: [escaped],
            [escaped]: escaped,
            ['differentShape' + id]: id,
          })
        )
      )
    );
    const original: JsonValue[] = JSON.parse(source);
    const generated = compactAbiJson(source);
    const emitted = executeGenerated<JsonValue[]>(generated);

    expect(generated.split(JSON.stringify(escaped))).toHaveLength(2);
    expect(generated.split(JSON.stringify('__proto__'))).toHaveLength(2);
    expect(generated.split(JSON.stringify('constructor'))).toHaveLength(2);
    expect(JSON.stringify(emitted)).toBe(source);
    expectExactMutableJson(original, emitted);
    const first = emitted[0] as Record<string, JsonValue>;
    expect(Object.hasOwn(first, '__proto__')).toBe(true);
    expect('value' in first).toBe(false);
    const constructorValues = Object.getOwnPropertyDescriptor(
      first,
      'constructor'
    )!.value as JsonValue[];
    constructorValues.push('changed');
    (first.__proto__ as Record<string, JsonValue>).value = 'changed';
    expect(emitted[1]).toEqual(original[1]);
    expect(executeGenerated<JsonValue[]>(generated)).toEqual(original);
  });

  it('rejects a non-array contract ABI', () => {
    expect(() => compactAbiJson('{"type":"function"}')).toThrow(
      'Expected a contract ABI array'
    );
  });
});

describe('lossless compact BIP39 English data', () => {
  it('exports all 2048 words with the original plain-array shape and mutability', () => {
    const generated = compactEnglishWordlist(englishSource);
    const emitted = executeGenerated<string[]>(generated);

    expect(emitted).toHaveLength(2048);
    expect(JSON.stringify(emitted)).toBe(JSON.stringify(englishOriginal));
    expectExactMutableJson(englishOriginal, emitted);
    emitted[0] = 'changed';
    emitted.push('changed');
    expect(englishOriginal[0]).toBe('abandon');
    expect(LangEn.wordlist().getWord(0)).toBe('abandon');
    expect(executeGenerated<string[]>(generated)).toEqual(englishOriginal);
  });

  it.each([128, 160, 192, 224, 256])(
    'preserves BIP39 mnemonic and seed derivation for %i-bit entropy',
    (bits) => {
      const wordlist = executeGenerated<string[]>(
        compactEnglishWordlist(englishSource)
      );
      const entropy = Buffer.alloc(bits / 8, 0xa5).toString('hex');
      const mnemonic = entropyToMnemonic(entropy, englishOriginal);

      expect(entropyToMnemonic(entropy, wordlist)).toBe(mnemonic);
      expect(mnemonicToEntropy(mnemonic, wordlist)).toBe(entropy);
      expect(validateMnemonic(mnemonic, wordlist)).toBe(true);
      expect(
        mnemonicToSeedSync(entropyToMnemonic(entropy, wordlist), 'TREZOR')
      ).toEqual(mnemonicToSeedSync(mnemonic, 'TREZOR'));
    }
  );

  it('matches the standard zero-entropy BIP39 English seed vector', () => {
    const wordlist = executeGenerated<string[]>(
      compactEnglishWordlist(englishSource)
    );
    const mnemonic = entropyToMnemonic('00'.repeat(16), wordlist);

    expect(mnemonic).toBe(Array(11).fill('abandon').join(' ') + ' about');
    expect(mnemonicToSeedSync(mnemonic, 'TREZOR').toString('hex')).toBe(
      'c55257c360c07c72029aebc1b53c05ed0362ada38ead3e3e9efa3708e53495531f09a6987599d18264c1e1c92f2cf141630c7a3c4ab7c81b2f001698e7463b04'
    );
  });

  it('fails compilation if the supplied word list changes words, order or length', () => {
    const changedWord = [...englishOriginal];
    changedWord[0] = 'changed';
    for (const mismatch of [
      changedWord,
      [...englishOriginal].reverse(),
      englishOriginal.slice(1),
    ]) {
      expect(() => compactEnglishWordlist(JSON.stringify(mismatch))).toThrow(
        'BIP39 English data differs from the canonical word list'
      );
    }
  });
});
