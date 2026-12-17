import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { mnemonicToSeedSync } from 'bip39';
import {
  HDNodeWallet,
  ZeroHash,
  formatEther,
  formatUnits,
  getAddress,
  hexlify,
  isHexString,
  keccak256,
} from 'ethers';

import {
  isNevmFrameMethod,
  nevmFrameNetwork,
  type NevmFrameNetwork,
} from '../shared/nevmFrameNetwork.ts';
import { assertJsonWorkBudget } from '../utils/requestPayloadBudget.ts';

import { frameNetworkTransport } from './guardianNetwork.ts';
import { guardianVerifier } from './guardianVerifier.ts';
import { pairNevmFrameRpc } from './nevmFrame.mjs';
import type { RunSentryCrypto } from './sentryCryptoJobs.ts';

export type NevmFrameReview = Readonly<{
  button: string;
  description: string;
  rows: readonly { label: string; value: string }[];
  title: string;
}>;

type Options = {
  address: string;
  checkDocument(): Promise<void>;
  current(): void;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  index: number;
  method: string;
  network: NevmFrameNetwork;
  onBroadcast?(id: string): void;
  origin: string;
  params: readonly unknown[];
  phrase: string;
  run: RunSentryCrypto;
};

const sys = (amount: bigint) => formatEther(amount) + ' SYS';
const row = (label: string, value: string) => ({ label, value });

type FrameClient = Awaited<ReturnType<typeof pairNevmFrameRpc>>;
type PublicAccount = Awaited<ReturnType<FrameClient['account']>>;
type ReviewedFrame = Awaited<ReturnType<FrameClient['prepare']>>['review'];

function frameReview(
  origin: string,
  account: PublicAccount,
  review?: ReviewedFrame
): NevmFrameReview {
  const rows = [
    row('Requesting site', origin),
    row(
      'Network',
      Number(account.chainId) === 57
        ? 'Syscoin NEVM · 57'
        : 'Tanenbaum NEVM · 5700'
    ),
    row('Frame account', account.sender),
  ];
  const identity = [
    row('Genesis', account.genesisHash),
    row('Vault', account.vault),
    row('Relay', account.relay),
  ];
  if (!review)
    return {
      title: 'Share NEVM Frame account',
      description:
        'The Bridge can see this public address and its activity. You will review each transaction separately.',
      button: 'Share Frame address',
      rows: [...rows, ...identity],
    };
  const { action } = review;
  let title: string, description: string, button: string;
  if (action.kind === 'authorize') {
    title = 'Authorize Bridge transfer';
    description =
      'This zero-value transaction publishes the transfer digest on NEVM. It costs a separate fee and rotates your SHRINCS key. Moving funds requires another approval.';
    button = 'Pay fee and authorize';
    rows.push(
      row(
        'Direction',
        action.direction === 'sys-to-nevm' ? 'Syscoin → NEVM' : 'NEVM → Syscoin'
      ),
      row(
        'Transfer amount',
        formatUnits(action.satoshis, 8) + ' ' + action.asset
      ),
      row(
        action.direction === 'sys-to-nevm' ? 'P2MR source' : 'P2MR recipient',
        action.address
      ),
      row('Transfer ID', action.transferId),
      row('First step', action.step),
      row('Expires', new Date(action.expires).toISOString()),
      row('Authorization digest', action.data),
      row('Credential commitment', action.credentialCommitment),
      row('Challenge nonce', action.nonce)
    );
    if (action.commitment !== '-')
      rows.push(row('Payment commitment', action.commitment));
  } else if (action.kind === 'deposit') {
    title = 'Deposit SYS to the Bridge';
    description =
      'The vault locks this SYS for the displayed Syscoin payment address. Confirm the address before you sign. Claiming on Syscoin is a separate step.';
    button = 'Sign and deposit SYS';
    rows.push(
      row('P2MR recipient', action.address),
      row('Payment commitment', action.commitment)
    );
  } else if (action.kind === 'relay') {
    title = 'Relay SYSX burn';
    description =
      'Submit the Syscoin burn proof for this Frame account. The Relay verifies the proof on chain. Even a failed call can cost a fee and rotate your key.';
    button = 'Pay fee and relay';
    rows.push(
      row('Burn amount', formatUnits(action.satoshis, 8) + ' SYSX'),
      row('Syscoin burn transaction', action.burn),
      row('NEVM reference block', String(action.block))
    );
  } else throw Error('Unknown Frame action.');
  rows.push(
    row('Call value', sys(action.value)),
    row('Maximum network fee', sys(review.feeCap)),
    row('Maximum total', sys(action.value + review.feeCap)),
    row('Call target', action.target),
    row(
      'SHRINCS owner rotation',
      String(review.rotation) + ' → ' + String(review.rotation + BigInt(1))
    ),
    row('Transaction nonce', String(review.nonce)),
    row('Gas limit', String(review.maxGas)),
    row('Priority fee per gas', sys(review.tip)),
    row('Calldata hash', keccak256(action.data)),
    row('Signing hash', review.signingHash),
    ...identity
  );
  return { title, description, button, rows };
}

function deriveRoot(
  phrase: string,
  index: number,
  address: string,
  chainId: number,
  genesis: string
) {
  if (
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= 0x80000000 ||
    !phrase.trim()
  )
    throw Error('Select a software HD wallet.');
  const seed = mnemonicToSeedSync(phrase);
  try {
    // The existing EVM address identifies the granted HD account only. Its
    // signing key never authorizes a Frame or a Bridge login.
    const account = HDNodeWallet.fromSeed(seed)
      .derivePath("m/44'/60'/0'/0")
      .deriveChild(index);
    if (account.address !== getAddress(address))
      throw Error('Wallet account changed.');
    return hkdf(
      sha256,
      seed,
      'Pali/NEVM/Frame/v1',
      'account/60/' + chainId + '/' + genesis.toLowerCase() + '/' + index,
      48
    );
  } finally {
    seed.fill(0);
  }
}

/** The host owns the authenticated wallet and both document lifetimes.
 * Only the public view leaves this session before the final decision. */
export async function openNevmFrameReview(options: Options) {
  const {
    index,
    address,
    network,
    origin,
    method,
    run,
    current,
    checkDocument,
    onBroadcast,
  } = options;
  current();
  const registered = nevmFrameNetwork(network, origin);
  if (!registered || !isNevmFrameMethod(method))
    throw Error(
      'NEVM Frame bridging is unavailable for this site and network.'
    );
  const { pins, url } = registered;
  const sharing = method === 'pali_getFrameAccount';
  assertJsonWorkBudget(options.params);
  if (
    !Array.isArray(options.params) ||
    options.params.length !== (sharing ? 0 : 1)
  )
    throw Error('Invalid Frame request.');
  const transaction = sharing
    ? undefined
    : Object.freeze({ ...(options.params[0] as object) });
  const transport = frameNetworkTransport(pins.genesisHash, url, options.fetch);
  const root = deriveRoot(
    options.phrase,
    index,
    address,
    pins.chainId,
    pins.genesisHash
  );
  let closed = false,
    claimed = false;
  let dispatch: { id: string; raw: string } | undefined;
  let expires = Date.now() + 300_000;
  const close = () => {
    closed = true;
    dispatch = undefined;
    root.fill(0);
  };
  const check = () => {
    current();
    if (closed || Date.now() >= expires) throw Error('Frame approval expired.');
  };
  const live = async () => {
    check();
    await checkDocument();
    check();
  };
  const request = async (name: string, args: unknown[]) => {
    check();
    if (name === 'eth_sendRawTransaction') {
      const sent = dispatch;
      dispatch = undefined;
      if (!sent || args.length !== 1 || sent.raw !== args[0])
        throw Error('Unreviewed Frame.');
      await live();
      onBroadcast?.(sent.id);
      check();
    }
    return transport.request(name, args);
  };
  // A stateless signature avoids sharing or repurposing any compact slot
  // reservations across bridged chains, backups or restored devices.
  const key = (rotation: bigint, label: string, bytes: number) => {
    check();
    return hkdf(
      sha256,
      root,
      'shrincs-private-v1',
      'owner/' + rotation + '/' + label,
      bytes
    );
  };
  async function opening(rotation: bigint) {
    const secret = key(rotation, 'key', 48);
    try {
      const { publicKey } = await run<{ publicKey: string }>(
        {
          type: 'deriveRegtestShrincsPayment',
          domain: 'private-zksys',
          secretKey: hexlify(secret).slice(2),
        },
        check
      );
      if (!isHexString('0x' + publicKey, 48)) throw Error('Invalid Frame key.');
      return Object.freeze({
        publicKey: '0x' + publicKey,
        salt: hexlify(key(rotation, 'salt', 32)),
      });
    } finally {
      secret.fill(0);
    }
  }
  try {
    await live();
    const client = await pairNevmFrameRpc(request, pins);
    const initialOwner = await opening(BigInt(0));
    const birth = { initialOwner, userSalt: ZeroHash };
    check();
    if (sharing) {
      root.fill(0);
      const account = await client.account(birth);
      await live();
      return {
        view: frameReview(origin, account),
        close,
        async confirm() {
          if (claimed) throw Error('Frame request already handled.');
          claimed = true;
          try {
            await live();
            return account;
          } finally {
            close();
          }
        },
      };
    }
    const { account, rotation } = await client.pairedOwner(birth);
    const owner =
      rotation === BigInt(0) ? initialOwner : await opening(rotation);
    const nextOwner = await opening(rotation + BigInt(1));
    const { review, authorize } = await client.prepare({
      ...birth,
      owner,
      nextOwner,
      signatureBytes: 5777,
      transaction,
    });
    check();
    if (review.rotation !== rotation || review.sender !== account.sender)
      throw Error('Frame owner changed.');
    if (review.action.kind === 'authorize') {
      if (review.action.origin !== origin)
        throw Error('Bridge origin changed.');
      expires = Math.min(expires, review.action.expires);
    }
    await live();
    return {
      view: frameReview(origin, account, review),
      close,
      async confirm() {
        if (claimed) throw Error('Frame request already handled.');
        claimed = true;
        try {
          await live();
          const signed = await authorize({
            async approve(reviewed: ReviewedFrame) {
              await live();
              return reviewed === review;
            },
            async sign(digest: string, size: number) {
              await live();
              if (review.signingHash !== digest || size !== 5777)
                throw Error('Frame digest changed.');
              const secret = key(rotation, 'key', 48);
              try {
                const { signature } = await run<{ signature: string }>(
                  {
                    type: 'signRegtestShrincsPayment',
                    domain: 'private-zksys',
                    digest: digest.slice(2),
                    secretKey: hexlify(secret).slice(2),
                  },
                  check
                );
                check();
                return '0x' + signature;
              } finally {
                secret.fill(0);
              }
            },
            verify: guardianVerifier(run, check),
          });
          check();
          dispatch = { raw: signed.raw, id: signed.id };
          const result = await client.broadcast(signed.raw);
          await live();
          return result;
        } finally {
          close();
        }
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
