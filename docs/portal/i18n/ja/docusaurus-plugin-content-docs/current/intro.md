---
title: Paliへようこそ
slug: /
---

Paliは、1つのセキュリティレイヤーからアカウントベースとUTXOベースの両方のブロックチェーンアクセスを必要とするユーザーとアプリケーション向けのブラウザ拡張ウォレットです。

`window.ethereum` を使い、サイトの接続やネットワークの切り替え、残高やレシートの確認ができます。

## 進む道を選ぶ

- **ユーザー**は[Getting started](./users/getting-started.md)から始めてください。
- **EVM開発者**は[Provider discovery](./developers/provider-discovery.md)と[EVM API overview](./evm-api/overview.md)から始めてください。
- **UTXOおよびSyscoin開発者**は[UTXO and Syscoin API overview](./utxo-syscoin-api/overview.md)から始めてください。
- [Frame とガーディアン通知](./users/frames-and-guardians.md)

## プロバイダーサーフェス

| プロバイダー | チェーンファミリー | 主な用途 |
| --- | --- | --- |
| `window.ethereum` | EVM | アカウントへのアクセス、権限、ネットワークの選択 |
| `window.pali` | UTXO / Syscoin | Syscoin UTXOアカウント、PSBT署名、xpub/変更アドレスのワークフロー、アセットヘルパー。 |

## 重要なセーフティモデル

Paliは意図的に保守的に設計されています。dappsはホストごとに接続され、ブロッキング承認は直列化され、ネットワークタイプの不一致は明示的に処理され、ユーザーは拡張機能UIで重要な操作を承認します。多くのサイトを接続できますが、各サイトが同時に持てるアクティブな接続済みアカウントは1つです。
