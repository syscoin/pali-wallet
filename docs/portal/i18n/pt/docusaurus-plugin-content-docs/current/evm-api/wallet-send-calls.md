---
title: EIP-5792
---

Na NEVM (57), na Tanenbaum (5700) e na zkSYS (5757), uma conta Frame conectada com o perfil de rede ativado permite revisar uma sequência de chamadas em uma única transação. Confira os recursos da conta selecionada a cada solicitação. Não é possível enviar lotes com uma conta comum ou sem um perfil Frame.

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

Inclua de uma a oito chamadas com endereços de destino explícitos e até 24 KiB de dados de chamada no total. Os limites de gás podem reduzir o número de chamadas. Cada chamada aceita `to`, `data` e `value`. A Pali gerencia as taxas, a implantação e a rotação de chaves. Use o fluxo específico da ponte da NEVM para as operações registradas.

## Resultados das chamadas

Envie à Pali as chamadas originais ao token. Para as chamadas abaixo com `value` em moeda nativa igual a zero, a Pali usa internamente `executeChecked` da conta Frame. A própria conta continua chamando o contrato do token.

- `transfer(address,uint256)` e as chamadas a `approve` do token que concedem ou revogam a autorização do Permit2.
- As duas chamadas a `approve` do mesmo token na sequência consecutiva `approve(spender, n)` → chamada a `spender` → `approve(spender, 0)`, com `n > 0`.

As demais aprovações isoladas e `transferFrom` compartilham seletores com o ERC-721 e ficam fora da verificação automática. As chamadas verificadas devem retornar exatamente 32 bytes que codifiquem `true` conforme a ABI. Se uma chamada reverter ou uma chamada verificada retornar `false`, dados vazios ou malformados, todas as chamadas do aplicativo serão desfeitas e as autorizações anteriores serão restauradas. As taxas e a rotação de chaves podem ser mantidas.

## Permit2 e Universal Router

Para uma troca com novas autorizações, inclua cinco chamadas consecutivas nesta ordem.

Autorizar o Permit2 no token → autorizar o roteador no Permit2 → executar a troca → revogar o roteador no Permit2 → zerar a autorização no token.

Ambas as autorizações devem corresponder ao valor exato de entrada. Não é preciso assinar uma permissão. A Pali aceita um único comando obrigatório V2 ou V3 com entrada exata e saída mínima positiva para a conta que fez a chamada. Confira o prazo da troca e a validade da autorização no Permit2. Ambos devem ficar dentro de 30 minutos a partir do bloco atual. A autorização deve cobrir o prazo ou usar `0` para indicar o horário do bloco de execução. Verifique os endereços dos contratos e os limites restantes. Um roteador pode ocultar uma falha interna.

## Status

Forneça um novo ID hexadecimal e salve-o antes do envio. A versão 2 retorna `{ id }`. Consulte periodicamente `wallet_getCallsStatus` com `params: [id]` usando a mesma origem, conta e rede. O status `100` indica que o lote está pendente, `200` que foi incluído com sucesso em um bloco e `500` que o grupo de chamadas do aplicativo foi revertido. A inclusão pode mudar até a finalização do bloco. Se a resposta se perder ou se ocorrer o erro `5720` de ID duplicado, verifique o status antes de solicitar outra assinatura. Consultar o status nunca retransmite a transação.

Mesmo depois da remoção do estado, o mesmo site e remetente não podem reutilizar o ID nesta instalação. `400` indica que outra transação Frame assinada localmente consumiu o mesmo nonce. A Pali examina até oito alternativas e verifica a finalidade pelo provedor RPC. Se faltarem dados ou a substituição tiver sido assinada em outro dispositivo, o estado poderá permanecer em `100`. Confira o histórico da conta antes de assinar novamente.

Se o recibo da substituição desaparecer, o estado continua em `400` enquanto o bloco canônico confirmar a inclusão. Se o bloco estiver indisponível ou contradisser os dados salvos, a verificação falhará.

O Frame retorna `500` quando todas as chamadas solicitadas são revertidas. A [ERC-5792](https://eips.ethereum.org/EIPS/eip-5792) prevê como exceção apenas a cobrança de gás. Nessas redes, o nonce avança e a chave do proprietário muda antes das chamadas. A implantação inicial da conta também é mantida. A rotação invalida as assinaturas ERC-1271 pendentes. Verifique as autorizações existentes separadamente.

[Frames e alertas de guardiões](../users/frames-and-guardians.md)
