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

在 Ethereum（1）和 NEVM（57 或 5700）上，已连接的网站可以请求普通账户发送交易或签署消息。请逐项审核请求。zkSYS 不支持这种 ECDSA 签名流程。

使用 `eth_sendTransaction` 发送单笔交易，使用 `personal_sign` 签署消息，使用 `eth_signTypedData_v4` 签署结构化数据。代币授权和跨链转账需要分别确认。

已连接的 dapp 可以用 `eth_sendRawTransaction` 广播已签名的交易。Pali 会将已签名的交易数据转发给所选的 EVM 节点，不会为其签名。节点仍可拒绝该交易。

Pali 不支持 `eth_sign`、`eth_signTransaction` 或通过 `wallet_sendCalls` 提交新的批量调用。收到错误 `4200` 后，请停止请求并向用户显示该错误。

[Frame 与守护人提醒](../users/frames-and-guardians.md)
