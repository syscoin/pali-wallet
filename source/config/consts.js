/* eslint-disable camelcase */
// CommonJS build configuration reads the canonical package metadata.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { version, description } = require('../../package.json');
const MV2_OPTIONS = {
  manifest_version: 2,
  name: 'Pali Wallet',
  version,
  icons: {
    16: 'assets/all_assets/favicon-32.png',
    32: 'assets/all_assets/favicon-32.png',
    48: 'assets/all_assets/favicon-32.png',
    128: 'assets/all_assets/favicon-32.png',
  },
  description,
  short_name: 'pali',
  permissions: [
    'http://*/*',
    'https://*/*',
    '*://connect.trezor.io/9/*',
    'tabs',
    'storage',
    'activeTab',
    'clipboardWrite',
    'unlimitedStorage',
    'declarativeNetRequestWithHostAccess',
    'http://localhost:8545/',
  ],
  content_security_policy:
    "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
  author: 'Syscoin',
  minimum_chrome_version: '49',
  browser_action: {
    default_popup: 'app.html',
    default_icon: {
      16: 'assets/all_assets/favicon-32.png',
      32: 'assets/all_assets/favicon-32.png',
      48: 'assets/all_assets/favicon-32.png',
      128: 'assets/all_assets/favicon-32.png',
    },
    default_title: 'Pali',
    chrome_style: false,
  },
  background: {
    scripts: [
      'js/wallet-base.bundle.js',
      'js/wallet-state.bundle.js',
      'js/wallet-core.bundle.js',
      'js/background.bundle.js',
    ],
    persistent: true,
  },
  content_scripts: [
    {
      all_frames: true,
      matches: ['file://*/*', 'http://*/*', 'https://*/*'],
      run_at: 'document_start',
      js: ['js/contentScript.bundle.js'],
    },
    {
      matches: [
        '*://connect.trezor.io/9/popup.html',
        'https://localhost:8088/*',
      ],
      js: ['js/trezorScript.bundle.js'],
    },
  ],
  web_accessible_resources: [
    'js/inpage.bundle.js',
    'js/handleWindowProperties.bundle.js',
    'js/pali.bundle.js',
    'assets/all_assets/favicon-32.png',
  ],
  commands: {
    _execute_browser_action: {
      suggested_key: {
        default: 'Ctrl+Shift+P',
      },
    },
  },
};

// Non-production public key used to keep canary extension IDs stable.
const CANARY_EXTENSION_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEArYLCXWBGnwp1giU5pIbXuqrbzJDzkGgPXXefSLdhpOrZc5rdTcpq8hcJJqRSJBESoLpuCrqvd/HPwtwo6h0hjWvB+pOPIJmPwWlYs+zKAKOUZIZcSqJmJCkv9FztuCcbQqlOWJ/2PvEyDvPKcc54aH6IAYlhnth9tWuiYVmzHQqornSKNWBQeukzWvxTuYhqz2RDFeUdiCh1Y9Bf8/3BrOJjI7FESTRd5iHDqd6LrIs91a6hUuWgCF5//57lG9Zr2KRLkl+3ibEQBGQMTWYRfBbdnZYXPDdspoaEaUi179R/7iFd3laA9EhMcGhnwH3x/FQxNMH6z+FS+ojAEkCLyQIDAQAB';

const MV3_OPTIONS = {
  manifest_version: 3,
  name: 'Pali Wallet',
  version,
  icons: {
    16: 'assets/all_assets/favicon-32.png',
    32: 'assets/all_assets/favicon-32.png',
    48: 'assets/all_assets/favicon-32.png',
    128: 'assets/all_assets/favicon-32.png',
  },
  description,
  short_name: 'pali',
  permissions: [
    'hid',
    'alarms',
    'storage',
    'activeTab',
    'clipboardWrite',
    'unlimitedStorage',
    'offscreen',
    'scripting',
    'notifications',
    'declarativeNetRequestWithHostAccess',
  ],
  host_permissions: ['http://*/*', 'https://*/*', 'http://localhost:8545/'],
  externally_connectable: {
    matches: ['https://suite.trezor.io/*'],
  },
  content_security_policy: {
    extension_pages:
      "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; connect-src 'self' https: wss: http://localhost:* http://127.0.0.1:* ws://127.0.0.1:21335/connect-ws; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; font-src 'self' data:;",
  },
  author: 'Syscoin',
  minimum_chrome_version: '109',
  action: {
    default_popup: 'app.html',
    default_icon: {
      16: 'assets/all_assets/favicon-32.png',
      32: 'assets/all_assets/favicon-32.png',
      48: 'assets/all_assets/favicon-32.png',
      128: 'assets/all_assets/favicon-32.png',
    },
    default_title: 'Pali',
  },
  background: {
    service_worker: 'js/background.bundle.js',
  },
  content_scripts: [
    {
      all_frames: true,
      matches: ['file://*/*', 'http://*/*', 'https://*/*'],
      run_at: 'document_start',
      js: ['js/contentScript.bundle.js'],
    },
  ],
  web_accessible_resources: [
    {
      resources: [
        'js/inpage.bundle.js',
        'js/handleWindowProperties.bundle.js',
        'js/pali.bundle.js',
        'assets/all_assets/*',
        'assets/all_assets/favicon-32.png',
      ],
      matches: ['<all_urls>'],
    },
  ],
  commands: {
    _execute_action: {
      suggested_key: {
        default: 'Ctrl+Shift+P',
      },
    },
  },
};

module.exports = {
  CANARY_EXTENSION_KEY,
  MV2_OPTIONS,
  MV3_OPTIONS,
};
