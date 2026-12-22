---
title: Testing with Pali
---

Use the Syscoin test dapp for manual integration testing and your own automated tests for application logic.

## Hosted test dapp

The Syscoin test dapp is hosted at:

```text
https://syscoin-test-dapp.vercel.app/
```

## Local test dapp

If you need to test unpublished changes:

```bash
git clone https://github.com/syscoin/test-dapp.git
cd test-dapp
yarn install
yarn start
```

## Local Pali extension

```bash
git clone https://github.com/syscoin/pali-wallet.git
cd pali_wallet
yarn install
yarn dev:chrome
```

Then load `build/chrome` through the browser extension developer page.

## EVM requests

Use an ordinary account on Ethereum (1) or NEVM (57 or 5700). To send from Ethereum Sepolia (11155111), add the bundled testnet first.

Ordinary ECDSA accounts cannot send through dapps on either zkSYS network. Frame signing for sites is not publicly enabled. On 5757, configured sites can request standard signatures and transfers from eligible Frame accounts. On 57057 there is no site signer.

Use `eth_sendTransaction` for one transaction, `personal_sign` for a message and `eth_signTypedData_v4` for typed data. A token approval and the bridge transfer each need your confirmation.

In mobile tests, the NEVM (5700) receiver permission only lets you review and confirm the receiving address. It cannot spend funds or switch the selected source. Without that permission, enter and check the separate receiving address manually.

[Frames and guardian alerts](../users/frames-and-guardians.md)
