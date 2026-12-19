// These partitions share the source JSON; no translated text is duplicated.
const scopeFromQuery = (query = '') => {
  if (query === '?baseMessages' || query === '?baseStructure') return 'base';
  if (!query || query === '?localeStructure') return 'full';
  throw new Error('Unknown locale projection');
};

const projectLocale = (resource, scope) => {
  if (scope === 'full') return resource;
  if (scope !== 'base') throw new Error('Unknown locale projection');
  const extension = { ...resource };
  delete extension.mobile;
  // Only the account-list badge is shared with the mobile module screens.
  if (resource.smartAccountHub) {
    extension.smartAccountHub = { badge: resource.smartAccountHub.badge };
  }
  return extension;
};

module.exports = { projectLocale, scopeFromQuery };
