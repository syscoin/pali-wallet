---
title: 使用 Pali 测试
---

使用 Syscoin 测试 dapp 进行手动集成测试，并使用你自己的自动化测试来验证应用逻辑。

## 托管测试 dapp

Syscoin 测试 dapp 托管在：

```text
https://syscoin-test-dapp.vercel.app/
```

## 本地测试 dapp

如果你需要测试未发布的更改：

```bash
git clone https://github.com/syscoin/test-dapp.git
cd test-dapp
yarn install
yarn start
```

## 本地 Pali 扩展

```bash
git clone https://github.com/syscoin/pali-wallet.git
cd pali_wallet
yarn install
yarn dev:chrome
```

然后通过浏览器扩展开发者页面加载 `build/chrome`。

## EVM 请求

在 Ethereum（1）和 NEVM（57 或 5700）上，已连接的网站可以请求普通账户发送交易或签署消息。请逐项审核请求。在 zkSYS（5757 和 57057）上，Pali 会拒绝 dapp 的消息签名、交易签名和已签名交易转发请求。

使用 `eth_sendTransaction` 发送单笔交易，使用 `personal_sign` 签署消息，使用 `eth_signTypedData_v4` 签署结构化数据。代币授权和跨链转账需要分别确认。

[Frame 与守护人提醒](../users/frames-and-guardians.md)
