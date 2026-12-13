---
title: EVM リクエスト
---

`window.ethereum` を使い、サイトの接続やネットワークの切り替え、残高やレシートの確認ができます。

```js
const chainId = await window.ethereum.request({ method: 'eth_chainId' });
const receipt = await window.ethereum.request({
  method: 'eth_getTransactionReceipt',
  params: [transactionHash],
});
```

接続済みの dapp は `eth_sendRawTransaction` で署名済みのトランザクションを送信できます。Pali は署名を加えずに、そのデータを選択中の EVM ノードに転送します。ノードがトランザクションを拒否する場合もあります。

Pali は、dapp からの EVM メッセージやトランザクションへの署名要求と、複数の呼び出しの一括送信要求を拒否します。エラー `4200` が返された場合は、再試行や署名方法の変更をしないでください。

[Frame とガーディアン通知](../users/frames-and-guardians.md)
