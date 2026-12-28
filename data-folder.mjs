// Where Nexus keeps its data. Windows and source checkouts use the installation folder. On a Mac every installed version has its
// own folder, which an update replaces, so the data lives beside them in the user's Application Support folder.
import { homedir } from 'node:os';
import { join } from 'node:path';

const macData = () => join(homedir(), 'Library', 'Application Support', 'Nexus');
/** Whether this is a version the Mac app installed: <data>/versions/<version>. */
export const installedOnMac = root => /\/Application Support\/Nexus\/versions\/[^/]+\/?$/.test(String(root).replaceAll('\\', '/'));
/** Pairings, messages, settings and other private state. */
export const secretsFolder = root => process.env.NEXUS_DATA_DIR || (installedOnMac(root) ? macData() : join(root, 'secrets'));
export const peersFolder = root => process.env.NEXUS_PEERS_DIR || secretsFolder(root);
export const runsFile = root => process.env.NEXUS_DATA_DIR || installedOnMac(root) ? join(secretsFolder(root), 'runs.jsonl') : join(root, 'runs.jsonl');
/** State of this user account that does not belong to one installation, such as terminal sessions and locks. */
export const accountFolder = () => process.platform === 'win32' ? join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Nexus') : macData();
