---
title: Pali에 오신 것을 환영합니다
slug: /
---

Pali은 하나의 보안 계층에서 account-based 및 UTXO-based 블록체인 접근이 모두 필요한 사용자와 애플리케이션을 위한 브라우저 확장 지갑입니다.

`window.ethereum`으로 사이트에 연결하고 네트워크를 전환하며 잔액과 영수증을 확인하세요.

## 경로 선택

- **사용자**는 [시작하기](./users/getting-started.md)에서 시작하세요.
- **EVM 개발자**는 [Provider discovery](./developers/provider-discovery.md)와 [EVM API 개요](./evm-api/overview.md)에서 시작하세요.
- **UTXO 및 Syscoin 개발자**는 [UTXO 및 Syscoin API 개요](./utxo-syscoin-api/overview.md)에서 시작하세요.
- [Frame과 가디언 알림](./users/frames-and-guardians.md)

## Provider 표면

| Provider | 체인 계열 | 주요 용도 |
| --- | --- | --- |
| `window.ethereum` | EVM | 계정 액세스, 권한 및 네트워크 선택 |
| `window.pali` | UTXO / Syscoin | Syscoin UTXO 계정, PSBT signing, xpub/change address workflow, asset helper. |

## 중요한 안전 모델

Pali는 의도적으로 보수적으로 동작합니다. dapp 연결은 host별로 관리되고, 차단형 approval은 직렬화되며, network-type mismatch는 명시적으로 처리되고, 사용자는 민감한 작업을 extension UI에서 승인합니다. 여러 사이트가 연결될 수 있지만, 각 사이트는 한 번에 하나의 active connected account만 가집니다.
