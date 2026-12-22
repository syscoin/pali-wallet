import {
  getPersonalSignParams,
  getPersonalSignReview,
  parseSiwe,
} from '../utils/personalSignReview.ts';

import { assertJsonTextBudget } from './jsonTextBudget.ts';

export const isFrameWeb3Message = (
  method: string
): method is 'personal_sign' | 'eth_signTypedData_v4' =>
  method === 'personal_sign' || method === 'eth_signTypedData_v4';

const invalid = (): never => {
  throw new Error(
    'Review a fresh sign-in or receiving request for the connected account.'
  );
};

const exact = (
  value: unknown,
  fields: string[]
): value is Record<string, unknown> =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).length === fields.length &&
  fields.every((k) => Object.prototype.hasOwnProperty.call(value, k));

export const receiverFields = [
  { name: 'origin', type: 'string' },
  { name: 'sourceChainId', type: 'uint256' },
  { name: 'sourceAccount', type: 'address' },
  { name: 'destinationChainId', type: 'uint256' },
  { name: 'destinationGenesis', type: 'bytes32' },
  { name: 'recipient', type: 'address' },
  { name: 'challenge', type: 'bytes32' },
  { name: 'expiresAt', type: 'uint64' },
];
const domainFields = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
];
function sameFields(given: unknown, declared: typeof receiverFields) {
  return (
    Array.isArray(given) &&
    given.length === declared.length &&
    declared.every((field, i) => {
      const other: unknown = given[i];
      return (
        exact(other, ['name', 'type']) &&
        other.name === field.name &&
        other.type === field.type
      );
    })
  );
}

export function readFrameWeb3Message(
  method: string,
  params: readonly unknown[],
  chainId: number,
  origin: string,
  sender: string,
  genesis: string
) {
  if (
    (chainId !== 57 && chainId !== 5700 && chainId !== 5757) ||
    !origin.startsWith('https://') ||
    new URL(origin).origin !== origin ||
    !/^0x[0-9a-fA-F]{40}$/.test(sender) ||
    /^0x0+$/.test(sender) ||
    !Array.isArray(params) ||
    params.length !== 2
  )
    return invalid();
  const now = Date.now();
  if (method === 'personal_sign') {
    const p = getPersonalSignParams(params);
    if (
      !p ||
      p.address.toLowerCase() !== sender.toLowerCase() ||
      p.message.length > 32770
    )
      return invalid();
    const review = getPersonalSignReview(p.message, origin, sender);
    if (
      review.error ||
      !/^[ -~\n]+$/.test(review.message) ||
      review.message.length > 16384
    )
      return invalid();
    const siwe = parseSiwe(review.message);
    if (
      !siwe ||
      siwe.chainId !== String(chainId) ||
      siwe.origin !== origin ||
      siwe.address.toLowerCase() !== sender.toLowerCase()
    )
      return invalid();
    const uri = new URL(siwe.uri);
    if (uri.origin !== origin || uri.username || uri.password) return invalid();
    const issued = Date.parse(siwe.issuedAt);
    const expires = siwe.expires ? Date.parse(siwe.expires) : Infinity;
    const start = siwe.notBefore ? Date.parse(siwe.notBefore) : issued;
    if (
      !Number.isFinite(issued) ||
      issued > now + 60000 ||
      !Number.isFinite(start) ||
      (siwe.notBefore && start > now) ||
      !(expires > now && expires > issued && expires > start)
    )
      return invalid();
    // A long server session must never extend the lifetime of this local review.
    return Object.freeze({
      purpose: 'siwe' as const,
      chainId,
      sender,
      message: review.message,
      expiresAt: Math.floor(Math.min(expires, now + 300000) / 1000),
    });
  }
  if (
    method !== 'eth_signTypedData_v4' ||
    typeof params[0] !== 'string' ||
    params[0].toLowerCase() !== sender.toLowerCase()
  )
    return invalid();
  let data: unknown = params[1];
  if (typeof data === 'string') {
    if (data.length > 4096) return invalid();
    assertJsonTextBudget(data, {
      depth: 5,
      nodes: 100,
      tokenCharacters: 512,
      whitespace: true,
    });
    data = JSON.parse(data);
  }
  if (
    !exact(data, ['domain', 'types', 'primaryType', 'message']) ||
    data.primaryType !== 'BridgeRecipient' ||
    !exact(data.domain, ['name', 'version', 'chainId']) ||
    data.domain.name !== 'zkSYS Bridge' ||
    data.domain.version !== '1' ||
    (data.domain.chainId !== chainId &&
      data.domain.chainId !== String(chainId) &&
      data.domain.chainId !== '0x' + chainId.toString(16)) ||
    !exact(data.types, ['EIP712Domain', 'BridgeRecipient']) ||
    !sameFields(data.types.EIP712Domain, domainFields) ||
    !sameFields(data.types.BridgeRecipient, receiverFields) ||
    !exact(
      data.message,
      receiverFields.map((field) => field.name)
    )
  )
    return invalid();
  const {
    recipient,
    challenge,
    expiresAt,
    sourceAccount,
    destinationGenesis,
    destinationChainId,
  } = data.message;
  // Wallets serialize EIP-712 integers either as numbers or decimal strings.
  // Match the registered destination and only allow routes within its network.
  const sources = chainId === 5700 ? [11155111, 57057] : [1, 57, 5757];
  const source = data.message.sourceChainId;
  const sourceChainId = sources.find(
    (c) => source === c || source === String(c)
  );
  if (
    !sourceChainId ||
    sourceChainId === chainId ||
    typeof sourceAccount !== 'string' ||
    !/^0x[0-9a-fA-F]{40}$/.test(sourceAccount) ||
    /^0x0+$/.test(sourceAccount) ||
    (destinationChainId !== chainId &&
      destinationChainId !== String(chainId)) ||
    typeof destinationGenesis !== 'string' ||
    !/^0x[0-9a-fA-F]{64}$/.test(destinationGenesis) ||
    /^0x0+$/.test(destinationGenesis) ||
    destinationGenesis.toLowerCase() !== genesis.toLowerCase()
  )
    return invalid();
  if (
    data.message.origin !== origin ||
    typeof recipient !== 'string' ||
    recipient.toLowerCase() !== sender.toLowerCase() ||
    typeof challenge !== 'string' ||
    !/^0x[a-f0-9]{64}$/.test(challenge) ||
    /^0x0+$/.test(challenge) ||
    !(
      typeof expiresAt === 'number' ||
      (typeof expiresAt === 'string' && /^[1-9]\d{0,12}$/.test(expiresAt))
    ) ||
    !Number.isSafeInteger(Number(expiresAt)) ||
    Number(expiresAt) * 1000 <= now ||
    Number(expiresAt) * 1000 > now + 300000
  )
    return invalid();
  return Object.freeze({
    purpose: 'recipient' as const,
    chainId,
    sender,
    sourceChainId,
    sourceAccount,
    destinationGenesis,
    challenge,
    expiresAt: Number(expiresAt),
  });
}
export type FrameWeb3Message = ReturnType<typeof readFrameWeb3Message>;
