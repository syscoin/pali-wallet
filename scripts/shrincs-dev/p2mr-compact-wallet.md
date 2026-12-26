# Compact SYS change tests

Ordinary post-quantum Send creates change that can be recovered from the wallet phrase. When the device that created the change sees its output confirmed and unspent, it can use a 548-byte signature once. The device commits that reservation before signing. A restored wallet can find the same coins and spend them with a 5,777-byte signature. A later refund to that change address is also recoverable from the phrase and uses a 5,777-byte signature.

The offline signer and journal tests use the keyring installed from the Pali lockfile and the checked-in WASM signer.

```sh
node --test scripts/shrincs-dev/p2mr-compact-{journal,wallet}.test.mjs
```

The fixtures cover Syscoin mainnet and Tanenbaum parameters. The fee quote covers the larger signature so an interrupted signing attempt can fall back without changing an approved fee. Public use depends on the selected network activating SHRINCS payments.
