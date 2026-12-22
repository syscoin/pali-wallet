---
title: プロバイダーディスカバリー
---

EVMプロバイダーディスカバリーにはEIP-6963を使用し、UTXO/Syscoinディスカバリーには`window.pali`を使用します。

## EIP-6963ディスカバリー

<figure>
  <a className="pali-media-link" href="/img/screens/eip6963-pali-provider.png" target="_blank" rel="noreferrer">
  <img src="/img/screens/eip6963-pali-provider.png" alt="Test dapp provider selector showing Pali Wallet announced through EIP-6963" />
</a>
  <figcaption>複数のウォレットがインストールされている場合は、EIP-6963のPaliプロバイダーを優先してください。</figcaption>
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

各例のリクエストとイベントには、選択した `paliEvm` を使用します。Pali が見つからない場合や複数のプロバイダーが同じ識別子を通知した場合は、処理を止めてユーザーに選択を求めてください。Canary は明示的に選択します。識別子だけではウォレットを認証できません。

## UTXOプロバイダーディスカバリー

```js
export function getPaliUtxoProvider() {
  if (typeof window.pali?.request !== 'function') {
    throw new Error('Pali UTXO provider not found.');
  }
  return window.pali;
}
```

## 実践的な推奨

- EVM · `paliEvm` (EIP-6963)
- UTXO dapp: `window.pali`を必須にします。
- デュアルモードdapp: 両方のプロバイダーを保持し、アカウント/ネットワークタイプに応じてメソッドをルーティングします。
