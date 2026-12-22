---
title: Provider discovery
---

Use EIP-6963 for EVM provider discovery and `window.pali` for UTXO/Syscoin discovery.

## EIP-6963 discovery

<figure>
  <a className="pali-media-link" href="/img/screens/eip6963-pali-provider.png" target="_blank" rel="noreferrer">
  <img src="/img/screens/eip6963-pali-provider.png" alt="Test dapp provider selector showing Pali Wallet announced through EIP-6963" />
</a>
  <figcaption>Prefer the EIP-6963 Pali provider when multiple wallets are installed.</figcaption>
</figure>

```js
export async function getPaliEthereumProvider(timeoutMs = 300, channel = 'stable') {
  if (channel !== 'stable' && channel !== 'canary') return null;
  const rdns = channel === 'canary' ? 'com.paliwallet.canary' : 'com.paliwallet';
  const matches = new Set();

  function onProvider(event) {
    const { info, provider } = event.detail ?? {};
    if (info?.rdns === rdns && typeof provider?.request === 'function') {
      matches.add(provider);
    }
  }

  window.addEventListener('eip6963:announceProvider', onProvider);
  try {
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    await new Promise((resolve) => setTimeout(resolve, timeoutMs));
    return matches.size === 1 ? matches.values().next().value : null;
  } finally {
    window.removeEventListener('eip6963:announceProvider', onProvider);
  }
}
```

Use the selected `paliEvm` provider for every request and event in these examples. If Pali is missing or multiple providers claim the same identifier, stop and let the user choose. Canary requires an explicit selection. The announced ID alone cannot authenticate a wallet.

## UTXO provider discovery

```js
export function getPaliUtxoProvider() {
  if (typeof window.pali?.request !== 'function') {
    throw new Error('Pali UTXO provider not found.');
  }
  return window.pali;
}
```

## Connect Pali Mobile

Offer WalletConnect alongside the injected wallet. Show a QR code on desktop. On mobile, open `pali://wc?uri=<percent-encoded WalletConnect URI>`. Keep the pairing URI out of logs and analytics.

| Account | Extension | WalletConnect | Examples |
| --- | --- | --- | --- |
| NEVM or zkSYS | The selected `paliEvm` | `eip155:<chain-id>` | `eth_chainId`, `eth_accounts`, `eth_sendTransaction` |
| Native Syscoin | `window.pali` | `bip122:<first 32 hex digits of genesis>` | `wallet_getAccount`, `sys_getNetwork`, `sys_sign`, `sys_signAndSend` |

Keep the UTXO and EVM permissions separate. For Syscoin mainnet and Tanenbaum, match the WalletConnect chain identifier with the full genesis in your network configuration. Ask for only the methods your flow needs and check what the user approved.

Pass the same method and parameters to the chosen transport. For WalletConnect, first check the session topic, approved account, chain and method.

```js
const request = { method, params };

if (connection === 'extension') {
  await selectedProvider.request(request);
} else if (connection === 'mobile') {
  await signClient.request({ topic: approvedSession.topic, chainId: approvedChainId, request });
}
```

## Review the selected account

Check support for the required signing format before requesting a signature. A method name alone cannot tell you which account or signature scheme will be used. If a required capability is unavailable, stop and explain what is missing. Keep the wallet, account, network and transport the user selected.

Discard pending reviews when the user switches accounts or chains, the session changes, or the wallet disconnects. An uncertain transaction reply calls for checking the original transaction ID before submitting anything else.
