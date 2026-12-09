---
title: Provider discovery
---

Use one Connect Wallet picker with two transports: the injected Pali extension and WalletConnect for Pali mobile. Keep the network and authorized account explicit regardless of how the user connected.

## EIP-6963 discovery

<figure>
  <a className="pali-media-link" href="/img/screens/eip6963-pali-provider.png" target="_blank" rel="noreferrer">
  <img src="/img/screens/eip6963-pali-provider.png" alt="Test dapp provider selector showing Pali Wallet announced through EIP-6963" />
</a>
  <figcaption>Prefer the EIP-6963 Pali provider when multiple wallets are installed.</figcaption>
</figure>

```js
export async function getPaliEthereumProvider(timeoutMs = 300) {
  const providers = [];

  function onProvider(event) {
    providers.push(event.detail);
  }

  window.addEventListener('eip6963:announceProvider', onProvider);
  window.dispatchEvent(new Event('eip6963:requestProvider'));

  await new Promise((resolve) => setTimeout(resolve, timeoutMs));
  window.removeEventListener('eip6963:announceProvider', onProvider);

  const match = providers.find(({ info, provider }) =>
    info?.rdns === 'com.paliwallet' && typeof provider?.request === 'function'
  );
  return match?.provider ?? null;
}
```

The stable Pali extension announces `com.paliwallet`. This identifies a picker entry, not a trusted account. For a network that explicitly supports legacy signing, offer `window.ethereum` as a separate, user-selected option. Do not silently substitute it if the user chose Pali or if the flow requires PQ signing.

## UTXO provider discovery

```js
export function getPaliUtxoProvider() {
  if (!window.pali) {
    throw new Error('Pali UTXO provider not found.');
  }
  return window.pali;
}
```

## WalletConnect with Pali mobile

Offer Pali Mobile in the same picker. On desktop, display a WalletConnect QR code. On a phone with Pali installed, use `pali://wc?uri=<percent-encoded WalletConnect URI>` to hand off to the app. The URI is temporary. Do not put it in logs, analytics, or backend requests.

Ask for only the chain and methods the current flow needs. Check the approved session rather than assuming the wallet granted everything. Names and icons are display metadata, not capability or identity checks.

| Chain family | Extension | WalletConnect | Example methods |
| --- | --- | --- | --- |
| EVM, including NEVM and zkSYS | The selected EIP-6963 provider, using [EIP-1193](https://eips.ethereum.org/EIPS/eip-1193) requests | `eip155:<chain-id>` | `eth_chainId`, `eth_accounts`, `eth_sendTransaction` |
| Native Syscoin UTXO | `window.pali` | `bip122:<first-32-hex-characters-of-genesis>` | `wallet_getAccount`, `sys_getNetwork`, `sys_sign`, `sys_signAndSend` |

For native Syscoin, bind the abbreviated WalletConnect chain ID to the full genesis from your verified network configuration. Do not assume every `sys_getNetwork` response includes the full genesis. For a bridge, track the UTXO and EVM accounts separately. Changing either must invalidate any approval or preview that depends on it.

## Use the same request contract

Normalize the two transports at the dapp boundary. A request should reach the same method with the same parameters after account and network approval. Here `approvedSession` is the WalletConnect session you have verified for this account, chain and method:

```js
// Direct connection:
await selectedProvider.request({ method, params });

// WalletConnect:
await signClient.request({
  topic: approvedSession.topic,
  chainId: approvedChainId,
  request: { method, params },
});
```

An EVM connection does not authorize UTXO signing. The example methods above describe how to send a request, not which signature scheme the wallet will use.

## Require PQ capability on upgraded networks

On a PQ-required network, enable a signing action only when the selected account and transport support the exact PQ transaction or authorization format that the network requires. Apply this rule to EVM and UTXO on both extension and mobile. Pairing, a connected address, and approval of a generic signing method are not evidence of PQ capability. If support is absent or unknown, stop before asking the user to sign. Do not substitute ECDSA, another account or chain, or another transport.

## Practical recommendation

- Offer one picker with injected Pali and Pali Mobile. Retain the selected connection until the user changes it.
- Bind each review to its origin, network, account, and exact request. Invalidate on account or chain changes, WalletConnect session changes or expiry, and disconnect.
- Test discovery, approval, rejection, signing, cancellation, and reconnect on both platforms. Test same-phone app switching separately from a desktop QR workflow. If a wallet locks and a grant expires, start a fresh review.
- If a send has an unknown outcome, check its transaction or operation status before requesting another signature. Treat a successful pairing as a connection result, not as signing or deployment qualification.

See [EIP-6963](https://eips.ethereum.org/EIPS/eip-6963), [WalletConnect usage](https://docs.walletconnect.com/wallets/web/usage), and [mobile linking](https://docs.walletconnect.com/wallets/flutter/mobile-linking).
