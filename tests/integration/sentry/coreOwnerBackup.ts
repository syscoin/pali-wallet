import { readFileSync } from 'node:fs';

const vector = JSON.parse(
  readFileSync(
    new URL(
      '../../../scripts/shrincs-dev/sentry-owner-core-vector.json',
      import.meta.url
    ),
    'utf8'
  )
);
export const INITIAL_OWNER_RECORD = vector.backup;
export const DERIVED_OWNER_RECORD =
  vector.backup.slice(0, -8) + vector.retiredPathAndChecksum;
