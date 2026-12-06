import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import {
  screens,
  families,
  featureCoverage,
  getScreen,
  resolveDesignAction,
} from '../src/design/catalog.ts';

test('every source parity group has an explicitly mapped design surface', () => {
  const matrix = readFileSync(
    new URL('../design/PARITY_MATRIX.md', import.meta.url),
    'utf8'
  );
  const ids = [...matrix.matchAll(/^\| ([A-Z]\d{2}) \|/gm)].map((m) => m[1]!);
  assert.equal(ids.length, 40);
  assert.deepEqual(Object.keys(featureCoverage).sort(), ids.sort());
  for (const [id, targets] of Object.entries(featureCoverage)) {
    assert.ok(targets.length > 0, `${id} has no design surface`);
    for (const target of targets) assert.ok(getScreen(target));
  }
});
test('screen navigation is complete and every source-family entry resolves', () => {
  assert.equal(new Set(screens.map((s) => s.id)).size, screens.length);
  for (const family of families)
    assert.equal(getScreen(family.entry).family, family.id);
  for (const screen of screens) {
    assert.ok(screen.purpose.length > 20);
    assert.ok(screen.source.startsWith('source/'));
    for (const link of [
      screen.primary?.to,
      screen.secondary?.to,
      ...(screen.rows ?? []).map((r) => r.to),
    ])
      if (link) assert.ok(getScreen(link));
  }
});
test('the design never includes a usable private key or payment address', () => {
  const data = JSON.stringify(screens);
  assert.equal(/0x[0-9a-f]{40,64}/i.test(data), false);
  const phrase = getScreen('onboarding.phrase');
  assert.equal(phrase.fields, undefined);
});
test('critical journeys preserve source distinctions', () => {
  assert.equal(
    getScreen('onboarding.recover').primary?.to,
    'onboarding.recover-phrase'
  );
  assert.notEqual(
    getScreen('onboarding.recover').primary?.to,
    'onboarding.import'
  );
  assert.equal(
    getScreen('connections.proposal').primary?.to,
    'connections.session'
  );
  assert.match(getScreen('connections.batch').notice!.body, /does not undo/);
  assert.match(
    getScreen('transfer.unknown').notice!.body,
    /check the existing transaction/
  );
  assert.match(
    getScreen('accounts.import-key').notice!.body,
    /will not restore/
  );
});

test('shared authorizations retain their initiating operation and return path', () => {
  for (const sourceId of [
    'connections.transaction',
    'connections.batch',
    'sentry.service-review',
    'sentry.import-review',
    'activity.cancel-review',
  ]) {
    const source = getScreen(sourceId);
    const auth = getScreen(source.primary!.to);
    assert.equal(auth.authorization, true);
    assert.equal(auth.secondary!.to, sourceId);
    assert.ok(auth.rows!.some((row) => row.detail === source.title));
  }
  assert.match(
    getScreen(getScreen('connections.transaction').primary!.to).primary!.to,
    /connections.transaction/
  );
  assert.notEqual(
    getScreen('activity.cancel-review').rows!.find((r) => r.title === 'Action')!
      .detail,
    'Speed up'
  );
});


test('reviewed software transfers confirm without a password screen while external signers retain their approval', () => {
  for (const id of ['transfer.review', 'transfer.eth-review', 'transfer.btc-review', 'transfer.nevm-review', 'transfer.nft-review', 'transfer.psbt']) {
    const review = getScreen(id), approval = getScreen(review.primary!.to);
    assert.equal(approval.deviceConfirmation, true);
    assert.equal(approval.fields?.some((field) => field.secret || field.label === 'Wallet password') ?? false, false);
    assert.equal(resolveDesignAction(review.primary!.to, 'personal'), approval.primary!.to);
    assert.equal(resolveDesignAction(review.primary!.to, 'hardware'), approval.id);
    assert.equal(resolveDesignAction(review.primary!.to, 'smart'), approval.id);
  }
  const secret = getScreen('settings.phrase');
  assert.equal(resolveDesignAction(secret.primary!.to, 'personal'), secret.primary!.to);
});

test('mobile previews use public entry and OS approval without collecting an app password', () => {
  for (const screen of screens) {
    assert(!screen.fields?.some(field => /password|\bpin\b/i.test(field.label)), screen.id);
    if (screen.authorization) {
      assert.equal(
        screen.fields?.some((field) => field.secret) ?? false,
        false
      );
      assert.match(
        screen.description!,
        /biometrics or your system passcode/
      );
    }
  }
  for (const id of [
    'onboarding.password',
    'onboarding.unlock',
    'onboarding.recover-password',
  ])
    assert.equal(getScreen(id).fields, undefined);
  assert.equal(getScreen('onboarding.unlock').primary!.label, 'Open wallet');
  assert.equal(getScreen('onboarding.biometrics').secondary, undefined);
  assert.equal(
    getScreen('settings.device-auth').primary!.to,
    'settings.security'
  );
});
