import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export async function loadPrivateSigner(path) {
  const bytes = await readFile(path);
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    'f43ff7c67fcf558d3b09726f4aac5e994969fff9dba82b1a47668cfc69e7a068',
    'Private profiles require the reviewed Rust 1.97.1 signer build'
  );
  return WebAssembly.compile(bytes);
}
