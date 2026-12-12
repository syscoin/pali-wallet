# Offline compact SYS change qualification

This draft does not change normal wallet Send. It stages the dedicated
slot-zero payment WASM operation, an extension-local strict IndexedDB CAS,
and qualification with the separate recoverable-successor SDK candidate.
The worker is not a grant: the exact locally created key and outpoint require
a fresh confirmation check and a durable, irreversible reservation before
the worker runs. Wallet recovery must never enroll an existing successor.

```sh
node --test scripts/shrincs-dev/p2mr-compact-journal.test.mjs
PALI_SUCCESSOR_SDK=/path/to/compiled/sysweb3-keyring node --test \
  scripts/shrincs-dev/p2mr-compact-wallet.test.mjs
```

The second command uses real SDK signing and the rebuilt Pali WASM in
mainnet-style and Tanenbaum-style offline fixtures. It verifies 5,777 bytes
after restore, 548 bytes on exact confirmed fresh change, and 5,777 bytes
when unconfirmed, on another installation, in a replacement, or after
orphaning. It does not use real accounts, network endpoints or a transaction
broadcast. It does not claim that a removed or rolled-back database can
detect a whole-device snapshot rollback.

Before enabling: qualify the recovery marker against Core and Blockbook,
include it in the reviewed transaction and fee calculation, discover its
successor output after phrase recovery even when the old payment was fully
spent, connect strict native local storage, retire grants on explicit restore,
and verify the actual extension and native Send and replacement paths. Fees
must account for the larger stateless witness when the unsigned review cannot
guarantee a compact grant. Legacy and current stateless paths remain intact.
