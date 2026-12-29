import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { parseStep, playwrightTool } from '../playwright-tool.js';

test('a step is checked before any browser opens', () => {
  assert.deepEqual(parseStep(['click', 'e5'])._, ['click', 'e5']);
  assert.throws(() => parseStep('click e5'), /list of texts/);
  assert.throws(() => parseStep(['clik', 'e5']), /Unknown command clik.*click/s);
  assert.throws(() => parseStep(['click', 'e5', '--nope']), /no option --nope/);
  for (const name of ['install', 'kill-all', 'delete-data', 'constructor']) assert.throws(() => parseStep([name]), /Unknown command/);
});

test('steps run in one browser, stop at the first error and leave nothing open', { timeout: 120_000, skip: !process.env.NEXUS_BROWSER_TEST && 'set NEXUS_BROWSER_TEST=1 on a computer with Chrome' }, async () => {
  const server = createServer((_, answer) => answer.setHeader('content-type', 'text/html').end('<title>Form</title><label>Name <input id=name></label><button onclick="out.textContent=\'Hello \'+document.querySelector(\'#name\').value">Greet</button><p id=out></p>'));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    const first = JSON.parse(await playwrightTool({ steps: [['goto', `http://127.0.0.1:${port}/`], ['fill', '#name', 'Ada'], ['click', 'button'], ['find', 'Hello Ada'], ['screenshot']] }));
    assert.equal(first.status, 'done', first.error); assert.equal(first.opened, true); assert.equal(first.steps, 5);
    assert.match(first.results[3].output, /Hello Ada/);
    const picture = /([\w.:-]+\.png)/.exec(first.results[4].output)![1]!;
    assert.ok(existsSync(join(first.output_folder, picture)), picture);
    const second = JSON.parse(await playwrightTool({ steps: [['eval', '() => document.title'], ['click', '#missing'], ['snapshot']] }));
    assert.equal(second.opened, false); assert.equal(second.status, 'error'); assert.equal(second.steps, 1);
    assert.match(second.error, /^Step 2 \(click\)/); assert.match(second.results[0].output, /Form/);
  } finally {
    await playwrightTool({ steps: [['close']] });
    server.close();
  }
  assert.deepEqual(JSON.parse(await playwrightTool({ steps: [['close']] })).results, []);
});
