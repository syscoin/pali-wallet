---
title: Paliでのテスト
---

手動の統合テストにはSyscoinテストdappを使用し、アプリケーションロジックには独自の自動テストを使用してください。

## ホスト済みテストdapp

Syscoinテストdappは次の場所でホストされています。

```text
https://syscoin-test-dapp.vercel.app/
```

## ローカルテストdapp

未公開の変更をテストする必要がある場合:

```bash
git clone https://github.com/syscoin/test-dapp.git
cd test-dapp
yarn install
yarn start
```

## ローカルPali拡張機能

```bash
git clone https://github.com/syscoin/pali-wallet.git
cd pali_wallet
yarn install
yarn dev:chrome
```

その後、ブラウザ拡張機能の開発者ページから`build/chrome`を読み込みます。

## EVM リクエスト

このバージョンは dapp からの EVM 署名、取引、一括呼び出しのリクエストを拒否します。エラー `4200` が返った場合は、再試行や別の署名方式への切り替えを行わないでください。

[Frame とガーディアン通知](../users/frames-and-guardians.md)
