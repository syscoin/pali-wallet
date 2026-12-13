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

Pali declines dapp requests to sign EVM messages or transactions and to submit batches of calls. If you receive error `4200`, do not retry the request or switch signing methods.

[Frames and guardian alerts](../users/frames-and-guardians.md)
