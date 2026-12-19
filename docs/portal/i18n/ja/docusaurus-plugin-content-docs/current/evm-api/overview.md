---
title: EVM API概要
---

Ethereum（1）と NEVM（57 または 5700）では、接続済みのサイトから通常のアカウントにトランザクションの送信やメッセージの署名を依頼できます。リクエストごとに内容を確認してください。zkSYS（5757、57057）では、Pali は dapp からのメッセージやトランザクションの署名依頼、署名済みトランザクションの転送依頼を受け付けません。

PaliのEVMプロバイダーは`window.ethereum`を通じて公開され、標準的なMetaMaskスタイルのdapp連携と互換性があります。

## 一般的なメソッド

| 領域 | メソッド |
| --- | --- |
| 接続 | `eth_requestAccounts`, `eth_accounts` |
| ネットワーク | `eth_chainId`, `net_version`, `wallet_switchEthereumChain`, `wallet_addEthereumChain` |
| RPC | `eth_call`, `eth_estimateGas`, `eth_sendRawTransaction`, `eth_getTransactionReceipt` |
| ユーザーの承認 | `eth_sendTransaction`, `personal_sign`, `eth_signTypedData`, `eth_signTypedData_v3`, `eth_signTypedData_v4` |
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
