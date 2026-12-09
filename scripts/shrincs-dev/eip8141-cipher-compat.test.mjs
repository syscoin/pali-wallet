import assert from 'node:assert/strict';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  scryptSync,
  webcrypto,
} from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import { gcm } from '@noble/ciphers/aes.js';
import { privateFreshUri } from '../../apps/mobile/src/crypto/privateFreshPage.generated.ts';
import { generateFreshP2mrHost } from '../../source/wallet/freshP2mrHost.ts';
import { createFixtureSigner } from './development-signer.mjs';

const wasm = readFileSync(new URL('./private-signer.wasm', import.meta.url));
const sha = (data, encoding) =>
  createHash('sha256').update(data).digest(encoding);
const password = 'public fixture only; not a real wallet password';
const aad = Buffer.from('shrincs-private-v1');
const derive = (p, salt) => scryptSync(p, salt, 32, { N: 16384, r: 8, p: 1 });

function opensslEncrypt(key, iv, input, additionalData) {
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  if (additionalData) cipher.setAAD(additionalData);
  return Buffer.concat([
    cipher.update(input),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

function opensslDecrypt(key, iv, input, additionalData) {
  const cipher = createDecipheriv('aes-256-gcm', key, iv);
  if (additionalData) cipher.setAAD(additionalData);
  cipher.setAuthTag(input.subarray(-16));
  return Buffer.concat([cipher.update(input.subarray(0, -16)), cipher.final()]);
}

function nativeFixture() {
  const html = Buffer.from(privateFreshUri.split(',')[1], 'base64').toString();
  const script = html.match(/<script>([\s\S]*)<\/script>$/)?.[1];
  assert.ok(script);
  assert.ok(
    html.includes(`script-src &#39;sha256-${sha(script, 'base64')}&#39;`)
  );
  let id = 0;
  let pending;
  let ready = false;
  const context = {
    AbortController,
    TextDecoder,
    TextEncoder,
    Uint8Array,
    URL,
    atob,
    crypto: webcrypto,
    document: { baseURI: privateFreshUri },
    fetch(url, opts) {
      assert.equal(new URL(url).protocol, 'data:');
      return fetch(url, opts);
    },
    WebAssembly: Object.assign(Object.create(WebAssembly), {
      async compile(source, ...rest) {
        const bytes = Buffer.from(source);
        assert.deepEqual(
          bytes,
          wasm,
          'Native worker must run the original pinned Rust WASM'
        );
        return WebAssembly.compile(source, ...rest);
      },
    }),
    ReactNativeWebView: {
      postMessage(message) {
        const response = JSON.parse(message);
        if (response.ready) {
          ready = true;
          return;
        }
        const { resolve, reject } = pending;
        assert.equal(response.id, id);
        pending = undefined;
        if (response.error) reject(Error('Signer refused request'));
        else resolve(response.value);
      },
    },
  };
  context.self = context;
  runInNewContext(script, context);
  assert.ok(ready);
  return (args) =>
    new Promise((resolve, reject) => {
      assert.equal(pending, undefined);
      pending = { resolve, reject };
      context.paliFreshInput(
        Buffer.from(JSON.stringify({ ...args, id: ++id })).toString('base64')
      );
    });
}

test('Noble AES-GCM preserves private-profile ciphertext bytes and authenticates AAD', () => {
  const root = Buffer.alloc(48, 0x85);
  const key = Buffer.alloc(32, 0x6f);
  const iv = Buffer.alloc(12, 0x32);
  const ciphertext = opensslEncrypt(key, iv, root, aad);
  assert.deepEqual(Buffer.from(gcm(key, iv, aad).encrypt(root)), ciphertext);
  assert.deepEqual(Buffer.from(gcm(key, iv, aad).decrypt(ciphertext)), root);
  assert.throws(() =>
    gcm(key, iv, Buffer.from('changed-profile')).decrypt(ciphertext)
  );
  assert.throws(() => gcm(Buffer.alloc(32, 7), iv, aad).decrypt(ciphertext));
});

test('extension host preserves the wrapped-seed format with the same Rust WASM', async () => {
  const key = Buffer.alloc(32, 0x51);
  const fetchBefore = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.equal(
      String(url),
      new URL('./private-signer.wasm', import.meta.url).href
    );
    return new Response(wasm);
  };
  let host;
  try {
    host = await generateFreshP2mrHost(key.toString('hex'));
    const wrapped = Buffer.from(host.wrapped, 'hex');
    assert.equal(wrapped.length, 12 + 48 + 16);
    const seed = opensslDecrypt(
      key,
      wrapped.subarray(0, 12),
      wrapped.subarray(12)
    );
    const reference = await createFixtureSigner(
      await WebAssembly.compile(wasm),
      seed,
      true,
      'p2mr'
    );
    assert.equal(host.publicKey, reference.publicKey.toString('hex'));
  } finally {
    globalThis.fetch = fetchBefore;
    host?.close();
  }
});

test('native wrapper opens an existing record, rejects tampering and preserves backup format', async () => {
  const salt = Buffer.alloc(32, 0x35);
  const iv = Buffer.alloc(12, 0x46);
  const root = Buffer.alloc(48, 0x57);
  const backup = Buffer.concat([
    salt,
    iv,
    opensslEncrypt(derive(password, salt), iv, root, aad),
  ]);
  const restored = nativeFixture();
  assert.equal(
    await restored({ op: 'restore', password, backup: backup.toString('hex') }),
    backup.toString('hex')
  );
  assert.ok((await restored({ op: 'frameOwner', rotation: 0 })).publicKey);

  const tampered = Buffer.from(backup);
  tampered[tampered.length - 1] ^= 1;
  await assert.rejects(
    nativeFixture()({
      op: 'restore',
      password,
      backup: tampered.toString('hex'),
    }),
    /refused/
  );
  await assert.rejects(
    nativeFixture()({
      op: 'restore',
      password: password + ' changed',
      backup: backup.toString('hex'),
    }),
    /refused/
  );

  const created = Buffer.from(
    await nativeFixture()({ op: 'create', password }),
    'hex'
  );
  assert.equal(created.length, 108);
  assert.equal(
    opensslDecrypt(
      derive(password, created.subarray(0, 32)),
      created.subarray(32, 44),
      created.subarray(44),
      aad
    ).length,
    48
  );
});
