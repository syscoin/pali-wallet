---
title: Conectar contas
---

Solicitações de conexão da Pali são aprovações explícitas do usuário. Dapps devem solicitar acesso apenas quando o usuário clica em um botão de conexão.

## Conexão EVM

```js
const paliEvm = await getPaliEthereumProvider();
if (!paliEvm) throw new Error('Select Pali Wallet.');

const [address] = await paliEvm.request({
  method: 'eth_requestAccounts',
  params: [],
});
```

## Conexão UTXO

```js
const provider = getPaliUtxoProvider();

const [address] = await provider.request({
  method: 'sys_requestAccounts',
  params: [],
});
```

## Ler estado de conexão

```js
const isEvmConnected = await paliEvm.request({
  method: 'wallet_isConnected',
});

const account = await paliEvm.request({
  method: 'wallet_getAccount',
});
```

## Uma conta ativa por dapp

A Pali pode manter muitas origens de dapp conectadas. Para uma única origem, a Pali rastreia uma conta conectada ativa. Se uma solicitação sensível referencia um endereço `from` diferente, a Pali pode pedir que o usuário troque a conexão da dapp.

## Desconectar

Para permissões EVM, `wallet_revokePermissions` desconecta a dapp da Pali.

```js
await paliEvm.request({
  method: 'wallet_revokePermissions',
  params: [{ eth_accounts: {} }],
});
```
