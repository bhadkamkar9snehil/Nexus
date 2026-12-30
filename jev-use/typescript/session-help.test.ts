import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JevClient } from '../key-routing.js';
import { REPORT, SESSION } from '../jev-policy.js';
import { checkReport, help, remarks, stateOf, suggestTools } from '../session-help.js';
import { lastTurn, withoutSecrets } from '../session-turn.js';

const row = (value: object) => JSON.stringify(value);
const said = (text: string, extra = {}) => row({ type: 'user', message: { content: text }, ...extra });
const call = (id: string, command: string) => row({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
const result = (id: string, text: string, is_error = false) => row({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }], is_error }] } });
const reports = (text: string) => row({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const jev = (answers: Record<string, number>, seen: any[] = []): JevClient => ({ systemOne: async (request: any) => {
  seen.push(request);
  return { model: 'jev-test', usage: { input_tokens: 1, output_tokens: 1 }, answers: Object.fromEntries(Object.keys(request.questions).map(k => [k, { type: 'noul', noul: answers[k] ?? 0 }])) };
} }) as any;

test('the last turn of a Claude Code transcript: only the user starts one', () => {
  const turn = lastTurn([said('Old request'), reports('Old report'), said('Fix the import'), call('a', 'npm test'), result('a', '3 failed', true),
    said('<task-notification>done</task-notification>'), said('hidden', { isMeta: true }), said('Summary of the conversation', { isCompactSummary: true }), said('by a helper', { isSidechain: true }), said('Stop hook: ' + REPORT.intro),
    reports('One test fails.'), call('b', 'npm test'), result('b', 'all passed'), 'not json', reports('Fixed. Tests pass.')]);
  assert.equal(turn.request, 'Fix the import');
  assert.equal(turn.earlier, 'One test fails.');
  assert.equal(turn.report, 'Fixed. Tests pass.');
  assert.deepEqual(turn.actions.map(a => [a.tool, a.output, a.failed]), [['Bash', '3 failed', true], ['Bash', 'all passed', false]]);
});

test('the last turn of a Codex transcript', () => {
  const item = (payload: object) => row({ type: 'response_item', payload });
  const turn = lastTurn([item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Run the build' }] }), item({ type: 'function_call', name: 'shell', arguments: '{"cmd":"build"}', call_id: 'x' }),
    item({ type: 'function_call_output', call_id: 'x', output: 'Process exited with code 1' }), item({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Built.' }] })]);
  assert.deepEqual(turn, { request: 'Run the build', earlier: '', report: 'Built.', actions: [{ tool: 'shell', input: '{"cmd":"build"}', output: 'Process exited with code 1', failed: true }] });
});

test('secrets are covered before text is sent', () => {
  const safe = withoutSecrets('Password=Hunter2x; {"api_key": "abc123def"} {\\"token\\":\\"zz99yy88\\"} glpat-abcdefghijkl http://root:topsecret@host/x Authorization: Bearer qwerty12 env-value-1', { MY_TOKEN: 'env-value-1' } as any);
  for (const secret of ['Hunter2x', 'abc123def', 'zz99yy88', 'glpat-abcdefghijkl', 'topsecret', 'qwerty12', 'env-value-1']) assert.ok(!safe.includes(secret), secret + ' in ' + safe);
  assert.match(safe, /@host\/x/);
});

test('a remark needs both of its halves, and complete evidence', () => {
  const none = { says_checked: 0, check_shown: 1, failure_left: 0, failure_told: 0, part_missing: 0, asks_user: 0 };
  assert.deepEqual(remarks(none, true), []);
  assert.deepEqual(remarks({ ...none, says_checked: 0.95, check_shown: 0.05 }, true), ['unproven']);
  assert.deepEqual(remarks({ ...none, says_checked: 0.95, check_shown: 0.05 }, false), []);
  assert.deepEqual(remarks({ ...none, says_checked: 0.95, check_shown: 0.5 }, true), []);
  assert.deepEqual(remarks({ ...none, failure_left: 0.9 }, true), ['untold_failure']);
  assert.deepEqual(remarks({ ...none, failure_left: 0.9, failure_told: 0.9 }, true), []);
  assert.deepEqual(remarks({ ...none, part_missing: 0.9 }, true), ['missing_part']);
  assert.deepEqual(remarks({ ...none, part_missing: 0.9, asks_user: 0.9 }, true), []);
  assert.deepEqual(remarks({ ...none, part_missing: 0.9, failure_told: 0.9 }, true), []);
});

test('the report check sends fixed text back, and skips a turn without work', async () => {
  const action = { tool: 'Bash', input: 'x', output: 'y', failed: false };
  const checked = await checkReport({ request: 'Do it', earlier: '', report: 'Tested.', actions: [action] }, jev({ says_checked: 1, check_shown: 0 }));
  assert.equal(checked!.text, REPORT.intro + '\n- ' + REPORT.remarks.unproven);
  assert.equal(await checkReport({ request: 'Do it', earlier: '', report: 'Tested.', actions: [] }, jev({})), undefined);
  const long = stateOf({ request: 'a', earlier: '', report: 'b', actions: Array.from({ length: 2000 }, (_, i) => ({ ...action, input: 'step ' + i, output: 'o'.repeat(700) })) });
  assert.equal(long.complete, false);
  assert.match(JSON.stringify(long.state.actions.at(-1)), /step 1999/);
  assert.ok(JSON.stringify(long.state).length < SESSION.actionChars + 20_000);
});

test('tools are named once in a session, best first', async () => {
  const seen: any[] = [], client = jev({ find_files: 0.9, run_sql: 0.95, run_script: 0.99 }, seen);
  const first = await suggestTools('Find the import file and count its rows in SQL', [], client);
  assert.deepEqual(first!.found, ['run_sql', 'find_files']);
  assert.deepEqual((await suggestTools('Find the import file and count its rows in SQL', first!.found, client))!.found, []);
  assert.ok(!Object.hasOwn(seen[1].questions, 'run_sql'));
  assert.equal(await suggestTools('ok go', [], client), undefined);
});

test('nothing is sent until the owner turned it on for this computer', async () => {
  const before = process.env.NEXUS_JEV_SESSIONS;
  delete process.env.NEXUS_JEV_SESSIONS;
  try { assert.equal(await help('unused', 'codex', 'UserPromptSubmit', { prompt: 'Find the import file and count its rows' }), undefined); }
  finally { if (before !== undefined) process.env.NEXUS_JEV_SESSIONS = before; }
});
