---
title: 错误
---

```js
try {
  await paliEvm.request({
    method: 'eth_requestAccounts',
  });
} catch (error) {
  switch (error.code) {
    case 4001:
      console.log('User rejected the request.');
      break;
    case 4100:
      console.log('The dapp is not authorized.');
      break;
    case 4200:
      console.log('The method is unsupported.');
      break;
    default:
      console.error(error);
  }
}
```

## 常见类别

| 代码 | 含义 |
| --- | --- |
| `4001` | 用户拒绝了请求。 |
| `4100` | 未获授权的账户或方法。 |
| `4101` | 该方法仅适用于其他链类型。 |
| `4200` | 不支持的方法。 |
| `4900` | 提供程序已断开连接。 |
| `4901` | 提供程序与请求的链断开了连接。 |
| `5710` | EIP-5792 批次所在的链未在钱包中配置 RPC（`wallet_getCallsStatus` / `wallet_showCallsStatus`）。 |
| `5720` | 批次 ID 重复。请检查已提交的批次。 |
| `5730` | `wallet_getCallsStatus` / `wallet_showCallsStatus` 中的 EIP-5792 批次 id 未知。 |

完整说明请参阅[错误代码](../reference/error-codes.md)。

## 重试中断的请求

超时、批准窗口关闭或连接丢失，并不总能证明交易从未提交。再次请求签名或提交之前，请检查任何已知的交易哈希、交易历史记录或批次状态。即使随后更新本地历史记录失败，已获确认的广播仍然成功。

Pali 不支持 `eth_sign` 和 `eth_signTransaction`。仅当已连接的 Frame 账户明确支持原子执行时，才使用 [`wallet_sendCalls`](../evm-api/wallet-send-calls.md)。收到错误 `4200` 后，请停止请求并向用户显示该错误。
