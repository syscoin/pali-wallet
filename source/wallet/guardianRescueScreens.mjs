import { ZeroAddress, ZeroHash, getAddress } from 'ethers';
import { recoveryOptions, recoveryProgress } from './guardianRecoveryState.mjs';
import { ownerCommitment } from '../../scripts/shrincs-dev/payment-frame.mjs';
import {
  checkGuardianHandoff, createGuardianRescueReader, currentGuardianCard,
  encodeGuardianHandoff, encodeGuardianRescue, matchesGuardianRescue, receivingOwner, prepareGuardianRescue,
} from './guardianRescue.mjs';

export function guardianRescueScreens({
  session, current, show, display, scan, row, action, home, review, account, open,
  when, choose, info, activate, approve,
}) {
  const { primary, accounts, base } = session;
  const live = () => { if (!current()) throw Error('Open recovery again.'); };
  const reader = done => createGuardianRescueReader(base, current, done);
  const keyRow = (label, value) => ({ ...row(label, value), technical: true });
  // The recipient reads an account or a request through the same scanner.
  // Select its decoder once, so fragments from two requests cannot mix.
  function incoming(done) {
    let decoder;
    return {
      push(text) {
        decoder ??= !approve && text.startsWith('PG1:receive:')
          ? session.receiving.reader(done) : createGuardianRescueReader(base, current, done, !approve);
        return decoder.push(text);
      },
      close() { decoder?.close(); },
    };
  }
  const scanCard = () => scan('Scan recovery card', 'Scan the recovery code from the other device.',
    incoming, input => input.confirm ? reviewInvitation(input) : preview(input), approve ? home : start, info.address);
  function reviewInvitation({ card, details, proposal, salt, confirm }) {
    const { address, initCodeHash } = card.info;
    async function accept(replacing) {
      const prior = await session.read('receiving-companion');
      if (prior && prior.proposal !== proposal && prior.proposal !== replacing) {
        return show('Replace pending approval?', {
          back: start,
          rows: [row('Previous account', prior.address), row('Previous proposal', prior.proposal),
            row('New account', address), row('New proposal', proposal)],
          notice: 'This replaces your saved setup. Your connected owner stays the same.',
          actions: [action('Replace and confirm', () => accept(prior.proposal), 'danger')],
        });
      }
      const frames = await confirm();
      await session.save('receiving-companion', { address, initCodeHash, details, proposal });
      show('Approval confirmed', {
        back: start, rows: [row('Proposal', proposal, true)],
        display: { frames, label: 'Approval confirmation' },
        notice: 'Scan on the receiving device and compare the proposal. After recovery, open Approve for another account before the first payment.',
      });
    }
    show('Confirm approval key', {
      back: start,
      notice: 'Match the code on the receiving device. This checks your key without starting recovery.',
      rows: [row('Pairing code', code(salt), true), row('Account to recover', address),
        row('Guardian', card.config.guardian), row('Approval account', primary.address),
        keyRow('New owner key', details.nextCommitment), keyRow('New approval key', details.nextApproval),
        row('Proposal', proposal)],
      actions: [action('Confirm approval key', () => accept(), 'primary')],
    });
  }
  const code = hash => hash.slice(2, 14).toUpperCase().match(/.{4}/g).join(' ');
  async function chooseReplacement(card, pair, state, back) {
    session.receiving.close();
    const local = accounts.get('primary');
    async function prepare(id) {
      const details = await prepareGuardianRescue(pair, local, accounts.get(id));
      return preview(await checked({ ...card, details }), undefined, { id });
    }
    if (state.guardian.approvalCommitment === ZeroHash) return prepare('primary');
    const again = () => chooseReplacement(card, pair, state, back);
    async function invite() {
      const request = await session.receiving.invite(card, state);
      function displayRequest() {
        show('Pair device', {
          back: again, rows: [row('Pairing code', code(request.salt), true)],
          notice: 'On the other device, choose Recovery → Recover or freeze an account → Scan recovery card.',
          display: { frames: request.frames, label: 'Approval invitation' },
          actions: [action('Scan confirmation', () => scan('Scan confirmation',
            'Scan the reply from the approval device. If either wallet locked, start again.',
            request.reader, async result => {
              const next = await checked({ ...card, details: result.details });
              await preview(next, undefined, result);
            }, displayRequest, request.salt, true, session.receiving.close), 'primary')],
        });
      }
      displayRequest();
    }
    show('Choose approval key', {
      back, rows: [row('Receiving account', primary.address)],
      notice: 'Use another device to keep approvals separate. Accounts in this wallet share your recovery phrase.',
      actions: [action('On another device', invite, 'primary'),
        action('In this wallet', () => choose('Approval account', undefined, prepare, again))],
    });
  }
  const frames = ({ info, config, details }) => encodeGuardianRescue(base, info, config, details);
  async function checked(input) {
    // Apply the same public birth and deployment checks to saved and scanned cards.
    if (!input.config) return currentGuardianCard(base, input.info, (await base.readAccount(input.info.address)).guardian);
    let card;
    await reader(value => { card = value; }).push(frames(input)[0]);
    return card;
  }
  async function save({ info, config, details, summary }, approval) {
    // Keep the verified device with its exact proposal, even if the wallet
    // closes before the shortcut is updated. Public cards omit this metadata.
    const key = 'rescue/' + info.address;
    if (details && !approval) {
      const prior = (await session.read(key))?.approval;
      if (prior?.proposal === summary.proposal) approval = prior;
    }
    await session.save(key, { info, config, details, ...(approval && { approval }) });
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
  // The on-chain request is sufficient even without a saved card or alert.
  async function active() {
    const target = await open(info, undefined, account.approver);
    const { guardian: g, recoveryState: clock } = target.state;
    if (!clock || (!clock.details && !g.frozen)) return home();
    return preview({
      info, config: target.stored, details: clock.details ?? undefined,
      summary: { recovery: g.recovery, proposal: clock.proposal, chainId: 5757n },
    }, target);
  }
  async function preview(card, localTarget, draft) {
    const { info: original, config, details, summary } = card;
    const address = original.address;
    const guardian = info.address === config?.guardian;
    if (approve && !guardian && !localTarget) throw Error('Scan a recovery card for this guardian.');
    const selected = config && { ...config, ...(guardian && info.initialOwner && { guardianBirth: info }) };
    const typed = card.kind === 'handoff';
    const target = localTarget ?? await open(original, selected, info.address === address ? account.approver : undefined);
    const refresh = localTarget ? active : () => preview(card, undefined, draft);
    const local = accounts.get('primary');
    const rows = [row('Account to recover', address, true)];
    const actions = [], transfers = [];
    const present = (notice, title = 'Review recovery') => {
      live();
      const next = [...actions];
      if (transfers.length) next.push(action('Continue on another device', () => transfers.length === 1
        ? transfers[0].run() : show('Choose an action', {
          back: refresh, rows: [rows[0]], actions: transfers,
          notice: 'Show a QR code for the selected action. Scanning opens a review without signing.',
        })));
      show(title, { back: approve || localTarget ? home : start, notice, rows, actions: [...next, action('Refresh', refresh)] });
    };
    const other = !localTarget && !approve && primary.address !== address;
    const fresh = other && !guardian;
    const eligible = async observed => {
      if (!other || !observed.deployed || observed.validator !== ZeroAddress ||
          observed.rotation < (details?.newRotation ?? 2n)) return false;
      // Opening a recovered address also needs to work while frozen. Current
      // spending rules and approver selection are checked separately at review.
      const key = await local.guardianOpening('owner', 0n, observed.rotation);
      return ownerCommitment(5757n, observed.rotation, key.salt, key.publicKey) === observed.commitment;
    };
    if (!typed && await eligible(target.state)) {
      rows.push(row('Current guardian', target.state.guardian.singleGuardian === ZeroAddress ? 'None' : target.state.guardian.singleGuardian));
      actions.push(action('Open recovered account', async () => {
        const current = await base.readAccount(address);
        if (!await eligible(current)) throw Error('Recovery changed.');
        await session.restoreApprover(original, current);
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
    const { state, installed, votes, readyAt, epoch } = await target.recovery.inspect(details, typed ? undefined : target);
    const clock = state.recoveryState;
    const progress = recoveryProgress(state);
    if (localTarget && (!clock || clock.epoch !== target.state.recoveryState.epoch ||
        clock.proposal !== summary.proposal)) return home();
    const g = state.guardian;
    const dual = g.approvalCommitment !== ZeroHash;
    if (!installed || !progress || g.recovery !== summary.recovery || (details && epoch !== details.epoch))
      throw Error('This recovery card is no longer active.');

    const options = recoveryOptions(state, details);
    const consentKey = options.owner && options.approver ? 'Either spending key' :
      options.approver ? 'The approval key' : 'The owner key';
    const receiving = !typed && fresh && details && options.available && await receivingOwner(details, local);

    async function request(kind, role, id = 'primary', origin = original) {
      live();
      const single = kind === 'approve';
      const spending = single || kind === 'retire';
      const sender = !spending ? await open(account.info, undefined, account.approver)
        : kind === 'retire' ? target : await open(origin, selected, id);
      const permission = spending
        ? await sender.recovery.prepare(kind, details, role)
        : await sender.recoveryPermission(kind, { account: address }, kind === 'freeze' ? undefined : details);
      if (permission.summary.recoveryModule !== summary.recovery ||
          (kind !== 'freeze' && permission.summary.proposal !== summary.proposal)) throw Error('Review the current proposal.');
      if (approve && !single) return approve(sender, permission);
      if (typed && !single && await sender.resumeGrant())
        return present('An owner signature is already saved. Return to Guardian and choose Continue approval.');
      const prepared = await sender.prepare({}, permission);
      if (typed) checkGuardianHandoff(card, await base.readAccount(address), kind);
      live();
      return review(prepared, refresh);
    }
    async function holds(role, id = 'primary') {
      const owner = role === 'owner';
      const rotation = owner ? state.rotation : g.approvalRotation;
      const key = await accounts.get(id).guardianOpening(role, 0n, rotation);
      return ownerCommitment(5757n, rotation, key.salt, key.publicKey) === (owner ? state.commitment : g.approvalCommitment);
    }
    const labels = {
      retire: details ? 'Reject and remove guardian' : 'Remove guardian and unfreeze',
      freeze: 'Freeze account', vote: 'Start recovery', approve: 'Approve and recover', execute: 'Complete recovery',
    };
    const chooseApproval = () => choose('Approval account', 'primary',
      async id => await holds('approver', id) ? request('approve', 'approver', id) :
        present('Choose the enrolled approval account or continue on its device.', typed ? 'Switch accounts' : undefined), refresh);
    // A typed scan must never become a general account card or offer a different action.
    if (typed) {
      const { kind } = card.handoff;
      checkGuardianHandoff(card, state);
      if (kind === 'approve') {
        if (options.owner && await holds('owner')) return request(kind, 'owner');
        if (options.approver && await holds('approver')) return request(kind, 'approver');
        if (options.approver) actions.push(action('Choose approval account', chooseApproval));
      } else if (kind === 'retire') {
        if (info.address === address && await holds('owner')) return request(kind);
      } else if (guardian) return request(kind);
      rows.push(row('Action', labels[kind]));
      offer(kind);
      return present(kind === 'approve'
        ? consentKey + ' can complete this request. Continue on a device with that key.'
        : 'Select the ' + (kind === 'retire' ? 'owner' : 'guardian') +
          ' account and scan again, or continue on its device.', 'Switch accounts');
    }
    async function withBirth(next) {
      if (original.initialOwner) return next(original);
      const confirm = ({ info: birth }) => {
        if (birth.address !== address || birth.initCodeHash !== original.initCodeHash)
          throw Error('Check the paired account.');
        return next(birth);
      };
      let found;
      try { found = await findCard(address); }
      catch {
        live();
        return show('Verify owner account', {
          back: refresh, rows: [row('Account', address)],
          notice: 'Scan the public account card or the proposal card. Pali needs it because the first transaction is unavailable.',
          actions: [action('Scan recovery card', () => scan('Scan recovery card',
            'Use the public card for this account. Pali will check the current request on zkSYS.',
            reader, confirm, refresh, address), 'primary'), action('Refresh', refresh)],
        });
      }
      return confirm(found);
    }
    function offer(kind) {
      const label = labels[kind];
      const detail = kind === 'retire' ? (dual ? 'Owner first, then the approval key' : 'Owner key') :
        kind === 'approve' ? consentKey : 'Guardian account';
      const send = () => withBirth(async info => {
        if (typed) checkGuardianHandoff(card, await base.readAccount(address), kind);
        live();
        const codes = encodeGuardianHandoff(base, { info, config, details: kind === 'freeze' ? undefined : details }, kind, state);
        display('Continue on another device', codes, refresh,
          label + ' · ' + detail + ' · ' + address + '. On the other device, open Recovery → Recover or freeze an account → Scan recovery card. Review before signing.');
      });
      const offerSend = receiving && kind === 'vote' ? () => saveProposal(undefined, send) : send;
      transfers.push({ ...action(label, offerSend, 'menu'), detail });
    }
    rows.push(row('Spending', g.frozen ? 'Frozen' : 'Active'));
    if (g.frozen) rows.push(row('Frozen until', when(g.freezeUntil), true));
    if (localTarget && progress.retirementOpen) {
      actions.push(action(approve ? 'Review owner request' : labels.retire,
        () => request('retire'), approve ? 'primary' : 'danger'));
      rows.push(row('To remove guardian', dual ? 'Both spending keys' : 'Owner key'));
    }
    if (progress.retirementOpen && (approve || !localTarget) && clock.proposal === (summary.proposal ?? ZeroHash))
      offer('retire');
    if (dual && !g.freezeUntil) {
      if (guardian) actions.push(action('Review freeze', () => request('freeze')));
      else offer('freeze');
    }
    if (!localTarget && !approve && !details && (await session.read('rescue/' + address))?.details?.epoch === epoch)
      actions.push(action('Open saved proposal', () => reopen(address)));
    if (!localTarget && clock.details && clock.proposal !== summary.proposal)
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
    const pending = clock.details && !progress.expired;
    const prepareKeys = () => actions.push(action('Prepare replacement keys',
      () => chooseReplacement(card, target.recovery, state, refresh), 'primary'));
    if (!details) {
      if (localTarget) return present('No recovery request is pending. Spending resumes when the freeze ends or you remove the guardian.');
      if (fresh && !pending) prepareKeys();
      if (pending) return present('Review the current request on zkSYS. Its deadline is separate from any freeze.');
      return present(guardian ? !dual ? 'Regular accounts cannot freeze spending. You need a proposal from the new account to start recovery.'
        : g.frozen ? 'This freeze cannot be extended.' : g.freezeUntil ? 'This freeze has been used. Both spending keys must rearm it.'
        : 'Freezing pauses spending for 7 days and clears the queue. It does not start recovery.'
        : fresh ? 'Use this account only if it is your chosen new wallet. Recovery keeps the same address.'
        : 'Open the chosen new Pali account and scan this account card there.');
    }
    rows.push(row('Proposal', summary.proposal, true), keyRow('New owner key', details.nextCommitment));
    if (dual) rows.push(keyRow('New approval key', details.nextApproval));
    async function saveProposal(confirmed, handoff) {
      // The shortcut and this account can each hold a different proposal.
      const prior = [];
      for (const id of new Set([address, await session.read('rescue')])) {
        const stored = id && await session.read('rescue/' + id);
        if (!stored?.details) continue;
        const old = (await checked(stored)).summary;
        if (old.proposal === summary.proposal) continue;
        prior.push(old);
      }
      const replacing = prior.map(x => x.proposal).join('/');
      if (replacing && replacing !== confirmed) return show('Replace saved proposal?', {
        back: refresh, rows: [...prior.flatMap(x => [row('Saved account', x.sender), row('Saved proposal', x.proposal)]),
          row('New account', address), row('New proposal', summary.proposal)],
        notice: 'Keep a copy of the previous proposal card. This changes the saved recovery on this device only.',
        actions: [action('Replace saved proposal', () => saveProposal(replacing, handoff), 'danger')],
      });
      const approval = receiving && !votes ? await session.confirmRescue(card, state, draft) : undefined;
      await save(card, approval);
      if (handoff) return handoff();
      if (!receiving) return start();
      display('Recovery proposal', frames(card), refresh, 'Keep a copy of this proposal card to reopen the account later. Compare it on each device before approving.');
    }
    if (pending && clock.proposal !== summary.proposal)
      return present('This card differs from the pending request. Review the current request before continuing.');
    if (votes) {
      if (clock.proposal !== summary.proposal) return present('This request is no longer current.');
      if (votes !== 1n || readyAt !== clock.readyAt) throw Error('Invalid recovery state.');
      rows.push(row('Recovery opens', when(readyAt)), row('Recovery expires', when(clock.expiresAt)));
      if (progress.expired) {
        if (fresh) prepareKeys();
        return present('This request expired. Prepare a new proposal on the receiving wallet.');
      }
    }
    if (!options.available || (receiving && !votes && !options.draft)) {
      if (fresh && !pending) prepareKeys();
      return present(pending
        ? 'The replacement keys are out of date. Wait for this request to expire, then prepare a new proposal on the receiving wallet.'
        : 'The replacement keys are out of date. Prepare a new proposal on the receiving wallet.');
    }
    let remoteApproval = false;
    if (receiving && !votes && dual) {
      const choice = await session.choiceFor(card, draft);
      remoteApproval = choice.id === 'paired';
      let selected;
      if (!remoteApproval) {
        if (choice.id === 'primary') selected = primary;
        else if (accounts.describe) {
          try { selected = await accounts.describe(choice.id); } catch { live(); }
        } else selected = (await accounts.list()).find(x => x.id === choice.id);
        if (!selected || !await matchesGuardianRescue(details, local, accounts.get(choice.id), receiving))
          return present('Open the wallet with the new approval account, or start again from the account card.');
      }
      rows.push(row('Approval account', remoteApproval ? 'Other device · confirmed' : selected.address));
    }
    if (!approve && !localTarget) actions.push(action(receiving ? 'Save and share proposal' : 'Save proposal', () => saveProposal(), receiving && !votes ? 'primary' : 'secondary'));
    if (!votes) {
      if (guardian) actions.push(action('Review recovery request', () => request('vote'), 'primary'));
      else offer('vote');
      if (receiving) {
        rows.push(row('Which key is needed after the wait?', g.requireSpendingKey ? consentKey : 'No spending key'));
        if (remoteApproval) return present('Match the proposal on both devices. Only the guardian can start recovery.');
        return present('Before sharing, Pali checks a local signature from ' + (dual ? 'each new key' : 'your new key') +
          '. This costs no fee and does not start recovery.');
      }
      return present('Compare the new keys with the receiving wallet. Starting recovery leaves spending and queued payments unchanged.');
    }
    if (progress.approvalOpen) {
      if (dual || !localTarget) offer('approve');
      if (approve && localTarget && options.approver) {
        if (!await holds('approver')) return present('This account lacks the current approval key. Choose Continue on another device. ' + consentKey + ' can complete this request.');
        actions.push(action('Use approval key', () => withBirth(birth => request('approve', 'approver', 'primary', birth))));
      } else if (!approve && !guardian && !receiving) {
        if (options.owner && await holds('owner')) actions.push(action('Review and recover', () => request('approve', 'owner')));
        else if (!dual && localTarget) offer('approve');
        if (options.approver && (!localTarget || target.approver !== 'paired'))
          actions.push(action('Use approval key', chooseApproval));
      }
      return present(consentKey +
        ' can complete recovery now. Approval immediately hands control to the new keys.');
    }
    if (!progress.completionOpen) return present(g.requireSpendingKey
      ? 'Wait until the time shown. ' + consentKey + ' must then approve before the request expires.'
      : 'After the wait, the guardian can complete recovery without a spending key.');
    if (guardian) actions.push(action('Review completion', () => request('execute'), 'primary'));
    else offer('execute');
    return present(localTarget ? 'The guardian can finish now. Rejection only works if it confirms first.' :
      'The guardian can complete recovery now, before the expiry time.');
  }
  return { start, active, scan: scanCard, reopen };
}
