---
title: EIP-5792
---

在 NEVM（57）、Tanenbaum（5700）和 zkSYS（5757）上，如果已启用相应的网络配置，就可以使用已连接的 Frame 账户，在一笔交易中按执行顺序审核一组调用。每次都要检查所选账户支持的功能。普通账户或缺少 Frame 配置的账户无法提交批次。

```js
async function sendBatch(account, calls, id) {
  const rpc = (method, params) => window.ethereum.request({ method, params });
  const chainId = await rpc('eth_chainId', []);
  const caps = await rpc('wallet_getCapabilities', [account, [chainId]]);
  if (caps[chainId]?.atomic?.status !== 'supported') {
    throw new Error('Atomic calls unavailable');
  }
  return rpc('wallet_sendCalls', [{
    version: '2.0.0', from: account, chainId, id, atomicRequired: true, calls,
  }]);
}
```

请提供 1 至 8 个调用，逐一明确指定目标地址。所有调用的 calldata 总量上限为 24 KiB。受 gas 上限影响，实际可用的调用数量可能更少。每个调用均可指定 `to`、`data` 和 `value`。Pali 负责处理手续费、部署和密钥轮换。已注册的 NEVM 跨链桥操作请使用专用流程。

## 调用返回值

请向 Pali 发送原始代币调用。对于以下原生币 `value` 为零的调用，Pali 会在内部使用 Frame 账户的 `executeChecked`。代币合约的调用者仍是该账户。

- `transfer(address,uint256)`，以及在代币合约上授予或撤销 Permit2 权限的 `approve`。
- 对同一种代币连续执行 `approve(spender, n)` → 调用 `spender` → `approve(spender, 0)` 时，首尾两次授权调用的返回值，其中 `n > 0`。

其他单独的授权和 `transferFrom` 与 ERC-721 共用函数选择器，因此不会自动检查。受检查的调用必须返回恰好 32 字节的 ABI 编码值 `true`。任何调用回滚，或受检查的调用返回 `false`、空数据或格式错误的数据，都会撤销整组应用调用，恢复原有授权额度。手续费和密钥轮换仍可能生效。

## Permit2 和 Universal Router

如果兑换需要新授权，请按以下顺序连续提交五次调用。

在代币合约中授权 Permit2 → 在 Permit2 中授权路由器 → 兑换 → 在 Permit2 中撤销路由器的权限 → 将代币合约中的授权额度清零。

两笔授权额度都必须等于确切的输入数量。无需另签许可。Pali 只接受一条必须成功的 V2 或 V3 固定输入指令，最低到账数量必须大于零，接收方必须是调用账户。请核对兑换截止时间和 Permit2 授权到期时间，两者均须在当前区块时间起 30 分钟内。授权到期时间不得早于兑换截止时间，也可填 `0` 表示执行区块的时间戳。路由器可能隐藏内部错误，请核实合约地址和剩余授权额度。

## 状态

请提供新的十六进制 ID，并在提交前保存。版本 2 返回 `{ id }`。请使用相同的来源、账户和网络，以 `wallet_getCallsStatus` 轮询状态，参数为 `params: [id]`。状态 `100` 表示等待处理，`200` 表示已被区块收录并执行成功，`500` 表示整组应用调用已回滚。最终确认前，区块收录情况可能发生变化。若未收到响应或遇到 ID 重复错误 `5720`，请先查询状态，再请求新的签名。轮询不会重新广播交易。

即使状态记录已被移除，同一站点和发送账户也不能在本次安装中重复使用该 ID。`400` 表示另一笔在本地签名的 Frame 交易已使用相同的 nonce。Pali 通过 RPC 提供商检查最多 8 笔候选交易及其最终确认状态。如果信息不足或在其他设备上签署了替换交易，状态可能仍为 `100`。再次签名前请先检查账户历史记录。

如果替换交易的回执后来无法获取，只要主链区块仍能确认该交易已被收录，状态就保持为 `400`。如果无法获取该区块或区块与已保存的记录冲突，状态验证将失败。

Frame 返回 `500` 表示所有请求的调用均已回滚。[ERC-5792](https://eips.ethereum.org/EIPS/eip-5792) 只将燃料费列为例外。在这些网络上，调用前 nonce 会递增，账户所有者的密钥也会轮换。首次部署的账户同样会保留。密钥轮换会使尚未使用的 ERC-1271 签名失效。请另行检查已有的代币授权。

[Frame 与守护人提醒](../users/frames-and-guardians.md)
