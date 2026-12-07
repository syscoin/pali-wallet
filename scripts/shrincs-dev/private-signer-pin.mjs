import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export async function loadPrivateSigner(path) {
  const bytes = await readFile(path);
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    'f64e216d9bf76a961507b1524d617e6eea2c65d59765aff8e69aa7f3ce0a119e',
    'Private profiles require the reviewed Rust 1.97.1 signer build'
  );
  return WebAssembly.compile(bytes);
}
