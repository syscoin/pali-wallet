"""Full-size native SHAKE signatures against an independent public fixture."""
import ctypes as c
import hashlib
import os
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

if not __debug__:
    raise RuntimeError("Run with Python assertions enabled")
tests = Path(__file__).resolve().parent
source = tests.parent / 'shared/slh'
names = ('pali_slh_native pali_slh_shake_native strict_rng pali_slh_secure_clear '
         'slhdsa_emscripten_wrapper address fors hash_sha2 merkle sha2 sign utils '
         'utilsx1 wots wotsx1 thash_sha2_simple').split()
with tempfile.TemporaryDirectory() as scratch:
    library = Path(scratch) / 'both.so'
    subprocess.run([os.environ.get('CC', 'clang'), '-shared', '-fPIC', '-O3', '-std=c11',
                    '-Wall', '-Wextra', '-Werror', '-pthread', '-I', str(source),
                    *(str(source / (name + '.c')) for name in names), '-o', str(library)], check=True)
    engine = c.CDLL(str(library))

# Without prototypes ctypes passes Python integers as C int, including the
# size_t lengths spilled onto the stack by the Linux x86-64 calling convention.
buffer = [c.c_void_p, c.c_size_t]
prototypes = {
    'pali_slh_shake_prelude': buffer * 4,
    'pali_slh_shake_fors_tree': buffer * 2 + [c.c_uint32] + buffer,
    'pali_slh_shake_finish': buffer * 7,
    'pali_slh_shake_sign_cached': buffer * 5,
    'pali_slh_shake_verify': buffer * 3,
    'pali_slh_verify': buffer * 3,
}
for name, arguments in prototypes.items():
    function = getattr(engine, name)
    function.argtypes = arguments
    function.restype = c.c_int

record = (tests / 'fixtures/slh_dsa_shake_128_24_m0.bin').read_bytes()
assert hashlib.sha256(record).hexdigest() == '00bd852c90faef3140b5c10684f3b03b87788256bed922f4509ded3027b13357'
# Published deterministic test key from the PyCryptodome IPD corpus.
sk = bytes.fromhex('e6758c25442e5f8129b421fe743b14496037af2d750370949aa934dbcaed7addc24873f4722ed6c4dfa5bc50acd8505d3aab8287eecf4a619966b787db94e206')
message, public_key, signature = record[:32], record[32:64], record[64:]
assert public_key == sk[32:] and len(signature) == 3856
optrand = public_key[:16]
prelude = c.create_string_buffer(46)
assert engine.pali_slh_shake_prelude(sk, 64, message, 32, optrand, 16, prelude, 46) == 0
assert prelude.raw[:16] == signature[:16]

# Only the root and the siblings of the signing leaf are read from the cached tree.
tree = c.create_string_buffer(134217712)
offset = 0
leaf = int.from_bytes(prelude.raw[-4:], 'big')
auth = signature[-352:]
for height in range(22):
    sibling = 16 * (offset + ((leaf >> height) ^ 1))
    tree[sibling:sibling + 16] = auth[16 * height:16 * (height + 1)]
    offset += 1 << (22 - height)
tree[16 * offset:16 * offset + 16] = public_key[16:]


def sign_tree(index):
    shard = c.create_string_buffer(416)
    assert engine.pali_slh_shake_fors_tree(sk, 64, prelude, 46, index, shard, 416) == 0
    assert shard.raw[:400] == signature[16 + 400 * index:16 + 400 * (index + 1)]
    return shard.raw


with ThreadPoolExecutor(max_workers=6) as pool:
    shards = list(pool.map(sign_tree, range(6)))
fors = b''.join(shard[:400] for shard in shards)
roots = b''.join(shard[400:] for shard in shards)
output = c.create_string_buffer(3856)
assert engine.pali_slh_shake_finish(sk, 64, message, 32, prelude, 46, fors, 2400,
                                     roots, 96, tree, len(tree), output, 3856) == 0
assert output.raw == signature
assert engine.pali_slh_shake_sign_cached(sk, 64, message, 32, optrand, 16, tree,
                                         len(tree), output, 3856) == 0
assert output.raw == signature

changed_message = bytes([message[0] ^ 1]) + message[1:]
assert engine.pali_slh_shake_verify(public_key, 32, message, 32, signature, 3856) == 0
assert engine.pali_slh_shake_verify(public_key, 32, changed_message, 32, signature, 3856) == 5
assert engine.pali_slh_verify(public_key, 32, message, 32, signature, 3856) == 5
print('SHAKE split and cached signatures match the external fixture; wrong suite and message rejected.')
