import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { inputRequired, inputResponse } from '@modelcontextprotocol/server';

// Some calls need a yes (`confirm...: true`). An agent that already has it passes it on. Without it, Nexus asks the person itself when the
// client can show questions, instead of refusing; other clients get the same refusal as before.
type Args = Record<string, any>;
type Question = { fields: string[]; message: string };
const short = (value: unknown, max = 120) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const images = 'Send this image to TypeSafe, where Jev looks at it? ';
const upload = (fields: string[], what: (args: Args) => string) => (args: Args): Question | undefined =>
  process.env.NEXUS_VISUAL_OUTBOUND === '1' && !args.device ? { fields, message: images + short(what(args), 300) } : undefined;
const semantic = (args: Args): Question | undefined => process.env.NEXUS_SEMANTIC_OUTBOUND === '1' && !args.device
  ? { fields: ['confirm_upload'], message: 'Send the text of this question to TypeSafe, where Jev judges it?' } : undefined;
const image = upload(['confirm_upload'], args => args.path);

const QUESTIONS: Record<string, (args: Args) => Question | undefined> = {
  kill_process: args => ({ fields: ['confirm'], message: `End ${short(args.expected_name)} (process ${short(args.pid, 12)}) now? Work it has not saved is lost.` }),
  restart_application: args => ({ fields: ['confirm'], message: `Close ${short(args.expected_name)} and open it again?` }),
  nexus_fleet: args => args.action === 'dispatch' || args.action === 'team_submit'
    ? { fields: ['confirm'], message: `Start this work with your agents? ${short(args.goal ?? args.record_title, 300)}` } : undefined,
  nexus_workflow: args => args.action === 'submit' ? { fields: ['confirm'], message: `Start the workflow "${short(args.title)}" with ${Array.isArray(args.steps) ? args.steps.length : 0} steps?` } : undefined,
  visual_capture: args => ({ fields: ['confirm_capture'], message: `Take a picture of ${short(args.app ?? args.session ?? 'the chosen window')}? It stays on the computer.` }),
  visual_asset: args => args.action === 'export' ? { fields: ['confirm_export'], message: `Save a copy of the stored picture as ${short(args.destination, 300)}?` } : undefined,
  visual_sensitive: args => args.action === 'redact' ? { fields: ['confirm_redact'], message: `Write a copy with sensitive text covered to ${short(args.destination, 300)}?` } : undefined,
  visual_handover: args => args.action === 'send' ? { fields: args.crop ? ['confirm_send', 'confirm_crop'] : ['confirm_send'], message: `Send this picture report to ${short(args.to)}?` }
    : args.action === 'receive' ? { fields: ['confirm_receive'], message: 'Import this picture report?' } : undefined,
  visual_watch_manage: args => args.action === 'create' ? upload(['confirm_upload', 'confirm_future_frames'], a => `${a.path} This repeats for each new version of the file, for up to an hour.`)(args) : undefined,
  jev_semantic_judge: semantic,
  jev_ask: semantic,
  ...Object.fromEntries(['verify', 'compare', 'classify', 'route', 'grade', 'find', 'extract', 'contract', 'wait', 'watch'].map(name => ['visual_' + name, image])),
};
export const ASKS = Object.keys(QUESTIONS);

export type Approval = { ask: object } | { refused: string } | { args: Args };
/** One per connection: the key that ties an answer to the exact call it was given for. */
export function createApprovals() {
  const key = randomBytes(32);
  const seal = (name: string, args: Args) => createHmac('sha256', key).update(name + JSON.stringify(args)).digest('hex');
  return (name: string, args: Args, capabilities: Record<string, any>, responses: Record<string, unknown> | undefined, state: unknown): Approval => {
    const question = QUESTIONS[name]?.(args), form = capabilities.elicitation;
    // An explicit false is a no, not a missing answer. The question has no fields: accepting it is the yes.
    if (!question || question.fields.some(field => args[field] === false) || question.fields.every(field => args[field] === true) || !form || (form.url && !form.form)) return { args };
    const expected = seal(name, args), answer = inputResponse(responses as any, 'approve');
    if (answer.kind === 'elicit') {
      const same = typeof state === 'string' && state.length === expected.length && timingSafeEqual(Buffer.from(state), Buffer.from(expected));
      if (!same) return { refused: 'This approval was given for another call. Ask again.' };
      if (answer.action !== 'accept') return { refused: 'The user did not approve this. Do not try it another way; ask what they want instead.' };
      return { args: { ...args, ...Object.fromEntries(question.fields.map(field => [field, true])) } };
    }
    return { ask: inputRequired({
      inputRequests: { approve: inputRequired.elicit({ message: question.message, requestedSchema: { type: 'object', properties: {} } } as any) },
      requestState: expected,
    }) };
  };
}
