---
title: 癖と制限
---

このページは、dappsが考慮すべき動作を文書化します。

## 接続とポップアップ

- 多くのdappホストを接続できます。
- 各ホストが同時に持てるアクティブな接続済みアカウントは1つです。
- ブロッキング承認ポップアップは直列化され、キューに入れられます。
- 重複したアクティブpopup routesは拒否される場合があります。
- ポップアップspamは一時的にブロックされる場合があります。

## UTXOとEVMの分離

- `window.ethereum`はEVM用です。
- `window.pali`はUTXO/Syscoin用です。
- 誤ったチェーンファミリーのメソッドを呼び出すと失敗するか、ネットワーク切り替えが必要になる場合があります。
- UTXO/EVM切り替えにより切断され、再接続が必要になる場合があります。

## EIP-5792ステータス

- `wallet_getCapabilities`は実装されています。
- `wallet_getCallsStatus`は実装済みです。不明なbundle idはエラー`5730`で失敗します。
- `wallet_showCallsStatus`は実装済みで、バッチのステータスをウォレットのポップアップに表示します。

## サブスクリプション

`eth_subscribe`と`eth_unsubscribe`は未サポートです。リアルタイムチェーンサブスクリプションには専用のWebSocket RPCプロバイダーを使用してください。

## Iframes

Paliはトップレベルページにプロバイダーを注入し、iframesには注入しません。

[Frame とガーディアン通知](../users/frames-and-guardians.md)
