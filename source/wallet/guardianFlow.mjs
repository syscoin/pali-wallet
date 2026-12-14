import { Interface, ZeroAddress, ZeroHash, formatEther, getAddress, parseEther } from 'ethers';
import { guardianSession, guardianFee, guardianToken } from './guardianSession.mjs';
import { guardianPending, guardianReleaseEnd } from './guardianFrame.mjs';
import { guardianRescueScreens } from './guardianRescueScreens.mjs';

const token = new Interface(['function transfer(address,uint256)']);
const action = (label, run, style = 'secondary') => ({ label, run, style });
const menu = (label, detail, run) => ({ ...action(label, run, 'menu'), detail });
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
function replacementWait(g, delay = g.delay) {
  const period = BigInt(g.recoveryDelay) + BigInt(g.recoveryWindow);
  return duration(BigInt(delay) > period ? delay : period);
}
const amount = n => formatEther(BigInt(n));
const feeLimit = n => amount(n) + ' SYS or zkSYS';
const nameOf = s => s.recoveryAction === 'execute' ? 'Complete recovery' : names[s.recoveryAction ?? s.kind];
const actionName = s => s.release ? 'Queue · ' + nameOf(s.release) : nameOf(s);
const names = {
  setGuardianPolicy: 'Update protection', execute: 'Send', cancelProtected: 'Cancel request',
  approveRecovery: 'Consent to recovery', deploy: 'Create recovery module',
  enable: 'Enable recovery', vote: 'Start recovery', consent: 'Consent to recovery',
  freeze: 'Freeze account', replace: 'Replace frozen guardian', deployReplacement: 'Deploy replacement module',
  queueProtected: 'Queue request', approve: 'Allow early recovery', retire: 'Remove guardian and unfreeze',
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
    row('Approval key commitment', s.approvalCommitment),
    row('Spending delay', duration(s.delay)), row('Single-key fee limit', feeLimit(s.maxSingleFee)),
    row('Recovery module', s.recovery === ZeroAddress ? 'None' : s.recovery),
    ...(s.recovery !== ZeroAddress ? [row('Spending key required to recover', yes(s.requireSpendingKey))] : []),
  ];
}
function requestRows(s, result) {
  const t = s.release ?? s;
  const r = t.recoveryAction ? t : s;
  const rows = [row('Account', s.sender), row('Network', 'zkSYS · 5757')];
  if (t.recipient) rows.push(row('Amount', t.amount + ' ' + t.asset, true), row('Recipient', t.recipient, true));
  if (t.token) rows.push(row('Token contract', t.token));
  if (t.kind === 'setGuardianPolicy') {
    rows.push(row('Two spending keys', yes(t.protected), true));
    if (t.protected) rows.push(row('Approval key commitment', t.approvalCommitment),
      row('Spending delay', duration(t.delay)), row('Single-key fee limit', feeLimit(t.maxSingleFee)));
    if (!r.recoveryAction) rows.push(row('Recovery module', t.recovery === ZeroAddress ? 'None' : t.recovery));
    if (t.recovery !== ZeroAddress) {
      rows.push(row('Spending key required to recover', yes(t.requireSpendingKey)));
      if (t.requireSpendingKey) rows.push(row('Key loss', t.protected
        ? 'Keep either spending key. Losing both prevents recovery.'
        : 'Losing the owner key prevents recovery.', true));
      else {
        rows.push(row('To stop recovery', t.protected ? 'Both spending keys' : 'Owner key', true));
        if (r.recoveryDelay) rows.push(row('Recovery without approval',
          'After ' + duration(BigInt(t.delay) + BigInt(r.recoveryDelay)) + ' from the request', true));
      }
      if (t.requireSpendingKey && r.recoveryAction === 'enable') rows.push(row('After a freeze', t.protected
        ? 'Both keys can replace the guardian after ' + replacementWait(r, t.delay)
        : 'Only completed recovery restores spending', true));
    }
  }
  if (r.recoveryAction) {
    if (r.recoveryAccount !== s.sender) rows.push(row('Account in recovery', r.recoveryAccount));
    rows.push(row('Guardian', r.recoveryGuardian, true),
      row('Recovery delay', duration(r.recoveryDelay)), row('Recovery window', duration(r.recoveryWindow)),
      digest('Recovery module', r.recoveryModule));
    if (r.previousGuardian) rows.push(row('Previous guardian', r.previousGuardian),
      row('Previous module', r.previousModule), row('Replacement available', when(r.replacementAt)));
  }
  if (r.proposal && r.proposal !== ZeroHash) rows.push(row('Proposal', r.proposal), row('New owner commitment', r.nextCommitment),
    row('New approval commitment', r.nextApproval === ZeroHash ? 'None' : r.nextApproval));
  if (r.recoveryAction === 'retire') rows.push(row('Effect', 'Cancel any recovery, remove this guardian and restore spending', true));
  if (r.recoveryAction === 'approve') rows.push(row('Effect', 'The new keys can take control immediately after approval', true));
  if (BigInt(r.recoveryReadyAt ?? 0)) rows.push(row(r.fallbackAt ? 'Guardian can finish alone' : 'Recovery available', when(r.recoveryReadyAt)));
  if (r.recoveryExpiresAt) rows.push(row('Recover by', when(r.recoveryExpiresAt)));
  if (s.queuedHash) rows.push(row('Cancels', s.queuedHash));
  if (s.release) rows.push(row('Waiting period', duration(s.delaySeconds)), digest('Release digest', t.signingHash),
    row('Combined fee limit', feeLimit(s.combinedFeeCap)));
  if (s.expiresAt && s.kind !== 'cancelProtected' && s.kind !== 'decideRecovery') rows.push(row('Release by', when(s.expiresAt)));
  if (result) rows.push(row('Fee paid', result.fee != null && result.paidAsset
    ? amount(result.fee) + ' ' + result.paidAsset : 'Not verified', true));
  else rows.push(row('Estimated fee source', s.estimatedFeeSource), row('Maximum fee', feeLimit(s.maximumFee), true));
  rows.push(row('Signing as', s.role === 'owner' ? 'Owner' : 'Approver'), digest('Transaction digest', s.signingHash));
  return rows;
}

// Only the controller holds signer capability and approval closures. A renderer
// can choose an action on its current page, never provide an envelope to sign.
export async function createGuardianFlow(access, storage, transport) {
  const { accounts, primary } = access;
  let closed = false, busy = false, rev = 0, screen, reader, session, previousScan;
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
    screen = account = session = previousScan = undefined;
    access.close();
  }
  function view() {
    check();
    const { back, createReader, scanned, ...visible } = screen;
    return JSON.parse(JSON.stringify({ rev, ...visible, ...(back && { back: true }) }));
  }
  function display(title, frames, back, notice) {
    show(title, { back, notice, display: { frames, label: title } });
  }
  function scan(title, instructions, createReader, scanned, back = home, scope = info.address, liveOnly) {
    show(title, { back, createReader, scanned,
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
    busy = true;
    try {
      if (c.op === 'scan') return await accept(c);
      if (c.op === 'rescan') show(previousScan.title, previousScan);
      else if (c.op === 'back' && screen.back) await screen.back();
      else {
        const entries = c.op === 'action' ? screen.actions : c.op === 'choice' ? screen.choices : null;
        if (!entries || !Number.isInteger(c.index) || !entries[c.index] || entries[c.index].disabled)
          throw Error('Select a visible action.');
        const values = {};
        for (const f of screen.fields ?? []) {
          const v = c.values?.[f.id];
          if (typeof v !== 'string' || v.length > 128) throw new InputError('Check the form values.');
          values[f.id] = v.trim();
        }
        await entries[c.index].run(values);
      }
    } catch (err) {
      check();
      if (err instanceof InputError) show(screen.title, { ...screen, fields: screen.fields?.map(f => ({ ...f, value: typeof c.values?.[f.id] === 'string' ? c.values[f.id].slice(0,128) : f.value })), error: err.message });
      else if (err?.message === 'Choose a guardian with a spending delay shorter than the recovery window.') {
        show('Check the recovery window', { notice: err.message, back: backHome });
      } else if (err?.message === 'Guardian decision no longer available. Review the frozen account again.') {
        show('Recovery changed', { notice: 'Check the current request and its deadline before deciding.', actions: [reload()] });
      } else if (approver === 'paired' && err?.message === 'Guardian opening does not match the installed role') {
        show('Scan a fresh approval card', {
          notice: 'The approval key has changed. Show a new card on the approval device, then scan it here.',
          back: backHome, actions: [action('Choose approval key', keys, 'primary')],
        });
      } else if (c.op === 'scan') {
        reader?.close(); reader = undefined;
        show(screen.title, { ...screen, error: 'This code does not match the current account or request.' });
      } else unavailable();
    } finally {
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
  async function receipt(sender, submittedId) {
    const saved = await sender.lookup(submittedId);
    if (!saved) return show('No saved transaction', { back: backHome });
    const { result, id, summary } = saved;
    const success = result?.action === '0x1';
    show(!result ? 'No receipt yet' : success ? 'Transaction confirmed' : 'Action reverted', {
      back: backHome,
      rows: [row('Action', actionName(summary), true), row('Hash', id), ...requestRows(summary, result)],
      notice: !result ? 'Resending uses exactly the signed bytes. It does not sign again.' :
        success && summary.release ? (summary.release.recipient ? 'Request queued. No payment was sent.' : 'Request queued. No changes applied yet.') +
          ' Return to Guardian after the delay to approve it.' : undefined,
      actions: [action('Check again', () => receipt(sender, id)), ...(!result ? [
        action('Resend signed transaction', async () => {
          await sender.retry(id);
          sent(id, sender);
        }),
      ] : [])],
    });
  }
  function handoff(partial) {
    const local = approver !== 'paired';
    show('Owner signed', {
      back: backHome, rows: [row('Action', actionName(partial.summary), true), ...requestRows(partial.summary)],
      notice: local ? 'Review again with your approval key before sending.' :
        'Scan the request on the approval device. After reviewing it there, scan the owner signature.',
      actions: [
        ...(local ? [action('Review as approver', async () => review(await partial.second(), () => handoff(partial)), 'primary')] : []),
        action('Show request QR', async () => display('Review on approval device', await partial.share(), () => handoff(partial)), local ? 'secondary' : 'primary'),
        action('Show signature QR', async () => display('Owner signature', await partial.showGrant(), () => handoff(partial),
          'Share only with the approval device after checking the transaction digest.')),
      ],
    });
  }
  function review(prepared, back = backHome, grant = prepared.grant) {
    const { summary: s } = prepared;
    if (!s) throw new InputError('The request is not ready.');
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
    const needGrant = s.authorization === 'dual' && s.role === 'approver' && !grant;
    const title = actionName(s);
    if (!title) throw Error('Unrecognized request.');
    show(title, {
      back, badge: 'Review', rows: requestRows(s),
      notice: s.kind === 'setGuardianPolicy' && s.protected && s.authorization === 'owner'
        ? 'Approval key confirmed. After this change, both keys will be needed to spend.' :
        first ? 'The approver must review this exact request before it can be sent.' :
        s.release ? 'This queues the request. Releasing it later requires a separate review.' :
        s.recoveryAction === 'retire' ? 'If recovery completes first, this action cannot undo it.' :
        s.recoveryAction === 'approve' ? 'Check the proposal and new keys with the receiving wallet. Approval ends the wait.' :
        s.recoveryAction === 'replace' ? 'Both spending keys will replace the guardian. Spending protection stays on.' :
        'Check the account, action and fee before signing.',
      actions: [needGrant ? action('Scan owner signature', () => scan('Owner signature',
        'Use the signature QR from the owner device.', prepared.scanGrant,
        record => review(prepared, back, record.value), () => review(prepared, back)), 'primary') :
        action(first ? 'Sign as owner' : s.release ? 'Sign and queue' : 'Sign and send', async () => {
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
  function send(asset = 'SYS') {
    show('Send ' + asset, {
      back: backHome, subtitle: 'From ' + info.address,
      fields: [field('recipient', 'Recipient address'), field('amount', 'Amount in ' + asset, '', true)],
      actions: [
        action('Review payment', async values => {
          const recipient = addressInput(values.recipient);
          const value = parseAmount(values.amount);
          const target = asset === 'SYS' ? { target: recipient, value, data: '0x' } : {
            target: guardianToken.address, value: 0n,
            data: token.encodeFunctionData('transfer', [recipient, value]),
          };
          review(await account.prepare({ action: { kind: 'execute', ...target } }), () => send(asset));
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
    let request;
    try { request = await account.pending(); } catch { check(); }
    if (request?.summary) return request.summary.signingHash === g.queuedHash ? review(request) : home();
    if (request?.status === 'none' || request?.status === 'frozen') return home();
    const waiting = request?.status === 'waiting';
    show(waiting ? 'Waiting for the delay' : 'Check queued request', {
      back: backHome, rows,
      notice: waiting ? 'Both keys must approve after the delay. You can cancel together at any time before release.' :
        'This device could not match the exact request or its signing state. You can cancel with both keys and queue it again.',
      actions: [action('Check again', pending), action('Cancel request', cancel, 'danger')],
    });
  }

  const dual = () => account.state.guardian.approvalCommitment !== ZeroHash;
  function policy(protect, recovery = account.state.guardian.recovery, consent = account.state.guardian.requireSpendingKey, context = account, paired = false, values = {}) {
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
    const roles = hasRecovery && consent ? (protect ? 'Guardian and either spending key' : 'Guardian and owner') : 'Guardian after a delay';
    show('Spending protection', {
      back: paired ? companion : backHome, fields, rows: [
        row('Account', context.info.address), row('Second approval', protect ? 'Required' : 'Off', true),
        ...(protect ? [row('Approval key', paired ? 'This device' : approverLabel())] : []),
        row('Recovery', hasRecovery ? roles : 'Off'),
      ],
      notice: hasRecovery && !consent
        ? 'Your guardian can take control without a spending key after the wait. ' + (protect
          ? 'After the spending delay, use both keys to reject before the recovery delay ends.'
          : 'Use your owner key to reject before the recovery delay ends.')
        : protect ? 'Both keys authorize spending. Set the delay to 0 for immediate approval. The fee limit applies to requests made with one key.' :
        hasRecovery ? 'Recovery requires your owner key. If you lose it, the guardian cannot restore access.' :
        'The owner can spend alone. Any current approval and delay rules still apply to this change.',
      actions: [
        action('Review protection', async v => {
          const terms = {
            protected: protect, recovery, requireSpendingKey: hasRecovery && consent,
            delay: protect ? parseDuration(v.delay, true, seconds) : 0n,
            maxSingleFee: protect ? parseAmount(v.fee) : 0n,
          };
          if (paired) return scanSetup(context, await context.recoveryPermission('enable', terms));
          review(await context.prepare(terms), () => policy(protect, recovery, consent, context, paired, v));
        }, 'primary'),
        ...(hasRecovery ? [action(consent ? 'Allow guardian-only recovery' : 'Require a spending key to recover',
          v => policy(protect, recovery, !consent, context, paired, v))] : []),
      ],
    });
  }
  function approverLabel() {
    return approver === 'paired' ? 'Another device' : approver === 'primary' ? 'Separate key in this account' : accountLabel;
  }
  let accountLabel;
  async function selectKey(id) {
    const local = id !== 'paired' && await accounts.describe(id);
    const chosen = await open(info, undefined, id);
    if (local && chosen.state.guardian.approvalCommitment !== ZeroHash) await chosen.showCard('approver');
    await session.save('approval/' + info.address, id);
    approver = id;
    accountLabel = local?.label;
    account = chosen;
    return dual() ? home() : policy(true);
  }
  async function keys() {
    const people = await accounts.list();
    const invite = async () => display('Show on owner device', (await account.showCard('owner')).frames, keys,
      'On the other device, open Guardian, choose Approve for another account and scan this invitation.');
    const receive = () => scan('Pair approval key', 'Scan the approval card from the other device.',
      account.scanPair, pair => show('Check approval key', {
        back: keys, rows: [row('Account', pair.summary.sender), row('Key commitment', pair.value.commitment, true)],
        notice: 'Compare the account and key commitment on both screens.',
        actions: [action('Use this key', async () => { await account.rememberPair(pair); await selectKey('paired'); }, 'primary')],
      }), keys);
    show('Approval key', {
      back: backHome,
      notice: dual() ? 'Choose the key already enrolled on this account. A choice here cannot change it on-chain.' :
        'Every payment will need a second approval. Choose a Pali account or pair a device with its own recovery phrase.',
      choices: people.map(p => person(p.id === 'primary' ? 'This account · separate key' : p.label,
        p.address, () => selectKey(p.id), approver === p.id)),
      actions: [action('Show pairing QR', invite), action('Scan approval card', receive)],
    });
  }
  async function activate(original) {
    info = original;
    approver = await session.read('approval/' + info.address) ?? 'primary';
    if (approver !== 'paired') {
      try { accountLabel = (await accounts.describe(approver)).label; }
      catch { check(); accountLabel = 'Choose the enrolled account'; }
    }
    await home();
  }
  function contact(onContact, back = backHome) {
    const { info: target, scanContact } = account;
    show('Choose a guardian', {
      back,
      notice: 'Choose a separate account you trust. Your guardian can immediately freeze spending. Accounts in this wallet share your recovery phrase.',
      actions: [
        action('Choose Pali account', () => choose('Recovery account', undefined, async id => {
          const person = await accounts.describe(id);
          if (person.address === target.address) throw new InputError('Choose a different account.');
          await onContact({ guardian: person.address, guardianBirth: person });
        }, () => contact(onContact, back))),
        action('Scan guardian QR', () => scan('Guardian contact', 'Scan the contact card on the guardian device.',
          scanContact, record => onContact({ guardian: record.value.address }), () => contact(onContact, back), target.address)),
      ],
    });
  }
  function scanSetup(target, permission) {
    return receiveReview(target, pendingAt(target) ? 'request' : 'plan', permission);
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
      notice: 'Recovery freezes spending. Choose how long to wait and how long you have to finish. If you allow recovery without a key, the spending delay runs first.',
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
      notice: 'Step 1 of 2. Your new guardian has no access yet. Once confirmed, ' +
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
    contact(async selected => {
      const target = await open(info, selected, approver);
      const { deployed } = await target.recovery.inspect();
      const { replacementAt } = target.state.guardian;
      const ready = target.state.timestamp >= replacementAt;
      show('Replace guardian', {
        back: recovery, rows: [row('New guardian', selected.guardian), row('Replacement available', when(replacementAt))],
        notice: !deployed ? 'The new guardian must first deploy the module from their own account. Share this account address with them.' :
          !ready ? 'Both keys can replace the guardian from the time shown. The current guardian stays in place until replacement succeeds.' :
          'Both spending keys must approve. The spending delay stays in place.',
        actions: deployed && ready ? [action('Review replacement', async () =>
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
  function recoveryRule(g) {
    if (g.recovery === ZeroAddress) return 'Off';
    if (!g.requireSpendingKey) return 'Guardian after a delay';
    return dual() ? 'Guardian and either spending key' : 'Guardian and owner';
  }
  async function recovery() {
    const g = account.state.guardian;
    const installed = g.recovery !== ZeroAddress;
    const editable = !g.frozen && !pendingAt(account);
    const actions = [];
    const consent = account.info.address === primary.address && await session.read('consentReceipt');
    if (g.frozen) actions.push(action('Review recovery', () => rescue().active(), 'primary'));
    if (g.frozen && g.requireSpendingKey && dual() && g.replacementAt) actions.push(menu('Replace guardian', 'Both spending keys must agree.', replacement));
    if (editable && !installed) {
      if (account.recovery) actions.push(action('Continue setup', () => setupRecovery(account), 'primary'));
      actions.push(menu('Set up recovery', 'Choose a trusted account in Pali or scan its QR code.',
        () => contact(configure, recovery)));
    }
    actions.push(menu('Recover or freeze an account', 'Use a recovery card or open a saved request.', () => rescue().start()));
    if (consent?.id) actions.push(menu(consent.recoveryAction === 'consent' ? 'Recovery consent receipt' : 'Recovery decision receipt', 'Check the result on the original account.',
      async () => receipt(await open(consent), consent.id)));
    if (editable && installed) actions.push(menu('Recovery rules', 'Choose whether a spending key is needed.',
      () => policy(dual())), menu('Change guardian', 'Choose a new recovery account.',
      () => contact(configure, recovery)));
    actions.push(menu('Show my guardian QR', 'Share this address so someone can choose you as their guardian.',
      async () => account.state.deployed
        ? display('My guardian contact', await session.contact(info), recovery, 'Guardian address · ' + info.address)
        : show('Activate your account first', { back: recovery,
          notice: 'Complete a zkSYS transaction from this account before sharing a guardian QR code.' })));
    if (editable) {
      actions.push(menu('Deploy for a frozen account', 'Prepare a replacement contract for another account.', () => deployForAnother()));
      if (installed) actions.push(action('Remove recovery', () => policy(dual(), ZeroAddress, false), 'danger'));
    }
    show('Recovery', {
      back: backHome, subtitle: 'zkSYS · 5757',
      rows: [row('Account', info.address), ...(installed ? [
        row('Guardian', g.singleGuardian), row('Who can recover', recoveryRule(g), true),
        row('Recovery delay', duration(g.recoveryDelay)), row('Time to complete', duration(g.recoveryWindow)),
        ...(!g.requireSpendingKey ? [
          row('Wait without approval', duration(g.delay + g.recoveryDelay)),
          row('To stop recovery', dual() ? 'Both spending keys' : 'Owner key'),
        ] : dual() ? [g.frozen && g.replacementAt ? row('Replacement available', when(g.replacementAt))
          : row('Wait to replace after a freeze', replacementWait(g))] : []),
      ] : [])],
      notice: g.frozen ? 'Spending is frozen. Check the recovery request before you act.' :
        !editable ? 'Finish or cancel your queued request before changing recovery.' :
        !installed ? 'You can set up recovery here, even if spending protection is off.' :
        g.requireSpendingKey ? dual() ? 'Keep at least one spending key to recover.' :
        'You need your owner key to recover. Losing it prevents recovery.' :
        'Your guardian can recover if you lose ' + (dual() ? 'both keys.' : 'your owner key.') +
          ' Keep a copy of the public account card.',
      actions,
    });
  }

  async function receiveReview(peer, kind, permission) {
    const scanPlan = done => peer.scanTransfer(kind, done, permission);
    scan(kind === 'request' ? 'Scan queued request' : 'Scan request',
      'Scan the owner’s request. You will check it before using the signature QR.', scanPlan,
      async record => {
        check();
        const prepared = await peer.importTransfer(record, permission);
        review(prepared, companion);
      }, companion, origin.address);
  }
  async function companion() {
    const peer = await open(origin);
    check();
    account = peer;
    const g = peer.state.guardian;
    const hasRequest = pendingAt(peer);
    const actions = [
      action('Show approval card', async () => {
        const { frames, commitment } = await peer.showCard('approver');
        show('Approval card', {
          back: companion, display: { frames, label: 'Approval card' },
          rows: [row('Owner account', origin.address), row('Key commitment', commitment, true)],
          notice: 'Compare both values on the owner device before pairing.',
        });
      }),
      action('Scan request', () => receiveReview(peer, 'plan'), 'primary'),
    ];
    if (!g.frozen && g.approvalCommitment === ZeroHash) {
      actions.push(action('Confirm protection', () => scan('Scan setup QR',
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
        }, companion, origin.address)));
    }
    if (hasRequest) actions.push(action('Scan queued request', () => receiveReview(peer, 'request')));
    if (!g.frozen && g.approvalCommitment !== ZeroHash) {
      if (g.recovery !== ZeroAddress) actions.push(action('Review turning off protection',
        () => policy(false, g.recovery, g.requireSpendingKey, peer, true)));
      actions.push(
        action('Review recovery setup', () => contact(choice => configure(choice, true), companion)),
        action('Review as guardian', () => rescue(true).scan()),
        action('Review deployment for a frozen account', () => deployForAnother(true)));
    }
    if (g.frozen) actions.push(action('Review recovery', () => rescue(true).active()));
    if (g.frozen && g.requireSpendingKey && g.replacementAt) actions.push(action('Review replacement', () => contact(async choice => {
      const replacement = await open(origin, choice);
      await receiveReview(replacement, 'plan', await replacement.recoveryPermission('replace'));
    }, companion)));
    actions.push(action('Recent transaction', history));
    show('Approve for another account', {
      back: backHome, rows: [row('Owner account', origin.address, true), row('Local account', primary.address)],
      notice: 'Scan the request first, then the owner signature. You decide whether to sign.',
      actions,
    });
  }
  function remote() {
    const invite = () => scan('Scan owner invitation', 'Scan the pairing code shown on the owner device.',
      session.scanInvitation, pair => {
        const {sender: address, initCodeHash} = pair.summary;
        show('Check owner account', {
          back: remote, rows: [row('Owner', address, true), digest('Account code', initCodeHash)],
          actions: [action('Use this account', async () => {
            origin = { address, initCodeHash };
            await session.save('companion', origin);
            await companion();
          }, 'primary')],
        });
      }, remote);
    show('Approval device', {
      back: backHome,
      rows: origin ? [row('Saved owner', origin.address)] : [],
      actions: [...(origin ? [action('Continue with saved owner', companion, 'primary')] : []),
        action('Scan owner invitation', invite)],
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
  async function home() {
    check();
    account = await open(info, undefined, approver);
    const { state } = account;
    const g = state.guardian;
    const queued = pendingAt(account);
    const rows = [row('Account', info.address), row('Balance', amount(state.balance) + ' SYS', true)];
    const actions = [];
    let prior;
    try { prior = await account.resumeGrant(); } catch { check(); }
    if (prior) actions.push(action('Continue approval', () => handoff(prior), 'primary'));
    if (!g.frozen) {
      if (queued) {
        rows.push(row('Release available', when(g.readyAt)), digest('Request', g.queuedHash));
        actions.push(action('Review queued request', pending, prior ? 'secondary' : 'primary'));
      } else actions.push(action('Send', () => send(), prior ? 'secondary' : 'primary'));
    }
    const recoveryEntry = menu('Recovery', g.recovery === ZeroAddress
      ? 'Set up a guardian or help another account.' : recoveryRule(g), recovery);
    if (g.frozen) {
      const clock = state.recoveryState;
      if (clock?.fallbackAt && clock.proposal !== clock.consent && state.timestamp < clock.fallbackAt)
        rows.push(row('Guardian can finish alone', when(clock.fallbackAt), true));
      else if (g.requireSpendingKey && g.replacementAt) rows.push(row('Replacement available', when(g.replacementAt), true));
      if (!prior) actions.push(action('Review recovery', () => rescue().active(), 'primary'));
      actions.push(recoveryEntry);
    }
    if (dual()) actions.push(menu('Spending protection',
      g.delay ? 'Two keys · ' + duration(g.delay) + ' delay' : 'Two keys · No delay', spending));
    else if (!g.frozen && !queued) actions.push(menu('Protect spending', 'Require a second key to approve payments.', keys));
    if (!g.frozen) actions.push(recoveryEntry);
    actions.push(menu('Approve for another account', 'Use this device as the second key.', remote),
      menu('Recent transaction', 'Check the latest submission from this account.', history));
    if (queued && !g.frozen) actions.push(action('Cancel request', cancel, 'danger'));
    actions.push(reload());
    if (info.address !== primary.address) actions.push(action('Back to my account', () => activate(primary)));
    show('Guardian', {
      subtitle: 'zkSYS · 5757',
      badge: g.frozen ? 'Frozen' : queued ? 'Queued' : dual() ? 'Protected' : 'One spending key',
      rows, actions,
      notice: g.frozen ? !g.requireSpendingKey
        ? 'Spending is frozen. Check the recovery request and your options.'
        : g.replacementAt ? 'Spending stays frozen until recovery completes or both keys replace the guardian.'
        : 'Only completed recovery restores spending.' :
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
