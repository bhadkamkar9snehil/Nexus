// Desktop control on a Mac. A program that wants the Cua driver connects to `socket`, waits for one byte that says the driver runs,
// keeps that connection while it needs the driver and talks to the driver itself on driverSocket(): pictures come through shared
// memory that only a direct connection can pass on. The driver stops a minute after the last such connection closed. As a child of the Nexus app it uses the app's Accessibility and Screen Recording permissions, so they are given once.
import { spawn } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const START_MS = 15_000, UNUSED_MS = 60_000;
const reach = path => new Promise((resolve, reject) => {
  const socket = connect(path, () => { socket.removeAllListeners('error'); resolve(socket); }).once('error', reject);
});

export const driverSocket = socket => socket.replace(/\.sock$/, '-driver.sock');
/** Starts the driver if needed and keeps it running until the returned connection is closed. */
export async function holdCuaService(socket) {
  const held = await reach(socket);
  await new Promise((resolve, reject) => held.once('data', resolve).once('error', reject).once('close', () => reject(new Error('The desktop driver did not start'))));
  return held;
}

export async function startCuaService({ driver, socket, log = () => {}, unusedMs = UNUSED_MS }) {
  const inner = driverSocket(socket);
  let child, starting, open = 0, timer;
  async function start() {
    await rm(inner, { force: true });
    const started = child = spawn(driver, ['serve', '--embedded', '--socket', inner], { stdio: ['ignore', 'ignore', 'pipe'] });
    let said = '';
    started.stderr.on('data', data => { said = (said + data).slice(-600); });
    started.on('error', error => { said = error.message; });
    started.once('close', () => { if (child === started) child = starting = undefined; });
    for (const until = Date.now() + START_MS; Date.now() < until && child === started; await sleep(50)) {
      const client = await reach(inner).catch(() => null);
      if (client) { client.destroy(); return; }
    }
    started.kill();
    throw new Error('The desktop driver did not start. ' + said.trim());
  }
  const running = () => starting ??= start().catch(error => { starting = undefined; throw error; });
  const release = () => {
    if (--open) return;
    timer = setTimeout(() => { child?.kill(); child = starting = undefined; }, unusedMs).unref();
  };
  await mkdir(dirname(socket), { recursive: true });
  await rm(socket, { force: true });
  const server = createServer(async client => {
    clearTimeout(timer); open++;
    client.once('close', release).on('error', () => {}).resume();
    try {
      await running();
      child?.once('close', () => client.destroy());
      client.write('1');
    } catch (error) { log(error.message); client.destroy(); }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(socket, resolve));
  const stop = () => { clearTimeout(timer); server.close(); child?.kill(); };
  process.once('exit', () => child?.kill());
  return { stop, running: () => Boolean(child) };
}
