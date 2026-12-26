import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { guardianDeployment } from '../../source/wallet/guardianDeployment.mjs';
import { AbiCoder, ZeroAddress, ZeroHash, dataSlice, id, keccak256, toBeHex, toQuantity } from 'ethers';
import { privateRpc, genesis, block } from './eip8141-rpc-fixture.mjs';
import { ownerCommitment } from './payment-frame.mjs';
import { pairGuardianRecovery } from '../../source/wallet/guardianRecovery.mjs';
import { guardianEnrollment } from '../../source/wallet/guardianEnrollment.mjs';
import { prepareGuardianDevice } from '../../source/wallet/guardianDevice.mjs';
import { prepareNativeAccountDeployment } from '../../source/wallet/eip8141NativeAccount.mjs';

const bytes = (n, len = 32) => '0x' + n.toString(16).padStart(2, '0').repeat(len);
const opening = (n) => ({ publicKey: bytes(n, 48), salt: bytes(n), nextSignatureBytes: 548 });
const chainId = 5757n;
const tank = readFileSync(new URL('./eip8141-tank-runtime.hex', import.meta.url), 'utf8').trim();
// From the reviewed bootstrap constructor's 12-byte CODECOPY prelude:
// jq -r '.sharedDeployments.frameAccountImplementation.initCode | "0x" + .[26:]' bootstrap.json
const implementationCode = readFileSync(
  new URL('./eip8141-guardian-implementation.hex', import.meta.url),
  'utf8'
).trim();
const pins = { ...guardianDeployment, expectedGenesisHash: genesis };
assert.equal(keccak256(implementationCode), pins.implementationHash);
assert.equal(keccak256(tank), pins.gasTank.runtimeHash);
const call = (name) => id(name).slice(0, 10);
const word = (n) => toBeHex(n, 32);
const fees = { maxFee: 22000000000n, tip: 0n };
const limits = {
  verify: { execution: 150000n, state: 500000n },
  rotate: { execution: 128000n, state: 200000n },
  send: { execution: 400000n, state: 8000000n },
};
const details = {
  nextCommitment: bytes(31),
  newRotation: 2n,
  nextApproval: bytes(32),
  approvalRotation: 2n,
  epoch: 7n,
  salt: bytes(33),
};
const userSalt = bytes(6);
const identity = (index) => {
  const initialOwner = opening(index);
  const { sender: address, initCodeHash } = prepareNativeAccountDeployment(
    pins,
    userSalt,
    initialOwner,
    chainId
  );
  return { address, initialOwner, initCodeHash, userSalt, chainId, genesis };
};
const user = identity(1),
  contact = identity(10);
const config = { account: user.address, guardian: contact.address, delay: 60n, window: 3600n };
const proxy = '0x363d3d373d3d3d363d73' + pins.implementation.slice(2) + '5af43d82803e903d91602b57fd5bf3';
const commit = ({ publicKey, salt }) => ownerCommitment(chainId, 0n, salt, publicKey);
const abi = AbiCoder.defaultAbiCoder();

function fixture(overrides = {}, options = config) {
  const { account, guardian, delay, window } = options;
  // Materialize PUSH32 immutable placeholders in compiler order.
  const values = [
    1n, window, account, delay, delay, account, window, account, account, account,
    account, account, window, account, account, account, 1n, account, account,
  ];
  const code = dataSlice(pins.recoveryInitCode, -4906).replace(
    /7f0{64}/g,
    () => '7f' + word(values.shift()).slice(2)
  );
  assert.equal(values.length, 0);
  const { state: s, request } = privateRpc({
    chain: '0x167d',
    marker: '0xf720218fa28ba623de48c9dcd9154cc40bbd14e2ece3b88479e0ea898b23f720',
    deployed: true,
    nonce: '0x1',
    code: proxy,
    now: 1000n,
    module: code,
    installed: true,
    contact: proxy,
    approval: commit(opening(4)),
    freezeUntil: 0n,
    requireKey: true,
    queuedHash: ZeroHash,
    readyAt: 0n,
    epoch: 7n,
    ready: 0n,
    member: true,
    requests: [],
    ...overrides,
  });
  const pair = pairGuardianRecovery(transport, pins, options);
  const recovery = pair.recovery;
  async function transport(method, params) {
    s.requests.push(method);
    const target = method === 'eth_call' ? params[0].to : params[0];
    if (method === 'eth_call' && target === (s.previous?.pair.recovery ?? recovery)) {
      const { data } = params[0];
      if (data === call('recoveryState()') || data === call('currentRequest()') || data.startsWith(call('status(bytes32)'))) {
        assert.deepEqual(params[1], { blockHash: block, requireCanonical: true });
        const d = s.current === undefined && s.ready
          ? { ...details, epoch: s.epoch, ...(s.approval === ZeroHash && { nextApproval: ZeroHash, approvalRotation: 0n }) }
          : s.current;
        if (data === call('currentRequest()')) return abi.encode(
          ['bytes32', 'uint64', 'bytes32', 'uint64', 'bytes32'],
          d ? [d.nextCommitment, d.newRotation, d.nextApproval, d.approvalRotation, d.salt] : [ZeroHash, 0n, ZeroHash, 0n, ZeroHash]
        );
        const hash = d ? keccak256(abi.encode(
          ['uint256', 'address', 'address', 'bytes32', 'uint64', 'bytes32', 'uint64', 'uint256', 'bytes32'],
          [chainId, target, account, d.nextCommitment, d.newRotation, d.nextApproval, d.approvalRotation, d.epoch, d.salt]
        )) : ZeroHash;
        if (data.startsWith(call('status(bytes32)'))) {
          const voted = d && dataSlice(data, 4) === hash;
          return abi.encode(['uint256', 'uint256'], voted ? [1n, s.ready] : [0n, 0n]);
        }
        return abi.encode(
          ['uint256', 'bytes32', 'uint96', 'uint96'],
          [s.epoch, hash, d ? s.ready : 0n, d ? s.ready + window : 0n]
        );
      }
    }
    if (s.previous && target === s.previous.pair.recovery)
      return s.previous.transport(method, params);
    if (['eth_getBlockByNumber', 'eth_getBlockByHash'].includes(method))
      return { ...(await request(method, params)), timestamp: toQuantity(s.now), baseFeePerGas: '0x3e8' };
    if (method === 'eth_getCode' || method === 'eth_call' || method === 'eth_getTransactionCount')
      assert.deepEqual(params.at(-1), { blockHash: block, requireCanonical: true });
    if (method === 'eth_getCode') {
      const to = params[0];
      if (to === recovery) return s.module;
      if (to === guardian) return s.contact;
      if (to.toLowerCase() === pins.gasTank.address) return tank;
      if (to.toLowerCase() === pins.implementation) return implementationCode;
    }
    if (method === 'eth_getTransactionCount') {
      if (params[0] === recovery) return s.moduleNonce ?? '0x0';
      if (params[0] === guardian && s.contact === '0x') return '0x0';
    }
    if (method === 'eth_call') {
      const { to, data } = params[0];
      if (to.toLowerCase() === pins.gasTank.address) return ZeroHash;
      if (to === recovery) {
        if (data === call('isGuardian(address)') + word(guardian).slice(2)) return word(s.member ? 1n : 0n);
        if (data.startsWith(call('proposalId(bytes32,uint64,bytes32,uint64,uint256,bytes32)')))
          return (
            s.proposal ??
            keccak256(
              abi.encode(['uint256', 'address', 'address'], [chainId, recovery, account]) + data.slice(10)
            )
          );
        for (const [name, val] of Object.entries({ account, threshold: 1n, delay, window, singleGuardian: s.sole ?? guardian }))
          if (data === call(name + '()')) return word(val);
        assert.fail('Unexpected recovery read ' + data);
      }
      const protectedAccount = to === account;
      const reads = {
        recoveryModule: protectedAccount && s.installed ? s.previous?.pair.recovery ?? recovery : ZeroAddress,
        approvalCommitment: protectedAccount ? s.approval : s.guardianApproval ?? ZeroHash,
        approvalRotation: protectedAccount ? s.approvalRotation ?? 0n : 0n,
        protectionDelay: protectedAccount ? s.delay ?? 0n : s.guardianDelay ?? 0n,
        maxSingleFee: s.singleFee ?? fees.maxFee,
        queuedHash: protectedAccount ? s.queuedHash : ZeroHash,
        readyAt: protectedAccount ? s.readyAt : 0n,
        requiresSpendingKey: protectedAccount && s.installed && s.requireKey ? 1n : 0n,
        frozen: protectedAccount && s.now < s.freezeUntil ? 1n : 0n,
        recoveryEpoch: s.epoch,
        freezeUntil: protectedAccount ? s.freezeUntil : 0n,
      };
      for (const [name, val] of Object.entries(reads)) if (data === call(name + '()')) return word(val);
      if (to === guardian && data === call('ownerRotation()')) return word(0n);
      if (data === '0x91ee7961') return to === account ? s.ownerCommitment ?? commit(user.initialOwner) : commit(contact.initialOwner);
    }
    return request(method, params);
  }
  async function review(permission, device = {}) {
    const { sender, action } = permission,
      role = action.signer ?? 'owner';
    const actor = sender === account ? user : contact;
    const key = sender === guardian ? 10 : role === 'owner' ? 1 : 4;
    const source = (n) => ({
      generation: 0n,
      account: { guardianOpening: async (_, __, r) => opening(n + Number(r)) },
    });
    const setup = await guardianEnrollment(pair.client, {
      ...actor,
      [role]: source(key),
      ...(action.signer ? {} : { approver: source(sender === guardian ? 14 : 4) }),
    });
    const plan = await setup.prepare({ recoveryAction: permission, fees, limits });
    const deviceInput = {
      ...actor,
      role,
      current: () => true,
      approve: () => true,
      sign: assert.fail,
      verify: () => true,
      ...device,
    };
    return {
      plan,
      device: deviceInput,
      review: await prepareGuardianDevice(pair.client, plan, deviceInput, permission),
    };
  }
  return { s, pair, review, transport };
}

export { proxy, implementationCode, identity, fixture, opening, fees, limits, user, contact, config, details, commit, pins, abi, bytes, call };
