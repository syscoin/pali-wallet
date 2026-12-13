---
title: EVM 请求
---

通过 `window.ethereum` 连接网站、切换网络并查询余额或交易回执。

```js
const chainId = await window.ethereum.request({ method: 'eth_chainId' });
const receipt = await window.ethereum.request({
  method: 'eth_getTransactionReceipt',
  params: [transactionHash],
});
```

此版本会拒绝 dapp 的 EVM 签名、交易和批量调用请求。遇到错误 `4200` 时，请勿重试或改用其他签名方式。

[Frame 与守护人提醒](../users/frames-and-guardians.md)
