import { useEffect, useState } from 'react';
import { api, setCsrf } from '@/lib/api';
import type { SessionView, SourcesView } from '@/lib/types';
import { Login } from './Login';
import { AdminPanel, ModelPanel, Readiness, SearchPanel, SettingsProvider, SitePanel, useSettings } from './Settings';
import { Sources } from './Sources';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

type SessionState = { status: 'checking' } | { status: 'anonymous' } | { status: 'authenticated'; session: SessionView };
type Page = 'dashboard' | 'model' | 'search' | 'site' | 'admin' | 'sources';
const PAGES: { id: Page; label: string }[] = [
  { id: 'dashboard', label: '仪表盘' },
  { id: 'model', label: '模型' },
  { id: 'search', label: '搜索' },
  { id: 'site', label: '主站' },
  { id: 'admin', label: '管理' },
  { id: 'sources', label: '来源' },
];

export function AdminApp() {
  const [state, setState] = useState<SessionState>({ status: 'checking' });
  useEffect(() => {
    api.session().then(s => { setCsrf(s.csrfToken); setState({ status: 'authenticated', session: s }); })
      .catch(() => setState({ status: 'anonymous' }));
  }, []);
  if (state.status === 'checking') return <Center>正在检查登录状态…</Center>;
  if (state.status === 'anonymous') return <Login onSuccess={s => { setCsrf(s.csrfToken); setState({ status: 'authenticated', session: s }); }} />;
  return (
    <SettingsProvider>
      <Shell username={state.session.username} onLogout={() => { void api.logout().catch(() => {}); setState({ status: 'anonymous' }); }} />
    </SettingsProvider>
  );
}

function hashPage(core: boolean): Page {
  const h = location.hash.replace('#', '');
  if (PAGES.some(p => p.id === h) && (h !== 'site' || core)) return h as Page;
  return 'dashboard';
}

function Shell({ username, onLogout }: { username: string; onLogout: () => void }) {
  const s = useSettings();
  const core = s.view.capabilities.siteIntegration;
  const [page, setPage] = useState<Page>(() => hashPage(core));
  const nav = (id: Page) => { setPage(id); location.hash = id === 'dashboard' ? '' : id; };
  const pages = PAGES.filter(p => p.id !== 'site' || core);
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="sticky top-0 z-10 flex h-12 items-center gap-4 border-b bg-background/95 px-4">
        <a href="/admin/" className="font-semibold">管理后台</a>
        <nav className="flex items-center gap-1 text-sm">
          {pages.map(p => <button key={p.id} type="button" aria-current={page === p.id ? 'page' : undefined} onClick={() => nav(p.id)} className={`rounded-md px-2 py-1 ${page === p.id ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'}`}>{p.label}</button>)}
        </nav>
        <span className="ml-auto text-sm text-muted-foreground">{username}</span>
        <a href="/" className="text-sm text-muted-foreground hover:text-foreground">查看前台</a>
        <button type="button" className="text-sm text-muted-foreground hover:text-foreground" onClick={onLogout}>退出</button>
      </header>
      <main className={`mx-auto w-full px-4 py-6 ${page === 'sources' ? 'max-w-6xl' : 'max-w-3xl'}`}>
        {page === 'dashboard' ? <Dashboard onNavigate={nav} />
          : page === 'model' ? <ModelPanel />
          : page === 'search' ? <SearchPanel />
          : page === 'site' ? <SitePanel />
          : page === 'admin' ? <AdminPanel />
          : <Sources />}
      </main>
    </div>
  );
}

function Dashboard({ onNavigate }: { onNavigate: (id: Page) => void }) {
  const s = useSettings();
  const [src, setSrc] = useState<SourcesView | null>(null);
  useEffect(() => { api.sources().then(setSrc).catch(() => {}); }, []);
  const ready = src?.sources.filter(x => x.assessment.state === 'ready').length;
  const enabled = src?.sources.filter(x => x.desiredEnabled).length;
  return (
    <div className="space-y-4">
      <Readiness view={s.view} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">来源概况</CardTitle>
            <CardDescription>启用的来源决定每轮搜索的范围。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>{src ? <>可用 {ready} · 已启用 {enabled} · 已登记 {src.sources.length} · 配方 {src.sourcesVersion}</> : '正在读取来源表…'}</p>
            <Button size="sm" variant="outline" onClick={() => onNavigate('sources')}>前往来源管理</Button>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">站点信息</CardTitle>
            <CardDescription>站点名称与访问范围随设置保存。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>站点名称：{s.draft.siteName}</p>
            <p>访问范围：{s.draft.access === 'core' ? '主站关联' : s.draft.access === 'public' ? '对访客开放' : '仅管理员可搜索'}</p>
            <Button size="sm" variant="outline" onClick={() => onNavigate('admin')}>前往管理设置</Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function Center({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-dvh items-center justify-center p-6"><p className="text-sm text-muted-foreground">{children}</p></div>;
}
