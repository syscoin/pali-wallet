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

Pali は `eth_sign`、`eth_signTransaction`、`wallet_sendCalls` による新しい一括呼び出しに対応していません。エラー `4200` が発生したら処理を停止し、ユーザーにエラーを表示してください。

[Frame とガーディアン通知](../users/frames-and-guardians.md)
