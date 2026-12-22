---
title: Modos EVM e UTXO
---

A Pali oferece suporte a redes EVM baseadas em contas e redes baseadas em UTXO. A extensão usa superfícies de provider separadas porque os modelos de conta são fundamentalmente diferentes.

## Modo EVM

Conecte um site, troque de rede e consulte saldos ou recibos com `window.ethereum`.

Exemplos:

- dapps na rede principal da Ethereum e na Syscoin NEVM
- interações ERC-20, ERC-721 e ERC-1155

Você pode consultar saldos e recibos na zkSYS e em sua rede de testes (zkTanenbaum). Nas duas redes, a Pali bloqueia por enquanto as solicitações de sites para assinar mensagens ou enviar transações, inclusive as do Earn.

## Modo UTXO

O modo UTXO é para dapps que usam `window.pali`. Ele oferece suporte a estado de conta Syscoin UTXO, integrações cientes de xpub, assinatura PSBT, broadcast de transação e fluxos de ativos SPT.

Exemplos:

- aplicações de ativos Syscoin UTXO
- workflows PSBT semelhantes ao Bitcoin
- dapps que precisam de um endereço de troco
- dapps que leem histórico de transações UTXO

## Trocar modos

Se uma dapp solicita um método para a família de chain errada, a Pali pode exigir uma troca de rede. Dapps devem tratar esses erros de forma limpa e orientar usuários para a rede correta.

```js
await window.ethereum.request({
  method: 'eth_changeUTXOEVM',
  params: [{ chainId: 57 }],
});

await window.pali.request({
  method: 'sys_changeUTXOEVM',
  params: [{ chainId: 57 }],
});
```

Alternar entre contextos UTXO e EVM pode exigir reconectar a dapp porque a família da conta ativa muda.

[Frames e alertas de guardiões](../users/frames-and-guardians.md)
