function unavailable() {
  throw new Error('Native custody is unavailable on web');
}
module.exports = { shrincsKeyOrSignature: unavailable, verifyShrincs: unavailable };
