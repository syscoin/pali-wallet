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

Pali 会拒绝 dapp 签署 EVM 消息或交易的请求，也会拒绝批量发送调用的请求。遇到错误 `4200` 时，请勿重试或改用其他签名方式。

[Frame 与守护人提醒](../users/frames-and-guardians.md)
