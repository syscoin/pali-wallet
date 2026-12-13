---
title: 什么是 Pali？
---

通过 `window.ethereum` 连接网站、切换网络并查询余额或交易回执。

## Pali 的不同之处

大多数浏览器钱包只暴露 EVM provider。Pali 暴露两个互补的表面：

- `window.ethereum` 用于 EVM dapp，并有意兼容常见 MetaMask 流程。
- `window.pali` 用于 Syscoin UTXO 和 Bitcoin 风格流程。

这让 dapp 能够构建跨越基于账户和基于 UTXO 的链的体验，而无需要求用户安装不同的钱包。

- **带 fallback 的快速读取。** 当 Pali 需要大量 EVM 合约读取时，会先尝试 Multicall3 `aggregate3`：一次链上 `eth_call`、同一 block 的视图，以及每个 call 的失败隔离。如果 Multicall3 未部署或 RPC 拒绝，Pali 会 fallback 到 JSON-RPC batch；如果 batch 不可用，则再 fallback 到单独调用。
- **一个钱包支持两类 chain。** Pali 为 EVM dapp 暴露 MetaMask 兼容的 `window.ethereum`，为 Syscoin UTXO / Bitcoin-style 流程暴露 `window.pali`。dapp 可以在一个扩展中处理基于账户的资产、UTXO、PSBT 和 xpub。

## 兼容性概览

| 能力 | 支持的表面 |
| --- | --- |
| EIP-1193 provider 请求 | `window.ethereum` |
| EIP-6963 钱包发现 | `window.ethereum` provider announcement |
| 账户权限 | `wallet_requestPermissions`, `wallet_getPermissions`, `wallet_revokePermissions` |
| UTXO 账户和 xpub 状态 | `window.pali` 和 `sys_*` 方法 |
| PSBT 签名和广播 | `sys_sign`, `sys_signAndSend` |

[Frame 与守护人提醒](../users/frames-and-guardians.md)
