import { useEffect, useState } from 'react';
import { api, setCsrf } from '@/lib/api';
import type { SessionView, SettingsView } from '@/lib/types';
import { Login } from './Login';
import { Settings } from './Settings';

type SessionState = { status: 'checking' } | { status: 'anonymous' } | { status: 'authenticated'; session: SessionView };

export function AdminApp() {
  const [state, setState] = useState<SessionState>({ status: 'checking' });
  useEffect(() => {
    api.session().then(s => { setCsrf(s.csrfToken); setState({ status: 'authenticated', session: s }); })
      .catch(() => setState({ status: 'anonymous' }));
  }, []);
  if (state.status === 'checking') return <Center>正在检查登录状态…</Center>;
  if (state.status === 'anonymous') return <Login onSuccess={s => { setCsrf(s.csrfToken); setState({ status: 'authenticated', session: s }); }} />;
  return (
    <Shell username={state.session.username} onLogout={() => { void api.logout().catch(() => {}); setState({ status: 'anonymous' }); }}>
      <Settings />
    </Shell>
  );
}

function Shell({ username, onLogout, children }: { username: string; onLogout: () => void; children: React.ReactNode }) {
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="sticky top-0 z-10 flex h-12 items-center gap-3 border-b bg-background/95 px-4">
        <a href="/admin/" className="font-semibold">管理后台</a>
        <span className="text-sm text-muted-foreground">{username}</span>
        <a href="/" className="ml-auto text-sm text-muted-foreground hover:text-foreground">查看前台</a>
        <button type="button" className="text-sm text-muted-foreground hover:text-foreground" onClick={onLogout}>退出</button>
      </header>
      <main className="mx-auto w-full max-w-3xl px-4 py-6">{children}</main>
    </div>
  );
}

function Center({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-dvh items-center justify-center p-6"><p className="text-sm text-muted-foreground">{children}</p></div>;
}
