# Pali Mobile

Pali Mobile is a React Native / Expo SDK 58 application in the extension repository. Full extension feature equivalence and release qualification remain in progress. Use disposable test wallets while those gates are open.

This implementation summary describes the current development source. The [design review](design/README.md), supplied screen deck and demo video guide the product. The [parity matrix](design/PARITY_MATRIX.md) preserves the feature inventory and acceptance criteria. Historical test evidence remains specific to its recorded revision.

## Implemented application flows

Native custody and public watch accounts use **Wallet / Activity / Tools / Settings**. Only the active public tab stays mounted. Authentication, backup and transaction approvals use dedicated screens. The separate design explorer uses inert sample data.

| Area                      | Current development implementation                                                                                                                                                                                                                                                                                                                                    |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wallet and accounts       | Create a wallet with 12 words (default) or 24 words. Restore a matching BIP39 phrase, use automatic public entry with OS-authorized sensitive actions, confirm a backup, and create, select, rename or remove eligible HD accounts. Import EVM private keys, UTXO WIF keys and BIP84 account private keys. Supported private-key formats can be revealed after fresh OS authorization. |
| View-only accounts        | Watch public EVM addresses and supported UTXO addresses, extended public keys or descriptors. UTXO account discovery and history use the extension's shared SDK and Blockbook reader.                                                                                                                                                                                 |
| Networks                  | Select shared built-in registrations and add, edit or remove eligible custom EVM and UTXO registrations. UTXO custody requires a network and signing rule supported by the shared software engine. Endpoint identity and retained-transfer checks protect registration changes.                                                                                       |
| EVM assets and transfers  | Native coin, ERC20 and supported ERC721/ERC1155 transfers, exact amounts, manual token/collectible import, explicit explorer-backed discovery, ownership checks and local list removal. Automatic nonce selection and an advanced override share the extension's policy. Saved pending transactions expose eligible Cancel and Speed Up actions and exact-byte retry. |
| UTXO assets and transfers | Native-coin sends for supported software accounts and registrations, including maximum amount. Syscoin UTXO exposes exact SYSX holdings and allocation sends with separate native funding and change. Check unresolved transfers against their original verified route.                                                                                               |
| Hardware wallets | Import Ledger over BLE and use the verified device picker. Trezor import and wallet sends use Suite app links. On return, unlock the wallet, check the original request and expiry, and confirm again. |
| Activity                  | Shared EVM explorer, filtering and normalization for custody and watch accounts. Seeded and watch UTXO accounts use shared indexed history and bounded transaction details. The view combines public observations with retained local submissions.                                                                                                                    |
| Security and recovery     | Foreground idle lock, lifecycle lock, authentication throttling, seed/key reveal, matching-phrase wallet access recovery, and authenticated removal of the wallet from this device. Recovery preserves supported account records, imported-key recovery copies and signed records.                                                                          |
| Tools and preferences | Account and network management, local trusted-site lookup, guardian alerts, display currency, help and an external testnet faucet link where available. |

### Asset observations and history

Imported metadata, explorer suggestions, balances and NFT ownership are untrusted observations. Suggestions feed the same RPC review and explicit save flow as manual entry. Transfer review binds the complete recipient, contract or asset identifier, raw amount, account, network, nonce and maximum fee. The shared final checks run again before dispatch.

Known queued asset debits are reserved once per nonce group. Exact-call simulation checks the reviewed transfer against the selected state. Token-specific fees, rebasing and other contract rules can affect the received amount even after successful execution.

Native funding uses shared canonical and pending balance bounds. Ordinary single-variant pending groups keep the node’s pending-balance semantics. Competing retained variants add a conservative maximum-cost reserve, which can reduce the available amount until that ambiguity clears. Manual nonce selection changes execution estimation independently of funding, so unrelated pending debits remain included. Queueing remains available when pending credits are conditional, so a later transaction can wait or fail if a replacement removes an expected credit.

Ordinary Activity rows use indexed facts without per-row RPC enrichment. Retained unconfirmed EVM submissions use the shared observer, and opening a detail can request additional facts. A canonical receipt supplies the confirmation or revert observation. Later observations can reflect a reorganization. ERC-721 collections use the extension’s shared enumerable lookup (exact collection count and up to ten token IDs); unsupported contracts retain manual-ID entry, and every selected ID still requires ownership verification. EVM internal transfers and complete historical indexing remain open scope.

UTXO Activity requests at most 20 rows per page and keeps a 100-row navigation window. EVM recent-history storage keeps up to 48 local terminal summaries, 24 indexed candidates and 20 list preferences within 60 KiB. Byte limits can reduce those counts. Older history remains available through a configured explorer.

### Guardian on zkSYS

**Public Frame signing is off pending 5757 deployment verification.** For a Pali HD account on built-in zkSYS, **Settings → Guardian** uses a separate Frame address. Manage Guardian and spending keys only inside Pali. Dapps cannot request changes. For a Frame payment, choose **Send from Guardian**. Ordinary transfers and WalletConnect use separate flows. Pali can read supported receipts. Legacy Smart Account setup and module installation remain retired.

For qualification, choose a local approval key in **Protect spending** or pair another device by QR. Local HD accounts share a phrase. **Recovery** is optional. Check the [timing and consent rules](../../docs/v33-frame-custody-release.md#recovery) and keep the recovery proposal card. Android and fresh restores sign statelessly. Eligible iOS vaults can reserve compact signatures locally. [Guardian alerts](../../docs/portal/docs/users/frames-and-guardians.md) cannot sign or cancel recovery.

### Signed transaction recovery

The extension and mobile use the same retained signed-record policy. Exact signed bytes and reviewed intent are saved before broadcast. Replay, replacement and ordinary new sends have distinct admission checks, with ownership scoped to the wallet profile, chain and sender across account aliases.

The EVM journal has limits of 4,096 records and 16 MiB. At a genuine capacity refusal, bounded maintenance checks available configured routes and retires completed nonce groups after fresh hash-specific receipt and finalized-block observations, then retries saving the same signed bytes once. These observations rely on the configured RPC. Maintenance keeps every group with an unresolved signed, attempted or submitted record, and never installs a permanent nonce floor. Insufficient reclaimable space refuses the new submission. The explicit Clear activity and nonce data action discards selected-account/network local tracking and refreshes through the same RPC. It does not cancel transactions the network may still hold. Account removal and public-history pruning preserve recovery records.

### Recovery and device storage

Native custody starts after cryptographic checks and protected-storage initialization. Opening the wallet restores the authenticated public account/history checkpoint without reading the spending credential or decrypting the signing root. Sensitive software actions use fresh OS authorization on the actual device-protected credential, acquire a short shared-SDK secret lease, and retire it afterward. There is no Pali PIN or unprotected fallback copy. iOS uses a passcode-required device-only Keychain item with user presence; Android requires a hardware-backed, authentication-per-use Keystore key. The OS offers its enrolled qualifying biometric or system passcode. Software signing still exposes secrets to the authorized app process; this is not hardware-wallet isolation.

Wallet backup is advisory: a durably initialized wallet can receive and send before its phrase backup is confirmed. Home and Settings retain the backup reminder until the ordered-word check succeeds, and removal still warns about recovery. Sending and private-key export require the same fresh OS authorization regardless of backup status.

The account document has a 4 MiB budget. Public watch records separately allow 20 accounts within 32 KiB. The local asset registry has a 256-entry, 64 KiB budget. Missing, corrupt or ambiguous storage fails closed and offers the applicable recovery or retry flow.

**Restore secure access** verifies the matching recovery phrase and reviews retained data before replacing the device credential. Imported keys require their retained encrypted recovery copy or an independent backup. A phrase alone cannot recreate missing independently imported keys on a lost device. Interrupted staging is durably cleaned up; an uncertain commit requires reopening and reconciliation rather than a blind retry.

Settings → Security & backups → Auto-lock stores a device-local preference for custody and watch views. Auto-lock is disabled by default, with Off or 5–120 whole minutes available. Increasing the custody timeout or choosing Off requires fresh OS approval without reading the spending credential. Backgrounding closes private presentation and cancels work, except for the exact owned native authentication window. Asynchronous work does not extend the deadline.

## Remaining implementation and qualification

Native vault access uses OS device authentication. The extension supports a password and optional local passkey unlock.

Settings → Activity notifications explicitly enrolls account/network scopes for public movement and guardian-recovery observations, including transactions signed elsewhere. Native local notifications use a separate encrypted public-monitor database and generic lock-screen text; taps revalidate the saved scope after unlock. Foreground polling and OS background tasks share the existing readers and normalized facts. OS scheduling and delivery are best effort, not an instant guardian alarm. Current native build/device qualification is still required; see [notification boundaries](src/notifications/README.md). The Sysnode recovery-email service remains separate.

For EVM accounts, Wallet and Activity offer All networks or a persisted concrete network filter. Both use only the selected account on added EVM networks; saved sibling accounts are not queried. UTXO accounts remain on their selected network. All networks presents network-scoped balances and combined Activity with network badges. Send opens a network-only source sheet, then a searchable saved-asset selector in the chosen network’s form. A concrete network or asset opens its form directly. Test-network balances are excluded from portfolio fiat totals, and incomplete price coverage is identified.

WalletConnect supports `wallet_getBalance`, `wallet_getTokens` and `wallet_estimateFee` only when that method, account and chain were negotiated for the session. Adding support does not widen existing sessions. Balance responses preserve the extension's public number/string/null contract; native observations return exact decimal strings, including the UTXO signed pending delta. Token responses use the same public field projection, limited to the granted account and negotiated chain as a WalletConnect permission boundary. They read saved metadata and matching cached observations without discovery or refresh; unknown balances are omitted. Fee reads return the existing EVM wei string or UTXO numeric rate, and both hosts report unavailable reads without guessing a fee. These responses do not authorize signing or change exact raw-unit funding calculations.

`wallet_changeAccount` uses an explicit compatible-account chooser and the shared session permission engine for both EVM and UTXO accounts. It preserves the existing methods, chains and events; it never unlocks signing keys. The protocol account update must be acknowledged before the new grant is committed. Cancellation, expired requests and uncertain updates retire the connection, and failed durable cleanup blocks further use until recovery. Browser screenshots in the design gallery cover the narrow layout; current native/provider execution remains a separate qualification step.

Tools → Sentry groups authority keys and linked nodes and applies collateral protections. Hardware, Sentry and recovery workflows still require device and funded-network qualification.

The [shared-core audit](docs/shared-core-audit.md), [security requirements](SECURITY.md) and [native qualification contract](qualification/README.md) describe the host boundaries and release gates. Track live-network, physical-device and full user-journey acceptance separately from source implementation.

## Run

Use Node **26.15.1**, as pinned in the repository's `.nvmrc`. The mobile package owns its npm lockfile. The extension uses the root Yarn dependency graph.

```sh
cd apps/mobile
npm ci
npm run web
```

`web` opens the design-validation surface. Recovery-phrase intake and the native keyring belong to the native application. Install the appropriate platform toolchain before running a native development build.

```sh
npm run ios       # macOS, full Xcode and iOS build dependencies
npm run android   # Android SDK, Java and an emulator or device
```

Install the root Yarn dependencies and the mobile npm dependencies before building. The native build wrapper verifies the pinned Sentry SDK and packages its signing worker for offline execution on the device.

### Native build numbers

Keep the marketing version at **5.0.0** until its release. `npm run ios` and
`npm run android` automatically reserve a new build number, prepare the native
project without cleaning it, and build with that number. Both platform fields
use the same reserved value: iOS `buildNumber` and Android `versionCode`.
The public receipt is saved in `.pali-build/build-<number>.json`.

Preparation explicitly passes `--no-clean` to preserve customizations in valid
existing native projects. The pinned Expo CLI otherwise recreates them by
default; it can still replace malformed native projects during repair. To check
preservation against the installed CLI and its bundled template, run
`node scripts/check-native-prebuild-preservation.cjs` from `apps/mobile`. This
offline check uses a temporary app and fixture build numbers, verifies repeated
iOS/Android preparation, and neither compiles nor installs an app.

The shared allocator at `scripts/build-number.cjs` uses its explicit `mobile`
channel and the dedicated `pali-mobile-build-counter` branch of the
canonical repository. Existing Git write access is required. Concurrent
machines reserve numbers through atomic fast-forward pushes; there is no
clock-based or local fallback. Failed builds leave gaps, and the counter branch
must not be reset or deleted. Normal QA and store candidates share the counter
because they use the same application ID. Isolated qualification applications
do not reserve numbers.

To prepare both native projects for a store archive without launching either:

```sh
npm run native:prepare -- --store
```

Store preparation requires a clean, committed checkout. CI release jobs use the
same entry point with write access to the counter branch; pull-request tests do
not. The command does not upload or publish anything. Direct Xcode/Gradle
rebuilds and re-signing reuse the prepared number; run preparation again for a
new candidate. Upload candidates in increasing build-number order and promote
the tested artifact. The app version is changed separately after a release;
the build counter continues across versions.

Only one normal native build can run in a checkout at a time. A crashed wrapper
can leave `.pali-build/inflight/owner.json`; confirm its process has stopped
before removing that lock. Preparation alone does not verify an archive: keep
its checkout isolated until archiving and compare the packaged version/build
with the receipt before uploading. Prebuilt-binary, alternate-project and
rebundle arguments are deliberately not accepted by the numbered build wrapper.

On SIGINT or SIGTERM, the wrapper starts no further build phases. On Unix it
signals only the launched process group, allows a graceful stop, then forces
shutdown if necessary, and releases the lock only after confirming that group
has exited. A child that exits while descendants remain also triggers bounded
shutdown and fails the build, even if it exited successfully. Terminal suspend
and resume stop and continue the same owned group. Windows interruption retains
the lock because descendant shutdown
cannot currently be verified; confirm the owned build has stopped before
removing it. This is not automatic Windows lock recovery.

Native onboarding offers wallet creation, phrase restoration and watch-only accounts directly. Custody requires the native runtime checks. The package scripts disable Expo CLI telemetry. Over-the-air application updates are disabled in app configuration.

### Connected apps configuration

The native build uses Pali Mobile's public [WalletConnect project ID](https://dashboard.walletconnect.com/). Set `EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID` at build time to select another project. This public client identifier is separate from the Chrome Web Store extension ID.

Connect by link or QR code, select the account and network, and review permissions. On Ethereum (1) and NEVM (57 and 5700), review each transaction or message request for an ordinary account separately. On zkSYS (5757 and 57057), sites cannot request an ECDSA signature, send a transaction or relay a signed transaction. On a registered 5757 or 57 deployment, a verified WalletConnect site can ask for a [Frame message signature](../../docs/frame-message.md). Review the site, text and account before signing. Public reads, saved sessions and revocation remain available. A hardware wallet return requires a fresh unlock and confirmation.

## Shared code and dependencies

Metro resolves selected platform-independent modules directly from `source/`. Both hosts reuse SDK derivation/signing and shared network identity, exact amounts, fee review, asset checks, nonce planning, signed recovery and history. Native adapters provide rendering, protected storage, HTTP, file access and lifecycle handling.

`src/core/` exposes bounded public account/network data and narrow authority interfaces. Keep secret-bearing extension state behind the appropriate host boundary. Browser runtime messaging, Redux singletons and hardware transports require their own host adapters.

Check the [mobile manifest](package.json) and [extension manifest](../../package.json) for exact package versions. The [mobile lockfile](package-lock.json) and [extension lockfile](../../yarn.lock) record archive integrity.

Mobile uses the [operation-scoped Keyring policy](https://github.com/sidhujag/sysweb3/pull/108). The extension keeps its unlocked-session policy. Qualification records the installed version and lockfile hash. See the [shared-core audit](docs/shared-core-audit.md) and [historical candidate record](https://github.com/syscoin/pali-wallet/blob/3d7c784d/vendor/sysweb3-operation/REVIEWED-CANDIDATE.json).

QuickCrypto uses its native scheduler. Crypto, Buffer and stream adapters support the native dependency graph. Unsupported Node transports fail closed. The lockfile also pins the reviewed tooling overrides, including `glob` 14.0.3 and `minimatch` 11.0.4.

## Verification

```sh
npm run lint
npm run typecheck
npm test
npm run build:web
npx playwright install chromium
npm run test:ui
npm run test:activity-ui
```

The mobile foundation workflow covers host behavior, browser component tests and JavaScript exports. `mobile-native-qualification.yml` builds isolated Android and iOS Simulator applications with native bridge and cryptographic checks. Android covers custody and process restart. The iOS Simulator contract expects protected-storage refusal and records `custodyQualified: false`. Successful physical-iPhone custody and persistence remain release gates.

At source `b64f434440a754bd3644246e0a471220499a2fed`, all 15 PR checks passed before [the integration into master](https://github.com/syscoin/pali-wallet/pull/1326).

The same integration received bounded extension and Android QA. Extension checks used synthetic local Anvil transactions. Android functional checks used normal crypto/storage/transport with a debug signer and five QA application-identity overrides. Pixel inspection used a separate capture-enabled test variant, followed by reinstalling the protected build for functional checks. Physical iPhone, live Android transfers, complete UTXO/hardware coverage and full-inventory UI passes remain unqualified by that bounded run.

Record each subsequent test's exact source, built artifact and scope. Native release acceptance includes safe-area and keyboard behavior, accessibility, privacy, interruption/restart, supported devices and live service behavior.
