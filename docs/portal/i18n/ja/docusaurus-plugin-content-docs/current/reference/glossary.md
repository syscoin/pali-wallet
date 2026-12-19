---
title: 用語集
---

## Account family

ネットワークで使用されるウォレットアカウントモデル。EVMアカウントはアカウントベースです。Syscoin UTXOおよびBitcoinスタイルのアカウントはUTXOベースです。

## EIP-1193

Ethereumウォレットが`provider.request()`を通じて使用する標準JavaScriptプロバイダーインターフェース。

## EIP-6963

dappsが`window.ethereum`だけに依存せずにプロバイダーを検出できるようにする、マルチウォレットディスカバリー標準。

## PSBT

Partially Signed Bitcoin Transaction。UTXOトランザクション署名を調整するための一般的な形式。

## SPT

Syscoin Platform Token。Syscoin UTXO側のアセット。

## UTXO

Unspent Transaction Output。Bitcoin風チェーンとSyscoin UTXOで使用されるアカウントモデル。

## WebAuthn

passkeysの背後にあるブラウザ標準。ユーザーはプラットフォーム認証器、ハードウェアキー、または同期済みpasskeyプロバイダーを通じて暗号操作を承認できます。

## Frame トランザクション

Frame はアカウントの承認、手数料の支払い、実行を分けて処理します。Pali は対応ネットワークでレシートを取得できます。このバージョンでは、送信画面、注入されたプロバイダーを使う dapp、WalletConnect から公開ネットワーク用の Frame に署名することはできません。

[Frame とガーディアン通知](../users/frames-and-guardians.md)
