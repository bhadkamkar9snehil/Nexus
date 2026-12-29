import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveToolKey } from '../key-routing.js';

test('tool mappings share aliases, fall back to default, and reject invalid configuration', () => {
  const keys: Record<string, string> = { team: 'team-key', other: 'other-key' };
  const load = (alias: string) => keys[alias];
  const mapping = { browse_website: 'team', operate_app: 'team', judge_result: 'other' };
  assert.equal(resolveToolKey('browse_website', mapping, 'default-key', load), 'team-key');
  assert.equal(resolveToolKey('operate_app', mapping, 'default-key', load), 'team-key');
  assert.equal(resolveToolKey('judge_result', mapping, 'default-key', load), 'other-key');
  assert.equal(resolveToolKey('rank_results', mapping, 'default-key', load), 'default-key');
  assert.throws(() => resolveToolKey('browse_website', { browse_website: '../bad' }, 'default-key', load));
  assert.throws(() => resolveToolKey('browse_website', { browse_website: 'missing' }, 'default-key', load));
});
