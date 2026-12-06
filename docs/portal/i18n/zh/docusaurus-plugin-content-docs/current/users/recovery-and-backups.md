---
title: 恢复与备份
---

备份很重要，因为 Pali 是非托管钱包。钱包无法替你恢复助记词、密码、私钥或通行密钥认证器的秘密信息。

## 备份助记词

写下钱包助记词并离线保存。任何获得助记词的人都可以控制由它派生的账户。

## 解锁密码

可选的**推荐易记的密码**功能生成的是解锁密码，而不是您的秘密恢复短语。请将它保存在密码管理器中。

## 私密票据备份

恢复、遗忘、清除或替换钱包之前，请在钱包已解锁且仍知道密码时分别备份每张私密票据。在隐私页面为每张已保存票据选择**显示以备份**，并对备份保密：任何持有者都能提款。恢复助记词不会重新生成随机票据，恢复操作会删除已保存的私密票据。如果已经忘记密码，在恢复之前就无法通过 Pali 显示旧的加密票据并创建新备份。

## 忘记密码时

在锁定界面选择**忘记密码？使用助记词恢复**，输入此钱包的秘密恢复短语，然后设置新密码。无需旧密码。不同的恢复短语会在钱包重置前被拒绝。

当前流程会重新创建第一个由助记词派生的 HD 账户。请按原来的派生顺序重新添加其他由助记词派生的账户。恢复不会转移您的资金。

您的助记词无法解密单独导入且使用遗忘密码加密的密钥；请保留这些密钥各自的备份。硬件钱包需要重新连接。自定义设置以及智能账户的设置需要各自的记录或备份，仅靠助记词恢复无法保证还原这些内容。

如果恢复失败，请检查恢复短语后重试。如果仍然失败，请重启浏览器。切勿为了绕过运行错误而清除钱包存储数据。

## 使用通行密钥本地解锁

浏览器服务不可用、存储问题或不受支持的加密能力都可能导致解锁失败，但这不一定表示密码错误。请阅读错误信息，恢复所需的服务或连接，然后重试解锁。不要为了绕过运行错误而删除或重新导入钱包。运行错误不会计入密码失败次数。

设置密码后，可以使用通行密钥解锁此设备上的 Pali 扩展。若要在其他设备上恢复钱包，请保管好恢复短语，并单独备份导入的密钥和私密票据。

## 恢复智能账户

如果无法核实恢复的 SLH-DSA 密钥累计签过多少次名，请在恢复常规 SLH-DSA 签名前[换用新的签名密钥](./post-quantum-signer)。

Pali 智能账户的恢复方式取决于已安装的模块。如果达到阈值的守护者签署了恢复意图，守护者恢复模块可以在配置的时间锁结束后替换活动验证器。恢复流程可能包括：

1. 根据钱包元数据重建确定性的 Pali 账户记录。
2. 在需要替换活动验证器时，使用守护者恢复。
3. 跳过钱包中已有的账户。
4. 在信息可用时，显示可恢复账户及其余额和活动提示。
5. 导入用户选择的账户。

## dapp 创建与钱包恢复

当 dapp 调用 `wallet_prepareSmartAccount` 时，Pali 会创建智能账户，并在部署和所有请求的验证器设置完成后，将持久元数据保存在本地。

如果智能账户已存在于链上，但本地缺少它，请使用 Pali 的钱包恢复流程。Pali 会跳过本地已有的账户，并让用户选择要导入的其余账户。

:::tip 最新守护者恢复指南

[完整指南](./smart-account-validators#guardian-recovery-guide)介绍设置、开始、完成及 **Disable guardian recovery**。新策略提供 3 天或 7 天等待期；10 分钟仅限已知测试网。确认停用需要当前批准方式和 gas，会使待处理恢复失效并移除此恢复途径，但不能撤销已完成的恢复。交易结果不确定时，请先检查链上状态再考虑重试。

如需使用外部服务 Sysnode 提供的可选邮件监控，请使用已验证的邮箱登录 [Sysnode 账户 → 恢复提醒](https://sysnode.info/account#recovery-alerts)，连接已部署的智能账户，并在钱包中批准签名。签名密钥仍保留在您的钱包中。邮件无法取消恢复。

邮件提醒可能延迟或无法送达。您可以直接在 Pali 中查看恢复状态。

:::

## 恢复界面示例

这些截图使用英文界面和示例账户。你的钱包中的标签和网络可能有所不同。

### 选择守护者

<figure>
  <a className="pali-media-link" href="/img/screens/settings-smart-account-recover.png" target="_blank" rel="noreferrer">
    <img src="/img/screens/settings-smart-account-recover.png" alt="Pali 中的守护者地址及恢复等待期选项" />
  </a>
  <figcaption>批准设置前，请选择守护者地址和等待期。图中的 10 分钟选项仅用于测试网；新的生产环境策略提供 3 天或 7 天选项。</figcaption>
</figure>

### 检查移除恢复的确认

<figure>
  <a className="pali-media-link" href="/img/screens/guardian-recovery-disable.png" target="_blank" rel="noreferrer" style={{ maxWidth: 400, margin: '0 auto' }}>
    <img src="/img/screens/guardian-recovery-disable.png" alt="Pali 停用守护者恢复的确认界面" />
  </a>
  <figcaption>确认前请检查账户、网络和警告。这项操作会在链上移除守护者恢复，而不只是关闭邮件。</figcaption>
</figure>

### 核实提醒监控状态

<figure>
  <a className="pali-media-link" href="/img/screens/sysnode-recovery-enrollment.png" target="_blank" rel="noreferrer" style={{ maxWidth: 400, margin: '0 auto' }}>
    <img src="/img/screens/sysnode-recovery-enrollment.png" alt="已关联 Sysnode 恢复提醒的账户正在等待初始链上检查" />
  </a>
  <figcaption>Sysnode 显示每个已关联账户的恢复和监控状态。此示例仍在检查链上历史记录。</figcaption>
</figure>
