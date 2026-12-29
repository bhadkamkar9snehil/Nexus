import { useEffect, useMemo, useState } from 'react';
import { describe, field, type Msg } from './mail';
import { Button } from './upstream/button';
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
 * The subject never creates a thread. GitLab messages take their project from the event.
 */
export function threadOf(m: Msg): { key: string; label: string; project?: string } {
  const git = describe(m).event;
  const project = m.project?.trim() || git?.project?.trim() || undefined;
  const p = project?.toLowerCase() ?? '';
  const topic = m.thread?.trim();
  if (topic) return { key: `t:${p}/${topic.toLowerCase()}`, label: topic, project };
  if (project) return { key: `p:${p}`, label: 'General', project };
  return { key: 'general', label: 'General' };
}

function collectAgents(m: Msg, set: Set<string>) {
  if (m.fromAgent) set.add(m.fromAgent);
  if (m.toAgent) set.add(m.toAgent);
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
      entry.preview = (desc.event ? desc.title ?? desc.detail : m.body.replace(/```\S*/g, '').replace(/[`*#]/g, '')).replace(/\s+/g, ' ').trim().slice(0, 80);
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
    <div className="nw-new-thread">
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
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button type="button" size="sm" disabled={!label.trim() || !project} onClick={submit}>Create</Button>
      </div>
    </div>
  );
}
const projectsOf = (threads: ThreadSummary[]) => [...new Set(threads.flatMap(t => (t.project ? [t.project] : [])))].sort();

/** The topics of the open conversation, by project, and a way to start one. */
export function TopicPicker({threads,activeKey,onSelect,onCreate}:{threads:ThreadSummary[];activeKey:string;onSelect:(key:string)=>void;onCreate:(label:string,project?:string)=>void}){
  const [creating,setCreating]=useState(false),projects=[...new Set(threads.map(t=>t.project??''))];
  const option=(t:ThreadSummary)=><option key={t.key} value={t.key}>{t.label+(t.unread?' ('+t.unread+')':'')}</option>;
  return <><select className="nx-input" aria-label="Topic" value={activeKey} onChange={e=>e.target.value==='+'?setCreating(true):onSelect(e.target.value)}>
      <option value="">All topics</option>{projects.map(p=>p?<optgroup key={p} label={p}>{threads.filter(t=>t.project===p).map(option)}</optgroup>:threads.filter(t=>!t.project).map(option))}<option value="+">New topic…</option></select>
    {creating&&<div className="nw-topic-form"><NewThreadForm projects={projectsOf(threads)} onCreate={(l,p)=>{onCreate(l,p);setCreating(false);}} onCancel={()=>setCreating(false)}/></div>}</>;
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
  const createThread = (label: string, project?: string) => {
    const key = `t:${(project ?? '').toLowerCase()}/${label.toLowerCase()}`;
    if (!threads.some(t => t.key === key)) {
      setDraftThreads(old => [{ key, label, project, count: 0, unread: 0, latestAt: Date.now(), preview: 'New thread', agents: [] }, ...old]);
    }
    setActiveThread(key);
  };
  return { activeThread, setActiveThread, threads, selectedThread, threadMessages, createThread };
}
