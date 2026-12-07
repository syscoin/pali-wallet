import {
  isSLHDSAParameterSet,
  SLH_DSA_PARAMETER_SET,
  SLH_DSA_WASM_ASSET_PATH,
  SLH_DSA_WASM_GLUE_ASSET_PATH,
} from 'utils/slhDsa/constants';

// Every worker, including leaf and FORS workers, is constructed for exactly one suite.
const name = self.name;
if (!isSLHDSAParameterSet(name))
  throw new Error('Unsupported SLH-DSA worker parameter set');
export const parameterSet = name;
export const wasmPath =
  name === SLH_DSA_PARAMETER_SET
    ? SLH_DSA_WASM_ASSET_PATH
    : 'assets/slh-dsa/slhdsa-shake-128-24.wasm';
export const gluePath =
  name === SLH_DSA_PARAMETER_SET
    ? SLH_DSA_WASM_GLUE_ASSET_PATH
    : 'assets/slh-dsa/slhdsa-shake-128-24.js';
