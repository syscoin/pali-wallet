/** One exact candidate identity for build scripts and the native qualifier. */
export const QUALIFICATION_SDK_IDENTITY_STAGE = 'native SDK candidate identity';
// The prerelease is qualified only from this immutable staging artifact.
export const STAGING_KEYRING_VERSION = '2.1.29-rc.1';
export const STAGING_KEYRING_REVISION = 'a0d8dba52ce4f45232a5a18e0302c67828207bde';
const exactVersion = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[A-Za-z0-9.-]+)?(?:\+[A-Za-z0-9.-]+)?$/;

export function composeQuickCryptoReleaseIdentity(version: unknown): string {
  if (typeof version !== 'string' || (/\s/.test(version) || !exactVersion.test(version)))
    throw Error('Expected an exact QuickCrypto pin');
  return `quickcrypto.${version}`;
}

export function composeQualificationSdkIdentity(version: unknown, quickCrypto?: unknown): string {
  if (typeof version !== 'string' || (/\s/.test(version) || !exactVersion.test(version))) throw Error('Expected an exact shared keyring pin');
  const versionIdentity = version === STAGING_KEYRING_VERSION
    ? `${version}.github.${STAGING_KEYRING_REVISION}`
    : version;
  if (quickCrypto === undefined) return versionIdentity;
  if (typeof quickCrypto !== 'string' || quickCrypto.length > 512 || !/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(quickCrypto))
    throw Error('Invalid qualification candidate identity');
  return `${versionIdentity}.${quickCrypto}`;
}

export function assertQualificationSdkIdentity(actual: unknown, version: unknown, quickCrypto?: unknown): void {
  if (actual !== composeQualificationSdkIdentity(version, quickCrypto))
    throw Error('QUALIFICATION_SDK_IDENTITY_MISMATCH');
}
