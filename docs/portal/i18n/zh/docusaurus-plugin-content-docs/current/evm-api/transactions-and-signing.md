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

在 Ethereum（1）和 NEVM（57 或 5700）上，已连接的网站可以请求普通账户发送交易或签署消息。请逐项审核请求。在 zkSYS（5757 和 57057）上，普通账户无法通过 dapp 签署或转发交易。在 57、5700 和 5757 上，已启用的 Frame 配置支持经用户审核的调用、SIWE 和部分类型化消息。账户部署前，验证方需要支持 ERC-6492。部署后请使用 ERC-1271。密钥轮换会使此前尚未使用的签名失效。

使用 `eth_sendTransaction` 发送单笔交易，使用 `personal_sign` 签署消息，使用 `eth_signTypedData_v4` 签署结构化数据。代币授权和跨链转账需要分别确认。

在 Ethereum 和 NEVM 上，已连接的 dapp 可通过 Pali 扩展程序的 `eth_sendRawTransaction` 转发已签名的交易。Pali 不会添加签名。节点仍可拒绝该交易。

Pali 不支持 `eth_sign` 和 `eth_signTransaction`。仅当已连接的 Frame 账户明确支持原子执行时，才使用 [`wallet_sendCalls`](../evm-api/wallet-send-calls.md)。收到错误 `4200` 后，请停止请求并向用户显示该错误。

[Frame 与守护人提醒](../users/frames-and-guardians.md)
