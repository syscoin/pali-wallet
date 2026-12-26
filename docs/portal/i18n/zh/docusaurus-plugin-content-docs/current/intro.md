---
title: 欢迎使用 Pali
slug: /
---

Pali 是一款浏览器扩展钱包，面向需要在同一安全层中同时访问基于账户和基于 UTXO 的区块链的用户与应用。

通过 `window.ethereum` 连接网站、切换网络并查询余额或交易回执。

## 选择你的路径

- **用户** 应从 [入门指南](./users/getting-started.md) 开始。
- **EVM 开发者** 应从 [Provider 发现](./developers/provider-discovery.md) 和 [EVM API 概览](./evm-api/overview.md) 开始。
- **UTXO 和 Syscoin 开发者** 应从 [UTXO 和 Syscoin API 概览](./utxo-syscoin-api/overview.md) 开始。
- [Frame 与守护人提醒](./users/frames-and-guardians.md)

## Provider 表面

| Provider | 链家族 | 主要用途 |
| --- | --- | --- |
| `window.ethereum` | EVM | 账户访问、权限和网络选择 |
| `window.pali` | UTXO / Syscoin | Syscoin UTXO 账户、PSBT 签名、xpub/找零地址工作流和资产辅助功能。 |

## 重要安全模型

Pali 有意保持保守。dapp 按 host 建立连接，会阻塞的审批会被串行化，网络类型不匹配会被显式处理，用户会在扩展 UI 中批准敏感操作。许多站点可以同时保持连接，但每个站点一次只有一个活跃的已连接账户。
