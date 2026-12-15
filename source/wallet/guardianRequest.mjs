import { ZeroHash, getAddress, id } from 'ethers';

import { prepareGuardianDevice } from './guardianDevice.mjs';

function scope({ chainId, genesis, initCodeHash }, sender, nonce, signingHash) {
  return {
    chainId: String(chainId),
    genesis,
    initCodeHash,
    sender,
    nonce: String(nonce),
    signingHash,
  };
}

const slot = (account, role) => id(JSON.stringify([account, role]));

// The action's public review travels independently of either device's
// local permission. Each device must prepare its own permission.
export function guardianRecoveryTerms(summary) {
  const {
    recoveryAction,
    recoveryAccount,
    recoveryGuardian,
    recoveryModule,
    recoveryDelay,
    recoveryWindow,
    recoveryEpoch,
    threshold,
    proposal,
  } = summary;
  return recoveryAction
    ? {
        recoveryAction,
        recoveryAccount,
        recoveryGuardian,
        recoveryModule,
        recoveryDelay,
        recoveryWindow,
        recoveryEpoch,
        freezeUntil: summary.freezeUntil,
        cancelledQueuedHash: summary.cancelledQueuedHash,
        opensAt: summary.opensAt,
        recoveryReadyAt: summary.recoveryReadyAt,
        recoveryExpiresAt: summary.recoveryExpiresAt,
        ...(summary.previousModule && {
          previousModule: summary.previousModule,
          previousGuardian: summary.previousGuardian,
        }),
        threshold,
        proposal,
      }
    : undefined;
}

// Only the reviewed transfer travels with the canonical plan. Funding is
// quoted again at release and may be in a different asset.
function request(device, payment, plan) {
  const { kind, nonce, signingHash, maximumFee, priorityFeePerGas } = payment;
  const { recipient, amount, asset, token } = payment;
  const {
    protected: enabled,
    recovery,
    requireSpendingKey,
    approvalCommitment,
    approvalRotation,
    delay,
    maxSingleFee,
  } = payment;
  return {
    account: scope(device, device.sender, nonce, signingHash),
    recoveryTerms: guardianRecoveryTerms(device),
    kind,
    ...(kind === 'execute'
      ? { recipient, amount, asset, token }
      : {
          protected: enabled,
          recovery,
          requireSpendingKey,
          approvalCommitment,
          approvalRotation,
          delay,
          maxSingleFee,
        }),
    maximumFee,
    priorityFeePerGas,
    plan,
  };
}

// The wallet injects an authenticated, encrypted per-account store. A write
// must acknowledge durability before custody can consume a signing slot.
function recording(device, vault, getRecord) {
  const { approve, role } = device;
  return {
    ...device,
    async approve(summary) {
      if ((await approve(summary)) !== true) return false;
      const record = getRecord(summary);
      if ((await vault.writeSealed(slot(record.account, role), JSON.stringify(record))) !== true)
        throw Error('Guardian request was not saved');
      return true;
    },
  };
}

export async function prepareGuardianRequest(client, input, device, vault, recoveryAction) {
  const queue = await prepareGuardianDevice(
    client,
    input,
    recording(device, vault, (summary) => request(summary, summary.release, queue.releasePlan)),
    recoveryAction
  );
  if (
    queue.summary.role !== 'owner' ||
    !['execute', 'setGuardianPolicy'].includes(queue.summary.release?.kind)
  )
    throw Error('Expected an owner payment or policy request');
  return queue;
}

export function guardianReleaseRecord({ review, summary, plan }) {
  if (
    summary.authorization !== 'dual' ||
    !['execute', 'setGuardianPolicy'].includes(summary.kind) ||
    !review.guardian.readyAt ||
    review.signingHash !== review.guardian.queuedHash
  )
    throw Error('No matching queued Guardian release');
  return JSON.stringify(request(summary, summary, plan));
}

// importRequest is an explicit user action with the complete sealed record
// opened locally. The notification and its digest are never approval inputs.
export async function matchGuardianRequest(
  client,
  device,
  vault,
  { importRequest, recoveryAction } = {}
) {
  const local = { ...device, address: getAddress(device.address) };
  const { guardian, nonce, timestamp } = await client.readAccount(local.address);
  if (!guardian || guardian.queuedHash === ZeroHash) return { status: 'none' };
  const { readyAt, queuedHash } = guardian;
  const account = scope(local, local.address, nonce, queuedHash);
  const importing = importRequest !== undefined;
  const record = importing ? importRequest : await vault.readSealed(slot(account, local.role));
  if (!importing && record == null)
    return { status: 'unrecognized', message: 'Not requested on this device' };
  if (typeof record !== 'string') throw Error('Missing full Guardian request');
  let saved;
  try {
    saved = JSON.parse(record);
  } catch {
    throw Error('Invalid Guardian request');
  }
  if (
    typeof saved?.plan !== 'string' ||
    Object.keys(account).some((key) => saved.account?.[key] !== account[key])
  )
    throw Error('Guardian request does not match this account');
  if (guardian.frozen) return { status: 'frozen' };
  if (timestamp < readyAt) return { status: 'waiting', readyAt };

  const release = await prepareGuardianDevice(
    client,
    saved.plan,
    importing ? recording(local, vault, () => saved) : local,
    recoveryAction
  );
  if (
    release.review.guardian.readyAt !== readyAt ||
    release.review.guardian.queuedHash !== queuedHash ||
    guardianReleaseRecord(release) !== record
  )
    throw Error('Guardian release differs from the reviewed request');
  return { status: importing ? 'imported' : 'matched', ...release };
}
