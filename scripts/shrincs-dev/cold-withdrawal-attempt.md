# Staged withdrawal attempt retention

This stacks on Pali #1656. It does not expose a wallet route, enable cold
collateral, or change the selection/protection registry. The wallet-private
host owns the same active root/chain and independently qualified c4 profile as
the earlier review.

One installation-local CAS slot is keyed by exact genesis/txid/vout, not the
user-facing registration ID or account. The stored value binds the root owner,
selected reservation, txid, wtxid and reviewed signed bytes. A competing
approval cannot overwrite the first one. Strict IndexedDB transactions resolve
only after commit; missing strict mode, corruption, quota, session cancellation
or ambiguous commit do not allow submission. A commit followed by closure
still leaves signed bytes available for the next session. The submission path
checks the quote and policy again after commit.

Resume is an explicit wallet-private action. It never obtains a signature or
accepts replacement bytes. It re-verifies the saved witness against the fresh
authenticated prevout, current cold capability, immutable bootstrap authority
and exact digest before sending those same bytes. Calls that persist confirmation
or reorg require positive wallet-owned canonical evidence; a missing response
must not be interpreted as a reorg. Matching chain confirmation suppresses
send, but keeps the original signed authorization. A proven reorg can mark it
pending, not delete it. The chain observer is a future custody host port, not an
automatic network watcher in this patch. No operation unlocks or mutates Sentry
reservations.

A separate native SQLCipher installation-only domain is still needed. Do not
place the journal in generic keyring records: those rows are exported to recovery
inventory snapshots and participate in restore/rollback. Add a dedicated
bounded exact-CAS domain with BEGIN IMMEDIATE / FULL, owner guards and reopen
poisoning, explicitly excluded from portable backup/recovery replacement, with
wallet removal and native schema/device compatibility qualification. Existing
physical browser durability and SQLCipher file/upgrade behavior are independent
of the focused tests. Whole-profile/disk rollback or another installation are
outside the local authorization guarantee.

## Offline tests

Build the independent cold WASM with the commands in
[cold-withdrawal.md](cold-withdrawal.md). Install fake-indexeddb@6.2.4 outside
the wallet checkout for a repeatable IndexedDB simulation; don't add it to the
production package. Run, from the wallet checkout:

```sh
PALI_COLD_WASM=/tmp/pali-cold-test.wasm \
PALI_COLD_IDB_MODULE=/path/to/fake-indexeddb/build/esm/index.js \
node --test scripts/shrincs-dev/cold-withdrawal{,-attempt}.test.mjs
```

Tests use the actual IndexedDB adapter API with a simulated IndexedDB engine,
and the real pinned SHRINCS WASM for original signing and resumed verification.
Nothing is sent over a network.
