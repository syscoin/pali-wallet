---
title: EVM API概要
---

Pali は、dapp からの EVM メッセージやトランザクションへの署名要求と、複数の呼び出しの一括送信要求を拒否します。エラー `4200` が返された場合は、再試行や署名方法の変更をしないでください。

PaliのEVMプロバイダーは`window.ethereum`を通じて公開され、標準的なMetaMaskスタイルのdapp連携と互換性があります。

## 一般的なメソッド

| 領域 | メソッド |
| --- | --- |
| 接続 | `eth_requestAccounts`, `eth_accounts` |
| ネットワーク | `eth_chainId`, `net_version`, `wallet_switchEthereumChain`, `wallet_addEthereumChain` |
| RPC | `eth_call`, `eth_estimateGas`, `eth_sendRawTransaction`, `eth_getTransactionReceipt` |
| 権限 | `wallet_requestPermissions`, `wallet_getPermissions`, `wallet_revokePermissions` |
| アセット | `wallet_watchAsset` |
| EIP-5792 | `wallet_getCapabilities`, `wallet_getCallsStatus`, `wallet_showCallsStatus` |

## プロバイダーリクエストの形

```js
const result = await window.ethereum.request({
  method: 'eth_chainId',
  params: [],
});
```

## 読み取り専用RPCプロキシ

Paliは、ブロック、トランザクション、receipt、log、fee、balance、code、storage、proofクエリを含む多くの読み取り専用Ethereum JSON-RPCメソッドを、アクティブなRPCプロバイダーへ転送します。

## 未サポートのサブスクリプション

`eth_subscribe`と`eth_unsubscribe`はウォレット内プロバイダーではサポートされていません。サブスクリプションを多用するアプリケーション状態には、独自のWebSocket RPCプロバイダーを使用してください。

[Frame とガーディアン通知](../users/frames-and-guardians.md)
