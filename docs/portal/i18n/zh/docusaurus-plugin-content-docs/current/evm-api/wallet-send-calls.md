---
title: EIP-5792
---

如有现成的批次 ID，请调用 `wallet_getCallsStatus` 查询状态，或打开 `wallet_showCallsStatus`。钱包会报告不支持新批次或原子执行。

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

Pali 不支持 `eth_sign`、`eth_signTransaction` 或通过 `wallet_sendCalls` 提交新的批量调用。收到错误 `4200` 后，请停止请求并向用户显示该错误。

[Frame 与守护人提醒](../users/frames-and-guardians.md)
