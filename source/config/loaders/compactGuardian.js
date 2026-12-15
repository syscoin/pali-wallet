// The bootstrap manifest stays directly comparable to the contract build.
// Use the wallet's existing decoder for the extension's shorter byte string.
module.exports = function compactGuardian(source) {
  const literal = /recoveryInitCode:\s*'0x((?:[0-9a-f]{2})+)'/;
  const code = literal.exec(source)?.[1];
  if (!code) throw new Error('Expected a hex Guardian recovery deployment');
  const data = Buffer.from(code, 'hex').toString('base64');
  return (
    "import {decodeBase64,hexlify} from 'ethers';\n" +
    source.replace(
      literal,
      "recoveryInitCode: hexlify(decodeBase64('" + data + "'))"
    )
  );
};
