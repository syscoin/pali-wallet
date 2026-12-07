# SHAKE-128-24

The SHAKE256 sponge and hash routines derive from the public-domain SPHINCS+
reference at `7ec789ace6874d875f4bb84cb61b81155398167e`. This build
namespaces the sponge and erases its temporary arrays. The SHAKE address
uses all 32 bytes, with the four-byte keypair field starting at offset 20.

Run `python3 apps/mobile/modules/pali-wallet-crypto/tests/run-slh-shake.py`
to regenerate a full split and cached signature against a PyCryptodome 4.7.0
fixture. The test key comes from SP 800-230 IPD corpus revision
`71660aa4b8ba5ae10ea62b3ab75ada2ce5df3264` at
`test_vectors/pycryptodome_test_vectors/PublicKey/SLHDSA/SLH-DSA-SP800-230-ipd.json`.
The signer used deterministic external signing with empty context and the
32-byte SHA-256 digest of the ASCII string
`zkSYS SLH-DSA 128-24 external-pure benchmark message 0`. The fixture
stores the message, public key and signature in that order. The test uses
the fixture's XMSS authentication path to populate a sparse tree.
