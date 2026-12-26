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

各リポジトリの `.nvmrc` で指定されたバージョンの Node.js と Yarn 1.22.22 を使います。以下の例では nvm を使用します。テスト dapp では、必要なインストールスクリプトを実行するために `yarn setup` を使ってください。

```bash
git clone https://github.com/syscoin/test-dapp.git
cd test-dapp
nvm use
yarn setup
yarn start
```

サーバーを起動したまま `http://localhost:9011` を開きます。

## ローカルPali拡張機能

別のターミナルで次のコマンドを実行します。

```bash
git clone https://github.com/syscoin/pali-wallet.git
cd pali-wallet
nvm use
yarn install --frozen-lockfile
yarn dev:chrome
```

その後、ブラウザ拡張機能の開発者ページから`build/chrome`を読み込みます。

## EVM リクエスト

Ethereum（1）または NEVM（57、5700）では通常のアカウントを使います。Ethereum Sepolia（11155111）から送金するには、まずネットワーク一覧からこのテストネットを追加してください。

どちらの zkSYS ネットワークでも、通常の ECDSA アカウントから dapp 経由で送金することはできません。サイト向けの Frame 署名機能はまだ一般公開されていません。5757 では、設定済みのサイトから対象の Frame アカウントに標準メソッドで署名や送金を依頼できます。57057 にはサイト向けの署名機能がありません。

単一のトランザクションには `eth_sendTransaction`、メッセージには `personal_sign`、構造化データには `eth_signTypedData_v4` を使用します。トークンの利用許可とブリッジ経由の送金は個別に承認する必要があります。

モバイルテストでの NEVM（5700）の受取権限は、受取アドレスの確認と承認に限られます。資金の移動や選択中の送金元の変更はできません。この権限がない場合は、送金元とは別の受取アドレスを手入力し、確認してください。

[Frame とガーディアン通知](../users/frames-and-guardians.md)
