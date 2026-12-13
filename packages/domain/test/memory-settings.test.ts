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

test('settings writes keep their exact action and UTF-8 revision bounds', () => {
  const save = { workspace, action: 'save', revision: snapshot.revision, limits: { ...limits, max_live: 100_000 } };
  assert.deepEqual(decodeSettingsRequest(save), save);
  assert.throws(() => decodeSettingsRequest({ ...save, revision: 'é'.repeat(65) }), TypeError);
  assert.throws(() => decodeSettingsRequest({ ...save, limits: { ...limits, max_live: 100_001 } }), TypeError);
});
