---
title: EIP-5792
---

On NEVM (57), Tanenbaum (5700) and zkSYS (5757), a connected Frame account can review an ordered group of calls in one transaction when its network profile is enabled. Check the selected account's capabilities each time. An ordinary account or a missing Frame profile cannot submit a batch.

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

Supply one to eight calls with explicit destination addresses and up to 24 KiB of combined calldata. Gas limits can reduce that count. Each call accepts `to`, `data` and `value`. Pali handles fees, deployment and key rotation. Use the dedicated flow for registered NEVM bridge operations.

## Call results

Send the original token calls to Pali. For the following calls with zero native `value`, Pali uses the Frame account’s `executeChecked` internally. The account remains the caller of the token contract.

- `transfer(address,uint256)` and token `approve` calls granting or clearing Permit2 access.
- Both approvals in the consecutive sequence `approve(spender, n)` → call the spender → `approve(spender, 0)` for the same token and `n > 0`.

Other standalone approvals and `transferFrom` share selectors with ERC-721 and get no automatic check. Checked calls must return exactly 32 bytes encoding ABI `true`. If any call reverts or a checked call returns `false`, empty data or malformed data, all application calls roll back and prior allowances are restored. Fees and owner key rotation can persist.

## Permit2 and Universal Router

For a Universal Router swap with new approvals, supply five consecutive calls in this order.

Approve Permit2 on the token → authorize the router in Permit2 → swap → revoke the router in Permit2 → clear the token approval.

Both grants must match the exact input. No permit signature is needed. Pali accepts one mandatory V2 or V3 exact-input command. Set a positive minimum output and name the calling account as recipient. Review the swap deadline and Permit2 expiry. Both must be within 30 minutes of the current block. Expiry must cover the deadline or be `0` for the execution block timestamp. Verify contract addresses and remaining allowances. A router can hide an internal failure.

## Status

Supply a fresh hex ID and save it before submission. Version 2 returns `{ id }`. Poll `wallet_getCallsStatus` with `params: [id]` from the same origin, account and network. Status `100` means pending, `200` means included successfully and `500` means the application group reverted. Inclusion can change before finality. If the reply is lost or you see duplicate ID error `5720`, check status before requesting any further signature. Polling never rebroadcasts a transaction.

Pali keeps up to 256 status records for at least 24 hours each. Once a record expires, the same origin and sender still cannot reuse its ID on this installation, even on another network.

Status `400` means another locally signed Frame consumed this sender’s nonce and Pali will not retry the batch. Pali checks the replacement’s signed bytes, receipt, canonical block and finalized account nonce through the configured RPC. It returns no replacement details to the site. RPC consistency checks cannot independently prove finality against a dishonest provider.

After confirming a replacement, Pali retains its transaction hash and block reference with the batch. If the replacement receipt disappears, the status stays at `400` while the canonical block still confirms inclusion. If that block is missing or conflicts with the record, the status request fails verification. A verified receipt for the original transaction takes precedence.

Before confirmation, a missing receipt or higher nonce alone keeps the batch at `100`. Pali checks up to eight locally recorded alternatives per batch. A transaction from another device, missing historical data or uncertain finality can leave the status pending. Check account history before signing again.

Frame reports `500` when all requested calls roll back. [ERC-5792](https://eips.ethereum.org/EIPS/eip-5792) lists only gas charges as an exception. Here the nonce advances and the owner key rotates before the calls. First-use account deployment also persists. Rotation invalidates outstanding ERC-1271 signatures. Check existing allowances separately.

[Frames and guardian alerts](../users/frames-and-guardians.md)
