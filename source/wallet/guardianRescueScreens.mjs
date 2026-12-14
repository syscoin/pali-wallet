import { ZeroAddress, ZeroHash, getAddress } from 'ethers';
import { recoveryProgress } from './guardianRecoveryState.mjs';
import { ownerCommitment } from '../../scripts/shrincs-dev/payment-frame.mjs';
import {
  createGuardianRescueReader, currentGuardianCard, encodeGuardianRescue, matchesGuardianRescue, prepareGuardianRescue,
} from './guardianRescue.mjs';

export function guardianRescueScreens({
  session, current, show, display, scan, row, action, home, review, account, open,
  when, choose, info, activate, approve,
}) {
  const { primary, accounts, base } = session;
  const live = () => { if (!current()) throw Error('Open recovery again.'); };
  const reader = done => createGuardianRescueReader(base, current, done);
  const scanCard = () => scan('Scan recovery card', 'Scan the account or proposal from the other device.',
    reader, preview, approve ? home : start, info.address);
  const frames = ({ info, config, details }) => encodeGuardianRescue(base, info, config, details);
  async function checked(input) {
    // Apply the same public birth and deployment checks to saved and scanned cards.
    if (!input.config) return currentGuardianCard(base, input.info, (await base.readAccount(input.info.address)).guardian);
    let card;
    await reader(value => { card = value; }).push(frames(input)[0]);
    return card;
  }
  async function save({ info, config, details }) {
    await session.save('rescue/' + info.address, { info, config, details });
    await session.save('rescue', info.address);
  }
  async function reopen(address) {
    const selected = address ?? await session.read('rescue');
    const card = selected && await session.read('rescue/' + selected);
    if (!card || card.info.address !== selected) throw Error('Scan the recovery proposal again.');
    return preview(await checked(card));
  }
  async function findCard(input) {
    const address = getAddress(input);
    const saved = await session.read('rescue/' + address);
    return saved?.info?.address === address
      ? checked({ info: saved.info })
      : session.lookupRecovery(address);
  }
  function findByAddress() {
    show('Find account', {
      back: start, fields: [{ id: 'address', label: 'Original zkSYS address', value: '' }],
      notice: 'Use the account you want to recover. You can also scan its public account card.',
      actions: [action('Check address', async ({ address }) => {
        let card;
        try { card = await findCard(address); }
        catch {
          live();
          return show('Could not verify account', {
            back: findByAddress,
            notice: 'Check the address and your connection. If the first transaction is unavailable, scan the account card.',
            actions: [action('Scan recovery card', scanCard)],
          });
        }
        return preview(card);
      }, 'primary'), action('Scan recovery card', scanCard)],
    });
  }
  async function start() {
    const saved = await session.read('rescue');
    const g = account.state.guardian;
    const actions = [];
    if (g.recovery !== ZeroAddress && info.initialOwner) {
      const config = { guardian: g.singleGuardian, delay: g.recoveryDelay, window: g.recoveryWindow };
      actions.push(action('Show account card', () => display('Recovery account', frames({ info, config }),
        start, 'Scan on the replacement account or the guardian device. This card cannot sign.')));
    }
    if (saved) actions.push(action('Open saved recovery', () => reopen(saved)));
    actions.push(action('Find by address', findByAddress), action('Scan recovery card', scanCard));
    show('Account recovery', {
      back: home, rows: [row('Current Pali account', primary.address)],
      notice: 'Start recovery from a new Pali account. To reopen a recovered account, select the account that received it and find the original address.',
      actions,
    });
  }
  // A frozen owner must be able to respond from the on-chain request alone,
  // even if no other device, saved QR or alert service is available.
  async function active() {
    const target = await open(info, undefined, account.approver);
    const { guardian: g, recoveryState: clock } = target.state;
    if (!clock || !g.frozen) return home();
    return preview({
      info, config: target.stored, details: clock.details ?? undefined,
      summary: { recovery: g.recovery, proposal: clock.proposal, chainId: 5757n },
    }, target);
  }
  async function preview(card, localTarget) {
    const { info: original, config, details, summary } = card;
    const address = original.address;
    const guardian = info.address === config?.guardian;
    if (approve && !guardian && !localTarget) throw Error('Scan a recovery card for this guardian.');
    const selected = config && { ...config, ...(guardian && info.initialOwner && { guardianBirth: info }) };
    const target = localTarget ?? await open(original, selected);
    const refresh = localTarget ? active : () => preview(card);
    const local = accounts.get('primary');
    const rows = [row('Account to recover', address, true)];
    const actions = [];
    const present = (notice) => {
      live();
      show('Review recovery', { back: approve || localTarget ? home : start, notice, rows, actions: [...actions, action('Refresh', refresh)] });
    };
    const other = !localTarget && !approve && primary.address !== address;
    const fresh = other && !guardian;
    const receiving = fresh && details && await matchesGuardianRescue(details, local);
    const eligible = async observed => {
      if (!other || (details && !receiving) || !observed.deployed || observed.validator !== ZeroAddress ||
          observed.rotation < (details?.newRotation ?? 2n)) return false;
      // Opening a recovered address also needs to work while frozen. Current
      // spending rules and approver selection are checked separately at review.
      const key = await local.guardianOpening('owner', 0n, observed.rotation);
      return ownerCommitment(5757n, observed.rotation, key.salt, key.publicKey) === observed.commitment;
    };
    if (await eligible(target.state)) {
      rows.push(row('Current guardian', target.state.guardian.singleGuardian === ZeroAddress ? 'None' : target.state.guardian.singleGuardian));
      actions.push(action('Open recovered account', async () => {
        if (!await eligible(await base.readAccount(address))) throw Error('Recovery changed.');
        const key = 'rescue/' + address;
        if (!(await session.read(key))) await session.save(key, { info: original });
        if (!(await session.read('rescue'))) await session.save('rescue', address);
        live();
        return activate(original);
      }, 'primary'));
      // A restored owner may also be the currently installed guardian.
      const g = target.state.guardian;
      if (!guardian || g.recovery !== summary.recovery || (details && g.recoveryEpoch !== details.epoch))
        return present('The current owner key matches this device. The original address is unchanged.');
    }
    if (!config) return present('No guardian is active and this wallet does not hold the current owner key.');
    rows.push(row('Guardian', config.guardian));
    const { state, installed, votes, readyAt, epoch } = await target.recovery.inspect(details);
    const clock = state.recoveryState;
    const progress = recoveryProgress(state);
    if (localTarget && (!clock || clock.epoch !== target.state.recoveryState.epoch ||
        clock.proposal !== summary.proposal)) return home();
    const g = state.guardian;
    const dual = g.approvalCommitment !== ZeroHash;
    if (!installed || g.recovery !== summary.recovery || (details && epoch !== details.epoch))
      throw Error('This recovery card is no longer active.');

    async function request(kind, role, id = 'primary', origin = original) {
      live();
      const single = kind === 'consent' || kind === 'approve';
      const spending = single || kind === 'retire';
      const sender = !spending ? await open(account.info, undefined, account.approver)
        : kind === 'retire' ? target : await open(origin, selected, id);
      const permission = spending
        ? await sender.recovery.prepare(kind, details, role)
        : await sender.recoveryPermission(kind, { account: address }, details);
      if (permission.summary.recoveryModule !== summary.recovery ||
          permission.summary.proposal !== summary.proposal) throw Error('Review the current proposal.');
      if (approve && !single) return approve(sender, permission);
      const prepared = await sender.prepare({}, permission);
      live();
      return review(prepared, refresh);
    }
    rows.push(row('Spending', g.frozen ? 'Frozen' : 'Active'));
    if (progress && localTarget) {
      const label = details ? 'Reject and remove guardian' : 'Remove guardian and unfreeze';
      if (progress.retirementOpen) actions.push(action(approve ? 'Review owner request' : label,
        () => request('retire'), approve ? 'primary' : 'danger'));
      else rows.push(row('Can remove guardian from', when(clock.retireAt), true));
      rows.push(row('To remove guardian', dual ? 'Both spending keys' : 'Owner key'));
    }
    if (!localTarget && !approve && !details && (await session.read('rescue/' + address))?.details?.epoch === epoch)
      actions.push(action('Open saved proposal', () => reopen(address)));
    if (!localTarget && !details && clock?.details)
      actions.push(action('Review current request', async () =>
        preview(await checked({ info: original, config, details: clock.details })), 'primary'));
    if (guardian && !approve) {
      if (!details) actions.push(action('Save account card', async () => {
        const active = (await base.readAccount(address)).guardian;
        if (active.recovery !== summary.recovery || active.recoveryEpoch !== epoch)
          throw Error('This recovery card is no longer active.');
        // A saved proposal already contains the full public account card.
        const previous = await session.read('rescue');
        if (previous && previous !== address && (await session.read('rescue/' + previous))?.details)
          throw Error('Another recovery proposal is saved. Keep this card separately.');
        if ((await session.read('rescue/' + address))?.details?.epoch === epoch) return reopen(address);
        await save(card);
        return start();
      }));
      actions.push(action('Show account card', () => display('Recovery account', frames({ info: original, config }),
        refresh, 'Scan on the receiving wallet. This card shares no proposal or signing key.')));
    }
    if (!details) {
      if (localTarget) return present(progress ?
        'No recovery request is pending. Removing the guardian restores spending.' :
        'No recovery request is pending. Your guardian must start recovery before a key can approve it.');
      if (guardian && !g.frozen) actions.push(action('Review freeze', () => request('freeze')));
      if (fresh && !(progress && clock.details && !progress.expired)) actions.push(action('Prepare replacement keys', async () => {
        const details = await prepareGuardianRescue(target.recovery, local);
        return preview(await checked({ ...card, details }));
      }, 'primary'));
      if (clock?.details) return present('This account is frozen. Review the request on zkSYS.');
      return present(guardian ? 'A freeze stops spending and clears any queued request.'
        : fresh ? 'Use this account only if it is your chosen new wallet. Recovery keeps the same address.'
        : 'Open the chosen new Pali account and scan this account card there.');
    }
    rows.push(row('Proposal', summary.proposal, true), row('New owner', details.nextCommitment));
    if (dual) rows.push(row('New approval key', details.nextApproval));
    async function saveProposal(confirmed) {
      // The shortcut and this account can each hold a different proposal.
      const prior = [];
      for (const id of new Set([address, await session.read('rescue')])) {
        const stored = id && await session.read('rescue/' + id);
        if (!stored?.details) continue;
        const old = (await checked(stored)).summary;
        if (old.proposal === summary.proposal) continue;
        if (id === address && old.recovery === summary.recovery && old.epoch === epoch &&
            (confirmed || old.proposal === g.recoveryConsent)) {
          const previous = await target.recovery.inspect(stored.details);
          if (previous.state.guardian.recoveryConsent === old.proposal && previous.readyAt &&
              previous.state.timestamp < previous.readyAt + config.window)
            return show('Approved proposal saved', {
              back: refresh, notice: 'Keep the approved proposal until it expires or recovery completes.',
              actions: [action('Open saved proposal', () => reopen(address))],
            });
        }
        prior.push(old);
      }
      const replacing = prior.map(x => x.proposal).join('/');
      if (replacing && replacing !== confirmed) return show('Replace saved proposal?', {
        back: refresh, rows: [...prior.flatMap(x => [row('Saved account', x.sender), row('Saved proposal', x.proposal)]),
          row('New account', address), row('New proposal', summary.proposal)],
        notice: 'Keep a copy of the previous proposal card. This changes the saved recovery on this device only.',
        actions: [action('Replace saved proposal', () => saveProposal(replacing), 'danger')],
      });
      await save(card);
      if (!receiving) return start();
      display('Recovery proposal', frames(card), refresh, 'Keep a copy of this proposal card to reopen the account later. Compare it on each device before approving.');
    }
    if (!approve && !localTarget) actions.push(action(receiving ? 'Save and share proposal' : 'Save proposal', () => saveProposal()));
    if (progress && clock.details && clock.proposal !== summary.proposal && !progress.expired)
      return present('This card does not match the pending request. Check the current request before continuing.');
    if (!votes) {
      if (guardian) actions.push(action('Review recovery request', () => request('vote'), 'primary'));
      return present('Compare the new keys with the receiving wallet. Starting recovery freezes spending and starts the delay.');
    }
    if (votes !== 1n || !readyAt || !g.frozen) throw Error('Invalid recovery state.');
    const expires = readyAt + config.window;
    if (progress && clock.proposal !== summary.proposal)
      return present('This request is no longer current.');
    const accepted = g.recoveryConsent === summary.proposal;
    if (progress) {
      if (state.timestamp < clock.approveAt) rows.push(row('Early approval from', when(clock.approveAt)));
      if (!accepted) rows.push(row('Guardian can finish alone', when(clock.fallbackAt), true));
    } else rows.push(row('Available from', when(readyAt)));
    rows.push(row('Expires', when(expires)));
    if (state.timestamp >= expires) return present('This request expired. Spending stays frozen until you resolve recovery.');
    const canApprove = progress ? progress.approvalOpen : !accepted;
    if (canApprove) {
      const kind = progress ? 'approve' : 'consent';
      if (!progress && g.recoveryConsent !== ZeroHash) {
        // The latest request may differ from the one that holds live consent.
        try {
          await target.client.readAccount(address, state.blockHash, false, undefined,
            { kind: 'approveRecovery', proposal: summary.proposal });
        } catch {
          rows.push(row('Earlier approval', g.recoveryConsent, true));
          return present('An earlier request received approval. Check its proposal card or refresh after it expires.');
        }
      }
      if (approve && localTarget && dual) {
        const key = await local.guardianOpening('approver', 0n, g.approvalRotation);
        if (ownerCommitment(summary.chainId, g.approvalRotation, key.salt, key.publicKey) !== g.approvalCommitment)
          return present('Open the wallet with the current approval key.');
        actions.push(action('Use approval key', async () => {
          let birth;
          try { birth = (await findCard(address)).info; }
          catch { return present('Open Recovery on your approval account and scan the proposal card.'); }
          if (birth.initCodeHash !== original.initCodeHash) throw Error('Check the paired account.');
          return request(kind, 'approver', 'primary', birth);
        }));
      } else if (!approve && !guardian && !receiving) {
        const key = await local.guardianOpening('owner', 0n, state.rotation);
        if (ownerCommitment(summary.chainId, state.rotation, key.salt, key.publicKey) === state.commitment)
          actions.push(action(progress ? 'Review early approval' : 'Review owner consent', () => request(kind, 'owner')));
        if (dual && (!localTarget || target.approver !== 'paired'))
          actions.push(action('Use approval key', () => choose('Approval account', 'primary',
            id => request(kind, 'approver', id), refresh)));
      }
      return present(progress ? 'One spending key can allow recovery now. Otherwise the guardian can finish after the wait. Check the new keys before approving.' :
        'One surviving spending key must consent to this exact proposal.');
    }
    if (progress ? !progress.completionOpen : state.timestamp < readyAt)
      return present(progress ? 'The spending delay is still running. Recovery can proceed without approval after the time shown.' :
        'The recovery delay is still running.');
    // Any sender can submit the exact eligible request. Pali uses the guardian account.
    if (guardian) actions.push(action('Review completion', () => request('execute'), 'primary'));
    return present(progress && localTarget
      ? 'Recovery can complete now. Rejection only works if it confirms first.'
      : 'The guardian can now complete recovery before the expiry time.');
  }
  return { start, active, scan: scanCard, reopen };
}
