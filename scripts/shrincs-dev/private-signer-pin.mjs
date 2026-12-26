import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export async function loadPrivateSigner(path) {
  const bytes = await readFile(path);
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    '81628cd1eadc6dd4c3337c3f5c275f9bf1c2383bb0ea23cd2b8206e23100b269',
    'Private profiles require the reviewed Rust 1.97.1 signer build'
  );
  return WebAssembly.compile(bytes);
}
