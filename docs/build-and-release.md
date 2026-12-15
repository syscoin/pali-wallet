# Build and release Pali Wallet

This guide covers the extension. For native toolchains, signing, build numbers and store preparation, see the [mobile build guide](../apps/mobile/README.md#run).

## Extension builds

Install the Node version in [`.nvmrc`](../.nvmrc) and Yarn 1.22.22, then run `yarn install --frozen-lockfile` from the repository root.

- `yarn run build:chrome` builds the production Chrome extension in `build/chrome/` and creates a versioned ZIP in `build/`.
- `yarn run build:canary` builds the diagnostic Canary variant as `5.0.0.N`; each invocation reserves a new increasing number from the repository's Canary counter. `yarn run build:canary:store` also requires a clean source checkout. Use the production Chrome ZIP for a regular release.
- `yarn run build` also runs the Firefox and Opera build scripts. Test each target in its browser before distribution.

The extension and mobile source versions are `5.0.0`. `package.json` is canonical for the extension version and short description. Both manifest templates read those fields. Keep the committed root manifest synchronized when deliberately changing the release version. Unpacked Chrome development builds display `5.0.0 Development` while keeping numeric version `5.0.0`. Canary uses `5.0.0.N` and the label `5.0.0 Canary (N)`. Production artifacts use `5.0.0`. Source changes and draft GitHub releases do not update the published store listing. The manifest and archive use the same version.

Chrome production, Canary and Firefox builds use generated manifests under the ignored `.pali-build/` directory. Canary receipts also live there. The Opera scripts still rewrite the tracked manifest.

Canary numbers use a fast-forward-only Git counter at `refs/heads/pali-canary-builds/5.0.0`, separate from mobile build numbers. Concurrent builders reserve distinct numbers; failed builds consume their number. GitHub access to the canonical repository is required, and an unavailable/malformed counter fails the build instead of choosing a local or timestamp fallback. The suffix is capped at Chrome's 65,535 limit; change the three-part Canary base deliberately before exhaustion. Store builds and receipts identify the exact clean source commit, but still require normal release review and store submission.

The Canary base is read directly from `package.json`, not configured separately. A `5.0.1` upgrade-test branch therefore uses `refs/heads/pali-canary-builds/5.0.1` and produces `5.0.1.N`; it does not update the production store item. Chrome compares all numeric version components, so an installed `5.0.1.N` will not automatically downgrade to `5.0.0.N`. Use an isolated test profile for such upgrade/downgrade tests.

Use `build:canary:store` for Web Store uploads: it omits the local development `key` field, which the store rejects. Regular `build:canary` keeps that key so unpacked builds retain their local extension ID.

After the reviewed PRs merge, run **Canary release candidate** in GitHub Actions from `master`. It checks out the exact selected master commit, reserves the next Canary number, verifies the archive against its receipt, and creates a draft GitHub prerelease with both files. It does not publish to the Web Store. This provides a Canary build without bumping the production package version or triggering a production release.

The [release workflow](../.github/workflows/release.yml) runs on pushes to `master`, `develop`, and `pre-release`. It skips release builds when the package version is unchanged. A version change builds the Chrome production and Canary ZIPs, checks that exactly one of each exists and that the release tag is new, then creates a **draft prerelease** tied to the triggering commit. Review the artifacts and required checks before publishing. Creating a GitHub draft does not submit or publish the extension to the Chrome Web Store.

## Validation before distribution

Review the checks and findings for the exact candidate commit. Complete the browser, native-device, hardware-wallet and funded-network tests that apply to the release. See the [mobile testing requirements](../apps/mobile/qualification/README.md).

Promote the tested artifact and retain its source revision and build receipt. Store submission, approval and rollout are separate from creating a GitHub release. Canary and production use separate store items; do not upload a Canary build to the production item.

Unpacked Canary builds use `eaapkkbcdfhchkhgkmgimhihepifmehi` so Chrome preserves the wallet storage for that ID across builds. The Chrome Web Store Canary item is `ogkamgifjlkfkjekifikgpmlkkmcabpk`, and the production item is `mgffkfbidihjpoaomajlbgchddlicgpn`. Store upload ZIPs omit the manifest key. Canary packages have an amber C icon, a Canary label in the wallet, and a separate dapp-wallet identity. Store installations use the matching store item and release feed for updates.

## Other browser targets

Chrome remains the maintained release target. The release workflow builds Chrome production and Canary ZIPs. For Opera development, use `yarn run dev:opera` or `yarn run build:opera`.

### Firefox test builds

Use Firefox 153 or later. Pali uses the document ID supplied by Firefox to match an approval to its original popup.

Use a separate Firefox profile and a disposable wallet. After installing the root dependencies, choose one build.

- `yarn run dev:firefox` watches for changes. Load `build/firefox/manifest.json` and reload the add-on after each rebuild.
- `yarn run build:firefox` produces `build/firefox/` and the unsigned `build/pali-wallet-production-firefox-5.0.0.xpi`. Load the XPI to check the packaged files.

Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, then select the file above. Repeat after restarting Firefox. Both builds use a Manifest V3 event page. Production settings do not sign the XPI or submit it to Mozilla.

In Firefox 162, we imported a disposable native wallet, unlocked it after restart, read chain 57 through the provider and opened the NEVM network-switch prompt. That browser exposed no `navigator.hid`, so Ledger over WebHID was unavailable. Signing and hardware support need separate testing.
