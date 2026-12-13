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

This release rejects dapp requests for EVM signatures, transactions and batches. Handle error `4200` without retrying or switching to another signing method.

[Frames and guardian alerts](../users/frames-and-guardians.md)
