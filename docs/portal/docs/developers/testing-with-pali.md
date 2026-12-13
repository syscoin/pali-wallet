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

Pali declines dapp requests to sign EVM messages or transactions and to submit batches of calls. If you receive error `4200`, do not retry the request or switch signing methods.

[Frames and guardian alerts](../users/frames-and-guardians.md)
