# V33 Frame signing and wallet release gates

This branch does not enable a public Frame signer. These are separate layers:

| Layer | Current boundary |
| --- | --- |
| Frame wire, verification and receipt lookup | The paired RPC helpers handle the isolated fixture profile and a separately supplied 5757 descriptor. A working codec or receipt reader does not grant signing authority. |
| Wallet custody | The existing private signer retains its original 31337 derivation, backup, compact indexes, and review digest. A pinned 5757 client cannot enter that signer. Lookup and replacement check the saved genesis and wallet address. An exact retry authenticates its encrypted envelope to the unlocked wallet instead of deriving a signing key. |
| Wallet product flow | The extension and WalletConnect ask for separate approval of each transaction or message for ordinary Ethereum and NEVM accounts. Neither client offers dapp ECDSA signing on zkSYS or passes public requests into the private Frame signer. |

## Where to wire the release

- Extension: the dapp request pipeline admits methods and binds the requesting
  connection; `approvalSubmission.ts` routes accepted transactions. The
  existing `MainController.sendAndSaveEthTransaction` is a legacy path, not
  the entry to the private Frame worker.
- Mobile: `NativeSend` and the connection controller use the native keyring
  runtime for transaction requests. The direct and WalletConnect routes must
  share the same origin, request, selected wallet and network checks. The
  isolated settings WebView runs the same private signer worker as extension;
  it is not part of the public Send or dapp dispatch.
- Use the same typed intent, signed-ID journal, and receipt projection in both
  clients. Read the actual paid asset on a verified chain; do not infer it from
  the fee quote or the native network symbol. A reverted application can have a
  paid fee and a confirmed owner rotation.

Route approved zkSYS requests to the Frame signer. Keep the ECDSA restriction
on zkSYS in both clients. A custom RPC URL, matching chain number, app-supplied
descriptor or a public receipt does not grant signing authority.

## Inputs to approve before public qualification

1. The registered 5757 genesis block hash, trusted RPC registration, native
   profile marker and supported revision of the Frame wire/execution rules.
2. The approved chain-native verifier identifier and behavior, plus account
   factory, implementation and deployment artifact fingerprints. The wallet
   and execution/guest build must agree on transaction hashing, owner
   commitment and signature verification.
3. The canonical zkSYS token address, prepaid tank address and immutable
   runtime hash binding the token, fee-unit semantics and refund/tip policy.
4. The matching Server/OS/guest revisions and verifying key, registered NEVM 57
   settlement configuration, and a matching included and settled transaction.

Give the release signer its own wallet-owned key derivation domain for chain,
genesis and signing suite. Isolate the compact reservation and pending-receipt
journal under that identity and account; adding chain ID to the transaction
signature digest alone does not separate the one-time keys. Reserve durably
before signing; never return a consumed slot after replacement, rejection,
or reorg. Preserve valid local state through ordinary lock/unlock. A restored
wallet starts stateless until it has a verified fresh successor.

Check zero-SYS fully funded zkSYS token Send, full SYS fallback, and exact fees
on success and application revert. Then test injected/WalletConnect signing,
cancellation and replacement, reorg/reopen/restore, Activity, and guardian
recovery on both clients. A fixture result is not public 5757 qualification.
