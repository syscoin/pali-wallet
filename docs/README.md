# Pali documentation

The current user guides and developer API reference are published at [docs.paliwallet.com](https://docs.paliwallet.com). Their source lives in [`portal/`](portal/README.md), including all supported translations.

## User guides

- [Install and connect](https://docs.paliwallet.com/docs/start-here/install-and-connect)
- [EVM and UTXO modes](https://docs.paliwallet.com/docs/users/evm-and-utxo-modes)
- [Recovery and backups](https://docs.paliwallet.com/docs/users/recovery-and-backups)
- [Privacy and safety](https://docs.paliwallet.com/docs/users/privacy-and-safety)
- [Privacy policy](https://docs.paliwallet.com/privacy)
- [Smart-account validators](https://docs.paliwallet.com/docs/users/smart-account-validators)

For a regular installation, follow the store link in the installation guide. ZIPs and browser packages retained in this directory are historical artifacts, not the current release. To build and load a development extension, follow the repository [Getting Started guide](../README.md#getting-started).

## Developer documentation

- [Provider discovery](https://docs.paliwallet.com/docs/developers/provider-discovery)
- [EVM API](https://docs.paliwallet.com/docs/evm-api/overview)
- [UTXO and Syscoin API](https://docs.paliwallet.com/docs/utxo-syscoin-api/overview)
- [Smart accounts and passkeys](https://docs.paliwallet.com/docs/passkeys-institutions/overview)

## Implementation notes

- [Private-note storage and imports](privacy-note-import.md)
- [Privacy-pool synchronization](privacy-pool-sync.md)
- [Private transactions](privacy-transactions.md)

For portal development, translations, and production preview instructions, see the [portal README](portal/README.md).


### Recovering P2MR payment accounts

On Syscoin, open Add Account and choose Create. Once the selected network activates P2MR payments, the account type defaults to P2MR. You can select ECDSA for a conventional account. Pali derives new software P2MR payment accounts from the wallet recovery phrase. After restoring the phrase in a fresh installation, select the original Syscoin network and add P2MR payment accounts again in creation order. Each account recovers its original receiving address and spending key. Pali does not automatically discover these accounts. New wallets default to 24 words, and 12-word generation remains available.

Imported payment keys and payment accounts created with earlier independent random keys require their own exported `syspqkey1:` backup for recovery on a fresh installation. Export the account key while the wallet is accessible and store it securely. Reimport it on the original network.
