import assert from 'node:assert/strict';
import {
  openSync,
  closeSync,
  fstatSync,
  readFileSync,
  constants,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
export function readPrivatePairingKey(keyPath) {
  const fd = openSync(
    keyPath,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  );
  try {
    const info = fstatSync(fd);
    assert.ok(
      info.isFile() &&
        info.uid === process.getuid() &&
        (info.mode & 0o077) === 0 &&
        [64, 65].includes(info.size)
    );
    if (process.platform === 'darwin') {
      // macOS /dev/fd entries have their own ACL. Inspect the open key descriptor itself.
      execFileSync(
        '/usr/bin/python3',
        [
          '-I',
          '-c',
          `
import ctypes as c, errno, sys
lib = c.CDLL(None, use_errno=True)
lib.acl_get_fd_np.argtypes = [c.c_int, c.c_int]
lib.acl_get_fd_np.restype = c.c_void_p
lib.acl_get_entry.argtypes = [c.c_void_p, c.c_int, c.POINTER(c.c_void_p)]
lib.acl_get_tag_type.argtypes = [c.c_void_p, c.POINTER(c.c_int)]
lib.acl_free.argtypes = [c.c_void_p]
acl = lib.acl_get_fd_np(3, 0x100)
if not acl:
    sys.exit(0 if c.get_errno() == errno.ENOENT else 1)
try:
    entry = c.c_void_p()
    cursor = 0
    while lib.acl_get_entry(acl, cursor, c.byref(entry)) == 0:
        tag=c.c_int()
        if lib.acl_get_tag_type(entry,c.byref(tag)) != 0 or tag.value != 2:
            sys.exit("Private pairing key has an extended ACL grant")
        cursor=-1
finally:
    lib.acl_free(acl)
`,
        ],
        { stdio: ['ignore', 'ignore', 'pipe', fd] }
      );
    }
    const keyText = readFileSync(fd, 'utf8').replace(/\n$/, '');
    assert.match(keyText, /^[0-9a-f]{64}$/);
    return Buffer.from(keyText, 'hex');
  } finally {
    closeSync(fd);
  }
}
