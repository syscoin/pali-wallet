// SYSCOIN: no-blob Frames reserve against the gas limit and settle against
// gas used. Older nodes reported the integer average instead of GASPRICE.
/**
 * @param {{ paid: bigint, gas: bigint, price: bigint, maxFee: bigint,
 *   maxGas?: bigint, tip?: bigint, baseFee?: bigint }} fields
 */
export function matchesFrameReceiptFee({
  paid,
  gas,
  price,
  maxFee,
  maxGas,
  tip,
  baseFee,
}) {
  if (gas <= 0n || paid > maxFee || (maxGas != null && gas > maxGas))
    return false;

  const average = paid / gas;
  if (maxGas == null || baseFee == null) return price === average;

  const ceiling = maxFee / maxGas;
  if (baseFee > ceiling) return false;
  // Older NEVM history saved the signed caps without the tip. A partial
  // charge must be an integral rate. Only the full cap can leave a remainder.
  if (tip == null) {
    if (paid < baseFee * gas || (paid < maxFee && paid % gas !== 0n))
      return false;
    return price === average || (average > ceiling && price === ceiling);
  }
  const rate = baseFee + tip;
  const executionPrice = rate < ceiling ? rate : ceiling;
  const charge = rate * gas;
  return (
    paid === (charge < maxFee ? charge : maxFee) &&
    (price === executionPrice || price === average)
  );
}
