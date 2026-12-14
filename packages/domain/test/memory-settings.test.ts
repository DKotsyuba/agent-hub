/** Bounds shared by the Hub server and browser when reading or editing settings. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeSettingsRequest, decodeSettingsSnapshot } from '../src/index.ts';

const workspace = 'canary';
const limits = { adds_per_hour: 1, mutations_per_hour: 2, adds_per_day: 3, max_live: 4, max_unverified: 5 };
const snapshot = {
  workspace, revision: 'é'.repeat(64), defaults: limits, base: limits, effective: limits, expires_at_ms: 8.64e15,
  usage: { ...limits, max_live: Number.MAX_SAFE_INTEGER, hour_release_ms: null, day_release_ms: 8.64e15 },
};

test('usage uses safe integers independently of the u32 limits and displayable times', () => {
  assert.deepEqual(decodeSettingsSnapshot(workspace, snapshot), snapshot);
  for (const invalid of [
    { ...snapshot, workspace: 'other' },
    { ...snapshot, revision: 'é'.repeat(65) },
    { ...snapshot, expires_at_ms: 8.64e15 + 1 },
    { ...snapshot, base: { ...limits, max_live: 2 ** 32 } },
    { ...snapshot, usage: { ...snapshot.usage, max_live: Number.MAX_SAFE_INTEGER + 1 } },
  ]) assert.throws(() => decodeSettingsSnapshot(workspace, invalid), TypeError);
});

test('the suspended mode flag is optional, boolean only and never inferred from a zero rate', () => {
  const suspended = { ...snapshot, effective: { ...limits, adds_per_hour: 0, mutations_per_hour: 0, adds_per_day: 0 }, migration_mode: true };
  assert.deepEqual(decodeSettingsSnapshot(workspace, suspended), suspended);
  // `false` means the ordinary mode and is returned as an omitted flag, like a legacy snapshot.
  assert.equal('migration_mode' in decodeSettingsSnapshot(workspace, { ...snapshot, migration_mode: false }), false);
  // The decoder does not turn a zero rate into a mode claim, and the flag does not require zero rates.
  const zero = decodeSettingsSnapshot(workspace, { ...snapshot, effective: { ...limits, adds_per_hour: 0 } });
  assert.equal(zero.migration_mode, undefined);
  assert.equal(zero.effective.adds_per_hour, 0);
  assert.equal(decodeSettingsSnapshot(workspace, { ...snapshot, migration_mode: true }).migration_mode, true);
  for (const invalid of [
    { ...snapshot, migration_mode: 'true' }, { ...snapshot, migration_mode: 1 }, { ...snapshot, migration_mode: null },
    { ...suspended, migration_mode: undefined, unknown: 1 }, { ...snapshot, mode: 'default' },
  ]) assert.throws(() => decodeSettingsSnapshot(workspace, invalid), TypeError);
});

test('settings writes keep their exact action and UTF-8 revision bounds', () => {
  const save = { workspace, action: 'save', revision: snapshot.revision, limits: { ...limits, max_live: 100_000 } };
  assert.deepEqual(decodeSettingsRequest(save), save);
  assert.throws(() => decodeSettingsRequest({ ...save, revision: 'é'.repeat(65) }), TypeError);
  assert.throws(() => decodeSettingsRequest({ ...save, limits: { ...limits, max_live: 100_001 } }), TypeError);
});
