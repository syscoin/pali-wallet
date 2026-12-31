# Mobile dependency advisory gate

The mobile package has its own npm lockfile. Run `npm ci --ignore-scripts`
and `npm audit --audit-level=moderate` from `apps/mobile`. CI rejects
moderate and higher advisories.

The mobile manifest scopes these overrides to specific parent versions.
- isomorphic-fetch 2.2.1 uses node-fetch 2.7.0.
- The ethers 6.14.1 and 6.17.0 overrides use ws 8.23.4. React Native and
  Metro retain ws 7.5.16.
- Ledger and MetaMask UUID callers use CommonJS-capable uuid 11.1.1.

The MetaMask UUID override crosses major versions. Its inspected caller uses
`v4()` in its Node-only filesystem helper; Ledger callers also use `v4()`.
The native software keyring import does not load Ledger modules.

Expo uses the shared glob 15 override with minimatch 11. When changing
these overrides, check both Android and iOS exports because Expo uses glob
to discover files during bundling.

No advisory is globally ignored.

The SDK versions and archive integrities remain unchanged by these host
dependency resolutions. Native binary and device qualification remain separate
release requirements.

## Retired picomatch exception

GitHub withdrew [GHSA-fc5q-39xc-vjpf](https://github.com/advisories/GHSA-fc5q-39xc-vjpf)
on November 18, 2026. The mobile audit uses the standard moderate threshold
for every advisory.
