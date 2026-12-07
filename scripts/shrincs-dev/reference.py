"""Regenerate development payment vectors using Foundry cast and the pinned draft Python SHRINCS.

Run with shrincs-bip@0dc3bf328c2e20527e726a8b09f76b4613740c7e/impl on PYTHONPATH.
"""
import hashlib
import json
import subprocess

import shrincs


def cast(*args):
    return bytes.fromhex(subprocess.check_output(["cast", *args], text=True).strip()[2:])


def hexbytes(value):
    return "0x" + value.hex()


def keccak(value):
    return cast("keccak", hexbytes(value))


def encoding(fields):
    def fields_to_hex(value):
        if isinstance(value, list):
            return [fields_to_hex(item) for item in value]
        if isinstance(value, int):
            value = value.to_bytes((value.bit_length() + 7) // 8, "big")
        return hexbytes(value)
    return b"\x06" + cast("to-rlp", json.dumps(fields_to_hex(fields)))


def payment(data, fee=10**18, sender=b"\x11" * 20, call=b""):
    return [31337, 7, sender, [
        [3, 0, (258).to_bytes(20, "big"), [500000, 0], 0, data],
        [1, 3, b"", [65536, 0], 0, b""],
        [2, 0, b"\x22" * 20, [65536, 183600], 100, call],
    ], [fee, 10**9], []]


secret, public = shrincs.shrincs_keygen(bytes(range(48, 96)), bytes([0, 8]))
key = hashlib.sha256(public).digest()
claim = key + bytes(32)
vectors = []
for leaf, sig_len in [(0, 548), (None, 5777)]:
    proof_len = len(public) + sig_len
    digest = keccak(encoding(payment([claim, proof_len])))
    sig = shrincs.shrincs_sign(digest, b"", secret, leaf, None)
    assert len(sig) == sig_len and shrincs.shrincs_verify(digest, sig, b"", public)
    proof = public + sig
    raw = encoding(payment(claim + proof))
    tx_id = keccak(encoding([digest, keccak(keccak(proof))]))
    altered = proof[:-1] + bytes([proof[-1] ^ 1])
    altered_id = keccak(encoding([digest, keccak(keccak(altered))]))
    vectors.append(dict(alteredId=hexbytes(altered_id), digest=hexbytes(digest), id=hexbytes(tx_id),
                        rawSha256=hexbytes(hashlib.sha256(raw).digest())))
length = 48 + 548
mutations = dict(
    fee=keccak(encoding(payment([claim, length], fee=10**18+1))),
    sender=keccak(encoding(payment([claim, length], sender=b"\x33"*20))),
    call=keccak(encoding(payment([claim, length], call=b"\xab"))),
    key=keccak(encoding(payment([bytes([key[0] ^ 1])+key[1:]+bytes(32), length]))),
    length=keccak(encoding(payment([claim, length+1]))),
)
print(json.dumps(dict(publicKey=hexbytes(public), vectors=vectors,
                      mutations={k: hexbytes(v) for k,v in mutations.items()}), indent=2))
