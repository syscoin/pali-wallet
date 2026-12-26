---
title: 术语表
---

## 账户家族

网络使用的钱包账户模型。EVM 账户是基于账户的。Syscoin UTXO 和 Bitcoin 风格账户是基于 UTXO 的。

## EIP-1193

Ethereum 钱包通过 `provider.request()` 使用的标准 JavaScript provider 接口。

## EIP-6963

一种多钱包发现标准，让 dapp 不必只依赖 `window.ethereum` 即可发现 provider。

## PSBT

Partially Signed Bitcoin Transaction。用于协调 UTXO 交易签名的常见格式。

## SPT

Syscoin Platform Token，Syscoin UTXO 侧的资产。

## UTXO

Unspent Transaction Output。Bitcoin 类链和 Syscoin UTXO 使用的账户模型。

## WebAuthn

Passkey 背后的浏览器标准。它允许用户通过平台 authenticator、硬件密钥或同步 Passkey provider 批准加密操作。

## Frame 交易

Frame 将账户授权、手续费支付和执行分开处理。Pali 可在支持的网络上查询回执。此版本暂不支持通过钱包的发送功能、使用注入式提供程序的 dapp 或 WalletConnect 在公共网络上签署 Frame。

[Frame 与守护人提醒](../users/frames-and-guardians.md)
