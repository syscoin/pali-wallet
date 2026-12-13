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

This release rejects dapp requests for EVM signatures, transactions and batches. Handle error `4200` without retrying or switching to another signing method.

[Frames and guardian alerts](../users/frames-and-guardians.md)
