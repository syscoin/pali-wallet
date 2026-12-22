---
title: Обнаружение провайдера
---

Используйте EIP-6963 для обнаружения EVM-провайдера и `window.pali` для обнаружения UTXO/Syscoin.

## Обнаружение EIP-6963

<figure>
  <a className="pali-media-link" href="/img/screens/eip6963-pali-provider.png" target="_blank" rel="noreferrer">
  <img src="/img/screens/eip6963-pali-provider.png" alt="Селектор провайдера test dapp, показывающий Pali Wallet, объявленный через EIP-6963" />
</a>
  <figcaption>Предпочитайте EIP-6963 провайдер Pali, когда установлено несколько кошельков.</figcaption>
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

Для всех запросов и событий в примерах используйте выбранный провайдер `paliEvm`. Если Pali отсутствует или несколько провайдеров объявили один идентификатор, остановитесь и предложите пользователю сделать выбор. Canary нужно выбрать отдельно. Одного идентификатора недостаточно для проверки подлинности кошелька.

## Обнаружение UTXO provider

```js
export function getPaliUtxoProvider() {
  if (typeof window.pali?.request !== 'function') {
    throw new Error('Pali UTXO provider not found.');
  }
  return window.pali;
}
```

## Практическая рекомендация

- EVM · `paliEvm` (EIP-6963)
- UTXO dapp: требуйте `window.pali`.
- Dual-mode dapp: держите оба провайдера и маршрутизируйте методы по типу аккаунта/сети.
