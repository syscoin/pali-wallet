import { ZeroAddress, ZeroHash, keccak256 } from 'ethers';

import {
  prepareNativeAccountAction,
  prepareNativeAccountDeployment,
} from '../../source/wallet/eip8141NativeAccount.mjs';
import { prepareGuardianRequest } from '../../source/wallet/guardianRequest.mjs';
import { genesis } from './eip8141-rpc-fixture.mjs';
import { ownerCommitment } from './payment-frame.mjs';

const bytes = (n, size = 32) => '0x' + n.toString(16).padStart(2, '0').repeat(size);
const opening = (n) => ({ salt: bytes(n), publicKey: bytes(n, 48) });
const chainId = 5757n;
const commitment = (n, index) => ownerCommitment(chainId, index, bytes(n), bytes(n, 48));
const fees = { maxFee: 5000000000n, tip: 0n };
const limits = {
  verify: { execution: 150000n, state: 500000n },
  rotate: { execution: 128000n, state: 200000n },
  send: { execution: 200000n, state: 800000n },
};
const pay = { kind: 'execute', target: bytes(8, 20), value: 1000000000000000001n, data: '0x' };
const input = {
  userSalt: bytes(8),
  initialOwner: opening(1),
  owner: { ...opening(2), seed: 'not exported' },
  nextOwner: opening(3),
  approver: opening(4),
  nextApprover: opening(5),
  signatureBytes: 548,
  approvalSignatureBytes: 548,
  limits,
  fees,
  action: {
    kind: 'queueProtected',
    release: {
      action: pay,
      fees: { ...fees, tip: 12n },
      limits,
      nextOwner: opening(6),
      signatureBytes: 564,
    },
  },
};

function storage() {
  const records = new Map();
  return {
    records,
    readSealed: (key) => records.get(key),
    writeSealed: (key, item) => records.set(key, item).has(key),
  };
}

function fixture() {
  const creationCode = '0x60006000f3';
  const profile = { creationCode, creationCodeHash: keccak256(creationCode) };
  const { sender: address, initCodeHash } = prepareNativeAccountDeployment(
    profile,
    input.userSalt,
    input.initialOwner,
    chainId
  );
  const state = {
    deployed: true,
    nonce: 3n,
    rotation: 1n,
    commitment: commitment(2, 1n),
    timestamp: 500n,
    tankCredit: 0n,
    guardian: {
      recovery: ZeroAddress,
      requireSpendingKey: false,
      approvalCommitment: commitment(4, 0n),
      approvalRotation: 0n,
      delay: 60n,
      maxSingleFee: fees.maxFee,
      queuedHash: ZeroHash,
      readyAt: 0n,
      frozen: false,
      recoveryConsent: ZeroHash,
    },
  };
  const readAccount = async () => structuredClone(state);
  const client = {
    genesis,
    readAccount,
    async prepare(plan) {
      const prepared = prepareNativeAccountAction(
        { ...plan, profile, state: await readAccount() },
        chainId
      );
      return {
        review: prepared.review,
        authorize: (callbacks) => prepared.authorize({ ...callbacks, observe: readAccount }),
      };
    },
  };
  const device = {
    role: 'owner',
    address,
    chainId,
    initCodeHash,
    genesis,
    current: () => true,
    approve: () => true,
    sign: (_, size) => bytes(14, size),
    verify: () => true,
  };
  const vault = storage();
  async function queue() {
    const pending = await prepareGuardianRequest(client, input, device, vault);
    await pending.authorize();
    Object.assign(state, {
      nonce: 4n,
      rotation: 2n,
      commitment: pending.review.nextOwner,
      timestamp: 560n,
    });
    Object.assign(state.guardian, {
      queuedHash: pending.summary.release.signingHash,
      readyAt: 560n,
    });
    return [...vault.records.values()][0];
  }
  return { client, device, state, vault, queue };
}

export { bytes, fixture, input, pay, storage };
