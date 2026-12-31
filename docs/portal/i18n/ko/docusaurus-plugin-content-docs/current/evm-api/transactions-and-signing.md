---
title: EVM 요청
---

`window.ethereum`으로 사이트에 연결하고 네트워크를 전환하며 잔액과 영수증을 확인하세요.

```js
const chainId = await window.ethereum.request({ method: 'eth_chainId' });
const receipt = await window.ethereum.request({
  method: 'eth_getTransactionReceipt',
  params: [transactionHash],
});
```

Ethereum(1)과 NEVM(57 또는 5700)에서는 연결된 사이트가 일반 계정에 트랜잭션 전송이나 메시지 서명을 요청할 수 있습니다. 각 요청을 개별적으로 검토하세요. zkSYS(5757 및 57057)에서는 일반 계정으로 dapp을 통해 트랜잭션에 서명하거나 트랜잭션을 중계할 수 없습니다. 57, 5700, 5757에서 활성화된 Frame 프로필은 사용자가 검토한 호출, SIWE, 일부 타입 지정 메시지를 지원합니다. 계정 배포 전에는 검증기가 ERC-6492를 지원해야 합니다. 배포 후에는 ERC-1271을 사용하세요. 소유자 키가 교체되면 기존 서명은 무효가 됩니다.

단일 트랜잭션에는 `eth_sendTransaction`, 메시지에는 `personal_sign`, 구조화된 데이터에는 `eth_signTypedData_v4`를 사용하세요. 토큰 사용 승인과 브리지를 통한 전송은 각각 확인해야 합니다.

Ethereum과 NEVM에서는 연결된 dapp이 Pali 확장 프로그램의 `eth_sendRawTransaction`으로 이미 서명된 트랜잭션을 중계할 수 있습니다. Pali는 서명을 추가하지 않습니다. 노드가 트랜잭션을 거부할 수도 있습니다.

Pali는 `eth_sign`과 `eth_signTransaction`을 지원하지 않습니다. 연결된 Frame 계정이 원자적 실행을 지원한다고 표시하는 경우에만 [`wallet_sendCalls`](../evm-api/wallet-send-calls.md)를 사용하세요. 오류 `4200`이 발생하면 처리를 중단하고 사용자에게 오류를 표시하세요.

[Frame과 가디언 알림](../users/frames-and-guardians.md)
