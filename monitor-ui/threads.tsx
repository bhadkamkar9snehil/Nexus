import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { FolderKanban, MessageSquarePlus } from 'lucide-react';
import { describe, field, type Msg } from './mail';
import { cn } from './utils';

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

const normSubject = (s?: string) => (s ?? '').replace(/^(?:(?:re|ack)\s*:\s*)+/i, '').trim();

export function threadOf(m: Msg): { key: string; label: string; project?: string } {
  const git = describe(m).event;
  const project = m.project?.trim() || m.task?.project?.trim() || git?.project?.trim() || undefined;
  const explicit = m.thread?.trim();
  if (explicit) return { key: `t:${explicit.toLowerCase()}`, label: explicit, project };
  const subj = normSubject(m.subject);
  if (subj) return { key: `s:${subj.toLowerCase()}`, label: subj, project };
  if (project) return { key: `p:${project.toLowerCase()}`, label: project, project };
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
    .sort((a, b) => b.latestAt - a.latestAt);
}

function NewThreadForm({ onCreate, onCancel }: { onCreate: (label: string, project?: string) => void; onCancel: () => void }) {
  const [label, setLabel] = useState('');
  const [project, setProject] = useState('');
  const submit = () => {
    const clean = label.trim();
    if (!clean) return;
    onCreate(clean, project.trim() || undefined);
    setLabel('');
    setProject('');
  };
  return (
    <div className="nw-new-thread border-b p-2 space-y-1.5 bg-surface">
      <input
        aria-label="New thread name"
        placeholder="Thread name (e.g. Auth fix)"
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
      <input
        aria-label="Project name (optional)"
        placeholder="Project (optional, e.g. ssm/nexus)"
        className={field}
        maxLength={120}
        value={project}
        onChange={e => setProject(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); submit(); }
          if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
        }}
      />
      <div className="flex items-center justify-end gap-1.5">
        <button type="button" className="nw-control" onClick={onCancel}>Cancel</button>
        <button type="button" className="nw-control font-medium" disabled={!label.trim()} onClick={submit}>Create</button>
      </div>
    </div>
  );
}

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
      {creating && <NewThreadForm onCreate={(l, p) => { onCreate(l, p); setCreating(false); }} onCancel={() => setCreating(false)} />}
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
        {threads.map(t => (
          <button
            key={t.key}
            type="button"
            role="option"
            aria-selected={activeKey === t.key}
            className={cn('nw-thread-card', activeKey === t.key && 'nw-selected')}
            onClick={() => onSelect(t.key)}
          >
            {t.project && <span className="nw-thread-project">{t.project}</span>}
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
    const key = `t:${label.toLowerCase()}`;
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
      {creating && <NewThreadForm onCreate={(l, p) => { onCreate(l, p); setCreating(false); }} onCancel={() => setCreating(false)} />}
    </div>
  );
}
