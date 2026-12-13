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

A connected dapp can use `eth_sendRawTransaction` to broadcast an already-signed transaction. Pali forwards the signed bytes to the selected EVM node without signing them. The node can still reject the transaction.

Pali declines dapp requests to sign EVM messages or transactions and to submit batches of calls. If you receive error `4200`, do not retry the request or switch signing methods.

[Frames and guardian alerts](../users/frames-and-guardians.md)
