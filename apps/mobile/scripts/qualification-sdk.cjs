const fs = require('node:fs');
const path = require('node:path');
const { composeQualificationSdkIdentity, composeQuickCryptoReleaseIdentity, STAGING_KEYRING_REVISION, STAGING_KEYRING_VERSION } = require('./qualificationSdkIdentity.ts');

const name = '@sidhujag/sysweb3-keyring';
const quickCryptoName = 'react-native-quick-crypto';

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function lockedKeyringVersion(root, spec) {
  const url = `https://raw.githubusercontent.com/sidhujag/sysweb3/${STAGING_KEYRING_REVISION}/sidhujag-sysweb3-keyring-${STAGING_KEYRING_VERSION}.tgz`;
  const integrity = 'sha512-RwgH7brE2x6SzGdWp+mnKVQqIniE6pnHxK3DOPFe1PmGpIkOePRauFrJTuiTKAcvYW36qZ7hyp2z4fXu7VGbUA==';
  if (spec === STAGING_KEYRING_VERSION) throw Error('Staging keyring requires its reviewed archive');
  if (spec !== url) return spec;
  const lock = path.join(root, 'package-lock.json');
  if (fs.existsSync(lock)) {
    const entry = readJson(lock).packages?.[`node_modules/${name}`];
    if (entry?.version === STAGING_KEYRING_VERSION && entry.resolved === url && entry.integrity === integrity)
      return entry.version;
  } else if (fs.existsSync(path.join(root, 'yarn.lock'))) {
    const lines = fs.readFileSync(path.join(root, 'yarn.lock'), 'utf8').split(/\r?\n/);
    const start = lines.indexOf(`"${name}@${url}":`);
    if (start >= 0 && lines[start + 1] === `  version "${STAGING_KEYRING_VERSION}"` &&
        lines[start + 2] === `  resolved "${url}#09cfa3327a417a072afb9acaba1e0d4f4a9f8829"` &&
        lines[start + 3] === `  integrity ${integrity}`)
      return STAGING_KEYRING_VERSION;
  }
  throw Error('Staging keyring lock mismatch');
}

function readQualificationSdkPin(root) {
  const pkg = readJson(path.join(root, 'package.json'));
  const version = lockedKeyringVersion(root, pkg.dependencies[name]);
  const quickCryptoVersion = pkg.dependencies[quickCryptoName];
  const quickCryptoIdentity = quickCryptoVersion === undefined && pkg.name !== '@pali/mobile'
    ? undefined
    : composeQuickCryptoReleaseIdentity(quickCryptoVersion);
  return {
    version,
    identity: composeQualificationSdkIdentity(version, quickCryptoIdentity),
    ...(quickCryptoIdentity ? { quickCryptoIdentity } : {}),
  };
}

function verifyInstalledQualificationSdk(root, pin) {
  const metadata = readJson(path.join(root, 'node_modules', name, 'package.json'));
  if (metadata.name !== name || metadata.version !== pin.version)
    throw Error('Installed shared keyring must match the exact manifest version');
  const expected = readQualificationSdkPin(root);
  if (expected.identity !== pin.identity)
    throw Error('Native qualification SDK identity mismatch');
  if (expected.quickCryptoIdentity) {
    const quickCrypto = readJson(path.join(root, 'node_modules', quickCryptoName, 'package.json'));
    if (quickCrypto.name !== quickCryptoName ||
        composeQuickCryptoReleaseIdentity(quickCrypto.version) !== expected.quickCryptoIdentity)
      throw Error('Installed QuickCrypto must match the exact manifest version');
  }
  readWalletConnectSdkIdentity(root);
}

function readWalletConnectSdkIdentity(root) {
  const pkg = readJson(path.join(root, 'package.json'));
  if (pkg.paliWalletConnectPatch === undefined) {
    if (pkg.scripts?.postinstall?.includes('apply-walletconnect-terminal'))
      throw Error('WalletConnect candidate requires qualification provenance');
    return undefined;
  }
  const { identity, verifyWalletConnectTerminalPatch } = require(path.resolve(root, '../../scripts/apply-walletconnect-terminal.cjs'));
  if (pkg.paliWalletConnectPatch !== identity)
    throw Error('WalletConnect candidate provenance mismatch');
  verifyWalletConnectTerminalPatch(root);
  return identity;
}

module.exports = { readQualificationSdkPin, verifyInstalledQualificationSdk, readWalletConnectSdkIdentity };

if (require.main === module) {
  const root = process.cwd();
  const pin = readQualificationSdkPin(root);
  verifyInstalledQualificationSdk(root, pin);
  console.log(`Verified shared keyring ${pin.identity}`);
}
