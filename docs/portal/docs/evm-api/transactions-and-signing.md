---
title: EVM requests
---

Connect a site, switch networks and read balances or receipts through `window.ethereum`.

```js
const chainId = await window.ethereum.request({ method: 'eth_chainId' });
const receipt = await window.ethereum.request({
  method: 'eth_getTransactionReceipt',
  params: [transactionHash],
});
```

On Ethereum (1) and NEVM (57 or 5700), a connected site can ask an ordinary account to send a transaction or sign a message. Review each request separately. On zkSYS (5757 and 57057), dapps cannot use Pali to sign messages, sign transactions or relay signed transactions.

Use `eth_sendTransaction` for one transaction, `personal_sign` for a message and `eth_signTypedData_v4` for typed data. A token approval and the bridge transfer each need your confirmation.

On Ethereum and NEVM, a connected dapp can use the Pali extension’s `eth_sendRawTransaction` to relay an already signed transaction. Pali adds no signature. The node can still reject the transaction.

Pali does not support `eth_sign`, `eth_signTransaction` or new `wallet_sendCalls` batches. After error `4200`, stop and show the error to the user.

[Frames and guardian alerts](../users/frames-and-guardians.md)
