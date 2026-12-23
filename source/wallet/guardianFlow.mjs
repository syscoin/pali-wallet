import { ZeroAddress, ZeroHash, formatEther, getAddress, parseEther } from 'ethers';
import { inclusionNotice } from './frameReceiptStatus.mjs';
import { guardianErc20, guardianToken } from './guardianToken.mjs';
import { GuardianFundingShortfall } from './nativeFrameFunding.mjs';
import { frozenQueue, guardianSession, guardianFee } from './guardianSession.mjs';
import { guardianPending, guardianReleaseEnd } from './guardianFrame.mjs';
import { guardianRescueScreens } from './guardianRescueScreens.mjs';

const action = (label, run, style = 'secondary') => ({ label, run, style });
const menu = (label, detail, run, icon) => ({ ...action(label, run, 'menu'), detail, icon });
const digest = (label, value) => ({ label, value, technical: true });
const row = (label, value, emphasis = false) => ({ label, value: String(value), emphasis });
const field = (id, label, value = '', numeric = false) => ({ id, label, value, numeric });
const person = (label, detail, run, selected = false) => ({ label, detail, run, selected });
const pendingAt = ({ state }) => guardianPending(state.guardian, state.timestamp);
const yes = value => value ? 'Yes' : 'No';
const when = value => new Date(Number(value) * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC');
function duration(n) {
  const seconds = BigInt(n);
  if (!seconds) return 'None';
  const [unit, label] = seconds % 3600n ? [1n, 'second'] : seconds % 86400n ? [3600n, 'hour'] : [86400n, 'day'];
  const value = seconds / unit;
  return value + ' ' + label + (value === 1n ? '' : 's');
}
const accountMode = dual => dual ? 'Protected' : 'Regular';
const completion = (dual, required, owner = 'Your owner key') => !required ? 'No spending key' :
  dual ? 'Either spending key' : owner;
const recoveryRows = (dual, required, owner = 'Your owner key', guardian = 'Your guardian') => [
  row('Who starts recovery?', guardian),
  row('Which key is needed after the wait?', completion(dual, required, owner), true),
  row('Who can stop recovery?', dual ? 'Both spending keys together' : owner, true),
];
const keyLoss = (dual, required) => !required ?
  'After the wait, your guardian can take control without a spending key, even if you lose ' + (dual ? 'both spending keys.' : 'your owner key.') :
  dual ? 'You can lose one spending key and still recover. If you lose both, recovery is impossible.' :
  'You need your owner key. If you lose it, your guardian cannot recover the account.';
const pauseSeconds = 7n * 86400n;
function pauseNotice(wait, window) {
  if (wait >= pauseSeconds) return 'If you freeze and start recovery together, spending resumes by the time recovery opens.';
  if (wait + window > pauseSeconds) return 'If both start together, you have ' + duration(pauseSeconds - wait) +
    ' to finish recovery before normal spending resumes.';
  return 'The freeze and recovery have separate deadlines. Neither extends the other.';
}
const hasProposal = state => !!state.recoveryState?.details;
const reviewNeeded = state => state.guardian.frozen || hasProposal(state);
const amount = n => formatEther(BigInt(n));
const feeLimit = n => amount(n) + ' SYS or zkSYS';
function balances({ balance, tankCredit }, home = false) {
  const rows = [row(home ? 'Balance' : 'Native balance', amount(balance) + ' SYS', home)];
  if (tankCredit != null) rows.push(row('Prepaid fee credit', amount(tankCredit) + ' zkSYS'));
  return rows;
}
function actionKind(s) {
  const t = s.release ?? s;
  if (t.kind !== 'setGuardianPolicy')
    return t.recoveryAction === 'execute' ? 'complete' : t.recoveryAction ?? t.kind;

  // A policy edit can also rearm the freeze. Only an unchanged policy uses the rearm review.
  const g = s.guardian;
  if (t.recovery !== g.recovery) {
    if (t.recovery === ZeroAddress) return 'remove';
    return g.recovery === ZeroAddress ? 'enable' : 'change';
  }
  return rearms(s) && ['delay', 'maxSingleFee', 'requireSpendingKey'].every(k => t[k] === g[k])
    ? 'rearm' : t.kind;
}
function actionName(s) {
  const label = names[actionKind(s)];
  return s.release && label ? 'Queue · ' + label : label;
}
const names = {
  setGuardianPolicy: 'Update protection', execute: 'Send', cancelProtected: 'Cancel request',
  deploy: 'Create recovery module', complete: 'Complete recovery', rearm: 'Rearm freeze',
  enable: 'Enable recovery', change: 'Change guardian', remove: 'Remove recovery', vote: 'Start recovery',
  freeze: 'Freeze account', replace: 'Replace frozen guardian', deployReplacement: 'Deploy replacement module',
  queueProtected: 'Queue request', approve: 'Approve and recover', retire: 'Remove guardian',
};
class InputError extends Error {}
function parseDuration(n, allowZero = false, seconds = false) {
  const pattern = seconds ? /^(0|[1-9][0-9]{0,14})$/ : /^(0|[1-9][0-9]{0,5})$/;
  if (!pattern.test(n) || (!allowZero && n === '0'))
    throw new InputError(seconds ? 'Enter the delay in whole seconds.' : 'Enter the delay in whole hours.');
  return BigInt(n) * (seconds ? 1n : 3600n);
}
function parseAmount(n) {
  if (!/^(0|[1-9][0-9]*)(\.[0-9]{1,18})?$/.test(n) || parseEther(n) <= 0n)
    throw new InputError('Enter a positive amount with up to 18 decimal places.');
  return parseEther(n);
}
function enrollmentRows(s) {
  return [
    row('Owner account', s.sender, true), row('Two spending keys', 'Yes'),
    ...(s.approverAddress ? [row('Approval account', s.approverAddress, true)] : []),
    row('Approval key commitment', s.approvalCommitment),
    row('Spending delay', duration(s.delay)), row('Single-key fee limit', feeLimit(s.maxSingleFee)),
    row('Recovery module', s.recovery === ZeroAddress ? 'None' : s.recovery),
    ...(s.recovery !== ZeroAddress ? recoveryRows(true, s.requireSpendingKey) : []),
  ];
}
const acceptanceNote = 'Confirmation is free and uses no signing slot. The owner still has to turn it on.';
function acceptanceRows(s, role) {
  const frozen = s.replacement || s.recoveryAction === 'replace';
  const prior = s.guardian?.recovery ?? ZeroAddress;
  return [
    row('Account', s.sender, true), row('Guardian', s.recoveryGuardian, true),
    row('Confirm with', role === 'owner' ? 'Guardian owner key' : 'Guardian approval key'),
    row('Change', frozen ? 'Replace guardian' : prior === ZeroAddress ? 'Install guardian' : 'Change guardian'),
    ...(frozen && s.freezeUntil ? [row('Replace before', when(s.freezeUntil), true)] : []),
    ...recoveryRows(s.protected, s.requireSpendingKey, 'Account owner key', 'Guardian'),
    row('Emergency freeze', s.protected ? 'Guardian · once for 7 days' : 'Unavailable'),
    ...(s.protected ? [row('Spending delay', duration(s.delay)), row('Recovery delay', duration(s.recoveryDelay))] : []),
    row('Total wait', duration(BigInt(s.delay) + BigInt(s.recoveryDelay))),
    row('Recovery window', duration(s.recoveryWindow)),
    row('Recovery module', s.recoveryModule), digest('Transaction digest', s.signingHash),
  ];
}
function rearms(s) {
  const t = s.release ?? s;
  return s.recoveryAction === 'replace' || (t.kind === 'setGuardianPolicy' && t.protected &&
    t.recovery !== ZeroAddress && BigInt(s.guardian?.freezeUntil ?? 0) > 0n);
}
function requestRows(s, result, handoff = false) {
  const t = s.release ?? s;
  const r = t.recoveryAction ? t : s;
  const rows = [row('Account', s.sender), row('Network', 'zkSYS · 5757')];
  const applied = !result || result.action === '0x1';
  if (t.recipient) rows.push(row('Amount', t.amount + ' ' + t.asset, true), row('Recipient', t.recipient, true));
  if (t.token) rows.push(row('Token contract', t.token));
  if (t.kind === 'setGuardianPolicy') {
    rows.push(row('Two spending keys', yes(t.protected), true));
    if (t.approverAddress) rows.push(row('Approval account', t.approverAddress, true));
    if (t.protected) rows.push(row('Approval key commitment', t.approvalCommitment),
      row('Spending delay', duration(t.delay)), row('Single-key fee limit', feeLimit(t.maxSingleFee)));
    if (!r.recoveryAction) rows.push(row('Recovery module', t.recovery === ZeroAddress ? 'None' : t.recovery));
    if (t.recovery !== ZeroAddress) {
      rows.push(...recoveryRows(t.protected, t.requireSpendingKey));
      if (r.recoveryDelay) {
        const wait = BigInt(t.delay) + BigInt(r.recoveryDelay);
        rows.push(row('Total wait', duration(wait)));
        if (t.protected) rows.push(row('One 7-day freeze', pauseNotice(wait, BigInt(r.recoveryWindow)), true));
      }
    }
  }
  if (applied && (t.kind === 'setGuardianPolicy' || r.recoveryAction === 'replace')) {
    if (s.guardian?.recovery && s.guardian.recovery !== ZeroAddress)
      rows.push(row(s.release ? 'On release' : 'Recovery change', 'Cancels any pending recovery.', true));
    if (rearms(s)) rows.push(row('Rearm freeze', 'The guardian gets another 7-day freeze.', true));
  }
  if (r.recoveryAction) {
    if (r.recoveryAccount !== s.sender) rows.push(row('Account in recovery', r.recoveryAccount));
    rows.push(row('Guardian', r.recoveryGuardian, true),
      row('Recovery delay', duration(r.recoveryDelay)), row('Recovery window', duration(r.recoveryWindow)),
      row('Recovery module', r.recoveryModule));
    if (r.previousGuardian) rows.push(row('Previous guardian', r.previousGuardian),
      row('Previous module', r.previousModule), row('Replace before', when(r.freezeUntil)));
  }
  if (r.proposal && r.proposal !== ZeroHash) rows.push(row('Proposal', r.proposal), row('New owner commitment', r.nextCommitment),
    row('New approval commitment', r.nextApproval === ZeroHash ? 'None' : r.nextApproval));
  if (r.recoveryAction === 'retire' && r.proposal === ZeroHash && BigInt(r.freezeUntil ?? 0))
    rows.push(row('Remove before', when(r.freezeUntil), true));
  const effect = s.release ? 'On release' : 'Effect';
  if (applied) {
    if (r.recoveryAction === 'retire') rows.push(row(effect, 'Remove this guardian and cancel any recovery or freeze', true));
    if (r.recoveryAction === 'approve' || r.recoveryAction === 'execute')
      rows.push(row(effect, 'The new keys take control and any queued payment is cleared.', true));
    if (r.recoveryAction === 'vote') rows.push(row(effect, 'Start the wait. Spending rules stay in place.', true));
    if (r.recoveryAction === 'freeze') {
      rows.push(row(effect, 'Pause spending for 7 days and clear the queue.', true));
      const hash = result ? !s.release && frozenQueue(result.receipt, r.recoveryAccount) : r.cancelledQueuedHash;
      if (hash && hash !== ZeroHash) rows.push(row(result ? 'Cancelled queued request' : 'Queued at review', hash));
    } else if (r.cancelledQueuedHash && r.cancelledQueuedHash !== ZeroHash) rows.push(row('Cancels queued request', r.cancelledQueuedHash));
  }
  if (BigInt(r.recoveryReadyAt ?? 0)) rows.push(row('Recovery opens', when(r.recoveryReadyAt)));
  if (BigInt(r.recoveryExpiresAt ?? 0)) rows.push(row('Recovery expires', when(r.recoveryExpiresAt)));
  if (applied && s.queuedHash) rows.push(row('Cancels', s.queuedHash));
  if (applied && s.release) rows.push(row('Waiting period', duration(s.delaySeconds)), digest('Release digest', t.signingHash),
    row('Combined fee limit', feeLimit(s.combinedFeeCap)));
  if (s.expiresAt && s.kind !== 'cancelProtected' && s.kind !== 'decideRecovery') rows.push(row('Release by', when(s.expiresAt)));
  if (handoff) return [...rows, digest('Transaction digest', s.signingHash)];
  if (result) rows.push(row('Fee paid', result.fee != null && result.paidAsset
    ? amount(result.fee) + ' ' + result.paidAsset : 'Not verified', true));
  else {
    const asset = s.estimatedFeeSource;
    rows.push(row('Estimated fee source', asset));
    if (s.reservation != null && (asset === 'SYS' || asset === 'zkSYS'))
      rows.push(row('Estimated fee reserve', amount(s.reservation) + ' ' + asset));
    rows.push(row('Maximum fee', feeLimit(s.maximumFee), true));
  }
  rows.push(row('Signing as', s.role === 'owner' ? 'Owner' : 'Approver'), digest('Transaction digest', s.signingHash));
  return rows;
}

// Only the controller holds signer capability and approval closures. A renderer
// can choose an action on its current page, never provide an envelope to sign.
export async function createGuardianFlow(access, storage, transport) {
  const { accounts, primary } = access;
  let closed = false, busy = false, canCompose = false, rev = 0, screen, reader, session, previousScan;
  let info = primary, approver = 'primary', account, origin;
  const open = (...args) => session.open(...args);
  const live = () => {
    if (closed) return false;
    try { access.check(); return true; } catch { return false; }
  };
  function check() {
    if (!live()) throw Error('Unlock Guardian again.');
  }
  const show = (title, page = {}) => {
    check();
    reader?.close();
    reader = undefined;
    screen = { title, actions: [], ...page };
    rev++;
  };
  function close() {
    if (closed) return;
    closed = true;
    reader?.close();
    session?.receiving.close();
    screen = account = session = previousScan = undefined;
    access.close();
  }
  function view() {
    check();
    const { back, createReader, scanned, retire, paymentAsset, ...visible } = screen;
    return JSON.parse(JSON.stringify({ rev, ...visible, ...(back && { back: true }) }));
  }
  function display(title, frames, back, notice) {
    show(title, { back, notice, display: { frames, label: title } });
  }
  function scan(title, instructions, createReader, scanned, back = home, scope = info.address, liveOnly, retire) {
    show(title, { back, createReader, scanned, retire,
      scan: { title, instructions, liveOnly, scope: [session.genesis,primary.address,scope,title].join('/') } });
  }
  async function accept(c) {
    if (!screen.createReader || typeof c.part !== 'string' || c.part.length > 920)
      throw Error('Invalid scan.');
    if (c.reset) {
      reader?.close();
      reader = undefined;
    }
    let value;
    if (!reader) {
      const state = { done: undefined };
      const input = screen.createReader(checked => { state.done = checked; });
      reader = { state, push: part => input.push(part), close: () => input.close() };
    }
    const step = reader;
    const part = await step.push(c.part);
    check();
    value = step.state.done;
    if (!value) return part;
    await screen.scanned(value);
    return view();
  }
  async function act(c) {
    check();
    if (busy || !Number.isSafeInteger(c?.rev) || c.rev !== rev ||
        (c.op === 'rescan' && !previousScan))
      throw Error('Guardian review changed.');
    const before = screen;
    const values = {};
    // The panel may reset a scanner while its last frame is in flight. Keep
    // that challenge until the next action accepts the transition out of it.
    if (!screen.scan && c.op !== 'rescan') previousScan?.retire?.();
    busy = true;
    try {
      if (c.op === 'compose') {
        if (!canCompose) return view();
        const { asset, recipient = '', amount = '' } = c;
        if ((asset !== 'SYS' && asset !== 'zkSYS') ||
            [recipient, amount].some(v => typeof v !== 'string' || v.length > 128))
          throw new InputError('Check the payment details.');
        if (amount) parseAmount(amount);
        send(asset, { recipient: recipient && addressInput(recipient), amount });
        return view();
      }
      if (c.op === 'scan') return await accept(c);
      if (c.op === 'rescan') show(previousScan.title, previousScan);
      else if (c.op === 'back' && screen.back) await screen.back();
      else {
        const entries = c.op === 'action' ? screen.actions : c.op === 'choice' ? screen.choices : null;
        if (!entries || !Number.isInteger(c.index) || !entries[c.index] || entries[c.index].disabled)
          throw Error('Select a visible action.');
        for (const f of screen.fields ?? []) {
          const v = f.accountPicker && c.values === undefined ? f.value : c.values?.[f.id];
          if (typeof v !== 'string' || v.length > 128) throw new InputError('Check the form values.');
          values[f.id] = v.trim();
        }
        await entries[c.index].run(values);
      }
    } catch (err) {
      check();
      if (err instanceof InputError || (err instanceof GuardianFundingShortfall && screen.fields)) {
        const fields = screen.fields?.map(f => ({
          ...f, value: typeof c.values?.[f.id] === 'string' ? c.values[f.id].slice(0,128) : f.value,
        }));
        show(screen.title, { ...screen, fields, error: err.message });
      } else if (err instanceof GuardianFundingShortfall) {
        show('Check your balance', { notice: err.message, back: backHome });
      } else if (err?.message === 'Choose a guardian with a spending delay shorter than the recovery window.') {
        show('Check the recovery window', { notice: err.message, back: backHome });
      } else if (err?.message === 'This recovery handoff is no longer available.' || err?.message === 'Recovery changed. Request a new code.') {
        show('Request changed', { notice: 'Ask for a new code and check the action again.', back: backHome });
      } else if (err?.message === 'Guardian recovery proposal no longer matches the protected account' ||
          err?.message === 'Recovery changed. Review the new keys again.') {
        show('Recovery changed', {
          notice: 'Check the current recovery request. If the replacement keys are out of date, prepare a new proposal on the receiving wallet after any pending request expires.',
          actions: [reload()],
        });
      } else if (err?.message === 'Guardian decision no longer available. Review the account again.') {
        show('Recovery changed', { notice: 'Check the current request and its deadline before deciding.', actions: [reload()] });
      } else if (err?.message?.startsWith('The approval account ')) {
        show('Confirm the approval account again', {
          notice: 'The account changed during setup. Enter its address again and request a new confirmation.',
          back: backHome, actions: [action('Choose approval key', keys, 'primary')],
        });
      } else if (err?.message === 'Guardian opening does not match the installed role: approver') {
        // Only unsigned form fields follow this reconnect. Back or lock drops the draft.
        const payment = approver === 'paired' && before.paymentAsset
          ? { sender: info.address, asset: before.paymentAsset, ...values } : undefined;
        show(approver === 'paired' ? 'Scan a fresh approval card' : 'Choose the enrolled approval key', {
          notice: approver === 'paired'
            ? 'The approval key has changed. Show a new card on the approval device, then scan it here.'
            : 'This key does not match the account. Select the original approval account or pair its device.',
          back: backHome, actions: [action('Choose approval key', () => keys({}, payment), 'primary')],
        });
      } else if (c.op === 'scan') {
        reader?.close(); reader = undefined;
        show(screen.title, { ...screen, error: 'This code does not match the current account or request.' });
      } else unavailable();
    } finally {
      canCompose = false;
      // A locally closed scanner can retire a final reply already in transit.
      // Restore only that scan, only at the new revision, before any other action.
      previousScan = !closed && c.op === 'scan' && before.scan && before !== screen ? before : undefined;
      busy = false;
    }
    return view();
  }
  const backHome = () => home();
  const reload = () => action('Refresh', backHome, 'link');
  const addressInput = value => {
    try {
      const to = getAddress(value);
      if (to !== ZeroAddress) return to;
    } catch {}
    throw new InputError('Enter a valid, nonzero address.');
  };
  const openAgain = () => action('Return to Guardian', backHome);
  function unavailable() {
    show('Check your account', {
      notice: 'Pali could not confirm the request. Check recent activity before trying again.',
      actions: [reload()],
    });
  }
  async function choose(title, selected, callback, back = backHome) {
    const people = await accounts.list();
    show(title, {
      back,
      choices: people.map(p => person(p.label, p.address, () => callback(p.id), selected === p.id)),
    });
  }
  const history = () => receipt(account);
  function sent(id, sender) {
    show('Transaction submitted', {
      rows: [row('Transaction hash', id)],
      notice: 'Check the receipt before taking the next step.',
      actions: [action('Check receipt', () => receipt(sender, id), 'primary'), openAgain()],
    });
  }
  function unavailableReceipt(owner, id, again, included) {
    const identity = [row('Owner account', owner), ...(id ? [row('Hash', id)] : [])];
    return show(included ? 'Included · Account state unverified' : 'Receipt unavailable', {
      back: backHome,
      rows: [...identity, ...(included ? [row('Application', included.action === '0x1' ? 'Succeeded' :
        included.action === '0x2' ? 'Skipped' : 'Reverted')] : [])],
      notice: included ? inclusionNotice(included) :
        'Pali couldn’t verify the receipt. Check again before taking any action.',
      actions: [action('Check again', again)],
    });
  }
  async function decisionReceipt(decision) {
    let sender;
    try {
      sender = await open(decision);
    } catch {
      return unavailableReceipt(decision.address, decision.id, () => decisionReceipt(decision));
    }
    return receipt(sender, decision.id);
  }
  async function receipt(sender, submittedId, fromHome = false, handoffDigest, resendFailed = false) {
    const owner = sender.info.address;
    let saved;
    try {
      saved = handoffDigest
        ? await sender.handoffReceipt(false, submittedId, handoffDigest)
        : await sender.lookup(submittedId, fromHome);
    } catch {
      check();
      saved = { unavailable: true };
    }
    if (!saved && !submittedId && !handoffDigest) return show('No saved transaction', { back: backHome });
    const id = saved?.id ?? submittedId;
    // Before the approver submits, the signing digest already identifies the
    // selected payment. Keep it across failed checks as well as successful ones.
    const selected = handoffDigest ?? (saved?.handoff ? saved.summary?.signingHash : undefined);
    const again = () => receipt(sender, id, false, selected);
    // Retry may have seen inclusion just before this read returned null.
    // Only a fresh user check can offer another resend.
    if (!saved || saved.unavailable || saved.inclusion || (resendFailed && !saved.result))
      return unavailableReceipt(owner, id, again, saved?.inclusion);
    const { result, summary } = saved;
    const canResend = !result && !saved.handoff && saved.currentAttempt === true;
    const success = result?.action === '0x1', skipped = result?.action === '0x2';
    show(!result ? 'No receipt yet' : success ? 'Transaction confirmed' : skipped ? 'Action skipped' : 'Action reverted', {
      back: backHome,
      rows: [row('Action', actionName(summary), true), ...(id ? [row('Hash', id)] : []), ...requestRows(summary, result)],
      notice: !result && saved.handoff ? 'Waiting for a verified receipt. Check the approval device for the submission status.' :
        canResend ? 'Resending uses exactly the signed bytes. It does not sign again.' :
        !result ? 'This transaction is no longer the current attempt for this account. You can still check its receipt.' :
        skipped ? 'The action was skipped. Fees and signing key rotations can still apply.' :
        !success ? 'The action failed. Fees and signing key rotations can still apply. Refresh before trying again.' :
        summary.recoveryAction === 'approve' ? 'Recovery complete. The new keys now control this account.' :
        summary.recoveryAction === 'retire' ? 'Guardian removed. Spending follows your account rules.' :
        summary.release ? (summary.release.recipient ? 'Request queued. No payment was sent.' : 'Request queued. No changes applied yet.') +
          ' Return to Guardian after the delay to approve it.' : undefined,
      actions: [action('Check again', again), ...(canResend ? [
        action('Resend signed transaction', async () => {
          try {
            await sender.retry(id);
          } catch {
            check();
            // Inclusion can win the race with resend. Recheck this hash, even if a newer attempt exists.
            return receipt(sender, id, false, undefined, true);
          }
          sent(id, sender);
        }),
      ] : [])],
    });
  }
  function approvalRoute(s) {
    const settings = 'Account settings → ';
    const help = 'Help someone else → ';
    switch (s.recoveryAction) {
      case undefined: return 'Scan request.';
      case 'retire': return 'Review recovery → Review owner request.';
      case 'replace': return 'Review replacement. Choose the new guardian first.';
      case 'enable':
        if (!s.protected) return settings + 'Review turning off protection. Match the recovery rule.';
        if (actionKind(s) === 'rearm') return settings + 'Rearm freeze.';
        return settings + 'Review recovery setup. Match the guardian, timing and spending rules.';
      case 'deploy': return settings + 'Review recovery setup. Match the guardian and timing.';
      case 'deployReplacement': return help + 'Review deployment for a frozen account. Enter the frozen account address.';
      case 'freeze': return help + 'Review as guardian. Scan their recovery card first.';
      case 'vote':
      case 'execute': return help + 'Review as guardian. Scan their recovery proposal first.';
      default: return 'the matching review.';
    }
  }
  function handoff(partial) {
    const { summary, paired } = partial;
    const next = !paired && summary.sender === info.address ? approverLabel() : undefined;
    show('Owner signed', {
      back: backHome,
      rows: [row('Action', actionName(summary), true), ...(next ? [row('Approval key', next)] : []),
        ...requestRows(summary, undefined, true)],
      notice: !paired ? 'Review and approve here with your second key. No scan needed.' :
        'On the approval device, open Approve for another account → Continue with saved owner. No return scan is needed.',
      actions: [!paired
        ? action('Review as approver', async () => review(await partial.second(), () => handoff(partial)), 'primary')
        : action('Show request QR', async () => display('Review on approval device', await partial.share(), () => handoff(partial),
          'Choose ' + approvalRoute(summary) + ' When prompted, scan until the review opens. Use Previous or Next to pause.'), 'primary')],
    });
  }
  function review(prepared, back = backHome, grant = prepared.grant) {
    const { summary: s } = prepared;
    if (!s) throw new InputError('The request is not ready.');
    const acceptance = prepared.acceptance;
    if (acceptance) {
      const { guardian, role, local, choices, approvalAccount } = acceptance;
      const finish = async record => {
        if (record) await acceptance.confirm(record.value);
        else await acceptance.confirm();
        review(prepared, back, grant);
      };
      const instruction = choices ? 'Choose the account with the guardian’s approval key or scan a confirmation from its paired device. ' :
        role === 'owner' ? 'On the guardian device, choose Recovery → Confirm guardian role. '
        : 'On the same device, choose Review with approval key. On a paired device, choose Approve for another account → Continue with saved owner → Help someone else → Confirm guardian role. ';
      const invite = () => show('Confirm guardian', {
        back, subtitle: 'zkSYS · 5757', badge: accountMode(s.protected),
        rows: [...acceptanceRows(s, role), ...(approvalAccount ? [row('Approval account', approvalAccount)] : [])],
        choices: choices?.map(p => person(p.label, p.address, async () => {
          if (!await p.select()) throw new InputError('This account does not hold the guardian’s approval key.');
          review(prepared, back, grant);
        })),
        notice: (local ? 'Confirm this role with ' + local + '. ' : instruction) + acceptanceNote,
        actions: [
          ...(local ? [action('Confirm guardian role', () => finish(), 'primary')] : []),
          action('Show guardian invite', async () => display('Guardian invitation', await acceptance.share(), invite,
            'Scan on the guardian device. Return here to scan its confirmation.'), local ? 'secondary' : 'primary'),
          action('Scan guardian confirmation', () => scan('Scan guardian confirmation',
            'Scan the confirmation from the guardian device.', done => acceptance.scan(done), finish, invite,
            [s.sender, guardian, role, s.signingHash].join('/'), true)),
        ],
      });
      return invite();
    }
    if (prepared.enrollment) {
      const proof = prepared.enrollment;
      const finish = async signature => {
        await proof.confirm(signature);
        review({ ...prepared, enrollment: undefined }, back);
      };
      const confirm = () => show('Confirm approval key', {
        back, rows: [...enrollmentRows(s), row('Approval key', approverLabel())],
        notice: proof.share ? 'On your approval device, choose Approve for another account → Continue with saved owner → Confirm protection. Scan the setup code, then return here.' :
          'Pali will check that your approval key can sign. This check is free and does not change your account.',
        actions: proof.share ? [
          action('Show setup QR', async () => display('Confirm protection', await proof.share(), confirm), 'primary'),
          action('Scan confirmation', () => scan('Scan confirmation', 'Scan the confirmation with your camera. If Pali locks, restart setup and get a new confirmation.',
            proof.scan, record => finish(record.value), confirm, info.address, true)),
        ] : [action('Confirm approval key', () => finish(), 'primary')],
      });
      return confirm();
    }
    const first = s.authorization === 'dual' && s.role === 'owner';
    const title = actionName(s);
    const rearm = !s.release && actionKind(s) === 'rearm';
    if (!title) throw Error('Unrecognized request.');
    show(title, {
      back, badge: 'Review', rows: requestRows(s),
      notice: rearm ? 'Both spending keys must agree to give the guardian another 7-day freeze. This cancels any pending recovery.' :
        s.kind === 'setGuardianPolicy' && s.protected && s.authorization === 'owner'
        ? 'Approval key confirmed. After this change, both keys will be needed to spend.' :
        first ? 'The approver must review this exact request before it can be sent.' :
        s.release ? 'This queues the request. Releasing it later requires a separate review.' :
        s.recoveryAction === 'retire' ? 'If recovery completes first, this action cannot undo it.' :
        s.recoveryAction === 'approve' ? 'Check the new keys with the receiving wallet. Your approval completes recovery in this transaction.' :
        s.recoveryAction === 'replace' ? 'Both spending keys will replace the guardian. Spending protection stays on.' :
        'Check the account, action and fee before signing.',
      actions: [action(rearm ? (first ? 'Approve rearm as owner' : 'Rearm and send') :
          first ? 'Sign as owner' : s.release ? 'Sign and queue' : 'Sign and send', async () => {
          let signed;
          try { signed = await prepared.authorize(grant); }
          catch (err) {
            if (prepared.kind !== 'request' || err?.message !== 'Guardian slot changed. Review again.') throw err;
            check();
            if (await account.submitted(s.signingHash)) return history();
            const companionOnly = s.role === 'approver' && !prepared.grant;
            return show('Check queued request', {
              back: companionOnly ? companion : backHome, rows: [row('Queued digest', s.signingHash)],
              notice: 'The signing state changed. Check recent activity and saved approvals. If the request was not sent, cancel with both keys and queue it again from the owner account.',
              actions: companionOnly ? [action('Back to approvals', companion)] :
                [action('Cancel request', cancel, 'danger')],
            });
          }
          if (signed.id) sent(signed.id, signed);
          else handoff(signed);
        }, 'primary')],
    });
  }
  function send(asset = 'SYS', draft = {}) {
    show('Send ' + asset, {
      back: backHome, paymentAsset: asset, subtitle: 'From zkSYS Frame ' + info.address,
      rows: balances(account.state),
      fields: [field('recipient', 'Recipient address', draft.recipient), field('amount', 'Amount in ' + asset, draft.amount, true)],
      actions: [
        action('Review payment', async values => {
          const recipient = addressInput(values.recipient);
          const value = parseAmount(values.amount);
          const target = asset === 'SYS' ? { target: recipient, value, data: '0x' } : {
            target: guardianToken.address, value: 0n,
            data: guardianErc20.encodeFunctionData('transfer', [recipient, value]),
          };
          review(await account.prepare({ action: { kind: 'execute', ...target } }), () => send(asset, values));
        }, 'primary'),
        action(asset === 'SYS' ? 'Send zkSYS instead' : 'Send SYS instead', () => send(asset === 'SYS' ? 'zkSYS' : 'SYS')),
      ],
    });
  }
  const cancel = async () => review(await account.prepare({action:{kind:'cancelProtected'}}));
  async function pending() {
    const previous = account.state.guardian.queuedHash;
    account = await open(info, undefined, approver);
    const g = account.state.guardian;
    if (g.frozen || !pendingAt(account) || g.queuedHash !== previous) return home();
    if (await account.submitted(g.queuedHash)) return history();
    const rows = [digest('Queued digest', g.queuedHash), row('Available', when(g.readyAt)),
      row('Release by', when(guardianReleaseEnd(g)))];
    let request, shortfall;
    try { request = await account.pending(); } catch (err) {
      check();
      if (err instanceof GuardianFundingShortfall) shortfall = err.message;
    }
    if (request?.summary) return request.summary.signingHash === g.queuedHash ? review(request) : home();
    if (request?.status === 'none' || request?.status === 'frozen') return home();
    const waiting = request?.status === 'waiting';
    show(waiting ? 'Waiting for the delay' : 'Check queued request', {
      back: backHome, rows,
      notice: waiting ? 'Both keys must approve after the delay. You can cancel together at any time before release.' :
        shortfall ?? 'This device could not match the exact request or its signing state. You can cancel with both keys and queue it again.',
      actions: [action('Check again', pending), action('Cancel request', cancel, 'danger')],
    });
  }

  const dual = () => account.state.guardian.approvalCommitment !== ZeroHash;
  function compareRecovery(back, protect = dual(), required = protect) {
    show('Recovery options', {
      back, badge: accountMode(protect), notice: keyLoss(protect, required),
      rows: [
        ...recoveryRows(protect, required),
        row('Can the guardian pause spending?', protect
          ? 'Once for 7 days. Starting recovery does not pause payments.'
          : 'No. Anyone with the owner key can spend during the wait.'),
      ],
      actions: [action(required ? 'Preview without a spending key' : 'Preview with a spending key',
        () => compareRecovery(back, protect, !required)), action('Back to setup', back, 'link')],
    });
  }
  function policy(protect, recovery = account.state.guardian.recovery, required = account.state.guardian.requireSpendingKey, context = account, paired = false, values = {}) {
    const { guardian: g } = context.state;
    // Editing only the fee must preserve delays that are not a whole number of hours.
    const delay = g.approvalCommitment === ZeroHash ? 48n * 3600n : g.delay;
    const seconds = delay % 3600n !== 0n;
    const fields = protect ? [
      field('delay', seconds ? 'Spending delay in seconds' : 'Spending delay in hours',
        values.delay ?? String(seconds ? delay : delay / 3600n), true),
      field('fee', 'Single-key fee limit (SYS or zkSYS)', values.fee ?? amount(g.maxSingleFee || guardianFee(context.state)), true),
    ] : [];
    const hasRecovery = recovery !== ZeroAddress;
    const resume = (v, choice = required) => policy(protect, recovery, choice, context, paired, v);
    show('Spending protection', {
      back: paired ? companion : backHome, fields, badge: accountMode(protect), rows: [
        row('Account', context.info.address), row('Second approval', protect ? 'Required' : 'Off', true),
        ...(protect ? [row('Approval key', paired ? 'This device' : approverLabel())] : []),
        ...(hasRecovery ? recoveryRows(protect, required) : [row('Recovery', 'Off')]),
      ],
      notice: hasRecovery ? keyLoss(protect, required) :
        protect ? 'Both keys authorize spending. Set the delay to 0 for immediate approval. The fee limit applies to requests made with one key.' :
        'The owner can spend alone. Any current approval and delay rules still apply to this change.',
      actions: [
        action('Review protection', async v => {
          const terms = {
            protected: protect, recovery, requireSpendingKey: hasRecovery && required,
            delay: protect ? parseDuration(v.delay, true, seconds) : 0n,
            maxSingleFee: protect ? parseAmount(v.fee) : 0n,
          };
          if (paired) return scanSetup(context, await context.recoveryPermission('enable', terms));
          review(await context.prepare(terms), () => resume(v));
        }, 'primary'),
        ...(hasRecovery ? [
          action(required ? 'Allow guardian-only recovery' : 'Require a spending key to recover', v => resume(v, !required)),
          action('Compare recovery options', v => compareRecovery(() => resume(v), protect, required), 'link'),
        ] : []),
      ],
    });
  }
  function approverLabel() {
    if (!selectionKnown && dual()) return 'Choose the enrolled account';
    return approver === 'paired' ? 'Another device' : approver === 'primary' ? 'Separate key in this account' : accountLabel;
  }
  let accountLabel, selectionKnown;
  async function selectKey(id, payment) {
    const local = id !== 'paired' && await accounts.describe(id);
    const chosen = await open(info, undefined, id);
    if (local && chosen.state.guardian.approvalCommitment !== ZeroHash) await chosen.showCard('approver');
    await session.save('approval/' + info.address, id);
    approver = id;
    selectionKnown = true;
    accountLabel = local?.label;
    account = chosen;
    return dual() || payment ? home(payment) : policy(true);
  }
  async function keys({ address = '' } = {}, payment) {
    const people = await accounts.list();
    const installed = dual();
    function expected(value) {
      if (installed || !value) return;
      const holder = addressInput(value);
      if (holder === info.address) throw new InputError('Use a local approval key or enter a different account to pair.');
      return holder;
    }
    async function invite({ address }) {
      const holder = expected(address);
      display('Show on owner device', (await account.showCard('owner')).frames, () => keys({ address }, payment),
        (holder ? 'The holder of ' + holder + ' must confirm setup. ' : '') +
        'On the other device, open Guardian, choose Approve for another account and scan this invitation.');
    }
    function receive({ address }) {
      const holder = expected(address);
      const again = () => keys({ address }, payment);
      scan('Pair approval key', 'Scan the approval card from the other device.',
        account.scanPair, pair => show('Check approval key', {
          back: again, rows: [row('Account', pair.summary.sender),
            ...(holder ? [row('Approval account', holder, true)] : []),
            row('Key commitment', pair.value.commitment, true)],
          notice: (holder ? 'The account holder must confirm setup with this separate approval key.' : 'Compare both screens.') +
            ' If someone else holds this key, you will need their help for every protected payment.',
          actions: [action('Use this key', async () => {
            await account.rememberPair(pair, holder);
            await selectKey('paired', payment);
          }, 'primary')],
        }), again, holder ? info.address + '/' + holder : info.address);
    }
    show('Approval key', {
      back: backHome,
      notice: installed ? 'Select the enrolled key in Pali or reconnect its device. This cannot change the key on-chain.' :
        'Every payment needs a second approval. Select a local account or enter a zkSYS address whose holder must confirm setup.',
      fields: installed ? [] : [{ ...field('address', 'Approval account', address), accountPicker: true, placeholder: 'Account name or zkSYS address' }],
      choices: people.map(p => person(p.id === 'primary' ? 'This account · separate key' : p.label,
        p.address, () => selectKey(p.id, payment), (!installed || selectionKnown) && approver === p.id)),
      actions: [
        ...(!installed ? [action('Use approval account', ({ address }) => {
          const holder = addressInput(address);
          const local = people.find(p => p.address === holder);
          return local ? selectKey(local.id) : invite({ address: holder });
        }, 'primary')] : []),
        menu('Show pairing QR', installed ? 'Reconnect the device with your approval key.' :
          'Enter the address again after locking. Leave it blank to pair by key only.', invite),
        menu('Scan approval card', 'Scan the code shown in return on the approval device.', receive),
      ],
    });
  }
  async function activate(original) {
    info = original;
    const saved = await session.read('approval/' + info.address);
    selectionKnown = !!saved;
    approver = saved ?? 'primary';
    if (approver !== 'paired') {
      try { accountLabel = (await accounts.describe(approver)).label; }
      catch { check(); accountLabel = 'Choose the enrolled account'; }
    }
    await home();
  }
  async function contact(onContact, back = backHome, address = '') {
    const { info: target, scanContact } = account;
    const people = await accounts.list();
    const chooseLocal = person => {
      if (person.address === target.address) throw new InputError('Choose a different account.');
      return onContact({ guardian: person.address, guardianBirth: person });
    };
    function receive({ address }) {
      const expected = address && addressInput(address);
      if (expected === target.address) throw new InputError('Choose a different account.');
      scan('Guardian contact', expected
        ? 'Ask the holder to confirm ' + expected + ' and show their Guardian QR.'
        : 'Ask the holder to show their Guardian QR.',
      scanContact, record => {
        if (expected && record.value.address !== expected) throw Error('Guardian address changed.');
        return onContact({ guardian: record.value.address });
      }, () => contact(onContact, back, address), expected ? target.address + '/' + expected : target.address);
    }
    show('Choose a guardian', {
      back,
      notice: 'Choose a different account you trust. Accounts in this wallet share your recovery phrase.',
      fields: [{ ...field('address', 'Recovery account', address), accountPicker: true, placeholder: 'Account name or zkSYS address' }],
      choices: people.map(p => person(p.label, p.address, () => chooseLocal(p))),
      actions: [
        action('Choose Pali account', ({ address }) => {
          const guardian = addressInput(address);
          const local = people.find(p => p.address === guardian);
          return local ? chooseLocal(local) : receive({ address: guardian });
        }, 'primary'),
        menu('Scan guardian QR', 'For another wallet, ask the holder to confirm the address and show their QR.', receive),
      ],
    });
  }
  function scanSetup(target, permission) {
    const immediate = permission.action.kind === 'decideRecovery';
    return receiveReview(target, !immediate && pendingAt(target) ? 'request' : 'plan', permission);
  }
  function configure(chosen, paired = false) {
    const g = account.state.guardian;
    const delay = g.recoveryDelay || 48n * 3600n;
    const window = g.recoveryWindow || 168n * 3600n;
    const seconds = !!(delay % 3600n || window % 3600n);
    const timing = (id, label, value) => field(id, label + (seconds ? ' in seconds' : ' in hours'),
      String(seconds ? value : value / 3600n), true);
    show('Recovery timing', {
      back: paired ? companion : recovery, rows: [row('Guardian', chosen.guardian, true)],
      fields: [timing('delay', 'Recovery delay', delay), timing('window', 'Execution window', window)],
      notice: 'A request leaves spending active. The recovery delay follows any spending delay. Finish within the execution window.',
      actions: [action('Check setup', async v => {
        const terms = { ...chosen, delay: parseDuration(v.delay, false, seconds), window: parseDuration(v.window, false, seconds) };
        const setup = paired ? await open(origin, terms) : await open(info, terms, approver);
        await setupRecovery(setup, paired);
      }, 'primary')],
    });
  }
  async function setupRecovery(target, paired = false) {
    const { deployed } = await target.recovery.inspect();
    if (deployed) {
      const protectedAccount = target.state.guardian.approvalCommitment !== ZeroHash;
      const g = target.state.guardian;
      return policy(protectedAccount, target.recovery.recovery,
        g.recovery === ZeroAddress ? protectedAccount : g.requireSpendingKey, target, paired);
    }
    show('Create recovery module', {
      back: paired ? companion : recovery,
      rows: [row('Guardian', target.stored.guardian, true), row('Recovery contract', target.recovery.recovery),
        row('Delay', duration(target.stored.delay)), row('Window', duration(target.stored.window))],
      notice: (target.state.guardian.approvalCommitment !== ZeroHash
        ? pauseNotice(target.state.guardian.delay + target.stored.delay, target.stored.window) + ' ' : '') +
        'Step 1 of 2. Your new guardian has no access yet. Once confirmed, ' +
        (paired ? 'choose Review recovery setup with the same guardian and timing.' :
          target.state.guardian.recovery !== ZeroAddress ? 'choose Change guardian again with the same account and timing.' :
          'return to Recovery and choose Continue setup.'),
      actions: [action('Review deployment', async () => {
        const permission = await target.recovery.prepare('deploy');
        if (paired) return scanSetup(target, permission);
        review(await target.prepare({}, permission), recovery);
      }, 'primary')],
    });
  }
  const rescue = (paired = false) => guardianRescueScreens({
    session, current: live, show, display, scan, row, action, home: paired ? companion : backHome, review,
    account, open, when, choose, info: paired ? origin : info, activate, approve: paired ? scanSetup : undefined,
  });
  function replacement() {
    return contact(async selected => {
      const target = await open(info, selected, approver);
      const { deployed } = await target.recovery.inspect();
      const { frozen, freezeUntil } = target.state.guardian;
      if (!frozen) return home();
      show('Replace guardian', {
        back: recovery, rows: [row('New guardian', selected.guardian), row('Replace before', when(freezeUntil))],
        notice: !deployed ? 'The new guardian must first deploy the module from their own account. Share this account address with them.' :
          'Both keys must agree before the freeze ends. This ends the freeze, cancels recovery and gives the new guardian one 7-day freeze.',
        actions: deployed ? [action('Review replacement', async () =>
          review(await target.prepare({}, await target.recoveryPermission('replace')), recovery), 'primary')] : [reload()],
      });
    }, recovery);
  }
  function deployForAnother(paired = false) {
    show('Deploy a replacement', {
      back: paired ? companion : recovery, fields: [field('account', 'Frozen account address')],
      notice: 'You pay to create the module. Both spending keys on the frozen account must still approve the change.',
      actions: [action('Review deployment', async v => {
        const permission = await account.recoveryPermission('deployReplacement', {account: addressInput(v.account)});
        if (paired) return scanSetup(account, permission);
        review(await account.prepare({}, permission), () => deployForAnother());
      }, 'primary')],
    });
  }
  async function rearm(target, paired = false) {
    const { recovery: address, delay, maxSingleFee, requireSpendingKey } = target.state.guardian;
    const terms = { protected: true, recovery: address, delay, maxSingleFee, requireSpendingKey };
    if (paired) return scanSetup(target, await target.recoveryPermission('enable', terms));
    review(await target.prepare(terms), recovery);
  }
  function confirmGuardian(target, role, back) {
    async function reviewInvite(invite, key) {
      const proof = await target.acceptGuardianInvite(invite, key);
      const s = proof.summary;
      const local = key === 'owner' && target.approver !== 'paired' && target.state.guardian.approvalCommitment !== ZeroHash;
      show('Confirm guardian role', {
        back, subtitle: 'zkSYS · 5757', badge: accountMode(s.protected), rows: acceptanceRows(s, s.role),
        notice: 'You’re accepting the guardian role for this account. ' + acceptanceNote,
        actions: [action('Accept guardian role', async () => {
          const title = 'Guardian confirmation';
          show(title, {
            back, display: { frames: await proof.confirm(), label: title },
            notice: local ? 'Have the account owner scan this confirmation first. Then review the same invitation with your approval key.' :
              'Ask the account owner to scan this confirmation to continue.',
            actions: local ? [action('Review with approval key', () => reviewInvite(invite, 'approver'), 'primary')] : [],
          });
        }, 'primary')],
      });
    }
    scan('Scan guardian invitation', 'Scan the invitation from the account owner. Review it before accepting.',
      target.scanGuardianInvite, record => reviewInvite(record.value, role), back, target.info.address + '/' + role);
  }
  async function recovery() {
    const g = account.state.guardian;
    const installed = g.recovery !== ZeroAddress;
    const editable = !g.frozen && !pendingAt(account);
    const actions = [];
    const decision = account.info.address === primary.address && await session.read('decisionReceipt');
    if (reviewNeeded(account.state)) actions.push(action('Review recovery', () => rescue().active(), 'primary'));
    if (g.frozen) actions.push(menu('Replace guardian', 'Both keys must approve before the freeze ends.', replacement));
    if (editable && !installed) {
      if (account.recovery) actions.push(action('Continue setup', () => setupRecovery(account), 'primary'));
      actions.push(menu('Set up recovery', 'Choose a trusted account in Pali or scan its QR code.',
        () => contact(configure, recovery)), action('Compare recovery options', () => compareRecovery(recovery), 'link'));
    }
    actions.push(menu('Recover or freeze an account', 'Use a recovery card or open a saved request.', () => rescue().start()));
    if (decision?.id) actions.push(menu('Recovery decision receipt', 'Check the result on the original account.',
      () => decisionReceipt(decision)));
    if (editable && installed) {
      if (dual() && g.freezeUntil) actions.push(menu('Rearm freeze', 'Give your guardian one more 7-day freeze. Both keys must approve. This cancels any pending recovery.', () => rearm(account)));
      actions.push(menu('Recovery rules', 'Choose whether a spending key is needed.', () => policy(dual())),
        menu('Change guardian', 'Choose a new recovery account.', () => contact(configure, recovery)));
    }
    actions.push(menu('Show my guardian QR', 'Share this address so someone can choose you as their guardian.',
      async () => account.state.deployed
        ? display('My guardian contact', await session.contact(info), recovery, 'Guardian address · ' + info.address)
        : show('Activate your account first', { back: recovery,
          notice: 'Complete a zkSYS transaction from this account before sharing a guardian QR code.' })));
    actions.push(menu('Confirm guardian role', 'Review an invitation to help another account recover.',
      () => confirmGuardian(account, 'owner', recovery)));
    if (editable) {
      actions.push(menu('Deploy for a frozen account', 'Prepare a replacement contract for another account.', () => deployForAnother()));
      if (installed) actions.push(action('Remove recovery', () => policy(dual(), ZeroAddress, false), 'danger'));
    }
    show('Recovery', {
      back: backHome, subtitle: 'zkSYS · 5757', badge: accountMode(dual()),
      rows: installed ? [
        ...recoveryRows(dual(), g.requireSpendingKey),
        row('Recovery timing', duration(g.delay + g.recoveryDelay) + ' to wait, then ' + duration(g.recoveryWindow) + ' to finish'),
        g.frozen ? row('Frozen until', when(g.freezeUntil), true) :
          row('Emergency freeze', !dual() ? 'Unavailable' : g.freezeUntil ? 'Used' : 'Once for 7 days'),
        row('Guardian', g.singleGuardian), row('Account', info.address),
      ] : [row('Account', info.address)],
      notice: g.frozen ? 'Spending resumes when the freeze ends. A recovery request has its own deadline.' :
        !editable ? 'Finish or cancel your queued request before changing recovery.' :
        !installed ? 'You can set up recovery here, even if spending protection is off.' :
        dual() && g.freezeUntil ? 'Your guardian cannot freeze again until both spending keys approve a reset.' :
        keyLoss(dual(), g.requireSpendingKey),
      actions,
    });
  }

  async function receiveReview(peer, kind, permission) {
    const scanPlan = done => {
      if (kind !== 'either') return peer.scanTransfer(kind, done, permission);
      // A queued payment releases as a request but cancels as a plan. Pin the reader on the first frame.
      let input;
      return {
        push(part) {
          input ??= peer.scanTransfer(part.startsWith('PG1:request:') ? 'request' : 'plan', done);
          return input.push(part);
        },
        close: () => input?.close(),
      };
    };
    scan(kind === 'request' ? 'Scan queued request' : 'Scan request',
      'Keep the owner’s code in view until the review opens. Check the request before signing.', scanPlan,
      async record => {
        check();
        if (!record.grant) throw Error('Scan the signed request.');
        const prepared = await peer.importTransfer(record, permission);
        if (record.grant.signingHash !== prepared.summary?.signingHash) throw Error('The request changed.');
        review(prepared, companion, record.grant);
      }, companion, origin.address);
  }
  async function companion() {
    const peer = await open(origin);
    check();
    account = peer;
    const g = peer.state.guardian;
    const enrolled = g.approvalCommitment !== ZeroHash;
    const requested = reviewNeeded(peer.state);
    const owner = origin.address;
    const short = address => address.slice(0, 8) + '…' + address.slice(-6);
    const identities = menu('Owner · ' + short(owner), 'This device · ' + short(primary.address),
      () => show('Paired accounts', {
        back: present, subtitle: 'zkSYS · 5757',
        rows: [row('Owner account', owner), row('This device', primary.address)],
      }), 'link');
    const actions = [identities];

    function present() {
      show(enrolled ? 'Approvals' : 'Set up approval', {
        back: backHome,
        subtitle: g.frozen ? 'Spending is frozen. Review recovery or replace the guardian.' :
          requested ? 'Your guardian requested recovery. Check the replacement keys and deadline.' :
          enrolled ? 'Scan the owner’s QR. You’ll review the details before sending.' :
          'Show your card to the owner, then scan their setup code.',
        actions,
      });
    }
    async function card() {
      const { frames, commitment } = await peer.showCard('approver');
      show('Approval card', {
        back: companion, display: { frames, label: 'Approval card' },
        rows: [row('Owner account', owner), row('Key commitment', commitment, true)],
        notice: 'Compare both values on the owner device before pairing.',
      });
    }
    function settings() {
      const items = [menu('Review recovery setup', 'Check the guardian and recovery rules.',
        () => contact(choice => configure(choice, true), companion))];
      if (g.recovery !== ZeroAddress) {
        if (g.freezeUntil) items.push(menu('Rearm freeze', 'Allow another emergency pause.', () => rearm(peer, true)));
        items.push(menu('Review turning off protection', 'Keep recovery with one spending key.',
          () => policy(false, g.recovery, g.requireSpendingKey, peer, true)));
      }
      show('Account settings', { back: present, actions: items });
    }
    function help() {
      const items = [menu('Confirm guardian role', 'Review an invitation from another account.',
        () => confirmGuardian(peer, 'approver', companion))];
      if (!g.frozen) items.push(
        menu('Review as guardian', 'Scan a recovery card or proposal.', () => rescue(true).scan()),
        menu('Review deployment for a frozen account', 'Prepare a replacement guardian.', () => deployForAnother(true)));
      show('Help someone else', { back: present, actions: items });
    }

    if (requested) actions.push(action('Review recovery', () => rescue(true).active(), 'primary'));
    if (g.frozen) actions.push(menu('Review replacement', 'Check the new guardian before approving.', () => contact(async choice => {
      const replacement = await open(origin, choice);
      await receiveReview(replacement, 'plan', await replacement.recoveryPermission('replace'));
    }, companion)));
    else if (enrolled) actions.push({
      ...action('Scan request', () => receiveReview(peer, pendingAt(peer) ? 'either' : 'plan'), requested ? 'secondary' : 'primary'),
      icon: 'device-approval',
    });
    if (enrolled) {
      actions.push(menu('Show approval card', undefined, card, 'qr'));
    } else if (!g.frozen) {
      actions.push({ ...action('Show approval card', card, requested ? 'secondary' : 'primary'), icon: 'qr' });
      actions.push(menu('Confirm protection', 'Scan the setup code from the owner.', () => scan('Scan setup QR',
        'Scan the owner’s setup code. If Pali locks, choose Continue with saved owner, then Confirm protection to review the code.', peer.scanEnrollment, async record => {
          const proof = await peer.confirmKey(record.value);
          const s = proof.summary;
          show('Confirm protection', {
            back: companion,
            rows: enrollmentRows(s),
            notice: 'Compare these settings with the owner device. Confirming proves this key can sign. It cannot move funds or change the account.',
            actions: [action('Confirm approval key', async () =>
              display('Approval confirmed', await proof.share(await proof.confirm()), companion,
                'Scan this confirmation on the owner device to continue.'), 'primary')],
          });
        }, companion, owner), 'scan'));
    }
    actions.push(menu('Recent transaction', undefined, history, 'clock'));
    if (enrolled && !g.frozen) actions.push(menu('Account settings', undefined, settings, 'settings'));
    if (enrolled) actions.push(menu('Help someone else', undefined, help, 'help'));
    present();
  }
  async function remote() {
    const next = await session.read('receiving-companion');
    async function connect() {
      const { address, initCodeHash, details } = next;
      if (!await session.confirmsApproval({ address, initCodeHash }, details)) return show('Recovery not confirmed', {
        back: remote, rows: [row('Account', address)],
        notice: 'The proposed keys are not active. If they have rotated, scan a new owner invitation.',
        actions: [action('Check again', connect, 'primary')],
      });
      show('Connect recovered account', {
        back: remote, rows: [row('Recovered account', address), row('Approval account', primary.address)],
        actions: [action('Use this account', async () => {
          if (!await session.confirmsApproval({ address, initCodeHash }, details)) return remote();
          origin = { address, initCodeHash };
          await session.save('companion', origin);
          await session.save('receiving-companion', null);
          return companion();
        }, 'primary')],
      });
    }
    const invite = () => scan('Scan owner invitation', 'Scan the pairing code shown on the owner device.',
      session.scanInvitation, pair => {
        const {sender: address, initCodeHash} = pair.summary;
        show('Check owner account', {
          back: remote, rows: [row('Owner', address, true), digest('Account code', initCodeHash)],
          actions: [action('Use this account', async () => {
            const owner = { address, initCodeHash };
            const recovered = next?.address === address && next.initCodeHash === initCodeHash &&
              await session.confirmsApproval(owner, next.details);
            await session.save('companion', owner);
            origin = owner;
            if (recovered) await session.save('receiving-companion', null);
            await companion();
          }, 'primary')],
        });
      }, remote);
    show('Approval device', {
      back: backHome,
      rows: origin ? [row('Saved owner', origin.address)] : [],
      actions: [...(origin ? [action('Continue with saved owner', companion, 'primary')] : []),
        ...(next ? [action('Check recovered account', connect)] : []), action('Scan owner invitation', invite)],
    });
  }
  function spending() {
    const g = account.state.guardian;
    const editable = !g.frozen && !pendingAt(account);
    const actions = [menu('Choose approval key', 'Use the enrolled key in Pali or pair its device.', keys)];
    if (editable) actions.push(menu('Edit protection', 'Change the delay and single-key fee limit.', () => policy(true)),
      action('Turn off protection', () => policy(false), 'danger'));
    show('Spending protection', {
      back: backHome, subtitle: 'zkSYS · 5757',
      rows: [row('Account', info.address), row('Approval key', approverLabel()),
        row('Spending delay', duration(g.delay)), row('Single-key fee limit', feeLimit(g.maxSingleFee))],
      notice: !editable ? 'You can reconnect your approval key. Changes to protection are paused.' :
        'Both keys must approve payments and changes to protection.',
      actions,
    });
  }
  async function home(payment) {
    check();
    account = await open(info, undefined, approver);
    const { state } = account;
    const g = state.guardian;
    const queued = pendingAt(account);
    const rows = [row('Account', info.address), ...balances(state, true)];
    const actions = [];
    const named = hasProposal(state);
    let prior;
    try {
      prior = await account.resumeGrant();
      const paired = !prior && await account.handoffReceipt();
      if (paired) rows.push(row('Paired request', paired.inclusion ? 'Included · Account state unverified' :
        paired.unavailable ? 'Receipt unavailable' : !paired.result ? 'Receipt pending' :
        paired.result.action === '0x1' ? 'Confirmed' : paired.result.action === '0x2' ? 'Action skipped' : 'Action reverted'));
      // Never skip the overview when a previous approval is outstanding or unreadable.
      const ready = !prior && (!paired || paired.result) && !g.frozen && !queued && !named;
      canCompose = !rev && ready;
      if (ready && payment?.sender === info.address && dual()) return send(payment.asset, payment);
    } catch { check(); }
    if (prior) actions.push(action('Continue approval', () => handoff(prior), 'primary'));
    if (!g.frozen) {
      if (queued) {
        rows.push(row('Release available', when(g.readyAt)), digest('Request', g.queuedHash));
        actions.push(action('Review queued request', pending, prior ? 'secondary' : 'primary'));
      } else actions.push(action('Send', () => send(), prior ? 'secondary' : 'primary'));
    }
    const clock = state.recoveryState;
    const recoveryEntry = menu('Recovery', g.recovery === ZeroAddress
      ? 'Set up a guardian or help another account.' : named ? 'Check the current request and recovery rules.' :
        'After the wait · ' + completion(dual(), g.requireSpendingKey), recovery);
    if (g.frozen) rows.push(row('Frozen until', when(g.freezeUntil), true));
    if (named) rows.push(row('Recovery opens', when(clock.readyAt)), row('Recovery expires', when(clock.expiresAt)));
    if (g.frozen || named)
      actions.push(action('Review recovery', () => rescue().active(), g.frozen && !prior ? 'primary' : 'secondary'));
    if (g.frozen) actions.push(recoveryEntry);
    if (dual()) actions.push(menu('Spending protection',
      g.delay ? 'Two keys · ' + duration(g.delay) + ' delay' : 'Two keys · No delay', spending));
    else if (!g.frozen && !queued) actions.push(menu('Protect spending', 'Require a second key to approve payments.', keys));
    if (!g.frozen) actions.push(recoveryEntry);
    actions.push(menu('Approve for another account', 'Use this device as the second key.', remote),
      menu('Recent transaction', 'Check the latest submission from this account.', () => receipt(account, undefined, true)));
    if (queued && !g.frozen) actions.push(action('Cancel request', cancel, 'danger'));
    actions.push(reload());
    if (info.address !== primary.address) actions.push(action('Back to my account', () => activate(primary)));
    show('Guardian', {
      subtitle: 'zkSYS · 5757',
      badge: g.frozen ? 'Frozen' : queued ? 'Queued' : dual() ? 'Protected' : 'One spending key',
      rows, actions,
      notice: named && state.timestamp >= clock.expiresAt ? 'Recovery expired. A fresh request is needed.' :
        g.frozen ? 'Spending resumes when the freeze ends. Both keys can remove or replace the guardian now.' :
        named ? 'Recovery requested. Your spending rules still apply. Check the proposed keys and deadline.' :
        prior ? 'A signed request is waiting for the second key.' : undefined,
    });
  }
  async function start() {
    if (!transport) return show('Guardian', {
      notice: 'Guardian will be available once Pali can verify the zkSYS deployment.',
    });
    try {
      session = await guardianSession({
        request: transport.request, accounts, current: live, verify: access.verify, vault: access.vault(storage),
      }, transport.genesis, live);
      origin = await session.read('companion');
      await activate(primary);
    } catch {
      show('Guardian unavailable', {
        notice: 'Could not verify your account on zkSYS. Check your connection and try again.',
        actions: [action('Try again', start, 'primary')],
      });
    }
  }
  await start();
  return { view, act, close };
}
