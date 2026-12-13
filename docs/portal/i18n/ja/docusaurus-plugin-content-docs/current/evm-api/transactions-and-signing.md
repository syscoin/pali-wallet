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

このバージョンは dapp からの EVM 署名、取引、一括呼び出しのリクエストを拒否します。エラー `4200` が返った場合は、再試行や別の署名方式への切り替えを行わないでください。

[Frame とガーディアン通知](../users/frames-and-guardians.md)
