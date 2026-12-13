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

已连接的 dapp 可以用 `eth_sendRawTransaction` 广播已签名的交易。Pali 会将已签名的交易数据转发给所选的 EVM 节点，不会为其签名。节点仍可拒绝该交易。

Pali 会拒绝 dapp 签署 EVM 消息或交易的请求，也会拒绝批量发送调用的请求。遇到错误 `4200` 时，请勿重试或改用其他签名方式。

[Frame 与守护人提醒](../users/frames-and-guardians.md)
