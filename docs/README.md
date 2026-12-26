# Pali documentation

The current user guides and developer API reference are published at [docs.paliwallet.com](https://docs.paliwallet.com). Their source lives in [`portal/`](portal/README.md), including all supported translations.

## User guides

- [Install and connect](https://docs.paliwallet.com/docs/start-here/install-and-connect)
- [EVM and UTXO modes](https://docs.paliwallet.com/docs/users/evm-and-utxo-modes)
- [Recovery and backups](https://docs.paliwallet.com/docs/users/recovery-and-backups)
- [Privacy and safety](https://docs.paliwallet.com/docs/users/privacy-and-safety)
- [Privacy policy](https://docs.paliwallet.com/privacy)
- [Frames and guardian alerts](https://docs.paliwallet.com/docs/users/frames-and-guardians)

For a regular installation, follow the store link in the installation guide. ZIPs and browser packages retained in this directory are historical artifacts, not the current release. To build and load a development extension, follow the repository [Getting Started guide](../README.md#getting-started).

## Developer documentation

- [Provider discovery](https://docs.paliwallet.com/docs/developers/provider-discovery)
- [EVM API](https://docs.paliwallet.com/docs/evm-api/overview)
- [UTXO and Syscoin API](https://docs.paliwallet.com/docs/utxo-syscoin-api/overview)
- [EVM requests](https://docs.paliwallet.com/docs/evm-api/transactions-and-signing)

For portal development, translations, and production preview instructions, see the [portal README](portal/README.md).

## Recovering Syscoin accounts

Open **Add Account** on the original network. For an existing ECDSA account, choose **Recover legacy Syscoin account** and enter its original account index.

Once P2MR payments are active, recreate software P2MR accounts in their original order after restoring the wallet recovery phrase. Pali derives their keys from the phrase. It does not discover these accounts automatically.

Imported keys and accounts created with independent random keys need their own network-bound `syspqkey2:` payment backup. Export it while you have access, keep the complete record private and import it on the original network.
