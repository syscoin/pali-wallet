---
title: EVM 和 UTXO 模式
---

Pali 支持基于账户的 EVM 网络和基于 UTXO 的网络。由于账户模型有根本差异，扩展使用分离的 provider 表面。

## EVM 模式

通过 `window.ethereum` 连接网站、切换网络并查询余额或交易回执。

示例：

- Ethereum 主网和 Syscoin NEVM 上的 dapp
- ERC-20、ERC-721 和 ERC-1155 交互

你可以在 zkSYS 及其测试网（zkTanenbaum）上查看余额和交易回执。目前，Pali 在这两个网络上都会拦截网站发起的消息签名和交易提交请求，包括来自 Earn 的请求。

## UTXO 模式

UTXO 模式用于使用 `window.pali` 的 dapp。它支持 Syscoin UTXO 账户状态、感知 xpub 的集成、PSBT 签名、交易广播和 SPT 资产流程。

示例：

- Syscoin UTXO 资产应用
- 类 Bitcoin 的 PSBT 工作流
- 需要找零地址的 dapp
- 读取 UTXO 交易历史的 dapp

## 切换模式

如果 dapp 请求错误链家族的方法，Pali 可能要求切换网络。dapp 应干净地处理这些错误，并引导用户进入正确网络。

```js
await window.ethereum.request({
  method: 'eth_changeUTXOEVM',
  params: [{ chainId: 57 }],
});

await window.pali.request({
  method: 'sys_changeUTXOEVM',
  params: [{ chainId: 57 }],
});
```

在 UTXO 和 EVM 上下文之间切换可能需要重新连接 dapp，因为活跃账户家族会发生变化。

[Frame 与守护人提醒](../users/frames-and-guardians.md)
