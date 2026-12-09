import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export async function loadPrivateSigner(path) {
  const bytes = await readFile(path);
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    'd36a88f85b59db09f7607192a9de6ed2c805262c835ee8421e317146cda958aa',
    'Private profiles require the reviewed Rust 1.97.1 signer build'
  );
  return WebAssembly.compile(bytes);
}
