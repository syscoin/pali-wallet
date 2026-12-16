# Shared signed transaction records

`transferJournal.ts` contains only native screen DTOs and error names. Both hosts use `source/wallet/evmSignedRecords.ts` for canonical signed-record persistence and retention, and the SDK's captured submission boundary waits for acknowledged persistence before broadcast.

The authenticated seed profile, chain and canonical sender address determine record ownership. HD and imported aliases share records. Each record keeps the original signer’s account type and index. Pruning public history or removing an account leaves the records intact. RPC status can change.

An exact-byte retry requires a replayable record with the original signed transaction. After explicit review, Pali resubmits those same bytes.

With a version 2 public session and SDK support for retained Speed Up intents, mobile stores eligible type 0 and type 2 transfers from externally owned accounts as `unsigned-eoa`. Pali signs the transaction for broadcast. The journal keeps the transaction hash and unsigned payload without the signature, so exact-byte retry is unavailable.

For these records, Speed Up and Cancel each require a fresh review and signature for a higher-fee replacement with the same nonce. Speed Up preserves the original execution. Cancel requires the original to remain pending and sends a zero-value transaction with empty data back to the sender.

One version-1 encrypted bundle is bounded to 4,096 transactions and 16 MiB per profile, with no automatic eviction. SDK private-record encryption protects chunked raw bytes and an authenticated manifest. Chrome supplies acknowledged storage under the wallet persistence mutex; native supplies its protected SQLite compare-and-set domain. Ambiguous writes quarantine the owner until a fresh storage instance verifies the retained data. Unsupported or malformed records remain preserved and unavailable.

The existing shared protocol gas validator governs new admission. Reading historical signed records does not retroactively apply a changed gas policy. A new submission or retry still passes current SDK and transport checks.
