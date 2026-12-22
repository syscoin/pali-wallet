---
title: Provider discovery
---

EVM provider discovery에는 EIP-6963을 사용하고, UTXO/Syscoin discovery에는 `window.pali`를 사용하세요.

## EIP-6963 discovery

<figure>
  <a className="pali-media-link" href="/img/screens/eip6963-pali-provider.png" target="_blank" rel="noreferrer">
  <img src="/img/screens/eip6963-pali-provider.png" alt="EIP-6963을 통해 announce된 Pali Wallet을 보여주는 test dapp provider selector" />
</a>
  <figcaption>여러 wallet이 설치된 경우 EIP-6963 Pali provider를 우선 사용하세요.</figcaption>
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

예제의 모든 요청과 이벤트에는 선택한 `paliEvm`을 사용하세요. Pali가 없거나 여러 제공자가 같은 식별자를 알리면 중단하고 사용자에게 선택을 요청하세요. Canary는 별도로 선택해야 합니다. 식별자만으로 지갑을 인증할 수 없습니다.

## UTXO provider discovery

```js
export function getPaliUtxoProvider() {
  if (typeof window.pali?.request !== 'function') {
    throw new Error('Pali UTXO provider not found.');
  }
  return window.pali;
}
```

## 실무 권장사항

- EVM · `paliEvm` (EIP-6963)
- UTXO dapp: `window.pali`를 요구하세요.
- Dual-mode dapp: 두 provider를 모두 유지하고 account/network type에 따라 method를 route하세요.
