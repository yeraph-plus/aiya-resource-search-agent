import { useEffect, useMemo, useRef, useState } from 'react';
import { Compass, LogIn, Plus, RotateCcw, Send, ShieldCheck, Square, Trash2, UserRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Separator } from '@/components/ui/separator';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { SidebarProvider, Sidebar, SidebarHeader, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupAction, SidebarGroupContent, SidebarGroupLabel, SidebarInset, SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem, SidebarTrigger, useSidebar } from '@/components/ui/sidebar';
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
const newConversation = (): Conversation => ({ id: newId(), title: '新对话', createdAt: Date.now(), updatedAt: Date.now(), cursor: null, labels: { mediaTypes: [], forms: [] }, messages: [] });
const SITE_SUBTITLE = '资源搜索助手';
const bare = (c: Conversation): StoredConversation => ({ ...c, messages: c.messages as unknown[] });
// Conversations saved before R3-H carried a task label; it is dropped. A single mediaType (R3-H form)
// upgrades to a one-element mediaTypes list.
const normalizeLabels = (labels: unknown): Labels => {
  const raw = (labels ?? {}) as { mediaType?: unknown; mediaTypes?: unknown; forms?: unknown };
  const list = Array.isArray(raw.mediaTypes) ? raw.mediaTypes.filter((t): t is string => typeof t === 'string') : [];
  const legacy = typeof raw.mediaType === 'string' && raw.mediaType ? [raw.mediaType] : [];
  return { mediaTypes: [...new Set([...legacy, ...list])].slice(0, ALL_MEDIA.length), forms: Array.isArray(raw.forms) ? raw.forms.filter((f): f is string => typeof f === 'string').slice(0, 4) : [] };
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
  const activeLabels: Labels = active?.labels ?? { mediaTypes: [], forms: [] };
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
  const isNewChat = !active || active.messages.length === 0;

  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight }); }, [active?.messages.length, progress]);

  function update(id: string, fn: (c: Conversation) => Conversation) {
    setConversations(list => list.map(c => (c.id === id ? { ...fn(c), updatedAt: Date.now() } : c)));
  }
  function startNew() {
    const conversation = newConversation();
    setConversations(list => [conversation, ...list]);
    setActiveId(conversation.id);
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
      ...(current.labels.mediaTypes.length ? { mediaTypes: current.labels.mediaTypes } : {}),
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
      <TooltipProvider delayDuration={0}>
        <Centered>
          <Alert>
            <ShieldCheck className="size-4" />
            <AlertTitle>当前仅管理员可以使用搜索</AlertTitle>
            <AlertDescription>管理员可在后台调整访问范围。<a className="underline ml-1" href="/admin/">前往管理后台</a></AlertDescription>
          </Alert>
        </Centered>
      </TooltipProvider>
    );
  }

  const price = site?.pricePerRound ?? 0;
  // Gate states are expressed as a small hint above the send button, never as blocking banners.
  const gateHint: { text: string; login?: boolean } | null = (() => {
    if (needsConfig) return { text: '搜索服务尚未配置，请管理员在后台完成后使用。' };
    if (!site) return null;
    if (!site.configured) return { text: '主站关联配置不完整，搜索暂不可用；管理员可在后台检查，修复前不会改为免费。' };
    if (!site.available) return { text: '主站暂时不可用，恢复后即可搜索。' };
    if (!site.identity && site.disabled) return { text: '该主站账号已停用，无法搜索。' };
    if (!site.identity && !isAdmin) return { text: '登录主站后即可搜索。', login: true };
    return null;
  })();
  const composerProps = {
    input, setInput, onKeyDown, busy, stop, send, canSend,
    labels: activeLabels, setLabels,
    mediaCovered: bootstrap.labels.mediaTypes,
    sources: bootstrap.sources,
    site, price, isAdmin,
    gateHint, storageNote,
  };
  return (
    <TooltipProvider delayDuration={0}>
      <SidebarProvider>
      <AppSidebar
        siteName={bootstrap.siteName}
        conversations={conversations}
        activeId={active?.id ?? ''}
        confirmDelete={confirmDelete}
        confirmClear={confirmClear}
        identity={site?.identity?.displayName ?? null}
        onSelect={id => { if (busy) stop(); setActiveId(id); }}
        onNew={startNew}
        onAskDelete={setConfirmDelete}
        onAskClear={v => { setConfirmDelete(null); setConfirmClear(v); }}
        onDelete={id => { void removeConversation(id); }}
        onClear={() => { void clearAll(); }}
      />
      <SidebarInset className="flex flex-col h-dvh">
        <header className="flex h-12 shrink-0 sticky top-0 z-10 items-center gap-2 border-b bg-background px-3">
          <Tooltip>
            <TooltipTrigger asChild>
              <SidebarTrigger aria-label="折叠或展开侧栏" />
            </TooltipTrigger>
            <TooltipContent>折叠 / 展开侧栏</TooltipContent>
          </Tooltip>
          <Separator orientation="vertical" className="data-[orientation=vertical]:h-4" />
          <span className="truncate text-sm font-medium">{active?.title ?? '新对话'}</span>
          <div className="ml-auto flex items-center gap-1">
            {site && (
              <span className="hidden sm:inline text-xs text-muted-foreground mr-2" data-testid="site-chip">
                {site.identity ? <>主站用户 {site.identity.displayName}{site.balance !== null ? ` · 余额 ${site.balance}` : ''}</> : site.disabled ? '主站账号已停用' : isAdmin ? '管理员（不扣积分）' : '未登录主站'}
              </span>
            )}
            {site?.loginUrl && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="ghost" size="icon" asChild>
                    <a href={site.loginUrl} rel="noopener noreferrer" aria-label="登录主站">
                      {site.identity ? <UserRound /> : <LogIn />}
                    </a>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{site.identity ? '主站账号' : '登录主站'}</TooltipContent>
              </Tooltip>
            )}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon" asChild>
                  <a href="/admin/" aria-label="管理后台"><ShieldCheck /></a>
                </Button>
              </TooltipTrigger>
              <TooltipContent>管理后台</TooltipContent>
            </Tooltip>
          </div>
        </header>
        {isNewChat ? (
          <div className="flex flex-1 items-center justify-center overflow-y-auto px-4">
            <div className="w-full max-w-2xl space-y-6 py-8">
              <div className="text-center space-y-1">
                <h1 className="text-2xl font-semibold">从一个明确的目标开始</h1>
                <p className="text-muted-foreground text-sm">说明作品名、资源类型和你在意的条件。每轮只查询少量来源；说“继续”会查下一批，每张候选卡片都保留原始链接。</p>
              </div>
              <Composer {...composerProps} centered />
            </div>
          </div>
        ) : (
          <>
            <div ref={scroller} className="flex-1 overflow-y-auto">
              <div className="mx-auto w-full max-w-3xl px-4 py-6 space-y-6">
                {active!.messages.map((m, i) => <MessageView key={i} message={m} sourceNames={sourceNames} progress={'pending' in m && m.pending ? progress : null} onRetry={() => retry(m)} busy={busy} />)}
              </div>
            </div>
            <Composer {...composerProps} />
          </>
        )}
      </SidebarInset>
    </SidebarProvider>
    </TooltipProvider>
  );
}

// One tab strip: an "auto" slot (empty selection) plus multi-select type tabs; when types are chosen a
// forms sub-row appears below, filtered to the enabled sources covering the selected types.
const FORM_LIMIT = 4;
function Composer({ input, setInput, onKeyDown, busy, stop, send, canSend, labels, setLabels, mediaCovered, sources, site, price, isAdmin, gateHint, storageNote, centered }: {
  input: string; setInput: (v: string) => void; onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  busy: boolean; stop: () => void; send: () => void; canSend: boolean;
  labels: Labels; setLabels: (patch: Partial<Labels>) => void;
  mediaCovered: string[]; sources: Bootstrap['sources'];
  site: SiteBootstrap | null; price: number; isAdmin: boolean;
  gateHint: { text: string; login?: boolean } | null; storageNote: string | null; centered?: boolean;
}) {
  // Forms offered under the type tabs: enabled sources covering the selected types, plus the current picks.
  const formsList = (() => {
    const out = new Set(labels.forms);
    if (labels.mediaTypes.length) {
      const picked = new Set(labels.mediaTypes);
      for (const s of sources) if (s.mediaTypes.some(m => picked.has(m))) s.forms.forEach(f => out.add(f));
    }
    return [...out];
  })();
  const AUTO = 'auto';
  return (
    <form
      className={centered ? '' : 'border-t px-4 py-3'}
      onSubmit={e => { e.preventDefault(); void send(); }}
    >
      <div className={centered ? '' : 'mx-auto w-full max-w-3xl'}>
        <div className="space-y-2">
          <ToggleGroup
            type="multiple"
            variant="outline"
            size="sm"
            className="flex-wrap"
            value={labels.mediaTypes.length ? labels.mediaTypes : [AUTO]}
            onValueChange={v => {
              // Clicking 自动 clears the selection; picking a type while 自动 is on just picks the type.
              if (v.includes(AUTO) && labels.mediaTypes.length) setLabels({ mediaTypes: [] });
              else setLabels({ mediaTypes: v.filter(t => t !== AUTO) });
            }}
            aria-label="资源类型（可多选，空选为自动）"
          >
            <ToggleGroupItem value={AUTO} className="rounded-full px-3">自动</ToggleGroupItem>
            {mediaCovered.map(m => (
              <ToggleGroupItem key={m} value={m} className="rounded-full px-3">{MEDIA_LABELS[m] ?? m}</ToggleGroupItem>
            ))}
          </ToggleGroup>
          {labels.mediaTypes.length > 0 && formsList.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">形态</span>
              <ToggleGroup
                type="multiple"
                variant="outline"
                size="sm"
                className="flex-wrap"
                value={labels.forms}
                onValueChange={v => setLabels({ forms: v })}
                aria-label="资源形态"
              >
                {formsList.map(f => (
                  <ToggleGroupItem
                    key={f}
                    value={f}
                    disabled={!labels.forms.includes(f) && labels.forms.length >= FORM_LIMIT}
                    className="h-7 px-2 text-xs"
                  >{FORM_LABELS[f] ?? f}</ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
          )}
          <div className="rounded-lg border bg-card p-2 focus-within:ring-2 focus-within:ring-ring/40">
            <Textarea
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              rows={centered ? 3 : 2}
              maxLength={3000}
              placeholder="说明作品名、资源类型和你在意的条件"
              className="min-h-16 resize-none border-0 bg-transparent shadow-none focus-visible:ring-0"
              aria-label="搜索需求"
            />
            <div className="flex items-center justify-end">
              {busy ? (
                <Button type="button" variant="outline" onClick={stop}><Square />停止</Button>
              ) : (
                <Button type="submit" disabled={!input.trim() || !canSend}><Send />发送</Button>
              )}
            </div>
          </div>
          <div className="space-y-0.5 text-xs text-muted-foreground">
            {gateHint && (
              <p className="text-amber-600 dark:text-amber-400">
                {gateHint.text}
                {gateHint.login && site?.loginUrl && <a className="underline mx-1" href={site.loginUrl} rel="noopener noreferrer">登录主站</a>}
              </p>
            )}
            {site && price > 0 && !isAdmin && <p>每轮实际搜索扣 {price} 积分，未发起搜索的回复不扣积分。</p>}
            <p>{storageNote ?? '会话只保存在此浏览器（IndexedDB），不上传到服务器。'}结果是搜索候选，文件、版本和链接有效性待核实。</p>
          </div>
        </div>
      </div>
    </form>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-dvh items-center justify-center p-6"><div className="w-full max-w-md">{children}</div></div>;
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

// Left rail: logo, site title with subtitle, then the conversation history — nothing else.
function AppSidebar({ siteName, conversations, activeId, confirmDelete, confirmClear, identity, onSelect, onNew, onAskDelete, onAskClear, onDelete, onClear }: {
  siteName: string; conversations: Conversation[]; activeId: string; confirmDelete: string | null; confirmClear: boolean; identity: string | null;
  onSelect: (id: string) => void; onNew: () => void; onAskDelete: (id: string | null) => void; onAskClear: (v: boolean) => void; onDelete: (id: string) => void; onClear: () => void;
}) {
  const { isMobile, setOpenMobile } = useSidebar();
  const pick = (id: string) => { onSelect(id); if (isMobile) setOpenMobile(false); };
  return (
    <Sidebar>
      <SidebarHeader>
        <div className="flex items-center gap-2 px-2 py-1.5">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground" aria-hidden="true"><Compass className="size-4" /></div>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">{siteName}</p>
            <p className="truncate text-xs text-muted-foreground">{SITE_SUBTITLE}</p>
          </div>
        </div>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>会话</SidebarGroupLabel>
          <SidebarGroupAction onClick={onNew} aria-label="新建对话" title="新建对话"><Plus /><span className="sr-only">新建对话</span></SidebarGroupAction>
          <SidebarGroupContent>
            <SidebarMenu>
              {conversations.length === 0 && <li className="px-2 py-1 text-xs text-muted-foreground">还没有会话</li>}
              {conversations.map(c => (
                <SidebarMenuItem key={c.id}>
                  <SidebarMenuButton isActive={c.id === activeId} onClick={() => pick(c.id)} title={c.title}>
                    <span className="truncate">{c.title}</span>
                  </SidebarMenuButton>
                  {confirmDelete === c.id ? (
                    <SidebarMenuAction onClick={() => onDelete(c.id)} className="text-destructive text-xs" aria-label={`确认删除 ${c.title}`}>确认</SidebarMenuAction>
                  ) : (
                    <SidebarMenuAction showOnHover onClick={() => onAskDelete(c.id)} aria-label={`删除 ${c.title}`}><Trash2 /></SidebarMenuAction>
                  )}
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <div className="space-y-2 px-2 pb-2">
          {identity && <p className="text-xs text-muted-foreground">本地会话按主站账号分开保存：{identity}</p>}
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
      </SidebarFooter>
    </Sidebar>
  );
}
