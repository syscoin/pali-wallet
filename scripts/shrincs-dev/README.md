# Development SHA-256 SHRINCS signer

Run `./scripts/shrincs-dev/run.sh` with Node and a Rust toolchain with the
`wasm32-unknown-unknown` target installed. Optionally pass 32-byte
hex digests. The script builds the corrected Rust implementation as WASM, checks
stateful and stateless reference signatures, and signs and verifies any supplied digests under
one fresh process-local test key. It prints signature lengths. Each invocation
discards the key. The fixed vector key only signs fixed test inputs.

The Rust source is pinned to AppliedPQC/shrincs-rs commit
`0ba917d9f0a9989d033d9fc2a31b97de9e1de35f`. Set `SHRINCS_SOURCE` to a
local Git checkout containing that commit to build without fetching it from
GitHub. The patch accounts for the eight zero bytes in the WOTS+C grinding
hash before the counter. The reference fingerprints in `check.mjs` come from
the Python implementation at SHRINCS/shrincs-bip commit
`0dc3bf328c2e20527e726a8b09f76b4613740c7e`.

The tool uses the first three leaves of the draft's unbalanced depth-eight
tree as a development example. After the third signature or loss of leaf state, the signer uses the draft’s
5,777-byte stateless path under the same public key. Recovery starts in
stateless mode. Production payment witness
encoding, native zkSYS authorization, Yukon, and persistent
custody require separate integration.

## EIP-8141 development payment template

The same command tests two type-`0x06` wire transactions against ethereum/EIPs
revision `7188434ff8a816c192663fb8b150ae344ad52fa3`. It uses the wallet's locked
`ethers` dependency. Add `--frame-vectors` to print each raw transaction, signing
digest, transaction ID, claim key and proof as JSON.

The template uses PROOF at the Syscoin development address `0x0102`, VERIFY at
the sender approving execution and payment, then SENDER to transfer the value.
It assumes installed sender code checks the registered key and proven claim.
The key is SHA-256 of the raw 48-byte public key. Proof bytes are the public
key followed by the signature. The zero claim message selects the canonical
transaction signing hash. Reserving a leaf before hashing fixes the proof length.
The development gas limits and chain ID 31337 are fixture parameters.

`reference.py` independently generates `payment-vectors.json` with Foundry
`cast` RLP and Keccak and the pinned Python SHRINCS draft. To regenerate,
run `PYTHONPATH=/path/to/shrincs-bip/impl python3 reference.py` in this folder.
The checks cover changed fee, sender, calldata, claim key, proof length and
same-length signature mutation. Encoding and signature verification run
locally. No frame is submitted or executed by this tool.
