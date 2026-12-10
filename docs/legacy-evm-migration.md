# Moving existing EVM balances to a Frame account

On supported networks, choose **Add account → Legacy ECDSA** on either client.
The existing account-0 address is kept, and new legacy accounts use the
original seed and address order. Recreating that same account does not require
an index field. Frame keys are not allocated out of the legacy HD account map.

Use the wallet's ordinary reviewed send from the legacy address to an
independently prepared PQ Frame address on the same network. The old account
signs the transfer; the Frame account does not sign the receive. Ordinary EOA
gas and chain admission still apply to the outgoing legacy transfer. This
does not add ECDSA account authorization to a Frame or reactivate UserOperations,
legacy WalletConnect signing, or legacy injected dapp signing.

The draft's isolated Frame creation profile is not public-network
qualification. Validate the actual Frame receiver and a matched network
before release.
