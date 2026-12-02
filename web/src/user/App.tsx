import { useEffect, useMemo, useRef, useState } from 'react';
import { PanelLeft, Plus, RotateCcw, Send, Square, Trash2, X, Settings, LogIn } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Select } from '@/components/ui/select';
import type { SelectOption } from '@/components/ui/select';
import { api, messageFor, ApiError } from '@/lib/api';
import { streamRound } from '@/lib/stream';
import { historyFor, historySpace } from '@/lib/db';
import type { History, StoredConversation } from '@/lib/db';
import type { Bootstrap, Labels, RoundBody, RoundResult, SiteBootstrap } from '@/lib/types';
import { ALL_MEDIA, MEDIA_LABELS, FORM_LABELS } from '@/lib/types';
import { ResultView, resultHeading } from './ResultView';
import type { SourceInfo } from './ResultView';

type Message =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; result?: RoundResult; error?: string; pending?: boolean; retryBody?: RoundBody };
type Conversation = Omit<StoredConversation, 'messages'> & { messages: Message[] };

const newId = () => crypto.randomUUID();
const newConversation = (): Conversation => ({ id: newId(), title: '新对话', createdAt: Date.now(), updatedAt: Date.now(), cursor: null, labels: { mediaType: null, forms: [] }, messages: [] });
const EXAMPLES = ['帮我找动漫 Frieren 的资源候选', '找游戏 Stardew Valley 的官方入口', '找软件 Blender 的官方网站'];
const AUTO = 'auto';
const bare = (c: Conversation): StoredConversation => ({ ...c, messages: c.messages as unknown[] });
// Conversations saved before R3-H carried a task label; it is dropped, and forms default to none.
const normalizeLabels = (labels: unknown): Labels => {
  const raw = (labels ?? {}) as { mediaType?: unknown; forms?: unknown };
  return { mediaType: typeof raw.mediaType === 'string' && raw.mediaType ? raw.mediaType : null, forms: Array.isArray(raw.forms) ? raw.forms.filter((f): f is string => typeof f === 'string').slice(0, 4) : [] };
};
const settle = (c: StoredConversation): Conversation => ({
  ...c,
  labels: normalizeLabels(c.labels),
  messages: (c.messages as Message[]).map(m => (m.role === 'assistant' && m.pending ? { role: 'assistant', content: '页面已刷新，这一轮没有取得结果。', error: 'interrupted' } : m)),
});

export function UserApp() {
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [storageNote, setStorageNote] = useState<string | null>(null);
  const [space, setSpace] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const controller = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const written = useRef(new Map<string, number>());
  const history = useRef<History | null>(null);

  // Bootstrap decides the identity space first: each main-site user has a separate local history.
  useEffect(() => {
    api.bootstrap().then(b => { history.current = historyFor(historySpace(b.site)); setSpace(historySpace(b.site)); setBootstrap(b); }).catch(e => setLoadError(messageFor(e, '无法读取服务状态。')));
    return () => { controller.current?.abort(); };
  }, []);
  useEffect(() => {
    if (!space) return;
    let cancelled = false;
    const store = historyFor(space);
    history.current = store;
    setLoaded(false); written.current.clear();
    store.list()
      .then(list => { if (cancelled) return; setConversations(list.map(settle)); setActiveId(list[0]?.id ?? null); if (!list.length) setConversations([newConversation()]); })
      .catch(() => { if (cancelled) return; setStorageNote('浏览器本地存储不可用，会话只在当前页面保留，刷新后会丢失。'); setConversations([newConversation()]); })
      .finally(() => { if (!cancelled) setLoaded(true); });
    return () => { cancelled = true; };
  }, [space]);
  // Persist conversations whose updatedAt moved; the server never stores history.
  useEffect(() => {
    if (!loaded) return;
    const timer = setTimeout(() => {
      for (const c of conversations) {
        if ((written.current.get(c.id) ?? -1) < c.updatedAt) {
          written.current.set(c.id, c.updatedAt);
          history.current?.put(bare(c)).catch(() => setStorageNote('浏览器本地存储写入失败，会话可能不会保留。'));
        }
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [conversations, loaded]);

  const active = conversations.find(c => c.id === activeId) ?? conversations[0] ?? null;
  const activeLabels: Labels = active?.labels ?? { mediaType: null, forms: [] };
  const sourceNames = useMemo(() => new Map((bootstrap?.sources ?? []).map(s => [s.id, { name: s.name, note: s.note, forms: s.forms ?? [] }])), [bootstrap]);
  const access = bootstrap?.access ?? 'public';
  const isAdmin = Boolean(bootstrap?.admin);
  const locked = access === 'admin' && !isAdmin;
  const needsConfig = Boolean(bootstrap && (!bootstrap.readiness.model || !bootstrap.readiness.search));
  const site = access === 'core' ? bootstrap?.site ?? null : null;
  // In core mode a search needs a verified main-site identity; the administrator is admitted without one.
  const signedIn = Boolean(site?.identity) || isAdmin;
  const siteBlocked = Boolean(site && (!site.configured || !site.available));
  const canSend = !locked && !siteBlocked && (!site || signedIn);
  const covered = new Set(bootstrap?.labels.mediaTypes ?? []);
  const uncovered = ALL_MEDIA.filter(m => !covered.has(m));

  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight }); }, [active?.messages.length, progress]);

  function update(id: string, fn: (c: Conversation) => Conversation) {
    setConversations(list => list.map(c => (c.id === id ? { ...fn(c), updatedAt: Date.now() } : c)));
  }
  function startNew() {
    const conversation = newConversation();
    setConversations(list => [conversation, ...list]);
    setActiveId(conversation.id);
    setSidebarOpen(false);
    setInput('');
  }
  async function removeConversation(id: string) {
    setConfirmDelete(null);
    controller.current?.abort();
    setConversations(list => list.filter(c => c.id !== id));
    await history.current?.remove(id).catch(() => setStorageNote('本地删除失败，请重试。'));
    written.current.delete(id);
    if (id === activeId) {
      const fresh = newConversation();
      setConversations(list => [fresh, ...list]);
      setActiveId(fresh.id);
    }
  }
  async function clearAll() {
    setConfirmClear(false);
    controller.current?.abort();
    await history.current?.clear().catch(() => setStorageNote('本地清空失败，请重试。'));
    written.current.clear();
    const fresh = newConversation();
    setConversations([fresh]);
    setActiveId(fresh.id);
    setSidebarOpen(false);
  }
  function setLabels(patch: Partial<Labels>) {
    if (!active) return;
    const id = active.id;
    update(id, c => ({ ...c, labels: { ...c.labels, ...patch } }));
  }
  // Runs one round for a conversation. With userText a new exchange starts; without it the last assistant
  // message (a failed one) is replaced, so a retry keeps the same roundId and the same charge key.
  async function dispatch(id: string, body: RoundBody, userText?: string) {
    setBusy(true);
    setProgress('正在开始搜索');
    if (userText) update(id, c => ({ ...c, messages: [...c.messages, { role: 'user', content: userText }, { role: 'assistant', content: '', pending: true }] }));
    else update(id, c => ({ ...c, messages: c.messages.map((m, i) => (i === c.messages.length - 1 && m.role === 'assistant' ? { role: 'assistant', content: '', pending: true } : m)) }));
    const abort = new AbortController();
    controller.current = abort;
    const patchSite = (patch: Partial<SiteBootstrap>) => setBootstrap(b => (b && b.site ? { ...b, site: { ...b.site, ...patch } } : b));
    try {
      let result: RoundResult | null = null;
      await streamRound(body, abort.signal, event => {
        if (event.type === 'progress') { setProgress(event.data.message ?? '搜索中'); return; }
        if (event.type === 'result') result = event.data;
      });
      if (!result) throw new ApiError(500, 'incomplete');
      const finalResult: RoundResult = result;
      const heading = resultHeading(finalResult);
      // The balance after a charge is reported by the result itself; no extra read is needed.
      if (finalResult.charge && finalResult.charge.balance !== null && finalResult.charge.balance !== undefined) patchSite({ balance: finalResult.charge.balance });
      // An unknown charge is retried with the same body: a new message would be a new round and could bill twice.
      // A refused round booked nothing and the server lets the same roundId back in, so topping up and retrying is safe too.
      const retryBody = finalResult.charge?.status === 'unknown' || finalResult.charge?.status === 'refused' ? body : undefined;
      // The cursor carries source progress for the next round; a round without one keeps the previous progress.
      update(id, c => ({
        ...c,
        cursor: finalResult.cursor ?? c.cursor,
        messages: c.messages.map((m, i) => (i === c.messages.length - 1 && m.role === 'assistant' ? { role: 'assistant', content: heading, result: finalResult, retryBody } : m)),
      }));
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        update(id, c => ({ ...c, messages: c.messages.map((m, i) => (i === c.messages.length - 1 && m.role === 'assistant' ? { role: 'assistant', content: '本轮已取消，未取得完整结果。', error: 'cancelled' } : m)) }));
      } else {
        const apiError = e instanceof ApiError ? e : null;
        const message = messageFor(e, '本轮未完成搜索，可以保留条件后重试。');
        const staleCursor = apiError?.code === 'invalid_cursor';
        // The server's refusal tells what changed: the session is gone, or the main site cannot vouch right now.
        if (apiError?.code === 'site_signin_required' || apiError?.code === 'site_account_disabled') patchSite({ identity: null, balance: null });
        if (apiError?.code === 'site_unavailable') patchSite({ available: false });
        // A transport failure or a server-side breakdown left the round unconfirmed: retry it with the same roundId.
        const retryBody = apiError && apiError.status < 500 && apiError.code !== 'search_failed' ? undefined : body;
        update(id, c => ({
          ...c,
          // A refused cursor stays refused; drop it so the next message starts over instead of failing forever.
          ...(staleCursor ? { cursor: null } : {}),
          messages: c.messages.map((m, i) => (i === c.messages.length - 1 && m.role === 'assistant' ? { role: 'assistant', content: '本轮未完成搜索。', error: message, retryBody } : m)),
        }));
      }
    } finally {
      controller.current = null;
      setBusy(false);
      setProgress(null);
    }
  }
  async function send() {
    const text = input.trim();
    if (!text || busy || !canSend) return;
    let conversation: Conversation;
    if (active && active.messages.length > 0) conversation = active;
    else if (active) {
      // The first message names the conversation.
      update(active.id, c => ({ ...c, title: text.slice(0, 30) }));
      conversation = { ...active, title: text.slice(0, 30) };
    } else {
      conversation = { ...newConversation(), title: text.slice(0, 30) };
      const created = conversation;
      setConversations(list => [created, ...list]);
    }
    const current: Conversation = conversation;
    const id = current.id;
    const historyMessages = current.messages
      .filter(m => m.role === 'user' || (!m.pending && !m.error))
      .map(m => ({ role: m.role, content: m.content }));
    const body: RoundBody = {
      roundId: newId(),
      messages: [...historyMessages, { role: 'user', content: text }],
      ...(current.labels.mediaType ? { mediaType: current.labels.mediaType } : {}),
      ...(current.labels.forms.length ? { forms: current.labels.forms } : {}),
      ...(current.cursor ? { cursor: current.cursor } : {}),
    };
    setInput('');
    await dispatch(id, body, text);
  }
  function retry(message: Message) {
    if (busy || message.role !== 'assistant' || !message.retryBody || !active) return;
    void dispatch(active.id, message.retryBody);
  }
  function stop() { controller.current?.abort(); }
  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); }
  }

  if (loadError) return <Centered><Alert variant="destructive"><AlertTitle>无法连接服务</AlertTitle><AlertDescription>{loadError}</AlertDescription></Alert></Centered>;
  if (!bootstrap || !loaded) return <Centered><p className="text-sm text-muted-foreground">正在读取配置…</p></Centered>;
  if (locked) {
    return (
      <Centered>
        <Alert>
          <Settings className="size-4" />
          <AlertTitle>当前仅管理员可以使用搜索</AlertTitle>
          <AlertDescription>管理员可在后台调整访问范围。<a className="underline ml-1" href="/admin/">前往管理后台</a></AlertDescription>
        </Alert>
      </Centered>
    );
  }

  const sidebar = (
    <Sidebar
      conversations={conversations}
      activeId={active?.id ?? ''}
      confirmDelete={confirmDelete}
      confirmClear={confirmClear}
      onSelect={id => { if (busy) stop(); setActiveId(id); setSidebarOpen(false); }}
      onNew={startNew}
      onAskDelete={setConfirmDelete}
      onAskClear={v => { setConfirmDelete(null); setConfirmClear(v); }}
      onDelete={id => { void removeConversation(id); }}
      onClear={() => { void clearAll(); }}
      siteName={bootstrap.siteName}
      identity={site?.identity?.displayName ?? null}
      onClose={() => setSidebarOpen(false)}
    />
  );
  const price = site?.pricePerRound ?? 0;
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
          <span className="ml-auto flex items-center gap-3">
            {site && (
              <span className="hidden sm:inline text-xs text-muted-foreground" data-testid="site-chip">
                {site.identity ? <>主站用户 {site.identity.displayName}{site.balance !== null ? ` · 余额 ${site.balance}` : ''}</> : site.disabled ? '主站账号已停用' : isAdmin ? '管理员（不扣积分）' : '未登录主站'}
              </span>
            )}
            <a href="/admin/" className="text-xs text-muted-foreground hover:text-foreground">管理</a>
          </span>
        </header>
        {storageNote && (
          <Alert className="m-3 mb-0" variant="destructive"><AlertDescription>{storageNote}</AlertDescription></Alert>
        )}
        {needsConfig && (
          <Alert className="m-3">
            <AlertTitle>服务尚未配置完成</AlertTitle>
            <AlertDescription>模型或搜索服务未配置，管理员可在<a className="underline mx-1" href="/admin/">管理后台</a>填写。配置完成前无法发起搜索。</AlertDescription>
          </Alert>
        )}
        {site && !site.configured && (
          <Alert className="m-3" variant="destructive">
            <AlertTitle>主站关联配置不完整</AlertTitle>
            <AlertDescription>本站按主站积分提供搜索，但关联配置不完整或服务令牌无效。管理员可在<a className="underline mx-1" href="/admin/">管理后台</a>检查；修复前暂停搜索，不会改为免费。</AlertDescription>
          </Alert>
        )}
        {site && site.configured && !site.available && (
          <Alert className="m-3" variant="destructive">
            <AlertTitle>主站暂时不可用</AlertTitle>
            <AlertDescription>暂时无法向主站确认身份和余额，已暂停搜索；恢复后刷新本页即可。主站恢复前不会改为免费搜索。</AlertDescription>
          </Alert>
        )}
        {site && site.available && !site.identity && site.disabled && (
          <Alert className="m-3" variant="destructive">
            <AlertTitle>该主站账号已停用</AlertTitle>
            <AlertDescription>主站拒绝了当前登录账号，本站不能为它提供搜索。如有疑问请联系主站管理员。</AlertDescription>
          </Alert>
        )}
        {site && site.available && !site.identity && !site.disabled && !isAdmin && (
          <Alert className="m-3">
            <LogIn className="size-4" />
            <AlertTitle>登录主站后即可搜索</AlertTitle>
            <AlertDescription>
              {price > 0 ? `每轮实际搜索消耗 ${price} 积分，未发起搜索的回复不扣积分。` : '当前每轮搜索免费。'}
              {site.loginUrl && <>请先<a className="underline mx-1" href={site.loginUrl} rel="noopener noreferrer">登录主站</a>，再回到此页刷新。</>}
            </AlertDescription>
          </Alert>
        )}
        <div ref={scroller} className="flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl px-4 py-6 space-y-6">
            {!active || active.messages.length === 0 ? (
              <Welcome onPick={setInput} price={site ? price : null} />
            ) : (
              active.messages.map((m, i) => <MessageView key={i} message={m} sourceNames={sourceNames} progress={'pending' in m && m.pending ? progress : null} onRetry={() => retry(m)} busy={busy} />)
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
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <LabelSelect
                  ariaLabel="类型标签"
                  value={activeLabels.mediaType ?? ''}
                  placeholder="类型：自动"
                  options={labelOptions(bootstrap.labels.mediaTypes, MEDIA_LABELS, activeLabels.mediaType)}
                  onChange={v => setLabels({ mediaType: v || null })}
                />
                <FormPicker
                  covered={bootstrap.labels.forms}
                  selected={activeLabels.forms}
                  onChange={forms => setLabels({ forms })}
                />
                {(activeLabels.mediaType || activeLabels.forms.length) && (
                  <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => setLabels({ mediaType: null, forms: [] })}><X />清除标签</Button>
                )}
              </div>
              {busy ? (
                <Button type="button" variant="outline" onClick={stop}><Square />停止</Button>
              ) : (
                <Button type="submit" disabled={!input.trim() || needsConfig || !canSend}><Send />发送</Button>
              )}
            </div>
          </div>
          <p className="mx-auto w-full max-w-3xl mt-2 text-xs text-muted-foreground">
            {site && price > 0 && !isAdmin ? `每轮实际搜索扣 ${price} 积分，未发起搜索的回复不扣积分。` : ''}
            次要标签用于缩小范围（最多 4 个），不选时由模型判断。{uncovered.length ? `暂无启用来源覆盖：${uncovered.map(m => MEDIA_LABELS[m]).join('、')}。` : ''}
            结果是搜索候选；文件、版本和链接有效性尚待核实。
          </p>
        </form>
      </main>
    </div>
  );
}

function labelOptions(covered: string[], labels: Record<string, string>, current: string | null) {
  const values = [...new Set([...covered, ...(current ? [current] : [])])];
  return values.map(v => ({ value: v, label: labels[v] ?? v }));
}
// Secondary tags narrow the field: at most four forms, offered only when some enabled source carries them.
const FORM_LIMIT = 4;
function FormPicker({ covered, selected, onChange }: { covered: string[]; selected: string[]; onChange: (forms: string[]) => void }) {
  const values = [...new Set([...covered, ...selected])];
  if (!values.length) return null;
  const toggle = (form: string) => {
    if (selected.includes(form)) onChange(selected.filter(f => f !== form));
    else if (selected.length < FORM_LIMIT) onChange([...selected, form]);
  };
  return (
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label="次要标签">
      {values.map(form => (
        <Button
          key={form}
          type="button"
          variant={selected.includes(form) ? 'default' : 'outline'}
          size="sm"
          className="h-7 px-2 text-xs"
          disabled={!selected.includes(form) && selected.length >= FORM_LIMIT}
          aria-pressed={selected.includes(form)}
          onClick={() => toggle(form)}
        >{FORM_LABELS[form] ?? form}</Button>
      ))}
    </div>
  );
}
function LabelSelect({ ariaLabel, value, placeholder, options, onChange }: { ariaLabel: string; value: string; placeholder: string; options: SelectOption[]; onChange: (v: string) => void }) {
  return (
    <Select
      aria-label={ariaLabel}
      size="sm"
      value={value || AUTO}
      onValueChange={v => onChange(v === AUTO ? '' : v)}
      options={[{ value: AUTO, label: placeholder }, ...options]}
    />
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-dvh items-center justify-center p-6"><div className="w-full max-w-md">{children}</div></div>;
}

function Welcome({ onPick, price }: { onPick: (text: string) => void; price: number | null }) {
  return (
    <div className="space-y-4 pt-12">
      <h1 className="text-2xl font-semibold">从一个明确的目标开始</h1>
      <p className="text-muted-foreground">说明作品名、资源类型和你在意的条件。每轮只查询少量来源；说“继续”会查下一批，每张候选卡片都保留原始链接。{price !== null && price > 0 ? `每轮实际搜索消耗 ${price} 积分。` : ''}</p>
      <div className="flex flex-wrap gap-2">
        {EXAMPLES.map(example => (
          <Button key={example} type="button" variant="outline" size="sm" onClick={() => onPick(example)}>{example}</Button>
        ))}
      </div>
    </div>
  );
}

function MessageView({ message, sourceNames, progress, onRetry, busy }: { message: Message; sourceNames: Map<string, SourceInfo>; progress: string | null; onRetry: () => void; busy: boolean }) {
  if (message.role === 'user') {
    return <div className="flex justify-end"><div className="max-w-[85%] rounded-lg bg-primary text-primary-foreground px-3 py-2 whitespace-pre-wrap">{message.content}</div></div>;
  }
  return (
    <div className="space-y-2">
      {message.pending ? <p className="text-sm text-muted-foreground" aria-live="polite">{progress ?? '搜索中'}…</p> : null}
      {message.result && <ResultView result={message.result} sourceNames={sourceNames} />}
      {!message.pending && !message.result && <p className="text-sm">{message.content}</p>}
      {message.error && message.error !== 'cancelled' && <p className="text-sm text-destructive">{message.error}</p>}
      {!message.pending && message.retryBody && (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onRetry}><RotateCcw />重试本轮（沿用本轮，不另起一轮）</Button>
      )}
    </div>
  );
}

function Sidebar({ conversations, activeId, confirmDelete, confirmClear, onSelect, onNew, onAskDelete, onAskClear, onDelete, onClear, siteName, identity, onClose }: {
  conversations: Conversation[]; activeId: string; confirmDelete: string | null; confirmClear: boolean;
  onSelect: (id: string) => void; onNew: () => void; onAskDelete: (id: string | null) => void; onAskClear: (v: boolean) => void; onDelete: (id: string) => void; onClear: () => void;
  siteName: string; identity: string | null; onClose: () => void;
}) {
  return (
    <div className="flex w-full flex-col">
      <div className="flex h-12 items-center justify-between px-3 border-b">
        <a href="/" className="font-semibold truncate">{siteName}</a>
        <Button variant="ghost" size="icon-xs" className="md:hidden" onClick={onClose} aria-label="关闭会话列表"><X /></Button>
      </div>
      {identity && <p className="px-3 pt-2 text-xs text-muted-foreground">本地会话按主站账号分开保存：{identity}</p>}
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
      <div className="border-t p-3 space-y-2">
        <p className="text-xs text-muted-foreground">会话只保存在此浏览器（IndexedDB），不上传到服务器；服务器只记录来源与用量的元数据。</p>
        {conversations.some(c => c.messages.length) && (
          confirmClear ? (
            <div className="flex items-center gap-2 text-xs">
              <span className="text-destructive">删除全部本地会话？</span>
              <Button variant="ghost" size="sm" className="h-7 px-2 text-xs text-destructive" onClick={onClear}>确认清空</Button>
              <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => onAskClear(false)}>取消</Button>
            </div>
          ) : (
            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => onAskClear(true)}><Trash2 />清除全部会话</Button>
          )
        )}
      </div>
    </div>
  );
}
