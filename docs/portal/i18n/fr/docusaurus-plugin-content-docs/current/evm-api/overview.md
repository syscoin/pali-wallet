---
title: Vue d'ensemble de l'API EVM
---

Sur Ethereum (1) et NEVM (57 ou 5700), un site connecté peut demander à un compte ordinaire d’envoyer une transaction ou de signer un message. Vérifiez chaque demande séparément. Sur zkSYS (5757 et 57057), Pali refuse les demandes des dapps visant à signer des messages ou des transactions, ou à relayer des transactions déjà signées.

Le provider EVM de Pali est exposé via `window.ethereum` et est compatible avec les intégrations de dapps standard de style MetaMask.

## Méthodes courantes

| Domaine | Méthodes |
| --- | --- |
| Connexion | `eth_requestAccounts`, `eth_accounts` |
| Réseau | `eth_chainId`, `net_version`, `wallet_switchEthereumChain`, `wallet_addEthereumChain` |
| RPC | `eth_call`, `eth_estimateGas`, `eth_sendRawTransaction`, `eth_getTransactionReceipt` |
| Approbation de l’utilisateur | `eth_sendTransaction`, `personal_sign`, `eth_signTypedData`, `eth_signTypedData_v3`, `eth_signTypedData_v4` |
| Permissions | `wallet_requestPermissions`, `wallet_getPermissions`, `wallet_revokePermissions` |
| Actifs | `wallet_watchAsset` |
| EIP-5792 | `wallet_getCapabilities`, `wallet_getCallsStatus`, `wallet_showCallsStatus` |

## Forme d'une requête de provider

```js
const result = await window.ethereum.request({
  method: 'eth_chainId',
  params: [],
});
```

## Relais RPC en lecture seule

Pali transmet de nombreuses méthodes Ethereum JSON-RPC en lecture seule au provider RPC actif, y compris les requêtes de blocs, transactions, reçus, logs, frais, soldes, code, stockage et preuves.

## Subscriptions non prises en charge

`eth_subscribe` et `eth_unsubscribe` ne sont pas pris en charge par le provider intégré au portefeuille. Utilisez votre propre provider RPC WebSocket pour un état applicatif qui dépend fortement des subscriptions.

[Frames et alertes des gardiens](../users/frames-and-guardians.md)
