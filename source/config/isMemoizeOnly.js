/* eslint-disable @typescript-eslint/no-var-requires */
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');

// Only this reviewed @metamask/utils helper uses memoize alone. A changed
// caller must keep its normal Lodash resolution in both bundlers.
module.exports = (file) =>
  /[\\/]@metamask[\\/]utils[\\/]dist[\\/]hex\.cjs$/.test(file) &&
  createHash('sha256').update(readFileSync(file)).digest('hex') ===
    'c2cca8c2325ac441b85ea1bff89cdf51f12db4f6e7dec96a96c3659275c2b03c';
