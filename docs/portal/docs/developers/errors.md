---
title: Errors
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

## Common categories

| Code | Meaning |
| --- | --- |
| `4001` | User rejected the request. |
| `4100` | Unauthorized account or method. |
| `4101` | Method is only available for a different chain family. |
| `4200` | Unsupported method. |
| `4900` | Provider disconnected. |
| `4901` | Provider disconnected from the requested chain. |
| `5710` | The EIP-5792 bundle's chain has no RPC configured in the wallet (`wallet_getCallsStatus` / `wallet_showCallsStatus`). |
| `5720` | Duplicate batch ID. Check the existing submission. |
| `5730` | Unknown EIP-5792 bundle id in `wallet_getCallsStatus` / `wallet_showCallsStatus`. |

See [Error codes](../reference/error-codes.md) for the longer reference.

## Retrying interrupted requests

A timeout, closed approval window, or lost connection does not always prove that a transaction was never submitted. Before requesting another signature or submission, check any known transaction hash, transaction history, or bundle status. An acknowledged broadcast remains successful even if a later local history update fails.

Pali does not support `eth_sign` or `eth_signTransaction`. Use [`wallet_sendCalls`](../evm-api/wallet-send-calls.md) only when the connected Frame account advertises atomic support. After error `4200`, stop and show the error to the user.
