---
title: EIP-5792
---

既存のバッチ ID がある場合は、`wallet_getCallsStatus` で状態を確認するか `wallet_showCallsStatus` を開きます。ウォレットは新しいバッチやアトミック実行に対応していないことを返します。

```js
const [account] = await window.ethereum.request({ method: 'eth_accounts' });
if (account) {
  const capabilities = await window.ethereum.request({
    method: 'wallet_getCapabilities',
    params: [account],
  });
  console.log(capabilities);
}
```

このバージョンは dapp からの EVM 署名、取引、一括呼び出しのリクエストを拒否します。エラー `4200` が返った場合は、再試行や別の署名方式への切り替えを行わないでください。

[Frame とガーディアン通知](../users/frames-and-guardians.md)
