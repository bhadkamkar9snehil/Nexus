import { test } from 'node:test';
import assert from 'node:assert/strict';
import { byClock } from '../../auto-update.mjs';

test('the update check is due by the clock, also after the computer slept', () => {
  let time = 0, checks = 0;
  const tick = byClock(() => { checks++; }, { firstMs: 60, everyMs: 600, now: () => time });
  const at = (moment: number) => { time = moment; tick(); return checks; };
  assert.deepEqual([at(0), at(60), at(120), at(659), at(660)], [0, 1, 1, 1, 2]);
  assert.equal(at(50_000), 3, 'one check right after a long sleep');
  assert.equal(at(50_060), 3);
});
