/* eslint-disable @typescript-eslint/no-var-requires */
// Network also serves UTXO reads. Build the table on the first EVM lookup
// and skip the unused enum definitions.
exports.chains = {
  getById: (id) => require('eth-chains/dist/src/chains.js').chains[id],
};
