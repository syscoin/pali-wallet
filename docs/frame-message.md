# Sign in or confirm a receiving address

An HTTPS site can ask Pali to sign in or to confirm a receiving address. Connecting a wallet does neither. Check the site and account, then approve the specific request. Neither action moves funds, reserves a compact signing slot or gives the site permission to pay. The site learns the address and a public message key. It can associate your accounts if you confirm a destination for a transfer.

## Sign in

Request [Sign-In with Ethereum](https://eips.ethereum.org/EIPS/eip-4361) through `personal_sign` with the UTF-8 message encoded as hex and the selected address. The server supplies a fresh, single-use nonce. Bind the domain, URI origin, address and chain to the current connection. Verify the exact message, time bounds and nonce before issuing a session keyed by chain and address. Check contract authority again when renewing a session.

## Confirm the destination

On the destination chain, request `eth_signTypedData_v4` with the destination account followed by the JSON-encoded [EIP-712](https://eips.ethereum.org/EIPS/eip-712) payload. The domain contains `name` (zkSYS Bridge), `version` (1) and `chainId` (destination). The primary type is `BridgeRecipient`. Use the [field definitions in declaration order](../source/shared/frameWeb3.ts).

The message identifies the origin, source chain and account, destination chain and genesis, receiving account, random nonzero 32-byte challenge and expiry in whole Unix seconds. Allow at most five minutes. The destination account must be granted for this session. The site must check that the signed request still matches the transfer before using it. Review the subsequent transfer separately.

## Register a native bridge transfer

On NEVM, the registered Syscoin Bridge requests `eth_signTypedData_v4` with
the `BridgeTransfer` type. Check the network, route, amount and destination.
The signature authorizes creating that transfer record. It costs no gas.
The transfer ID, credential commitment, challenge and deadline bind this
approval to the requested record. The deadline is in Unix milliseconds.

A deposit or relay requires a separate `eth_sendTransaction` approval. Pali
constructs the Frames and checks the registered vault or relay. An account
with no code and a zero nonce can include setup in its first transaction.
Signing a message never deploys the account.

## Verify the signature

Treat the result as opaque bytes. For sign-in, hash the original message with the [personal message prefix](https://eips.ethereum.org/EIPS/eip-191). For either bridge approval, hash the typed data. Use a contract-aware verifier on the signed chain.

- For a deployed account, call [ERC-1271](https://eips.ethereum.org/EIPS/eip-1271) `isValidSignature(digest, signature)` and check for `0x1626ba7e`.
- Check for an [ERC-6492](https://eips.ethereum.org/EIPS/eip-6492) wrapper first. Before deployment, simulate the approved factory call and signature check in one read-only invocation. Never submit a deployment to verify a signature.
- Check the configured network and account profile independently. Recheck after an owner or policy change. Do not infer a PQ address by recovering an ECDSA signer.

## Availability

Phrase-backed, single-owner Frame accounts require a registered deployment on zkSYS (5757) or NEVM (57 or 5700). WalletConnect needs a verified HTTPS origin, the selected account and the requested method on that chain. Pali checks the finalized and current owner before it returns a signature. Frozen accounts, validators and secondary approval or recovery policies cannot use this single-owner flow. Arbitrary text and unrelated typed payloads are outside this Frame message profile.

The wallet uses a separate stateless message key for each owner rotation. Changing the account program and initial commitment changes the derived address. Recompute staged funding addresses using the matching wallet and deployment before funding.
