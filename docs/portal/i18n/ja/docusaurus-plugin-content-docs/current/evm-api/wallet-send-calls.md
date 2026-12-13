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

Pali は、dapp からの EVM メッセージやトランザクションへの署名要求と、複数の呼び出しの一括送信要求を拒否します。エラー `4200` が返された場合は、再試行や署名方法の変更をしないでください。

[Frame とガーディアン通知](../users/frames-and-guardians.md)
