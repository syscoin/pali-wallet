const { parseBuildNumber } = require('../../scripts/build-number.cjs');

// Configuration is read repeatedly by Expo. Only the build entry point reserves a number.
module.exports = ({ config }) => {
  if (process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST === '1') {
    config = {
      ...config, name: 'Pali Regtest', scheme: 'pali-regtest',
      plugins: [...(config.plugins ?? []), './qualification/withHttpFixture.cjs'],
      ios: { ...config.ios, bundleIdentifier: 'com.paliwallet.mobile.regtest' },
      android: { ...config.android, package: 'com.paliwallet.mobile.regtest' },
    };
  }
  const value = process.env.PALI_MOBILE_BUILD_NUMBER;
  if (value === undefined) return config;
  const number = parseBuildNumber(value, 'mobile');
  return {
    ...config,
    ios: { ...config.ios, buildNumber: String(number) },
    android: { ...config.android, versionCode: number },
  };
};
