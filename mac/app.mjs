// The native part of Nexus on a Mac: building the menu bar app from its source, signing it with this Mac's own identity, and starting it at login.
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { accountFolder } from '../data-folder.mjs';
import { readSavedKey } from '../jev-use/credential.mjs';

const exec = promisify(execFile);
export const APP = '/Applications/Nexus.app', LABEL = 'app.nexus.harness', PROGRAM = join(APP, 'Contents/MacOS/Nexus');
const AGENT = join(homedir(), 'Library/LaunchAgents', LABEL + '.plist'), domain = `gui/${process.getuid?.()}`;
const signing = () => join(accountFolder(), 'signing.keychain-db');
const plist = value => `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">${xml(value)}</plist>\n`;
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
const xml = value => typeof value === 'boolean' ? `<${value}/>` : typeof value === 'number' ? `<integer>${value}</integer>` : typeof value === 'string' ? `<string>${escape(value)}</string>`
  : Array.isArray(value) ? `<array>${value.map(xml).join('')}</array>` : `<dict>${Object.entries(value).map(([key, item]) => `<key>${escape(key)}</key>${xml(item)}`).join('')}</dict>`;

/** Runs `security` commands through standard input, so no password or key is ever an argument other programs can see. */
export function security(commands) {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/security', ['-i'], { stdio: ['pipe', 'ignore', 'pipe'] });
    let said = '';
    child.stderr.on('data', data => { said += data; });
    child.on('error', reject).on('close', code => code === 0 && !/returned -?\d+|SecKeychain|error/i.test(said) ? resolve() : reject(new Error('macOS could not save this in the Keychain.')));
    child.stdin.end(commands.join('\n') + '\n');
  });
}
const quoted = text => '"' + text.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
export const saveKey = (alias, value) => security([`add-generic-password -U -a ${alias} -s Nexus -w ${quoted(value)}`]);

const identity = async () => /([0-9A-F]{40}) "/.exec((await exec('/usr/bin/security', ['find-identity', '-p', 'codesigning', signing()]).catch(() => ({ stdout: '' }))).stdout)?.[1];
/** One self-signed identity per Mac, made once. macOS ties the permissions of the app to it, so they survive every update. */
async function signingIdentity() {
  const password = readSavedKey('signing');
  if (password && existsSync(signing())) {
    await security([`unlock-keychain -p ${password} ${quoted(signing())}`]);
    const found = await identity();
    if (found) return found;
  }
  const work = await mkdtemp(join(tmpdir(), 'nexus-signing-')), secret = randomBytes(24).toString('hex'), file = name => join(work, name);
  try {
    await writeFile(file('request.cnf'), '[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=Nexus on this Mac\n[v3]\nbasicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,codeSigning\n');
    await writeFile(file('password'), secret, { mode: 0o600 });
    const openssl = args => exec('/usr/bin/openssl', args);
    await openssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', file('key.pem'), '-out', file('certificate.pem'), '-days', '7300', '-config', file('request.cnf')]);
    await openssl(['pkcs12', '-export', '-inkey', file('key.pem'), '-in', file('certificate.pem'), '-out', file('identity.p12'), '-passout', 'file:' + file('password')]);
    await rm(signing(), { force: true });
    const keychain = quoted(signing());
    await saveKey('signing', secret);
    await security([`create-keychain -p ${secret} ${keychain}`, `set-keychain-settings ${keychain}`, `unlock-keychain -p ${secret} ${keychain}`,
      `import ${quoted(file('identity.p12'))} -k ${keychain} -P ${secret} -T /usr/bin/codesign`, `set-key-partition-list -S apple-tool:,apple: -s -k ${secret} ${keychain}`]);
  } finally { await rm(work, { recursive: true, force: true }); }
  const made = await identity();
  if (!made) throw new Error('The signing identity for this Mac could not be made.');
  return made;
}

const sources = root => readdirSync(join(root, 'mac/Sources'), { recursive: true }).filter(name => name.endsWith('.swift')).sort().map(name => join(root, 'mac/Sources', name));
/** Names one build of the app. Nothing is compiled or replaced while it stays the same. */
export function appBuild(root) {
  const hash = createHash('sha256');
  for (const file of [...sources(root), join(root, 'mac/app.mjs'), join(root, 'mac/AppIcon.icns')]) hash.update(readFileSync(file));
  return hash.digest('hex').slice(0, 16);
}
export async function installedBuild() {
  const text = await readFile(join(APP, 'Contents/Info.plist'), 'utf8').catch(() => '');
  return /<key>NexusBuild<\/key><string>([0-9a-f]+)</.exec(text)?.[1];
}
/** Builds and signs the app in the data folder and returns its path. */
export async function buildApp(root) {
  const built = join(accountFolder(), 'staged', 'Nexus.app'), contents = join(built, 'Contents'), build = appBuild(root);
  await rm(built, { recursive: true, force: true });
  await mkdir(join(contents, 'MacOS'), { recursive: true });
  await mkdir(join(contents, 'Resources'));
  await cp(join(root, 'mac/AppIcon.icns'), join(contents, 'Resources/AppIcon.icns'));
  await writeFile(join(contents, 'Info.plist'), plist({ CFBundleIdentifier: LABEL, CFBundleName: 'Nexus', CFBundleDisplayName: 'Nexus', CFBundleExecutable: 'Nexus', CFBundlePackageType: 'APPL',
    CFBundleIconFile: 'AppIcon', CFBundleShortVersionString: '1.0', CFBundleVersion: String(parseInt(build.slice(0, 6), 16)), NexusBuild: build, LSUIElement: true, LSMinimumSystemVersion: '14.0',
    NSHighResolutionCapable: true, NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
    NSAppleEventsUsageDescription: 'Nexus controls other apps when you ask an agent to.' }));
  // Compiled on all cores and linked in a second step: in one step swiftc uses a single core, which takes four times as long.
  const objects = await mkdtemp(join(accountFolder(), 'staged', 'objects-')), target = ['-target', 'arm64-apple-macos14.0'];
  const swiftc = args => exec('/usr/bin/xcrun', ['swiftc', ...target, ...args], { cwd: objects, maxBuffer: 8 * 1024 * 1024 });
  await swiftc(['-O', '-swift-version', '6', '-enable-batch-mode', '-j' + availableParallelism(), '-module-name', 'Nexus', '-c', ...sources(root)])
    .then(async () => swiftc([...(await readdir(objects)).filter(name => name.endsWith('.o')), '-o', join(contents, 'MacOS/Nexus')]))
    .finally(() => rm(objects, { recursive: true, force: true }))
    .catch(error => { throw new Error('The Nexus app could not be built. ' + (/xcode-select|invalid active developer/.test(error.stderr) ? 'Install Apple\'s command line tools with xcode-select --install.' : String(error.stderr).slice(-600))); });
  await exec('/usr/bin/codesign', ['--force', '--sign', await signingIdentity(), '--keychain', signing(), '--identifier', LABEL, '--timestamp=none', built]);
  await exec('/usr/bin/codesign', ['--verify', '--strict', built]);
  return built;
}
/** Puts a built app in Applications and returns the path of the one it replaced. */
export async function replaceApp(built) {
  const previous = join(accountFolder(), 'staged', 'Previous') /* no .app: macOS would list it as another app */;
  await rm(previous, { recursive: true, force: true });
  const had = existsSync(APP);
  if (had) await rename(APP, previous);
  try { await rename(built, APP); } catch (error) { if (had) await rename(previous, APP); throw error; }
  return had ? previous : undefined;
}

const launchctl = (...args) => exec('/bin/launchctl', args);
export const appProcess = async () => Number(/\bpid = (\d+)/.exec((await launchctl('print', `${domain}/${LABEL}`).catch(() => ({ stdout: '' }))).stdout)?.[1]) || undefined;
/** Starts the app now and at every login. macOS starts it again after a crash, but not after Quit. */
export async function startAtLogin() {
  const text = plist({ Label: LABEL, ProgramArguments: [PROGRAM], AssociatedBundleIdentifiers: [LABEL], RunAtLoad: true, KeepAlive: { SuccessfulExit: false }, ThrottleInterval: 2,
    ProcessType: 'Interactive', LimitLoadToSessionType: 'Aqua' });
  if (await readFile(AGENT, 'utf8').catch(() => '') !== text) {
    await launchctl('bootout', `${domain}/${LABEL}`).catch(() => {});
    await mkdir(join(AGENT, '..'), { recursive: true });
    await writeFile(AGENT, text);
  }
  await launchctl('bootstrap', domain, AGENT).catch(() => {}); // already loaded
  await launchctl('kickstart', `${domain}/${LABEL}`);
}
/** Starts the service from the version `current` points at; the whole app only when the app itself changed. */
export async function restart(wholeApp) {
  const pid = await appProcess();
  if (pid && !wholeApp) process.kill(pid, 'SIGHUP');
  else if (pid) await launchctl('kickstart', '-k', `${domain}/${LABEL}`);
  else await startAtLogin();
}
