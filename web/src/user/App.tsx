import { useEffect, useMemo, useRef, useState } from 'react';
import { PanelLeft, Plus, Send, Square, Trash2, X, Settings } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { api, messageFor, ApiError } from '@/lib/api';
import { streamSearch } from '@/lib/stream';
import type { Bootstrap, SearchResult } from '@/lib/types';
import { ResultView } from './ResultView';

type Message =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; result?: SearchResult; error?: string; pending?: boolean };
type Conversation = { id: string; title: string; createdAt: number; messages: Message[] };

const newId = () => crypto.randomUUID();
const newConversation = (): Conversation => ({ id: newId(), title: '新对话', createdAt: Date.now(), messages: [] });
const EXAMPLES = ['帮我找动漫 Frieren 的资源候选', '找游戏 Stardew Valley 的官方入口', '找软件 Blender 的官方网站'];

export function UserApp() {
  const [initialConversation] = useState(newConversation);
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState(() => initialConversation.id);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>(() => [initialConversation]);
  const controller = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => { api.bootstrap().then(setBootstrap).catch(e => setLoadError(messageFor(e, '无法读取服务状态。'))); }, []);
  const active = conversations.find(c => c.id === activeId) ?? null;
  const sourceNames = useMemo(() => new Map((bootstrap?.sources ?? []).map(s => [s.id, s.name])), [bootstrap]);
  const locked = bootstrap?.access === 'admin';
  const needsConfig = Boolean(bootstrap && (!bootstrap.readiness.model || !bootstrap.readiness.search));

  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight }); }, [active?.messages.length, progress]);

  function update(id: string, fn: (c: Conversation) => Conversation) {
    setConversations(list => list.map(c => (c.id === id ? fn(c) : c)));
  }
  function startNew() {
    const conversation = newConversation();
    setConversations(list => [...list, conversation]);
    setActiveId(conversation.id);
    setSidebarOpen(false);
    setInput('');
  }
  function removeConversation(id: string) {
    setConversations(list => list.filter(c => c.id !== id));
    setConfirmDelete(null);
    if (id === activeId) { const fresh = newConversation(); setConversations(list => [...list.filter(c => c.id !== id), fresh]); setActiveId(fresh.id); }
  }
  async function send() {
    const text = input.trim();
    if (!text || busy || locked) return;
    let conversation = active;
    if (!conversation || conversation.messages.length === 0) {
      // First message names the conversation.
      if (conversation) update(conversation.id, c => ({ ...c, title: text.slice(0, 30) }));
      else { conversation = { ...newConversation(), title: text.slice(0, 30) }; setConversations(list => [...list, conversation!]); }
    }
    const id = conversation!.id;
    const history: { role: 'user' | 'assistant'; content: string }[] = conversation!.messages
      .filter(m => m.role === 'user' || (!m.pending && !m.error))
      .map(m => ({ role: m.role, content: m.content }));
    setInput('');
    setBusy(true);
    setProgress('正在开始搜索');
    update(id, c => ({ ...c, messages: [...c.messages, { role: 'user', content: text }, { role: 'assistant', content: '', pending: true }] }));
    const abort = new AbortController();
    controller.current = abort;
    try {
      let result: SearchResult | null = null;
      await streamSearch([...history, { role: 'user', content: text }], abort.signal, event => {
        if (event.type === 'progress') { setProgress(event.data.message ?? '搜索中'); return; }
        if (event.type === 'result') result = event.data;
      });
      if (!result) throw new ApiError(500, 'incomplete');
      const finalResult: SearchResult = result;
      const text2 = resultHeadingText(finalResult);
      update(id, c => ({ ...c, messages: c.messages.map((m, i) => i === c.messages.length - 1 && m.role === 'assistant' ? { role: 'assistant', content: text2, result: finalResult } : m) }));
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        update(id, c => ({ ...c, messages: c.messages.map((m, i) => i === c.messages.length - 1 && m.role === 'assistant' ? { role: 'assistant', content: '本轮已取消，未取得完整结果。', error: 'cancelled' } : m) }));
      } else {
        const message = messageFor(e, '本轮未完成搜索，可以保留条件后重试。');
        update(id, c => ({ ...c, messages: c.messages.map((m, i) => i === c.messages.length - 1 && m.role === 'assistant' ? { role: 'assistant', content: '本轮未完成搜索。', error: message } : m) }));
      }
    } finally {
      controller.current = null;
      setBusy(false);
      setProgress(null);
    }
  }
  function stop() { controller.current?.abort(); }
  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); }
  }

  if (loadError) return <Centered><Alert variant="destructive"><AlertTitle>无法连接服务</AlertTitle><AlertDescription>{loadError}</AlertDescription></Alert></Centered>;
  if (!bootstrap) return <Centered><p className="text-sm text-muted-foreground">正在读取配置…</p></Centered>;
  if (locked) {
    return (
      <Centered>
        <Alert>
          <Settings className="size-4" />
          <AlertTitle>当前仅管理员可以使用搜索</AlertTitle>
          <AlertDescription>管理员可在后台把访问范围改为公开。<a className="underline ml-1" href="/admin/">前往管理后台</a></AlertDescription>
        </Alert>
      </Centered>
    );
  }

  const sidebar = (
    <Sidebar
      conversations={conversations}
      activeId={activeId}
      confirmDelete={confirmDelete}
      onSelect={id => { if (busy) stop(); setActiveId(id); setSidebarOpen(false); }}
      onNew={startNew}
      onAskDelete={setConfirmDelete}
      onDelete={removeConversation}
      siteName={bootstrap.siteName}
      onClose={() => setSidebarOpen(false)}
    />
  );
  return (
    <div className="flex h-dvh bg-background text-foreground">
      <aside className="hidden md:flex w-64 shrink-0 border-r">{sidebar}</aside>
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setSidebarOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 bg-background border-r shadow-lg">{sidebar}</aside>
        </div>
      )}
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 items-center gap-2 border-b px-3">
          <Button variant="ghost" size="icon" className="md:hidden" onClick={() => setSidebarOpen(true)} aria-label="打开会话列表"><PanelLeft /></Button>
          <span className="font-semibold truncate">{active?.title ?? '新对话'}</span>
          <a href="/admin/" className="ml-auto text-xs text-muted-foreground hover:text-foreground">管理</a>
        </header>
        {needsConfig && (
          <Alert className="m-3">
            <AlertTitle>服务尚未配置完成</AlertTitle>
            <AlertDescription>模型或搜索服务未配置，管理员可在<a className="underline mx-1" href="/admin/">管理后台</a>填写。配置完成前无法发起搜索。</AlertDescription>
          </Alert>
        )}
        <div ref={scroller} className="flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl px-4 py-6 space-y-6">
            {!active || active.messages.length === 0 ? (
              <Welcome onPick={setInput} />
            ) : (
              active.messages.map((m, i) => <MessageView key={i} message={m} sourceNames={sourceNames} progress={'pending' in m && m.pending ? progress : null} />)
            )}
          </div>
        </div>
        <form
          className="border-t px-4 py-3"
          onSubmit={e => { e.preventDefault(); void send(); }}
        >
          <div className="mx-auto w-full max-w-3xl rounded-lg border bg-card p-2 focus-within:ring-2 focus-within:ring-ring/40">
            <Textarea
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              rows={2}
              maxLength={3000}
              placeholder="说明作品名、资源类型和你在意的条件，例如：找动漫 Frieren 的资源候选"
              className="min-h-16 resize-none border-0 bg-transparent shadow-none focus-visible:ring-0"
              aria-label="搜索需求"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">Enter 发送，Shift + Enter 换行</span>
              {busy ? (
                <Button type="button" variant="outline" onClick={stop}><Square />停止</Button>
              ) : (
                <Button type="submit" disabled={!input.trim() || needsConfig}><Send />发送</Button>
              )}
            </div>
          </div>
          <p className="mx-auto w-full max-w-3xl mt-2 text-xs text-muted-foreground">结果是搜索候选；文件、版本和链接有效性尚待核实。同名、续作、原声带和不同版本会并列展示。</p>
        </form>
      </main>
    </div>
  );
}

function resultHeadingText(result: SearchResult) {
  const count = result.results?.length ?? 0;
  if (result.status === 'needs_clarification') return '需要更明确的作品名称或来源';
  if (result.reason === 'model_unavailable' || result.reason === 'model_not_configured') return '暂时无法完成智能理解';
  if (result.status === 'unavailable') return '本轮搜索未能完成';
  if (result.execution === 'cancelled') return '搜索已停止，保留已取得的候选';
  return count ? `找到 ${count} 个候选，详情待核实` : '所查来源未返回候选';
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-dvh items-center justify-center p-6"><div className="w-full max-w-md">{children}</div></div>;
}

function Welcome({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="space-y-4 pt-12">
      <h1 className="text-2xl font-semibold">从一个明确的目标开始</h1>
      <p className="text-muted-foreground">说明作品名、资源类型和你在意的条件。每张候选卡片都保留原始链接。</p>
      <div className="flex flex-wrap gap-2">
        {EXAMPLES.map(example => (
          <Button key={example} type="button" variant="outline" size="sm" onClick={() => onPick(example)}>{example}</Button>
        ))}
      </div>
    </div>
  );
}

function MessageView({ message, sourceNames, progress }: { message: Message; sourceNames: Map<string, string>; progress: string | null }) {
  if (message.role === 'user') {
    return <div className="flex justify-end"><div className="max-w-[85%] rounded-lg bg-primary text-primary-foreground px-3 py-2 whitespace-pre-wrap">{message.content}</div></div>;
  }
  return (
    <div className="space-y-2">
      {message.pending ? <p className="text-sm text-muted-foreground" aria-live="polite">{progress ?? '搜索中'}…</p> : null}
      {message.result && <ResultView result={message.result} sourceNames={sourceNames} />}
      {!message.pending && !message.result && <p className="text-sm">{message.content}</p>}
      {message.error && message.error !== 'cancelled' && <p className="text-sm text-destructive">{message.error}</p>}
    </div>
  );
}

function Sidebar({ conversations, activeId, confirmDelete, onSelect, onNew, onAskDelete, onDelete, siteName, onClose }: {
  conversations: Conversation[]; activeId: string; confirmDelete: string | null;
  onSelect: (id: string) => void; onNew: () => void; onAskDelete: (id: string | null) => void; onDelete: (id: string) => void;
  siteName: string; onClose: () => void;
}) {
  return (
    <div className="flex w-full flex-col">
      <div className="flex h-12 items-center justify-between px-3 border-b">
        <a href="/" className="font-semibold truncate">{siteName}</a>
        <Button variant="ghost" size="icon-xs" className="md:hidden" onClick={onClose} aria-label="关闭会话列表"><X /></Button>
      </div>
      <div className="p-2">
        <Button variant="outline" className="w-full justify-start" onClick={onNew}><Plus />新建对话</Button>
      </div>
      <nav className="flex-1 overflow-y-auto px-2 space-y-1" aria-label="会话历史">
        {conversations.length === 0 && <p className="px-2 text-xs text-muted-foreground">还没有会话</p>}
        {conversations.map(c => (
          <div key={c.id} className={`group flex items-center rounded-md ${c.id === activeId ? 'bg-muted' : 'hover:bg-muted/60'}`}>
            <button type="button" className="flex-1 min-w-0 text-left px-2 py-1.5 text-sm" onClick={() => onSelect(c.id)} title={c.title}>
              <span className="block truncate">{c.title}</span>
              <span className="block text-xs text-muted-foreground">{new Date(c.createdAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
            </button>
            {confirmDelete === c.id ? (
              <button type="button" className="px-2 text-xs text-destructive" onClick={() => onDelete(c.id)}>确认删除</button>
            ) : (
              <Button variant="ghost" size="icon-xs" className="opacity-0 group-hover:opacity-100" aria-label={`删除 ${c.title}`} onClick={() => onAskDelete(c.id)}><Trash2 /></Button>
            )}
          </div>
        ))}
      </nav>
      <p className="p-3 text-xs text-muted-foreground">会话只保存在当前浏览器页面，刷新后清空。</p>
    </div>
  );
}
