---
title: Pali란 무엇인가요?
---

`window.ethereum`으로 사이트에 연결하고 네트워크를 전환하며 잔액과 영수증을 확인하세요.

## Pali의 차별점

대부분의 브라우저 지갑은 EVM provider만 노출합니다. Pali는 서로 보완적인 두 표면을 노출합니다.

- EVM dapp용 `window.ethereum`: 일반적인 MetaMask flow와 호환되도록 의도되었습니다.
- Syscoin UTXO 및 Bitcoin-style flow용 `window.pali`.

이를 통해 dapp은 사용자에게 다른 지갑 설치를 요구하지 않고 account-based 체인과 UTXO-based 체인을 넘나드는 경험을 만들 수 있습니다.

- **Fallback이 있는 빠른 읽기.** Pali가 많은 EVM contract read를 해야 할 때 먼저 Multicall3 `aggregate3`를 시도합니다. 이는 하나의 on-chain `eth_call`, 같은 block 기준의 view, call별 failure isolation을 제공합니다. Multicall3가 배포되어 있지 않거나 RPC가 거부하면 JSON-RPC batch로 fallback하고, batch도 사용할 수 없으면 개별 call로 다시 fallback합니다.
- **두 chain family를 하나의 지갑에서.** Pali는 EVM dapp용 MetaMask-compatible `window.ethereum`과 Syscoin UTXO / Bitcoin-style flow용 `window.pali`를 제공합니다. dapp은 account-based asset, UTXO, PSBT, xpub을 하나의 extension에서 다룰 수 있습니다.

## 한눈에 보는 호환성

| 기능 | 지원 표면 |
| --- | --- |
| EIP-1193 provider 요청 | `window.ethereum` |
| EIP-6963 wallet discovery | `window.ethereum` provider announcement |
| 계정 권한 | `wallet_requestPermissions`, `wallet_getPermissions`, `wallet_revokePermissions` |
| UTXO account 및 xpub state | `window.pali` 및 `sys_*` method |
| PSBT signing 및 broadcast | `sys_sign`, `sys_signAndSend` |

[Frame과 가디언 알림](../users/frames-and-guardians.md)
