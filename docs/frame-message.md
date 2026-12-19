# Pali Frame message signatures

A connected site can request a receiving address for a different network or ask you to sign a message on the selected network. **Unlocking shows the request. Signing requires a separate approval.** The reply discloses the Frame address, current public key, salt and signature to the site. The site learns which Frame account belongs to this connection. The wallet spends no funds, reserves no compact slot and makes no broadcast.

Use the built-in network and a software HD account. The website must use HTTPS. On mobile the site also needs a verified, fresh WalletConnect session that grants this method for the selected account. A website cannot choose a key, a derivation path, a deployment or an RPC endpoint.

## Availability

The wallet enables the method for registered destinations only. Syscoin NEVM (57), Tanenbaum NEVM (5700) and zkSYS (5757) each require independent qualification. The public configuration currently has no registered deployments. The network selector alone cannot activate them.

An Ethereum (1), NEVM (57) or zkSYS (5757) connection can request a receiving address on 57 or 5757. A Tanenbaum NEVM connection can request a receiving address on 5700 only. For general messages, select the same chain in Pali first. A message signature gives the site no permission to send a transaction. See [site transactions](pq-launch-account-policy.md#site-transactions) for the separate approval flow. Do not substitute an ECDSA signature if the method is unavailable or declined.

## Ask the user to confirm their address

Generate a new 32-byte challenge for each request. A verifier must remember the expected origin, chain, challenge and expiry, reject mismatches and consume the challenge once. Use a server-issued challenge for server-side verification.

```ts
const bytes = crypto.getRandomValues(new Uint8Array(32))
const challenge = '0x' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
const request = {
  purpose: 'receive',
  chainId: 5757,
  challenge,
  expiresAt: Math.floor(Date.now() / 1000) + 240,
}
const response = await provider.request({
  method: 'pali_signFrameMessage',
  params: [request],
})
```

The nonzero challenge must use lowercase hex. Expiry is in whole Unix seconds and must be in the future, at most five minutes away. A general message instead uses `purpose: 'message'` and one additional field, `message`. Supply 1 to 1,024 printable ASCII characters with no leading or trailing whitespace. Pali displays the full text. The generic signing API accepts no caller-supplied digest.

## Verify the response

The response echoes the request and adds `origin`, `genesis`, `address`, `rotation` (a decimal string), `publicKey` (48 bytes), `salt` (32 bytes), `digest` (32 bytes) and `signature` (5,777 bytes starting with `0xff`). Binary values are hex prefixed with `0x`.

1. Recompute the digest using [frameMessageDigest](../source/wallet/frameMessageService.ts). Hash the standard ABI encoding below with SHA-256. Each text hash is Keccak-256 of its UTF-8 bytes.
2. Verify the stateless SHRINCS payment signature in the same domain as Pali's [Frame verifier](../source/wallet/guardianVerifier.ts). Check the exact key and signature lengths.
3. Read the destination chain and block-zero hash through an independently selected RPC. Match the approved network, factory and implementation. Check canonical finalized state and the latest owner. Reject a changed or unsupported policy, unavailable state or pending owner rotation.
4. Recompute the [owner commitment](../scripts/shrincs-dev/payment-frame.mjs) from chain, rotation, salt and key. For an installed account, verify the pinned proxy, current commitment and owner rotation. For an empty account require nonce zero, rotation zero and its exact deterministic [CREATE2 address](../source/wallet/eip8141NativeAccount.mjs) with the profile's pinned creation code, owner commitment and zero deployment salt.

| ABI type | Value in order |
| --- | --- |
| bytes32 | Text hash of `Pali/Frame/Receive/v1` or `Pali/Frame/Message/v1` |
| uint256 | Destination chain ID |
| bytes32 | Destination block-zero hash |
| address | Frame account |
| uint64 | Owner rotation |
| bytes32 | Text hash of the requesting origin |
| bytes32 | Challenge |
| uint64 | Expiry |
| bytes32 | Zero for receive, or the text hash of the reviewed message |

Receiving confirmation establishes control of the owner key at the checked state. Spending may also require Guardian approval, fee funding and other account conditions. Keep the opening out of transfer history and logs. Recheck ownership before transferring.
