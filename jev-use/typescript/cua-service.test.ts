import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { driverSocket, holdCuaService, startCuaService } from '../../cua-service.mjs';

test('the driver runs while someone holds the service, and is reached directly', { skip: process.platform === 'win32' }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'nxs-')), socket = join(folder, 'c.sock'), driver = join(folder, 'driver');
  // Through sh, because a first line with the path of Node breaks where that path has a space.
  await writeFile(driver, `#!/bin/sh\nexec "${process.execPath}" -e "require('node:net').createServer(c => c.on('error', () => {}).end('driver')).listen(process.argv.at(-1))" -- "$@"\n`, { mode: 0o755 });
  const service = await startCuaService({ driver, socket, unusedMs: 100 });
  try {
    const first = await holdCuaService(socket), second = await holdCuaService(socket);
    const answer = await new Promise(resolve => connect(driverSocket(socket)).once('data', data => resolve(String(data))));
    assert.equal(answer, 'driver');
    first.destroy();
    await sleep(300);
    assert.equal(service.running(), true, 'one holder is left');
    second.destroy();
    for (let i = 0; i < 30 && service.running(); i++) await sleep(100);
    assert.equal(service.running(), false);
  } finally { service.stop(); await rm(folder, { recursive: true, force: true }); }
});
