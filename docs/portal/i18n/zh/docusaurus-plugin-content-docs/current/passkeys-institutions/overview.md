---
title: Pali 智能账户
---

Pali 智能账户是由合约实现的账户，Pali 可以为用户创建、连接并操作它。底层是模块化设计：验证器模块负责授权，执行器模块提供恢复等功能。

## 简单理解

- 一个账户地址持有资产，也是 dapp 看到的地址。
- 智能账户使用 ECDSA、SLH-DSA 或由多个已安装验证器组成的门限策略批准操作。
- Guardian recovery 可以在延迟后替换当前验证器。
- `wallet_sendCalls` 可以把多个 call 作为一次原子操作执行。

## 技术模型

`PaliSmartAccount` 执行 calls，并通过 ERC-7579 风格的模块验证签名。`PaliSmartAccountFactory` 派生确定性地址并部署账户。Pali 内部使用 ERC-4337 风格编码准备执行，并使用 EIP-1271 做合约签名验证。工厂支持将 ECDSA 和 SLH-DSA 用作初始验证器，最后安装的验证器会成为活动验证器。Pali 使用钱包的 ECDSA 密钥部署账户，再根据需要切换到所选验证器。

## 两种角色：验证器签名，guardians 恢复

ERC-7579 区分了模块角色，Pali 刻意充分利用这种分离：

- **验证器**检查日常账户批准的签名，例如ECDSA 和组合策略。
- **执行器**可以通过已安装模块执行账户操作。Pali 的守护者模块要求配置的门槛和等待期。钱包引导流程用于替换当前验证器，但链上模块并不限于这一界面操作。

因此，守护者拥有延迟的账户权限。如果达到门槛的守护者被攻破，控制权和资金就会面临风险。当前所有者可在等待期内采取措施，但保护操作必须先于恶意执行确认。请参阅[守护者恢复](../users/smart-account-validators)。

## 组合签名策略

组合验证器把子验证器组合在一个阈值之下，使一个账户变成一个策略引擎：

- **1-of-N** — 任一已配置的验证器批准即可。
- **t-of-N**——必须达到法定人数才能批准。这是共享金库、交易台和团队控制账户的自然形态。
- **N-of-N**——每个已配置的验证器都必须批准。面向最高保障的账户。

Pali 当前收集本地可用的内置子验证器批准，直到达到门槛。此版本不支持嵌套组合策略，也不收集外部或跨设备批准。守护者恢复仍独立于当前验证器策略。

## 验证器灵活性与后量子就绪

智能账户使用 ECDSA、SLH-DSA 或由多个已安装验证器组成的门限策略批准操作。相关链上模块必须已部署，所需的本地密钥或凭据也必须可用。可替换模块还允许未来在同一账户地址采用其他签名方案。更换验证器不会迁移资金、历史记录或集成。

守护者模块验证普通地址的 ECDSA 批准和合约账户的 ERC-1271 批准。Pali 可使用本地密钥守护者，以及可为其签名的已部署本地智能账户守护者，包括 SLH-DSA。无法作为本地签名账户使用的外部守护者需要外部批准流程。

## 面向机构和团队

团队审批可使用 ECDSA 或组合策略，延时恢复可使用守护者。请给手续费支付账户充值，以便部署合约并执行交易。应清楚记录谁控制验证器、谁是 guardian、恢复延迟对用户意味着什么。

如果 dapp 请求外部 ECDSA owner，Pali 会单独警告，因为该地址可以批准未来的账户操作。

## Dapp 方法

```js
const account = await window.ethereum.request({
  method: 'wallet_prepareSmartAccount',
  params: [{ label: 'Trading account' }],
});
```

省略 `authenticator` 时，Pali 使用钱包自己的 ECDSA 密钥。

## 支持的网络

Pali 智能账户可在 Pali 期望地址上已经存在 Pali factory 和模块的兼容 EVM 链上使用。这并不限于 Pali 运营的链：如果当前链提供 canonical CREATE2 deployer，Pali 可以直接在钱包内部署缺失的智能账户设置。打开 Pali Settings，进入 Advanced，并在 **Smart account setup** 中使用 Deploy 按钮。

## 用户控制

用户在批准前可以看到请求的站点、账户标签、请求的认证器以及任何外部 ECDSA owner 地址。在智能账户连接到 dapp 之前，Pali 会显示部署、模块安装和确认进度。

## 标准参考

- [ERC-4337 account abstraction](https://eips.ethereum.org/EIPS/eip-4337)
- [ERC-7579 modular smart accounts](https://eips.ethereum.org/EIPS/eip-7579)
- [ERC-1271 contract signature validation](https://eips.ethereum.org/EIPS/eip-1271)
