---
title: Connecter des comptes
---

Les demandes de connexion Pali sont des approbations utilisateur explicites. Les dapps doivent demander l'accès uniquement lorsque l'utilisateur clique sur un bouton de connexion.

## Connexion EVM

```js
const paliEvm = await getPaliEthereumProvider();
if (!paliEvm) throw new Error('Select Pali Wallet.');

const [address] = await paliEvm.request({
  method: 'eth_requestAccounts',
  params: [],
});
```

## Connexion UTXO

```js
const provider = getPaliUtxoProvider();

const [address] = await provider.request({
  method: 'sys_requestAccounts',
  params: [],
});
```

## Lire l'état de connexion

```js
const isEvmConnected = await paliEvm.request({
  method: 'wallet_isConnected',
});

const account = await paliEvm.request({
  method: 'wallet_getAccount',
});
```

## Un compte actif par dapp

Pali peut garder de nombreuses origines de dapp connectées. Pour une seule origine, Pali suit un seul compte connecté actif. Si une requête sensible référence une adresse `from` différente, Pali peut demander à l'utilisateur de changer la connexion de la dapp.

## Déconnexion

Pour les permissions EVM, `wallet_revokePermissions` déconnecte la dapp de Pali.

```js
await paliEvm.request({
  method: 'wallet_revokePermissions',
  params: [{ eth_accounts: {} }],
});
```
