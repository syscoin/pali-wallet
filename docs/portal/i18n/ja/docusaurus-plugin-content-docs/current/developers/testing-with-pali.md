---
title: Paliでのテスト
---

手動の統合テストにはSyscoinテストdappを使用し、アプリケーションロジックには独自の自動テストを使用してください。

## ホスト済みテストdapp

Syscoinテストdappは次の場所でホストされています。

```text
https://syscoin-test-dapp.vercel.app/
```

`wallet_prepareSmartAccount`、`wallet_sendCalls`、ERC-20 allowanceバッチ生成、一般的なウォレットリクエストが含まれています。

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

## スマートアカウントのテスト

1. デフォルトのプロバイダーセレクターからPaliに接続します。
2. スマートアカウントを作成するか、既存のものを復元します。
3. テストに必要であれば、アカウントをデプロイして資金を入れます。
4. ERC-20 approveと`transferFrom`のバッチを作成します。
5. `wallet_sendCalls`でバッチを送信します。
6. デコードされた呼び出しを確認し、Pali でバッチ全体を一度に承認します。
