// Made-up commands and tools.
const now = Date.now(), minute = 60_000, hour = 60 * minute, iso = ms => new Date(now + ms).toISOString();
const task = (n, state, extra = {}) => ({ taskId: 'task-' + n + '-0f3a9c2e7b1d4e6f', owner: 'local', client: n % 2 ? 'claude-code' : 'codex-mcp-client', device: 'my-mac', type: n % 3 ? 'run_script' : 'start_process', traceId: 'trace' + n, createdAt: now - n * 7 * minute, updatedAt: now - n * 6 * minute, state, exitCode: state === 'completed' ? 0 : null, pid: 4000 + n, cancelPending: false, outputLimited: false, ...extra });
const tool = (name, description, properties, required = []) => ({ name, description, inputSchema: { properties, required } });
export default {
  'GET /tasks': { tasks: [task(1, 'working'), task(2, 'completed'), task(3, 'completed', { exitCode: 1, outputLimited: true }), task(4, 'cancelled'), task(5, 'unconfirmed'), task(6, 'error'), task(7, 'working', { cancelPending: true })] },
  'GET /sessions': { sessions: [{ session_id: 'a1b2c3d4e5f6', pid: 4411, shell: '/bin/zsh', state: 'running', started_at: now - 9 * minute, ended_at: null, exit_code: null }, { session_id: 'ffee00112233', pid: null, shell: 'python3', state: 'completed', started_at: now - hour, ended_at: now - hour + 4000, exit_code: 0 }] },
  'POST /api/tasks/cancel': {},
  'GET /tools': { tools: [tool('find_files', 'Find files and folders by name at once.', { pattern: { type: 'string' }, limit: { type: 'integer' }, kind: { enum: ['any', 'file', 'folder'] } }, ['pattern']), tool('run_script', 'Run a script in one call.', { script: { type: 'string' }, language: { enum: ['python', 'node', 'bash'] }, env: { type: 'object' } }, ['language']),
    tool('browse_website', 'Do a task in the browser.', { task: { type: 'string' }, steps: { type: 'number' } }, ['task']), tool('read_text_in_image', 'Read text in an image.', { path: { type: 'string' } }, ['path']), tool('message_agents', 'Read and send agent mail.', { action: { type: 'string' }, confirm: { type: 'boolean' } }, ['action']), tool('file_index_status', 'Say whether search is ready.', {})] },
};
