import assert from 'node:assert/strict';
import test from 'node:test';
import { eligibleControls, parseWindowState } from './native.js';
import { selectWindow } from '../window-selection.js';
// @ts-ignore: plain JavaScript shared with the service
import { mayControl } from '../../mac/control.mjs';

test('Nexus asks for control of an app only while macOS does not allow it', { skip: process.platform !== 'darwin' }, async () => {
  const asked: unknown[] = [];
  const reply = (allowed: boolean) => mayControl({ body: { pid: 42 } }, { run: async () => ({ stdout: JSON.stringify({ allowed, app: 'Example' }) }), ask: (...values: unknown[]) => asked.push(values) });
  assert.equal((await reply(true)).json.allowed, true);
  assert.deepEqual(asked, []);
  assert.deepEqual(await reply(false), { status: 200, json: { allowed: false, app: 'Example' } });
  assert.deepEqual(asked, [['control', { app: 'Example' }]]);
  assert.equal((await mayControl({ body: { pid: '42; rm' } })).status, 400);
});

test('a window on another desktop of the Mac can be used, a hidden helper window cannot', () => {
  const away = { app_name: 'TextEdit', is_on_screen: false, on_current_space: false, space_ids: [1] };
  assert.equal(selectWindow([{ ...away, title: 'note.txt', window_id: 1 }, { ...away, title: '', window_id: 2 }], 'TextEdit').window?.window_id, 1);
  assert.match(selectWindow([{ app_name: 'TextEdit', title: 'note.txt', is_on_screen: false }], 'TextEdit').error ?? '', /exactly one/);
});

test('a Mac window without bounds and an unnamed text area still offer the text field', () => {
  const frame = { x: 10, y: 10, w: 300, h: 200 };
  const state = { pid: 7, window_id: 9, elements_complete: true, elements: [
    { element_index: 0, role: 'AXWindow', label: 'note.txt', frame },
    { element_index: 1, parent_index: 0, role: 'AXTextArea', label: 'made-up text', value: 'made-up text', automation_id: 'First Text View', element_token: 't1', frame },
    { element_index: 2, parent_index: 0, role: 'AXTextArea', label: 'other', value: 'other', automation_id: '_NS:8', element_token: 't2', frame }] };
  const { controls } = eligibleControls(parseWindowState(state, 7, 9), 'macos');
  assert.deepEqual(controls.map(control => control.label), ['First Text View']);
});
