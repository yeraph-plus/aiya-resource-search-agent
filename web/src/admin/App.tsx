import { useEffect, useState } from 'react';
import { api, setCsrf } from '@/lib/api';
import type { SessionView } from '@/lib/types';
import { Login } from './Login';
import { Settings } from './Settings';
import { Sources } from './Sources';

type SessionState = { status: 'checking' } | { status: 'anonymous' } | { status: 'authenticated'; session: SessionView };
type Page = 'settings' | 'sources';
const PAGES: { id: Page; label: string }[] = [{ id: 'settings', label: '设置' }, { id: 'sources', label: '来源' }];

export function AdminApp() {
  const [state, setState] = useState<SessionState>({ status: 'checking' });
  const [page, setPage] = useState<Page>(() => (location.hash === '#sources' ? 'sources' : 'settings'));
  useEffect(() => {
    api.session().then(s => { setCsrf(s.csrfToken); setState({ status: 'authenticated', session: s }); })
      .catch(() => setState({ status: 'anonymous' }));
  }, []);
  if (state.status === 'checking') return <Center>正在检查登录状态…</Center>;
  if (state.status === 'anonymous') return <Login onSuccess={s => { setCsrf(s.csrfToken); setState({ status: 'authenticated', session: s }); }} />;
  return (
    <Shell username={state.session.username} page={page} onNavigate={id => { setPage(id); location.hash = id === 'settings' ? '' : id; }} onLogout={() => { void api.logout().catch(() => {}); setState({ status: 'anonymous' }); }}>
      {page === 'sources' ? <Sources /> : <Settings />}
    </Shell>
  );
}

function Shell({ username, page, onNavigate, onLogout, children }: { username: string; page: Page; onNavigate: (id: Page) => void; onLogout: () => void; children: React.ReactNode }) {
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="sticky top-0 z-10 flex h-12 items-center gap-4 border-b bg-background/95 px-4">
        <a href="/admin/" className="font-semibold">管理后台</a>
        <nav className="flex items-center gap-1 text-sm">
          {PAGES.map(p => <button key={p.id} type="button" aria-current={page === p.id ? 'page' : undefined} onClick={() => onNavigate(p.id)} className={`rounded-md px-2 py-1 ${page === p.id ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'}`}>{p.label}</button>)}
        </nav>
        <span className="ml-auto text-sm text-muted-foreground">{username}</span>
        <a href="/" className="text-sm text-muted-foreground hover:text-foreground">查看前台</a>
        <button type="button" className="text-sm text-muted-foreground hover:text-foreground" onClick={onLogout}>退出</button>
      </header>
      <main className={`mx-auto w-full px-4 py-6 ${page === 'sources' ? 'max-w-6xl' : 'max-w-3xl'}`}>{children}</main>
    </div>
  );
}

function Center({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-dvh items-center justify-center p-6"><p className="text-sm text-muted-foreground">{children}</p></div>;
}
