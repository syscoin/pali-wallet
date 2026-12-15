/* eslint-disable @typescript-eslint/no-var-requires */
// The SDK only queries by ID. Use the same table without loading all enum names.
const { chains } = require('eth-chains/dist/src/chains.js');

exports.chains = { getById: (id) => chains[id] };
