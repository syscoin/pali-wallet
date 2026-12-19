import { hkdf } from '@noble/hashes/hkdf';
import { sha256 as sha256Hash } from '@noble/hashes/sha256';
import {
  AbiCoder,
  ZeroAddress,
  ZeroHash,
  concat,
  hexlify,
  id,
  isHexString,
  sha256,
} from 'ethers';

import { ownerCommitment } from '../../scripts/shrincs-dev/payment-frame.mjs';
import {
  frameMessageTarget,
  parseFrameMessage,
  type FrameMessage,
} from '../shared/frameMessage.ts';

import { prepareNativeAccountDeployment } from './eip8141NativeAccount.mjs';
import { pairPrivateGuardianFrameRpc } from './eip8141PrivateRpc.mjs';
import { frameHdRoot } from './frameHdRoot.ts';
import { guardianDeployment } from './guardianDeployment.mjs';
import { frameNetworkTransport } from './guardianNetwork.ts';
import { guardianRolePath } from './guardianRole.mjs';
import { guardianVerifier } from './guardianVerifier.ts';
import { pairNevmWalletRpc } from './nevmFrame.mjs';
import type { NevmFrameReview } from './nevmFrameService.ts';
import type { RunSentryCrypto } from './sentryCryptoJobs.ts';
import type { NevmFrameNetwork } from '../shared/nevmFrameNetwork.ts';

type Options = {
  address: string;
  checkDocument(): Promise<void>;
  current(): void;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  index: number;
  network: NevmFrameNetwork;
  origin: string;
  params: readonly unknown[];
  phrase: string;
  run: RunSentryCrypto;
};

type Snapshot = {
  address: string;
  commitment: string | null;
  rotation: bigint;
};
const zero = BigInt(0);
const slotDomain = 'shrincs-private-v1';

export function frameMessageDigest(
  input: FrameMessage,
  origin: string,
  genesis: string,
  state: Snapshot
) {
  const receive = input.purpose === 'receive';
  return sha256(
    AbiCoder.defaultAbiCoder().encode(
      [
        'bytes32',
        'uint256',
        'bytes32',
        'address',
        'uint64',
        'bytes32',
        'bytes32',
        'uint64',
        'bytes32',
      ],
      [
        id(receive ? 'Pali/Frame/Receive/v1' : 'Pali/Frame/Message/v1'),
        input.chainId,
        genesis,
        state.address,
        state.rotation,
        id(origin),
        input.challenge,
        input.expiresAt,
        receive ? ZeroHash : id(input.message),
      ]
    )
  );
}

function review(
  input: FrameMessage,
  origin: string,
  genesis: string,
  state: Snapshot
): NevmFrameReview {
  const receive = input.purpose === 'receive';
  return {
    title: receive ? 'Confirm your receiving address' : 'Sign a Frame message',
    description:
      'This shares your current public key, salt and a signature with the site. No transaction, fee or key rotation is involved.',
    button: receive ? 'Confirm address' : 'Sign message',
    rows: [
      { label: 'Requesting site', value: origin },
      {
        label: 'Network',
        value: input.chainId === 5757 ? 'zkSYS · 5757' : 'Syscoin NEVM · 57',
      },
      { label: 'Frame account', value: state.address },
      ...(receive
        ? [
            {
              label: 'Purpose',
              value: 'Confirm control of the receiving key only',
            },
          ]
        : [{ label: 'Message', value: input.message }]),
      {
        label: 'Signing key changes',
        value:
          state.rotation === BigInt(0)
            ? '0 (original key)'
            : String(state.rotation),
      },
      {
        label: 'Expires',
        value: new Date(input.expiresAt * 1000).toISOString(),
      },
      { label: 'Challenge', value: input.challenge },
      { label: 'Genesis', value: genesis },
    ],
  };
}

export async function openFrameMessage(options: Options) {
  const { origin, network, current, run, checkDocument } = options;
  current();
  const input = parseFrameMessage(options.params, network, origin);
  const target = frameMessageTarget(input.chainId);
  if (!target) throw Error('Unregistered Frame network.');
  const { genesis, url } = target;
  const root = frameHdRoot(
    options.phrase,
    options.index,
    options.address,
    input.chainId,
    genesis
  );
  let closed = false,
    claimed = false;
  function close() {
    closed = true;
    root.fill(0);
  }
  function check() {
    current();
    if (closed || Date.now() >= input.expiresAt * 1000)
      throw Error('Frame message expired.');
  }
  async function live() {
    check();
    await checkDocument();
    check();
  }
  const chain = BigInt(input.chainId);
  // Match the existing HD account. Stateless signing must never reserve a
  // compact payment slot or use the Guardian approver or recovery keys.
  function key(rotation: bigint, kind: 'key' | 'salt') {
    check();
    const label =
      input.chainId === 5757
        ? guardianRolePath(chain, 'owner', zero, rotation)[kind]
        : 'owner/' + rotation + '/' + kind;
    return hkdf(sha256Hash, root, slotDomain, label, kind === 'key' ? 48 : 32);
  }
  async function opening(rotation: bigint) {
    const secret = key(rotation, 'key');
    try {
      const { publicKey } = await run<{ publicKey: string }>(
        {
          type: 'deriveRegtestShrincsPayment',
          domain: 'private-zksys',
          secretKey: hexlify(secret).slice(2),
        },
        check
      );
      if (!isHexString('0x' + publicKey, 48))
        throw Error('Invalid public key.');
      return {
        publicKey: '0x' + publicKey,
        salt: hexlify(key(rotation, 'salt')),
      };
    } finally {
      secret.fill(0);
    }
  }
  try {
    await live();
    const initialOwner = await opening(zero);
    const { request } = frameNetworkTransport(genesis, url, options.fetch);
    const client =
      target.chainId === 5757
        ? pairPrivateGuardianFrameRpc(request, {
            ...guardianDeployment,
            expectedGenesisHash: genesis,
          })
        : undefined;
    async function read(): Promise<Snapshot> {
      await live();
      const header = (await request('eth_getBlockByNumber', [
        'finalized',
        false,
      ])) as { hash: string; number: string };
      if (
        !isHexString(header?.hash, 32) ||
        header.hash === ZeroHash ||
        !/^0x(0|[1-9a-f][0-9a-f]*)$/.test(header.number)
      )
        throw Error('A finalized Frame block is required.');
      let address: string;
      let stable, tip;
      if (client) {
        address = prepareNativeAccountDeployment(
          guardianDeployment,
          ZeroHash,
          initialOwner,
          chain
        ).sender;
        [stable, tip] = await Promise.all([
          client.readAccount(address, header.hash),
          client.readAccount(address),
        ]);
        for (const state of [stable, tip]) {
          if (state.validator !== ZeroAddress || state.guardian.frozen)
            throw Error('The Frame owner is unavailable.');
        }
      } else {
        if (target?.chainId !== 57) throw Error('Unregistered Frame network.');
        const nevm = await pairNevmWalletRpc(request, target.pins);
        tip = await nevm.state({ initialOwner, userSalt: ZeroHash });
        address = tip.account.sender;
        stable = await nevm.finalizedOwner(address, header.hash);
      }
      const again = (await request('eth_getBlockByNumber', [
        header.number,
        false,
      ])) as { hash: string; number: string };
      if (
        again?.hash !== header.hash ||
        again.number !== header.number ||
        stable.rotation !== tip.rotation ||
        stable.commitment !== tip.commitment ||
        stable.deployed !== tip.deployed
      )
        throw Error('Wait for the current Frame owner to finalize.');
      await live();
      return Object.freeze({
        address,
        rotation: stable.rotation,
        commitment: stable.commitment,
      });
    }
    const state = await read();
    const owner =
      state.rotation === zero ? initialOwner : await opening(state.rotation);
    const { publicKey, salt } = owner;
    if (
      state.commitment !== null &&
      state.commitment !==
        ownerCommitment(chain, state.rotation, salt, publicKey)
    )
      throw Error('This wallet does not control the current Frame owner.');
    const digest = frameMessageDigest(input, origin, genesis, state);
    async function unchanged() {
      const fresh = await read();
      if (
        state.address !== fresh.address ||
        state.rotation !== fresh.rotation ||
        state.commitment !== fresh.commitment
      )
        throw Error('The Frame owner changed. Review the message again.');
    }
    await live();
    return {
      sharing: true as const,
      view: review(input, origin, genesis, state),
      close,
      async confirm() {
        if (claimed) throw Error('Frame message already handled.');
        claimed = true;
        try {
          await unchanged();
          const secret = key(state.rotation, 'key');
          let signature: string;
          try {
            const signed = await run<{ signature: string }>(
              {
                type: 'signRegtestShrincsPayment',
                domain: 'private-zksys',
                digest: digest.slice(2),
                secretKey: hexlify(secret).slice(2),
              },
              check
            );
            signature = '0x' + signed.signature;
          } finally {
            secret.fill(0);
          }
          check();
          if (
            !isHexString(signature, 5777) ||
            !signature.startsWith('0xff') ||
            !(await guardianVerifier(run, check)(
              digest,
              concat([publicKey, signature])
            ))
          )
            throw Error('Invalid Frame message signature.');
          await unchanged();
          await live();
          return Object.freeze({
            ...input,
            origin,
            genesis,
            address: state.address,
            rotation: String(state.rotation),
            publicKey,
            salt,
            digest,
            signature,
          });
        } finally {
          close();
        }
      },
    };
  } catch (e) {
    close();
    throw e;
  }
}
