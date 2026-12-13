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

Pali 会拒绝 dapp 签署 EVM 消息或交易的请求，也会拒绝批量发送调用的请求。遇到错误 `4200` 时，请勿重试或改用其他签名方式。

[Frame 与守护人提醒](../users/frames-and-guardians.md)
