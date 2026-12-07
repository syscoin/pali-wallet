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
stateless mode. Payment witness
encoding, native zkSYS authorization, Yukon, and persistent
custody require separate integration.
