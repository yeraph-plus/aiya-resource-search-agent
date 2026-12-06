import { useEffect, useState } from 'react';
import { api, setCsrf } from '@/lib/api';
import type { SessionView } from '@/lib/types';
import { Login } from './Login';
import { SettingsPage, SettingsProvider } from './Settings';
import { Sources } from './Sources';
import { Logs } from './Logs';

type SessionState = { status: 'checking' } | { status: 'anonymous' } | { status: 'authenticated'; session: SessionView };
type Page = 'settings' | 'sources' | 'logs';
const PAGES: { id: Page; label: string }[] = [
  { id: 'settings', label: '设置' },
  { id: 'sources', label: '来源' },
  { id: 'logs', label: '日志' },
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

function hashPage(): Page {
  const h = location.hash.replace('#', '');
  if (PAGES.some(p => p.id === h)) return h as Page;
  return 'settings';
}

function Shell({ username, onLogout }: { username: string; onLogout: () => void }) {
  const [page, setPage] = useState<Page>(() => hashPage());
  const nav = (id: Page) => { setPage(id); location.hash = id === 'settings' ? '' : id; };
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="sticky top-0 z-10 flex h-12 items-center gap-4 border-b bg-background/95 px-4">
        <a href="/admin/" className="font-semibold">管理后台</a>
        <nav className="flex items-center gap-1 text-sm">
          {PAGES.map(p => <button key={p.id} type="button" aria-current={page === p.id ? 'page' : undefined} onClick={() => nav(p.id)} className={`rounded-md px-2 py-1 ${page === p.id ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'}`}>{p.label}</button>)}
        </nav>
        <span className="ml-auto text-sm text-muted-foreground">{username}</span>
        <a href="/" className="text-sm text-muted-foreground hover:text-foreground">查看前台</a>
        <button type="button" className="text-sm text-muted-foreground hover:text-foreground" onClick={onLogout}>退出</button>
      </header>
      <main className={`mx-auto w-full px-4 py-6 ${page === 'sources' ? 'max-w-6xl' : 'max-w-4xl'}`}>
        {page === 'settings' ? <SettingsPage />
          : page === 'logs' ? <Logs />
          : <Sources />}
      </main>
    </div>
  );
}

function Center({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-dvh items-center justify-center p-6"><p className="text-sm text-muted-foreground">{children}</p></div>;
}
