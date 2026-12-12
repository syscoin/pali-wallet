import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readPrivatePairingKey } from './private-pairing-key.mjs';
test('reads an owner-only pairing key, rejects symlinks and Darwin ACLs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pali-key-mode-')),
    key = join(dir, 'key'),
    link = join(dir, 'alias');
  try {
    writeFileSync(key, 'ab'.repeat(32), { mode: 0o600 });
    assert.equal(readPrivatePairingKey(key).toString('hex'), 'ab'.repeat(32));
    symlinkSync(key, link);
    assert.throws(() => readPrivatePairingKey(link));
    if (process.platform === 'darwin') {
      execFileSync('/bin/chmod', ['+a', 'everyone deny delete', key]);
      assert.equal(readPrivatePairingKey(key).length, 32);
      execFileSync('/bin/chmod', ['-N', key]);
      execFileSync('/bin/chmod', ['+a', 'everyone allow read', key]);
      assert.throws(() => readPrivatePairingKey(key));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
