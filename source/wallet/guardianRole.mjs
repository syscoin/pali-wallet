// The derivation is separate from the transaction nonce. The latter advances
// even when only one role signs. Same-seed recovery advances both role paths.
export function guardianRolePath(chainId, role, generation, rotation) {
  if (
    (chainId !== 5757n && chainId !== 31337n) ||
    !['owner', 'approver', 'guardian'].includes(role) ||
    ![generation, rotation].every(
      (n) => typeof n === 'bigint' && n >= 0n && n < 1n << 64n
    )
  )
    throw Error('Invalid Guardian derivation');
  const path = `frame/guardian-v1/${chainId}/${role}/${generation}/${rotation}`;
  return Object.freeze({ key: path, salt: `${path}/salt` });
}
