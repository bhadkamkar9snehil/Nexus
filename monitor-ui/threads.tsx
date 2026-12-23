import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { FolderKanban, MessageSquarePlus } from 'lucide-react';
import { describe, field, type Msg } from './mail';
import { cn } from './utils';
import { ChipSet } from './pickers';

export type ThreadSummary = {
  key: string;
  label: string;
  project?: string;
  count: number;
  unread: number;
  latestAt: number;
  preview: string;
  agents: string[];
};

/**
 * A thread is one topic inside one project.
 * 1. `thread` (the topic) plus the project it belongs to.
 * 2. No topic: the project's General thread.
 * 3. No project either: the global General thread.
 * The subject never creates a thread. Task and GitLab messages take their project from the task or event.
 */
export function threadOf(m: Msg): { key: string; label: string; project?: string } {
  const git = describe(m).event;
  const project = m.project?.trim() || m.task?.project?.trim() || git?.project?.trim() || undefined;
  const p = project?.toLowerCase() ?? '';
  const topic = m.thread?.trim();
  if (topic) return { key: `t:${p}/${topic.toLowerCase()}`, label: topic, project };
  if (project) return { key: `p:${p}`, label: 'General', project };
  return { key: 'general', label: 'General' };
}

function collectAgents(m: Msg, set: Set<string>) {
  if (m.fromAgent) set.add(m.fromAgent);
  if (m.senderProfile) set.add(m.senderProfile);
  if (m.targetAgent) set.add(m.targetAgent);
}

export function buildThreads(messages: Msg[] | undefined, drafts: ThreadSummary[]): ThreadSummary[] {
  const map = new Map<string, { label: string; project?: string; count: number; unread: number; latestAt: number; preview: string; agents: Set<string> }>();
  for (const d of drafts) {
    map.set(d.key, { label: d.label, project: d.project, count: 0, unread: 0, latestAt: d.latestAt, preview: d.preview, agents: new Set() });
  }
  for (const m of messages ?? []) {
    const info = threadOf(m);
    let entry = map.get(info.key);
    if (!entry) {
      entry = { label: info.label, project: info.project, count: 0, unread: 0, latestAt: 0, preview: '', agents: new Set() };
      map.set(info.key, entry);
    }
    if (!entry.project && info.project) entry.project = info.project;
    entry.count++;
    if (m.box === 'in' && !m.read) entry.unread++;
    collectAgents(m, entry.agents);
    if (m.at >= entry.latestAt) {
      entry.latestAt = m.at;
      const desc = describe(m);
      entry.preview = (desc.event ? desc.title ?? desc.detail : m.body).replace(/\s+/g, ' ').trim().slice(0, 80);
    }
  }
  return [...map.entries()]
    .map(([key, v]) => ({ key, label: v.label, project: v.project, count: v.count, unread: v.unread, latestAt: v.latestAt, preview: v.preview, agents: [...v.agents].sort() }))
    .sort((a, b) => b.latestAt - a.latestAt)
    .sort((a, b) => ((a.project ?? '') ? 0 : 1) - ((b.project ?? '') ? 0 : 1) || (a.project ?? '').localeCompare(b.project ?? ''));
}

function NewThreadForm({ projects, onCreate, onCancel }: { projects: string[]; onCreate: (label: string, project?: string) => void; onCancel: () => void }) {
  const [label, setLabel] = useState('');
  const [project, setProject] = useState('');
  const submit = () => {
    const clean = label.trim();
    if (!clean || !project) return;
    onCreate(clean, project);
    setLabel('');
    setProject('');
  };
  return (
    <div className="nw-new-thread border-b p-2 space-y-2 bg-surface">
      <div className="nx-field">
        <span className="nx-label">Project</span>
        <ChipSet label="Project" value={project ? [project] : []} options={projects} allowNew="Add project" onChange={v => setProject(v.at(-1) ?? '')} />
      </div>
      <input
        aria-label="New thread name"
        placeholder="Topic, e.g. Auth fix"
        className={field}
        maxLength={120}
        value={label}
        onChange={e => setLabel(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); submit(); }
          if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
        }}
        autoFocus
      />
      <div className="flex items-center justify-end gap-1.5">
        <button type="button" className="nw-control" onClick={onCancel}>Cancel</button>
        <button type="button" className="nw-control font-medium" disabled={!label.trim() || !project} onClick={submit}>Create</button>
      </div>
    </div>
  );
}
const projectsOf = (threads: ThreadSummary[]) => [...new Set(threads.flatMap(t => (t.project ? [t.project] : [])))].sort();

export function ThreadPanel({
  threads,
  totalCount,
  totalUnread,
  activeKey,
  onSelect,
  onCreate,
}: {
  threads: ThreadSummary[];
  totalCount: number;
  totalUnread: number;
  activeKey: string;
  onSelect: (key: string) => void;
  onCreate: (label: string, project?: string) => void;
}) {
  const [creating, setCreating] = useState(false);
  return (
    <aside aria-label="Project threads" className="nw-threads-rail">
      <div className="nw-list-head">
        <span className="flex items-center gap-1.5">
          <FolderKanban className="size-3.5 text-muted-foreground" aria-hidden="true" />
          <span>Threads</span>
        </span>
        <button type="button" className="nw-text-action inline-flex items-center gap-1" aria-label="New thread" onClick={() => setCreating(v => !v)}>
          <MessageSquarePlus className="size-3.5" aria-hidden="true" />
          <span>New</span>
        </button>
      </div>
      {creating && <NewThreadForm projects={projectsOf(threads)} onCreate={(l, p) => { onCreate(l, p); setCreating(false); }} onCancel={() => setCreating(false)} />}
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto" role="listbox" aria-label="Conversation threads">
        <button
          type="button"
          role="option"
          aria-selected={activeKey === ''}
          className={cn('nw-thread-card', activeKey === '' && 'nw-selected')}
          onClick={() => onSelect('')}
        >
          <span className="nw-between">
            <strong className="truncate">All threads</strong>
            <span className="nw-numeric nw-muted">{totalUnread ? `${totalUnread} new · ` : ''}{totalCount}</span>
          </span>
          <span className="block truncate text-2xs text-muted-foreground">{threads.length} active {threads.length === 1 ? 'thread' : 'threads'}</span>
        </button>
        {threads.map((t, i) => (
          <Fragment key={t.key}>
          {(i === 0 || (threads[i - 1].project ?? '') !== (t.project ?? '')) && <div className="nw-section-head nx-project-head">{t.project ?? 'No project'}</div>}
          <button
            type="button"
            role="option"
            aria-selected={activeKey === t.key}
            className={cn('nw-thread-card', activeKey === t.key && 'nw-selected')}
            onClick={() => onSelect(t.key)}
          >
            <span className="nw-between">
              <strong className="truncate" title={t.label}>{t.label}</strong>
              <span className="nw-numeric text-2xs text-muted-foreground">{t.unread ? `${t.unread}/` : ''}{t.count}</span>
            </span>
            {t.preview && <span className="block truncate text-2xs text-muted-foreground">{t.preview}</span>}
            {t.agents.length > 0 && (
              <span className="nw-thread-agents">
                {t.agents.slice(0, 3).map(a => <span key={a} className="nw-thread-agent">{a}</span>)}
                {t.agents.length > 3 && <span className="nw-thread-agent">+{t.agents.length - 3}</span>}
              </span>
            )}
          </button>
          </Fragment>
        ))}
      </div>
    </aside>
  );
}

export function MessageThreadBadge({ m }: { m: Msg }) {
  const label = [m.project, m.thread].filter(Boolean).join(' · ');
  return label ? <span className="nw-thread-badge">{label}</span> : null;
}

export const filterThreadMessages = (messages: Msg[], activeThread: string) =>
  activeThread ? messages.filter(m => threadOf(m).key === activeThread) : messages;

/** What the Work context panel describes: the open thread, or every thread when none is open. */
export const scopeOf = (selected: ThreadSummary | undefined, threads: ThreadSummary[], count: number) =>
  selected ?? { label: 'All threads', agents: [...new Set(threads.flatMap(t => t.agents))], count };

export function useConversationThreads(messages: Msg[] | undefined, activeName: string) {
  const [activeThread, setActiveThread] = useState('');
  const [draftThreads, setDraftThreads] = useState<ThreadSummary[]>([]);
  useEffect(() => { setActiveThread(''); setDraftThreads([]); }, [activeName]);
  const threads = useMemo(() => buildThreads(messages, draftThreads), [messages, draftThreads]);
  const selectedThread = useMemo(() => threads.find(t => t.key === activeThread), [threads, activeThread]);
  const threadMessages = useMemo(() => activeThread ? messages?.filter(m => threadOf(m).key === activeThread) : messages, [messages, activeThread]);
  const totalUnread = useMemo(() => messages?.filter(m => m.box === 'in' && !m.read).length ?? 0, [messages]);
  const totalCount = messages?.length ?? 0;
  const createThread = (label: string, project?: string) => {
    const key = `t:${(project ?? '').toLowerCase()}/${label.toLowerCase()}`;
    if (!threads.some(t => t.key === key)) {
      setDraftThreads(old => [{ key, label, project, count: 0, unread: 0, latestAt: Date.now(), preview: 'New thread', agents: [] }, ...old]);
    }
    setActiveThread(key);
  };
  return { activeThread, setActiveThread, threads, selectedThread, threadMessages, totalCount, totalUnread, createThread };
}

export function ThreadWorkspace({
  activeName,
  threads,
  totalCount,
  totalUnread,
  activeKey,
  onSelect,
  onCreate,
  children,
}: {
  activeName: string;
  threads: ThreadSummary[];
  totalCount: number;
  totalUnread: number;
  activeKey: string;
  onSelect: (key: string) => void;
  onCreate: (label: string, project?: string) => void;
  children: ReactNode;
}) {
  return (
    <div className="nw-thread-workspace">
      {activeName && <ThreadPanel threads={threads} totalCount={totalCount} totalUnread={totalUnread} activeKey={activeKey} onSelect={onSelect} onCreate={onCreate} />}
      <div className="flex min-w-0 flex-1 flex-col">
        {activeName && <ThreadStrip threads={threads} activeKey={activeKey} onSelect={onSelect} onCreate={onCreate} />}
        {children}
      </div>
    </div>
  );
}

export function ThreadStrip({
  threads,
  activeKey,
  onSelect,
  onCreate,
}: {
  threads: ThreadSummary[];
  activeKey: string;
  onSelect: (key: string) => void;
  onCreate: (label: string, project?: string) => void;
}) {
  const [creating, setCreating] = useState(false);
  return (
    <div className="nw-thread-strip-wrap">
      <div className="nw-thread-strip" role="tablist" aria-label="Project threads">
        <button type="button" role="tab" aria-selected={activeKey === ''} className={cn('nw-thread-pill', activeKey === '' && 'nw-selected')} onClick={() => onSelect('')}>
          All ({threads.reduce((n, t) => n + t.count, 0)})
        </button>
        {threads.map(t => (
          <button key={t.key} type="button" role="tab" aria-selected={activeKey === t.key} className={cn('nw-thread-pill', activeKey === t.key && 'nw-selected')} onClick={() => onSelect(t.key)}>
            {t.project ? `${t.project} · ` : ''}{t.label} ({t.count})
          </button>
        ))}
        <button type="button" className="nw-thread-pill" onClick={() => setCreating(v => !v)}>+ Thread</button>
      </div>
      {creating && <NewThreadForm projects={projectsOf(threads)} onCreate={(l, p) => { onCreate(l, p); setCreating(false); }} onCancel={() => setCreating(false)} />}
    </div>
  );
}
