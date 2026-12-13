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

Pali は、dapp からの EVM メッセージやトランザクションへの署名要求と、複数の呼び出しの一括送信要求を拒否します。エラー `4200` が返された場合は、再試行や署名方法の変更をしないでください。

[Frame とガーディアン通知](../users/frames-and-guardians.md)
