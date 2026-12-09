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
stateless mode. The isolated wallet builds also support the Core regtest payment
witness and native authorization on an operator-selected private zkOS node.
They persist an encrypted recovery backup before revealing a fresh address.
Short-signature reservations live only in the original signing host.
These development profiles use SHA-256 SHRINCS throughout.

The WASM build applies a separate prefix-cache patch after the grinding-vector
correction. It reuses only the SHA-256 state for `PK.seed || zero(48)` within a
single key generation, signing, or verification call. The compression function,
domain separation, key derivation, public keys and signature bytes are unchanged.
The frame worker also retains at most three openings in memory (birth plus two
recent rotations). An opening is only metadata for review; authorization still
requires the matching fresh signer and the existing one-use slot reservation.

Build with Rust 1.97.1 and its `wasm32-unknown-unknown` target. After a WASM change,
regenerate the committed signer and embedded payment worker, update the signer
hash pins, and regenerate the mobile HTML:

```sh
export RUSTUP_TOOLCHAIN=1.97.1
sh scripts/shrincs-dev/build.sh scripts/shrincs-dev/signer.rs scripts/shrincs-dev/private-signer.wasm
sh scripts/shrincs-dev/build-worker.sh
node scripts/shrincs-dev/build-fresh-native.cjs
node scripts/shrincs-dev/check.mjs scripts/shrincs-dev/private-signer.wasm
node scripts/shrincs-dev/frame-opening-cache.test.mjs
```

Use `node scripts/shrincs-dev/compare-wasm.mjs OLD.wasm NEW.wasm 15` for paired
synthetic differential checks and timing. The results measure WASM operations
only, not end-to-end wallet or hardware-device latency.

## EIP-8141 development payment template

The same command tests two type-`0x06` wire transactions against ethereum/EIPs
revision `7188434ff8a816c192663fb8b150ae344ad52fa3`. It uses the wallet's locked
`ethers` dependency. Add `--frame-vectors` to print each raw transaction, signing
digest, transaction ID, claim key and proof as JSON.

The template uses PROOF at the Syscoin development address `0x0102`, VERIFY at
the sender approving execution and payment, then SENDER to transfer the value.
The private zkOS profile validates the proven claim against the funded sender’s birth or installed owner commitment.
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

## Shared development signer and Syscoin regtest

Both payment templates invoke the same WASM implementation through
`development-signer.mjs`. Fresh process-local test signers use separate HKDF
labels for zkSYS and P2MR. The scope is fixed at initialization. zkSYS signs the
canonical frame digest with an empty context. P2MR signs the tapscript
`SIGHASH_DEFAULT` digest with the ASCII context `SYS_P2MR_SHRINCS_DEV`.
The explicit fixture constructor accepts published test seeds to reproduce
vectors. The harness has no wallet seed import, persistence, or broadcast path.

The P2MR template is for plain version-two payments on Core's opt-in regtest
draft at syscoin/syscoin commit `07a6b0db1d`. It authenticates the spent
witness-v2 script against the supplied genesis in wire byte order and the
48-byte public key. It constructs the `0xc4` payment leaf, its `0xc5` control
block and the four witness items. `p2mr-vectors.json` fingerprints the exact
stateful and stateless signatures and serialized transactions from Core's
`p2mr_regtest_draft_shrincs_payment` test. Changing the SHRINCS context
invalidates both modes with the original key and digest.

## Owner commitment frame fixtures

The owner-bound development template adds 64 signed bytes to VERIFY containing
the current salt and next owner commitment. The first fixture opens the account
at nonce zero. The next fixture opens the commitment installed by that first
spend. Each uses a fresh public key and salt. The caller of the template must
supply the trusted installed commitment for a later spend. The harness checks
the signatures and transaction IDs against the independent Python reference
and outputs both full transactions with `--frame-vectors`.

## Regtest wallet worker

The extension and mobile payment workers use the same pinned SHA256 upstream
source. Run `sh scripts/shrincs-dev/build-worker.sh` to regenerate their
embedded WASM with Rust 1.97.1 and the wasm32-unknown-unknown target. The
worker derives the 48-byte public key from a 48-byte seed using depth 8. It
signs the P2MR digest using the official 5777-byte fallback for portable accounts, verifies the signature and wipes the WASM memory after each job. Backups and seed-derived
accounts can exist on several devices, so seed-based signing always uses the fallback. Fresh random enrollment can instead retain an original-session signer that consumes up to three leaves. Regtest creation, receive publication and signing require
the selected endpoint to report active SHRINCS rules for the next block.

For normal wallet testing, set `EXPO_PUBLIC_PALI_SHRINCS_REGTEST=1` before
building an unpacked MV3 extension or an Expo native development binary.
These builds use a separate extension ID or native application identifier.
The test-coin registration is Syscoin regtest at `http://127.0.0.1:9130/`.
Set its endpoint to your development Blockbook in the network editor if needed.
The regular build uses Tanenbaum for that SLIP-44 account group.

The development harness's `--private-block-vectors` option prints the two
metered owner payments with the parent and post-state roots, account reads
and charged gas from zkOS's `private_block_diffs_reopen_with_signed_successor`
test. It verifies each signature, successor opening, transaction identifier
and fee calculation before export. The roots apply to the fixed test ledger.
A wallet signing for another ledger would need a trusted parent header and
authenticated account/commitment state, including proof of absence at birth.

For an end-to-end private ledger run, build zkOS's standalone development
ledger executable from the reviewed source and pin its SHA256 digest. Run
`sh scripts/shrincs-dev/run.sh --private-ledger /absolute/path/to/ledger SHA256`.
Pali starts that binary with private stdin/stdout, generates fresh process-local
owner keys and funds their address in the disposable local genesis. It checks
the sender and recipient snapshots before signing, verifies every signed proof,
and checks the transaction ID, fees, balances, nonce and installed successor at
the resulting state root. The four actions exercise two payments (including
the official stateless fallback), an intentional action revert and a payment
by the successor installed on revert. The local process owns the tree for the
duration of this run. Public RPC and normal EVM accounts are outside this lane.

### Persistent private wallet profile

An operator can select the separate Node wallet profile with
`RUSTUP_TOOLCHAIN=1.97.1 sh scripts/shrincs-dev/run.sh --private-profile`.
The commands below are arguments after that selector. Each reads the same
wallet password bytes on file descriptor 3, for example `3<private-password`.
Keep the password and encrypted wallet backed up separately. The port is a
decimal port number on 127.0.0.1. The pairing key is a mode-0600 file shared
only with the local operator node.

1. Run `create WALLET` to create an exclusively new encrypted wallet file.
   Give the printed public sender to the operator for their independent
   genesis manifest. `address WALLET` reproduces it after restart.
2. Start the operator's private node with its pinned genesis, guest, native
   executable and pairing key. Run `status WALLET GENESIS PORT PAIRING_KEY`
   to verify the chain identity, snapshot and installed owner.
3. Run `send WALLET GENESIS PORT PAIRING_KEY RECIPIENT VALUE` to approve an
   owner-bound payment. VALUE is an integer in the smallest native unit.
   Both ends authenticate each request and reply. The signer checks the current
   opening, transaction signature, stored receipt, fee, balances and successor.
   Action reverts still charge the fee and advance the owner rotation.
4. Use `receipt WALLET GENESIS PORT PAIRING_KEY TX_ID` to look up the printed
   transaction ID after an interrupted submission. The next signer derives its
   rotation from the paired node's authenticated current state and verifies the
   installed commitment. The CLI always signs statelessly.

The standalone development ledger builds from the prepared zkOS tree with
`ZKSYNC_USE_CUDA_STUBS=1 cargo +nightly-2026-02-10 build --locked --release -p zksync_os_api --features dev-frame-payment --example private_payment_ledger`.
Run `python3 scripts/shrincs-dev/private-profile-test.py SIGNER_WASM NODE_SCRIPT NATIVE_LEDGER GUEST_BIN`
to qualify a fresh enrollment, a payment, a revert, journal replay after restart,
receipt recovery and a successful successor payment. The CLI and wallet screens share the encrypted backup format.

Open **Settings → Advanced → Private zkSYS payments** in the isolated extension
or **Settings → Private zkSYS payments** in the isolated native app. Create or
unlock the private account and enter the operator genesis, numeric loopback port
and pairing key. A new account saves its encrypted backup before displaying
its sender. Review the amount, recipient, total fee cap, parent and owner rotation.
The wallet saves the signed ID before submission and can retrieve its immutable
receipt after restart. A physical mobile device needs its own loopback connection
to the operator, such as an Android USB reverse port forward. Only the isolated
app permits cleartext on 127.0.0.1. Enroll separate keys on separate private chains.

Run `node scripts/shrincs-dev/private-app-journey.mjs NODE_SCRIPT NATIVE_LEDGER GUEST_BIN`
after building the isolated Chromium extension. The test approves a payment and
a revert in the packaged extension, reopens its saved encrypted backup and
restarts the operator. It then sends two payments from the recovered mobile JS
profile using its actual isolated worker and verifies both receipts when the
second payment advances the tip before the first can inspect balances.

A newly created development app account generates its random master inside an
isolated signer. The extension owns a dedicated Worker. Native owns a fixed
offline WebView with its Expo module bridge disabled. Neither accepts a key
or leaf number from the caller. For native frames, the live signer can reserve three short signatures per rotation key (548, 564 and 580 bytes). It consumes a leaf when it reserves it. If a reservation is abandoned, that leaf stays consumed. After all three it uses the 5,777-byte stateless signature for that key. Signing with a newer rotation starts a fresh budget. If the chain returns to an older rotation after the signer has advanced, it uses the stateless fallback there. Locking the wallet, losing the signer or restoring from backup also selects the stateless path.

An exact retry rebroadcasts the saved signed transaction and consumes no leaf. A speed-up preserves the selected action. A cancellation replaces it with a zero-value action. Both require a new signature and explicit approval of the higher fees, and both compete at the original nonce and rotation until one is included. The legacy ordinary-payment profile retains its three short reservations across the first three rotations.

The extension and mobile regtest UTXO account creation screens also offer a fresh random payment key. The authenticated vault saves the separate imported-account recovery record before displaying the address. Export this payment key separately because a mnemonic cannot regenerate it. The original signer can use its first three leaves across transaction inputs. A restored wallet, an expired signing session or an exhausted key uses the 5,777-byte fallback. Phrase-backed accounts always use that fallback. Coin selection quotes the fee using full-size signatures, so a short witness can raise the effective fee rate. The reviewed transaction pays the quoted amount.
The native host bundle is reproducible with `node scripts/shrincs-dev/build-fresh-native.cjs`.

### Ordinary zkOS development node

In the payment screen, paste the operator's approved ordinary-node descriptor into
**Operator genesis JSON**. The descriptor identifies schema `ordinary-private-v1`,
chain ID `0x7a69`, the version-zero Merkle state root, guest SHA-256 and profile
marker. Enter the RPC port of the trusted local node. Pali checks these pins and
reads the sender at a sealed block before review and again before signing.

Enter the recipient, value and maximum total fee in base units. Use `0x` for a transfer
or enter up to 512 bytes of contract call data. The review shows the bytes, SEND gas,
priority fee, total fee cap and successor. Approval sends the signed envelope through
`eth_sendRawTransaction`. Use **Check stored receipt** to distinguish a pending payment
from a sealed success or revert. A sealed revert consumes the nonce and installs the successor.
Before sending, Pali saves the signed ID, approved recipient and owner rotation,
guest, successor and fee terms. A known pending payment requires explicit replacement
approval. Its total fee must cover at least the rounded-up 10% bump in per-gas
price and priority over each recorded competitor. If the node drops the original,
review again against the empty pool. The earlier signed transaction could still seal.

The node supplies block and receipt data over trusted loopback. The descriptor detects
configuration mistakes. Another process listening on that port can report the same public
descriptor. Pair only with a trusted local endpoint and use a separate account
for each private genesis. The wire digest binds chain ID 31337. Two fixtures
with different genesis roots can therefore accept the same signed envelope
if their nonce, owner commitment and other execution conditions agree.


### Reproduce an ordinary wallet payment from a clean mobile install

Use the Node version in the repository's `.nvmrc`. Download the four
`reviewed-native-sdk` tarballs from the Mobile foundation workflow for the
wallet revision being tested. The cache helper verifies every tarball against
the mobile lock before installation. From the wallet checkout, run:

```sh
gh run download "$PALI_MOBILE_WORKFLOW_RUN" --repo syscoin/pali-wallet \
  --name reviewed-native-sdk --dir "$SDK_ARTIFACT_DIR"
node .github/scripts/cache-reviewed-native-sdk.cjs "$SDK_ARTIFACT_DIR" npm
cd apps/mobile
npm ci --ignore-scripts
npm run postinstall
npx playwright install chromium
ORDINARY_PRIVATE_FIXTURE_SEAL_INTERVAL_MS=9000 \
node --import ./scripts/register-shared-test-dependencies.mjs \
  tests/ordinaryZksysProfile.live.ts "$ORDINARY_FIXTURE" "$APPROVED_FIXTURE_SHA256"
```

Use an independently approved absolute executable path and its SHA-256.
The command defaults to the v32 development guest. For the private v33 server
fixture, append `v33` after the executable SHA-256. This selects the separately
pinned native-payment guest from [OS #7](https://github.com/syscoin/zksync-os/pull/7).
Build the fixture from server PR #403 at
`64e6ae3ab996be0e6bae158d9207560cb42d64cc` with
`scripts/prepare-ordinary-private-server.sh /tmp/ordinary-server`. In the
prepared checkout run `scripts/cargo-with-patched-zksync-os.sh ordinary-private -- build --locked -p zksync_os_server --example ordinary_private_fixture`.
The executable is `debug/examples/ordinary_private_fixture` under the build
target directory. The normalized RV32 guest SHA-256 is
`2888ad5ded852452e9764dc733300c97e66c6c5cd7d101c4e3fc8c225f5d945a`.
[Server PR #403](https://github.com/syscoin/zksync-os-server/pull/403).

The test starts the node with an empty data directory and a fresh funded
development sender. It exercises the wallet's packaged signer page, verifies
the first successful contract call and the restored account's reverted call,
and checks fees, owner rotation, storage and sealed receipt identity.


### Private native frame node

In a development build with the private zkSYS profile enabled, paste the operator’s frame descriptor into **Operator genesis JSON**. It uses schema `private-native-frame-v1`, chain ID `0x7a69` and `genesisBlockHash` from the operator’s private node. Enter the loopback port separately. The receive address is the account’s CREATE2 proxy derived from the encrypted wallet backup.

Enter the payment amount, calldata, maximum total fee and priority fee per gas. The signed review contains the actual sender, recipient, successor commitment, fee limits and execution/state gas budgets. A receipt lookup reports application execution separately from the confirmed key rotation. The private profile uses SHA2-SHRINCS and the native type-6 RPC path. Public network setup requires its own guest and settlement qualification.

### Local compact frame signing across reopen

For an account generated by this Pali installation, each of the three compact
indexes is committed to a device-local journal before exposing a one-use signing
capability. Send, Speed Up, and Cancel use the next available index. Lock retires
the isolated signer, not the journal. Reopening the installed wallet resumes at
the next unused index. Pending hashes and derived successor previews do not
advance the journal. Canonical owner reads and checked receipts must match the
exact locally derived owner; retired rotations stay stateless after a reorg.

Extension uses non-synced IndexedDB with strict commit durability and a Web Lock
across pages. Native uses device-only SecureStore and a process-wide lock;
Android app backup is disabled. The journal holds a fingerprint, not wallet
secrets or backup ciphertext. Explicit backup import retires any matching
local compact grant before saving the imported account. Existing accounts
without a durable grant and new installations restoring a portable backup
stay stateless. The journal must not be cloned or rolled back with an entire
browser profile or device image; such a threat needs an independent monotonic
anchor. No activation or UTXO changes are included.
