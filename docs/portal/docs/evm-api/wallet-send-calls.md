---
title: EIP-5792
---

For an existing batch ID, check the status with `wallet_getCallsStatus` or open `wallet_showCallsStatus`. The wallet reports no support for new batches or atomic execution.

```js
const [account] = await window.ethereum.request({ method: 'eth_accounts' });
if (account) {
  const capabilities = await window.ethereum.request({
    method: 'wallet_getCapabilities',
    params: [account],
  });
  console.log(capabilities);
}
```

This release rejects dapp requests for EVM signatures, transactions and batches. Handle error `4200` without retrying or switching to another signing method.

[Frames and guardian alerts](../users/frames-and-guardians.md)
