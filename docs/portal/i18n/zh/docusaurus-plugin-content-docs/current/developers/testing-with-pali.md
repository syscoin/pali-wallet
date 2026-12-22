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

请使用 Yarn 1.22.22 和各仓库 `.nvmrc` 指定的 Node.js 版本。以下示例使用 nvm。测试 dapp 需要通过 `yarn setup` 运行必要的安装脚本。

```bash
git clone https://github.com/syscoin/test-dapp.git
cd test-dapp
nvm use
yarn setup
yarn start
```

保持服务器运行，打开 `http://localhost:9011`。

## 本地 Pali 扩展

在另一个终端中运行以下命令。

```bash
git clone https://github.com/syscoin/pali-wallet.git
cd pali-wallet
nvm use
yarn install --frozen-lockfile
yarn dev:chrome
```

然后通过浏览器扩展开发者页面加载 `build/chrome`。

## EVM 请求

在 Ethereum（1）或 NEVM（57 或 5700）上使用普通账户。如需从 Ethereum Sepolia（11155111）转账，请先从网络列表中添加该测试网。

在两个 zkSYS 网络上，普通 ECDSA 账户均无法通过 dapp 发送交易。面向网站的 Frame 签名功能尚未公开启用。在 5757 上，已完成配置的网站可通过标准方法向符合条件的 Frame 账户请求签名和转账。57057 不提供网站签名功能。

使用 `eth_sendTransaction` 发送单笔交易，使用 `personal_sign` 签署消息，使用 `eth_signTypedData_v4` 签署结构化数据。代币授权和跨链转账需要分别确认。

在移动端测试中，NEVM（5700）的收款权限仅用于核对和确认收款地址，不能动用资金或更改已选的转出方。若未授予该权限，请手动输入并核对单独的收款地址。

[Frame 与守护人提醒](../users/frames-and-guardians.md)
