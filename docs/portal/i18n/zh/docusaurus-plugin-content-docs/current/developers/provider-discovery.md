---
title: Provider 发现
---

使用 EIP-6963 进行 EVM provider 发现，使用 `window.pali` 进行 UTXO/Syscoin 发现。

## EIP-6963 发现

<figure>
  <a className="pali-media-link" href="/img/screens/eip6963-pali-provider.png" target="_blank" rel="noreferrer">
  <img src="/img/screens/eip6963-pali-provider.png" alt="测试 dapp provider 选择器显示通过 EIP-6963 宣告的 Pali Wallet" />
</a>
  <figcaption>安装多个钱包时，优先使用 EIP-6963 Pali provider。</figcaption>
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

示例中的所有请求和事件都应使用已选择的 `paliEvm`。如果未找到 Pali，或多个提供者声明了同一标识符，请停止并让用户选择。Canary 需要单独选择。仅凭标识符无法验证钱包身份。

## UTXO provider 发现

```js
export function getPaliUtxoProvider() {
  if (typeof window.pali?.request !== 'function') {
    throw new Error('Pali UTXO provider not found.');
  }
  return window.pali;
}
```

## 实用建议

- EVM · `paliEvm` (EIP-6963)
- UTXO dapp：要求存在 `window.pali`。
- 双模式 dapp：保留两个 provider，并按账户/网络类型路由方法。
