---
title: Qu'est-ce que Pali ?
---

Connectez un site, changez de réseau et consultez vos soldes ou reçus avec `window.ethereum`.

## Ce qui différencie Pali

La plupart des portefeuilles de navigateur n'exposent qu'un provider EVM. Pali expose deux surfaces complémentaires :

- `window.ethereum` pour les dapps EVM, volontairement compatible avec les flux MetaMask courants.
- `window.pali` pour les flux Syscoin UTXO et de style Bitcoin.

Cela permet à une dapp de construire des expériences qui traversent des chaînes basées sur des comptes et des chaînes basées sur UTXO sans demander aux utilisateurs d'installer différents portefeuilles.

- **Lectures rapides avec fallbacks robustes.** Quand Pali doit effectuer de nombreuses lectures de contrats EVM, il essaie d'abord Multicall3 `aggregate3` : un `eth_call` on-chain, une vue sur le même bloc et une isolation des échecs par appel. Si Multicall3 n'est pas déployé ou si le RPC le refuse, Pali bascule vers le batch JSON-RPC ; si le batch n'est pas disponible, il revient aux appels individuels.
- **Deux familles de chains dans un seul portefeuille.** Pali expose `window.ethereum`, compatible MetaMask, pour les dapps EVM et `window.pali` pour les flux Syscoin UTXO / style Bitcoin. Une dapp peut travailler avec des actifs basés sur comptes, des UTXO, des PSBT et des xpubs depuis une seule extension.

## Compatibilité en un coup d'oeil

| Capacité | Surface prise en charge |
| --- | --- |
| Requêtes de provider EIP-1193 | `window.ethereum` |
| Découverte de portefeuille EIP-6963 | Annonce du provider `window.ethereum` |
| Permissions de compte | `wallet_requestPermissions`, `wallet_getPermissions`, `wallet_revokePermissions` |
| État de compte UTXO et xpub | `window.pali` et méthodes `sys_*` |
| Signature PSBT et diffusion | `sys_sign`, `sys_signAndSend` |

[Frames et alertes des gardiens](../users/frames-and-guardians.md)
