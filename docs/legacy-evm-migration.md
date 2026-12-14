# Moving existing EVM balances to a Frame account

On supported networks, choose **Add account → Legacy ECDSA** on either client.
The existing account-0 address is kept, and new legacy accounts use the
original seed and address order. Recreating that same account does not require
an index field. Frame keys are not allocated out of the legacy HD account map.

Use the wallet's Send flow to transfer funds from the legacy address to a
PQ Frame address on the same network. Verify the recipient and network before
sending. The legacy account pays the normal transfer fee. The Frame receives
the funds without granting the old key any signing authority.

On registered Ethereum (1) and NEVM (57 or 5700) networks, connected sites
can request a separate review for each transaction or message from an
ordinary account. This applies to the extension and mobile WalletConnect.
On zkSYS (5757 or 57057), dapps cannot request ECDSA signing. The isolated
Frame profile still needs public-network qualification.
