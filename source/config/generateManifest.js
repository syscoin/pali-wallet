/* eslint-disable */

const dotenv = require('dotenv');
const fs = require('fs');
const path = require('path');
const { extensionBuildVersion } = require('./extensionBuildVersion.cjs');

const packageJson = require('../../package.json');
const {
  CANARY_EXTENSION_KEY,
  MV2_OPTIONS,
  MV3_OPTIONS,
} = require('./consts.js');

dotenv.config();

function generateManifest() {
  const manifestOptions = JSON.parse(
    JSON.stringify(
      process.env.MANIFEST_TYPE === 'MV2' ? MV2_OPTIONS : MV3_OPTIONS
    )
  );
  Object.assign(
    manifestOptions,
    extensionBuildVersion(
      process.env.NODE_ENV,
      packageJson.version,
      process.env.PALI_CANARY_BUILD_NUMBER
    )
  );

  // dev
  if (process.env.NODE_ENV === 'development') {
    delete manifestOptions.environment;
    if (!manifestOptions.permissions) {
      manifestOptions.permissions = [];
    }
    if (!manifestOptions.permissions.includes('webRequest')) {
      manifestOptions.permissions.push('webRequest');
    }
  }

  // prod
  if (process.env.NODE_ENV === 'production') {
    if (manifestOptions.permissions) {
      manifestOptions.permissions = filterWebRequest(
        manifestOptions.permissions
      );
    }
  }

  // canary
  if (process.env.NODE_ENV === 'canary') {
    manifestOptions.name = manifestOptions.name.replace(
      'Pali Wallet',
      'Pali Wallet Canary BETA'
    );
    manifestOptions.description =
      'THIS EXTENSION IS FOR BETA TESTING. Pali Wallet for Bitcoin and supported EVM/UTXO networks.';
    const canaryIcon = 'assets/all_assets/pali-canary-icon.png';
    manifestOptions.icons = Object.fromEntries(
      [16, 32, 48, 128].map((size) => [size, canaryIcon])
    );
    const action = manifestOptions.action || manifestOptions.browser_action;
    action.default_icon = { ...manifestOptions.icons };
    action.default_title = 'Pali Canary';
    // Store uploads reject `key`; it only stabilizes unpacked Canary identity.
    if (
      manifestOptions.manifest_version === 3 &&
      process.env.PALI_EXTENSION_STORE_BUILD !== '1'
    ) {
      manifestOptions.key = CANARY_EXTENSION_KEY;
    }
    if (manifestOptions.permissions) {
      manifestOptions.permissions = filterWebRequest(
        manifestOptions.permissions
      );
    }
  }

  if (process.env.TARGET_BROWSER === 'firefox') {
    if (
      manifestOptions.manifest_version !== 3 ||
      !['development', 'production'].includes(process.env.NODE_ENV) ||
      process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST === '1'
    ) {
      throw new Error(
        'Firefox needs a regular MV3 development or production build'
      );
    }
    // Firefox uses an event page. Approvals require MessageSender.documentId (153+).
    manifestOptions.background = { scripts: MV2_OPTIONS.background.scripts };
    manifestOptions.browser_specific_settings = {
      gecko: {
        id: '{b3e96b5f-b5bf-8b48-846b-52f430365e80}',
        strict_min_version: '153.0',
      },
    };
    manifestOptions.permissions = manifestOptions.permissions.filter(
      (permission) => !['hid', 'offscreen'].includes(permission)
    );
    delete manifestOptions.minimum_chrome_version;
    delete manifestOptions.externally_connectable;
    delete manifestOptions.version_name;
  }

  if (process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST === '1') {
    if (
      manifestOptions.manifest_version !== 3 ||
      process.env.PALI_EXTENSION_STORE_BUILD === '1'
    ) {
      throw new Error('The regtest wallet requires an unpacked MV3 build');
    }
    // A fixed independent extension ID keeps the development vault separate.
    manifestOptions.name = 'Pali Wallet Regtest';
    manifestOptions.key =
      'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAvyKyGs6C4UEV8gmQICNcWjUMljSq6BgiA3FUKwxLbIYSI6rk0RHDUNHZTdzyrWC9T1yhdItNUC/mccaO/JrDHpJ12O6w9e3AupcrpFSe6UAK6dd911enOcuOomDuDleOgYaFAa3fE7EcqTD3UAy9ftd6mtn1plCku5PiIWq4feQZujpaKkJd4wDl8VC0GUCv9m7uDV05jKNTBVPIKg5Bvkmuh4oXTj5UqZSq1HfBla2fqgndR3Fl5i6U7zGypl7uxI0SszDoN1fMP5JUzDdTyHiRWkKlTwk2cG28ZK0+az6g5gUQxZ77f6K3wVnT24OEkzDHDxVoghKdwb7hoc35vwIDAQAB';
  }

  const manifestContent = JSON.stringify(manifestOptions, null, 2);
  const output = process.env.PALI_EXTENSION_MANIFEST || 'manifest.json';
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, manifestContent);
}

const filterWebRequest = (permissions) => {
  return permissions.filter((permission) => permission !== 'webRequest');
};

generateManifest();
