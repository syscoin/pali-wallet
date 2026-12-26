---
title: Paliとは
---

`window.ethereum` を使い、サイトの接続やネットワークの切り替え、残高やレシートの確認ができます。

## Paliの違い

ほとんどのブラウザウォレットはEVMプロバイダーだけを公開します。Paliは補完的な2つのサーフェスを公開します。

- EVM dapps向けの`window.ethereum`。一般的なMetaMaskフローとの互換性を意図しています。
- Syscoin UTXOおよびBitcoinスタイルのフロー向けの`window.pali`。

これにより、dappはユーザーに別々のウォレットをインストールさせることなく、アカウントベースのチェーンとUTXOベースのチェーンをまたぐ体験を構築できます。

- **フォールバック付きの高速読み取り。** Pali が多数の EVM コントラクト読み取りを必要とする場合、まず Multicall3 `aggregate3` を試します。これは 1 回のオンチェーン `eth_call`、同一ブロックのビュー、呼び出しごとの失敗分離を提供します。Multicall3 が未デプロイ、または RPC が拒否する場合は JSON-RPC バッチにフォールバックし、それも使えない場合は個別呼び出しに戻ります。
- **2 つのチェーンファミリーを 1 つのウォレットで。** Pali は EVM dapp 向けに MetaMask 互換の `window.ethereum`、Syscoin UTXO / Bitcoin 風フロー向けに `window.pali` を公開します。dapp はアカウントベース資産、UTXO、PSBT、xpub を 1 つの拡張機能から扱えます。

## 互換性の概要

| 機能 | サポートされるサーフェス |
| --- | --- |
| EIP-1193プロバイダーリクエスト | `window.ethereum` |
| EIP-6963ウォレットディスカバリー | `window.ethereum`プロバイダーアナウンス |
| アカウント権限 | `wallet_requestPermissions`, `wallet_getPermissions`, `wallet_revokePermissions` |
| UTXOアカウントとxpub状態 | `window.pali`と`sys_*`メソッド |
| PSBT署名とブロードキャスト | `sys_sign`, `sys_signAndSend` |

[Frame とガーディアン通知](../users/frames-and-guardians.md)
