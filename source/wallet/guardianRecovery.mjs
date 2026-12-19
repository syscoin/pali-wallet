import {
  AbiCoder,
  Interface,
  ZeroAddress,
  ZeroHash,
  getAddress,
  hexlify,
  isHexString,
  keccak256,
} from 'ethers';
import { NATIVE_ACCOUNT_FACTORY, prepareNativeAccountDeployment } from './eip8141NativeAccount.mjs';
import { guardianProfileFor, pairPrivateGuardianFrameRpc } from './eip8141PrivateRpc.mjs';
import { checkRecoveryDecision, guardianCall } from './guardianFrame.mjs';
import { guardianDeployment } from './guardianDeployment.mjs';
import { guardianRecoveryProfile, readGuardianModule } from './guardianModule.mjs';
import {
  guardianProposal, guardianProposalTypes as types, guardianProposalArgs as args,
  guardianRecoveryDetails, recoveryProgress,
} from './guardianRecoveryState.mjs';

export { guardianRecoveryProfile, guardianProposal, guardianRecoveryDetails };

const abi = AbiCoder.defaultAbiCoder();
const moduleAbi = new Interface([
  'function freeze(uint256)',
  'function execute(bytes32)',
  'function status(bytes32)',
  ...['vote', 'proposalId'].map((k) => 'function ' + k + '(' + types.join(',') + ')'),
]);
const local = new WeakMap();
const paired = new WeakSet();

function enable(module, policy) {
  if (
    policy &&
    ((policy.kind && policy.kind !== 'setGuardianPolicy') ||
      (policy.recovery && getAddress(policy.recovery) !== module))
  )
    throw Error('Unexpected Guardian recovery policy');
  const instruction = {
    ...(policy ?? {
      requireSpendingKey: false,
      approvalCommitment: ZeroHash,
      approvalRotation: 0n,
      delay: 0n,
      maxSingleFee: 0n,
    }),
    kind: 'setGuardianPolicy',
    recovery: module,
  };
  const { approver } = instruction;
  return {
    ...guardianCall(instruction),
    ...(approver && {
      approver: Object.freeze({ publicKey: hexlify(approver.publicKey), salt: hexlify(approver.salt) }),
    }),
  };
}

// The device accepts only the exact locally generated call, including for
// the release of a queued action. A serialized review carries no permission.
export function recoveryActionFor(client, permission) {
  if (!client || local.get(permission) !== client)
    throw Error('Missing local Guardian recovery permission');
  return permission.action;
}
export function recoveryFor(client, review, permission) {
  const effective = review.action.kind === 'queueProtected' ? review.action.release : review;
  const { action, sender } = effective;
  if (permission === undefined) {
    if (
      action.kind === 'replaceFrozenGuardian' || action.kind === 'decideRecovery' ||
      (paired.has(client) && action.kind === 'setGuardianPolicy' && action.recovery !== ZeroAddress)
    )
      throw Error('Missing local Guardian recovery permission');
    return;
  }
  recoveryActionFor(client, permission);
  if (
    permission.sender !== sender ||
    action.kind !== permission.action.kind ||
    action.data !== permission.action.data ||
    action.value !== 0n ||
    action.target !== (permission.action.target ?? sender) ||
    action.signer !== permission.action.signer
  )
    throw Error('Guardian recovery differs from the local review');
  if (action.kind === 'decideRecovery' && action.approve) {
    const { nextCommitment, nextApproval } = permission.action.details;
    const rotating = action.signer === 'owner' ? effective.nextOwner : effective.nextApproval;
    if (nextCommitment === rotating || nextApproval === rotating)
      throw Error('Recovery would reinstall the approval signer’s successor');
  }
  return permission;
}

export function pairGuardianRecovery(request, pins, options) {
  const { account, guardian, delay, window, recovery, recoveryHash, data } = guardianRecoveryProfile(
    options,
    pins
  );
  const { guardianBirth } = options;
  const client = pairPrivateGuardianFrameRpc(request, {
    ...guardianDeployment,
    expectedGenesisHash: pins.expectedGenesisHash,
    recovery,
    recoveryHash,
  });
  const profile = guardianProfileFor(client);
  // A guardian may have a recovery policy of its own. Its enrolled account
  // client must verify that policy independently on the same chain.
  const guardianClient = options.guardianClient ?? client;
  if (
    guardianProfileFor(guardianClient).creationCodeHash !== profile.creationCodeHash ||
    guardianClient.genesis !== client.genesis
  )
    throw Error('Guardian signer uses a different deployment');
  paired.add(client);
  const birth =
    guardianBirth &&
    prepareNativeAccountDeployment(profile, guardianBirth.userSalt, guardianBirth.initialOwner, 5757n);
  if (
    birth &&
    (birth.sender !== guardian ||
      (guardianBirth.initCodeHash && guardianBirth.initCodeHash !== birth.initCodeHash))
  )
    throw Error('Guardian birth does not match the selected contact');

  async function inspect(proposal, details, view) {
    const head = await request('eth_getBlockByNumber', ['latest', false]);
    // A preview has just opened this account. Recheck the chain and block
    // before sharing its immutable reads. Action preparation never passes a view.
    let state;
    if (view?.client === client && view.info.address === account && view.state.blockHash === head.hash) {
      state = view.state;
      await client.checkBlock(head.hash, state.timestamp);
    } else {
      state = await client.readAccount(account, head.hash, false);
    }
    const at = { blockHash: state.blockHash, requireCanonical: true };
    const read = async (to, name, input = []) => {
      const data = moduleAbi.encodeFunctionData(name, input);
      const value = await request('eth_call', [{ to, data }, at]);
      if (!isHexString(value, name === 'status' ? 64 : 32))
        throw Error('Invalid Guardian recovery response');
      return hexlify(value);
    };
    // The selected contact can differ from the currently installed guardian.
    const installed = state.guardian.recovery === recovery;
    const [code, contact] = await Promise.all([
      installed ? null : request('eth_getCode', [recovery, at]),
      request('eth_getCode', [guardian, at]),
    ]);
    if (
      contact === '0x'
        ? !birth || (await request('eth_getTransactionCount', [guardian, at])) !== '0x0'
        : keccak256(contact) !== profile.proxyHash
    )
      throw Error('Unverified Guardian Frame contact');
    const deployed = installed || code !== '0x';
    if (!installed && deployed)
      await readGuardianModule(request, at, account, recovery, code);
    if (!deployed && (await request('eth_getTransactionCount', [recovery, at])) !== '0x0')
      throw Error('Guardian recovery address is occupied');

    const epoch = installed ? state.guardian.recoveryEpoch : null;
    let votes, readyAt;
    if (proposal && installed) {
      const [expected, status] = await Promise.all([
        read(recovery, 'proposalId', args(details)),
        read(recovery, 'status', [proposal]),
      ]);
      if (expected !== proposal) throw Error('Mismatched Guardian proposal');
      [votes, readyAt] = abi.decode(['uint256', 'uint256'], status);
    }
    const canonical = await request('eth_getBlockByNumber', [head.number, false]);
    if (canonical?.hash !== state.blockHash || canonical.number !== head.number)
      throw Error('Recovery block changed during verification');
    return { state, deployed, installed, epoch, votes, readyAt };
  }

  async function prepare(kind, input, signer) {
    const approve = kind === 'approve';
    const decision = approve || kind === 'retire';
    if (!decision && !['deploy', 'enable', 'freeze', 'vote', 'execute', 'deployReplacement', 'replace'].includes(kind))
      throw Error('Unsupported Guardian recovery action');
    const replacing = kind === 'deployReplacement' || kind === 'replace';
    const deploying = kind === 'deploy' || kind === 'deployReplacement';
    const setup = kind === 'deploy' || kind === 'enable' || replacing;
    const policy = kind === 'enable' && enable(recovery, input);
    const details = setup || kind === 'freeze' || (kind === 'retire' && input == null)
      ? undefined : guardianRecoveryDetails(input);
    const proposal = details && guardianProposal(5757n, recovery, account, details);
    // A frozen account cannot call a factory. Its new guardian can deploy the
    // deterministic module but only both existing spending keys can install it.
    const sender = (setup && kind !== 'deployReplacement') || decision ? account : guardian;
    const actor = sender === account ? client : guardianClient;
    const decisionFor = (epoch, opensAt) => ({
      kind: 'decideRecovery', module: recovery, epoch, proposal: proposal ?? ZeroHash, opensAt, approve, signer, details,
    });

    async function check() {
      const { state, deployed, installed, epoch, votes, readyAt } = await inspect(
        decision ? undefined : proposal, details
      );
      const { guardian: g, recoveryState: clock } = state;
      const progress = recoveryProgress(state);
      if (
        state.validator !== ZeroAddress ||
        (deploying ? deployed : !deployed) ||
        (!setup && !installed) ||
        (setup && g.frozen !== replacing) ||
        (kind === 'freeze' && (g.freezeUntil !== 0n || g.approvalCommitment === ZeroHash)) ||
        (replacing && (installed || !g.freezeUntil || g.approvalCommitment === ZeroHash ||
          delay !== g.recoveryDelay || window !== g.recoveryWindow)) ||
        (policy && !input && (g.recovery !== ZeroAddress || g.approvalCommitment !== ZeroHash))
      )
        throw Error('Guardian recovery action unavailable');
      const guardianCompletes = policy ? !policy.requireSpendingKey : replacing && !g.requireSpendingKey;
      if (actor !== client || (setup && !installed) || guardianCompletes) {
        const contact = await guardianClient.readAccount(guardian, state.blockHash);
        // Only optional completion needs another guardian transaction after readiness.
        if (guardianCompletes && contact.guardian.delay >= window)
          throw Error('Choose a guardian with a spending delay shorter than the recovery window.');
      }
      if (details && kind !== 'retire') {
        const { nextApproval, nextCommitment } = details;
        if (
          details.epoch !== epoch ||
          (nextApproval === ZeroHash) !== (g.approvalCommitment === ZeroHash) ||
          [state.commitment, g.approvalCommitment].includes(nextCommitment) ||
          (nextApproval !== ZeroHash && [state.commitment, g.approvalCommitment].includes(nextApproval))
        )
          throw Error('Guardian recovery proposal no longer matches the protected account');
        if (kind === 'vote' &&
            (votes !== 0n || readyAt !== 0n || !progress || (clock.proposal !== ZeroHash && !progress.expired)))
          throw Error('Guardian recovery proposal unavailable');
        if (kind === 'execute' &&
            (!progress?.completionOpen || clock.proposal !== proposal || votes !== 1n || readyAt !== clock.readyAt))
          throw Error('Guardian recovery completion unavailable');
      }
      const opensAt = decision && (details ? clock.readyAt : g.freezeUntil);
      if (decision) checkRecoveryDecision(decisionFor(epoch, opensAt), state);
      return {
        epoch: replacing ? g.recoveryEpoch : epoch,
        ...(replacing && { previousGuardian: g.singleGuardian, previousModule: g.recovery }),
        ...(decision && { opensAt }),
        ...((kind === 'freeze' || decision) && { cancelledQueuedHash: g.queuedHash }),
        readyAt: decision ? clock.readyAt : readyAt,
        frozen: g.frozen,
        freezeUntil: g.freezeUntil,
        commitment: state.commitment,
        approvalCommitment: g.approvalCommitment,
        requireSpendingKey: g.requireSpendingKey,
      };
    }

    const seen = await check();
    const action = Object.freeze(
      decision
        ? { ...guardianCall(decisionFor(seen.epoch, seen.opensAt)), ...(approve && { signer }), ...(details && { details }) }
        : kind === 'replace'
        ? guardianCall({ kind: 'replaceFrozenGuardian', recovery, epoch: seen.epoch, deadline: seen.freezeUntil })
        : policy
        ? policy
        : {
            kind: 'execute',
            target: deploying ? NATIVE_ACCOUNT_FACTORY : recovery,
            value: 0n,
            data: deploying ? data : moduleAbi.encodeFunctionData(kind,
              kind === 'freeze' ? [seen.epoch] : kind === 'vote' ? args(details) : [proposal]),
          }
    );
    const summary = Object.freeze({
      recoveryAction: kind,
      recoveryAccount: account,
      recoveryGuardian: guardian,
      recoveryModule: recovery,
      recoveryDelay: delay,
      recoveryWindow: window,
      recoveryEpoch: seen.epoch,
      threshold: 1n,
      freezeUntil: seen.freezeUntil,
      ...(decision && { proposal: action.proposal, approve, opensAt: seen.opensAt }),
      ...(seen.cancelledQueuedHash && { cancelledQueuedHash: seen.cancelledQueuedHash }),
      ...(replacing && {
        previousGuardian: seen.previousGuardian, previousModule: seen.previousModule,
      }),
      ...(details && {
        proposal,
        ...details,
        recoveryReadyAt: seen.readyAt,
        ...(seen.readyAt && { recoveryExpiresAt: seen.readyAt + window }),
      }),
    });
    const permission = Object.freeze({
      sender,
      action,
      summary,
      async recheck() {
        const now = await check();
        if (Object.keys(seen).some((k) => seen[k] !== now[k]))
          throw Error('Guardian recovery changed after review');
      },
    });
    local.set(permission, actor);
    return permission;
  }

  return Object.freeze({
    client,
    guardianClient,
    recovery,
    recoveryHash,
    inspect(input, view) {
      const details = input === undefined ? undefined : guardianRecoveryDetails(input);
      return inspect(details && guardianProposal(5757n, recovery, account, details), details, view);
    },
    prepare,
  });
}
