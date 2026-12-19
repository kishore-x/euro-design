/* ============================================================
   Qualtech OS — server sync (loaded first, before the app)

   1. Asks the backend for the latest data and copies it into
      localStorage, so the app's existing load() functions read
      the shared server copy.
   2. Loads the app scripts in order, then starts the app.
   3. Every save() also calls syncPush(), which sends that data
      block to the server.

   If there is no backend (index.html opened directly, or a
   static host), the app runs exactly as before: data stays in
   this browser only.

   Two people editing at once: each save carries the version it
   was based on. If someone else saved first, the server refuses
   and this page reloads with their latest data instead of
   silently overwriting it.
   ============================================================ */
'use strict';

const SYNC_BUILD = '52';
const QT_PW_LS = 'qualtech-pw';
declare var QT_DEMO_PW: string | undefined;
function qtAuth(pw?: string): Record<string, string> {
  let p = pw;
  if (p === undefined) { try { p = localStorage.getItem(QT_PW_LS) || ''; } catch { p = ''; } }
  return p ? { Authorization: 'Basic ' + btoa(':' + p) } : {};
}
const SYNC_SCRIPTS = ['data', 'jcr-data', 'app', 'tender', 'procure', 'billing', 'transfer'];
/** must match the *_LS keys in the app and STORE_KEYS on the server */
const SYNC_KEYS = ['qualtech-inv-v3', 'qualtech-jcr-v3', 'qualtech-tender-v2', 'qualtech-mr-v1', 'qualtech-billing-v2'];

type SyncMode = 'server' | 'local';
type SyncStatus = 'saved' | 'saving' | 'offline' | 'error';

let syncMode: SyncMode = 'local';
const syncVersions: Record<string, number> = {};
const syncInFlight: Record<string, boolean> = {};
/** latest unsent data per key (only the newest copy matters) */
const syncPending: Record<string, unknown> = {};
let syncRetryTimer: ReturnType<typeof setTimeout> | null = null;

window.qtDeferBoot = true;

/* ---------- status pill ---------- */
function syncSetStatus(s: SyncStatus) {
  if (syncMode !== 'server') return;
  let el = document.getElementById('sync-status');
  if (!el) { el = document.createElement('div'); el.id = 'sync-status'; document.body.appendChild(el); }
  const label = { saved: 'All changes saved', saving: 'Saving…', offline: 'Offline — retrying', error: 'Not saved — check connection' }[s];
  el.className = 'sync-' + s;
  el.textContent = label;
  el.title = s === 'saved' ? 'Data is stored on the Qualtech server' : label;
}

/* ---------- push ---------- */
/** Called by every save function in the app. */
function syncPush(key: string, data: unknown) {
  if (syncMode !== 'server') return;
  syncPending[key] = data;
  syncFlush(key);
}

async function syncFlush(key: string) {
  if (syncInFlight[key] || !(key in syncPending)) return;
  const data = syncPending[key];
  delete syncPending[key];
  syncInFlight[key] = true;
  syncSetStatus('saving');
  try {
    const res = await fetch('api/stores/' + encodeURIComponent(key), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...qtAuth() },
      body: JSON.stringify({ baseVersion: syncVersions[key] || 0, data }),
    });
    if (res.status === 409) {
      // someone else saved first: take their copy and reload
      const latest = await res.json();
      syncVersions[key] = latest.version;
      try { localStorage.setItem(key, JSON.stringify(latest.data)); } catch {}
      for (const k in syncPending) delete syncPending[k];
      if (typeof toast === 'function') toast('Someone else just updated this data — loading the latest copy');
      setTimeout(() => location.reload(), 1800);
      return;
    }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    syncVersions[key] = (await res.json()).version;
  } catch {
    // network or server problem: keep the newest copy and retry
    if (!(key in syncPending)) syncPending[key] = data;
    syncSetStatus('offline');
    if (!syncRetryTimer) syncRetryTimer = setTimeout(() => { syncRetryTimer = null; Object.keys(syncPending).forEach(syncFlush); }, 5000);
    return;
  } finally {
    syncInFlight[key] = false;
  }
  if (key in syncPending) return syncFlush(key);
  if (!Object.keys(syncPending).length && !Object.values(syncInFlight).some(Boolean)) syncSetStatus('saved');
}

window.addEventListener('beforeunload', e => {
  if (syncMode === 'server' && (Object.keys(syncPending).length || Object.values(syncInFlight).some(Boolean))) {
    e.preventDefault();
    e.returnValue = '';
  }
});

/* ---------- start-up ---------- */
async function syncPull(): Promise<boolean> {
  if (location.protocol === 'file:') return false;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 4000);
  try {
    const res = await fetch('api/stores', { signal: ctl.signal, cache: 'no-store', headers: qtAuth() });
    if (res.status === 401) { try { localStorage.removeItem(QT_PW_LS); localStorage.removeItem(QT_USER_LS); } catch {} location.reload(); return false; }
    if (!res.ok || !(res.headers.get('content-type') || '').includes('json')) return false;
    const stores: Record<string, { version: number; data: unknown }> = await res.json();
    for (const key of SYNC_KEYS) {
      const s = stores[key];
      if (s) {
        // server copy wins
        syncVersions[key] = s.version;
        try { localStorage.setItem(key, JSON.stringify(s.data)); } catch {}
      } else {
        // first run: upload whatever this browser already has
        syncVersions[key] = 0;
        let local: string | null = null;
        try { local = localStorage.getItem(key); } catch {}
        if (local) { try { syncPending[key] = JSON.parse(local); } catch {} }
      }
    }
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

function syncLoadScripts(done: () => void) {
  SYNC_SCRIPTS.forEach((name, i) => {
    const s = document.createElement('script');
    s.src = 'js/' + name + '.js?b=' + SYNC_BUILD;
    s.async = false; // keep execution order
    if (i === SYNC_SCRIPTS.length - 1) s.onload = done;
    document.body.appendChild(s);
  });
}

/** First run on a new server: upload the data the app just loaded, so everyone starts from the same copy. */
function syncUploadMissing() {
  const live: Record<string, unknown> = {
    'qualtech-inv-v3': state, 'qualtech-jcr-v3': jcr, 'qualtech-tender-v2': TDR,
    'qualtech-mr-v1': MR, 'qualtech-billing-v2': BILL,
  };
  for (const key of SYNC_KEYS) if (!syncVersions[key] && live[key]) syncPending[key] = live[key];
  Object.keys(syncPending).forEach(syncFlush);
}


/* ---------- sign-in page: password + one click per demo user ---------- */
const QT_USERS: { username: string; name: string; role: string; note: string }[] = [
  { username: 'suresh', name: 'R. Suresh',    role: 'Project Director',   note: 'Full overview of projects, tenders and stock' },
  { username: 'anitha', name: 'Anitha Rajan', role: 'Estimation Manager', note: 'Tenders, BOQ pricing and quotations' },
  { username: 'karthik', name: 'M. Karthik',   role: 'Procurement Lead',   note: 'Material requests, vendors and purchase orders' },
  { username: 'murugan', name: 'S. Murugan',   role: 'Site Engineer',      note: 'Site stock, transfers and job cost entries' },
];
const QT_USER_LS = 'qualtech-user';
function qtInitials(n: string) { return n.replace(/[^A-Za-z ]/g, ' ').split(/\s+/).filter(Boolean).slice(-2).map(w => w[0]).join('').toUpperCase(); }
function qtApplyUser(u: { name: string; role: string }) { COMPANY.user = u.name; COMPANY.role = u.role; }
function qtSignOut() { try { localStorage.removeItem(QT_USER_LS); } catch {} location.reload(); }
let qtAfterLogin: () => void = () => {};
function qtFindUser(q: string) {
  const k = q.trim().toLowerCase();
  return QT_USERS.findIndex(u => u.username === k || u.name.toLowerCase() === k);
}
async function qtSubmit(ev?: Event, quick?: number) {
  if (ev) ev.preventDefault();
  const un = document.getElementById('qt-user') as HTMLInputElement, pwEl = document.getElementById('qt-pw') as HTMLInputElement;
  const err = document.getElementById('qt-err')!;
  if (quick !== undefined) { un.value = QT_USERS[quick].username; if (!pwEl.value) pwEl.value = (typeof QT_DEMO_PW === 'string' ? QT_DEMO_PW : ''); }
  err.textContent = '';
  const i = qtFindUser(un.value), pw = pwEl.value;
  if (!un.value.trim()) { err.textContent = 'Enter your username.'; un.focus(); return; }
  if (i < 0) { err.textContent = 'Unknown username. Try: ' + QT_USERS.map(u => u.username).join(', '); un.focus(); return; }
  if (!pw) { err.textContent = 'Enter your password.'; pwEl.focus(); return; }
  let ok = location.protocol === 'file:';
  if (!ok) {
    try { const r = await fetch('api/health', { headers: qtAuth(pw), cache: 'no-store' }); ok = r.status !== 401; }
    catch { ok = true; /* server unreachable: local mode */ }
  }
  if (!ok) { err.textContent = 'Wrong password. Try again.'; pwEl.select(); return; }
  try { localStorage.setItem(QT_PW_LS, pw); localStorage.setItem(QT_USER_LS, JSON.stringify(QT_USERS[i])); } catch {}
  document.getElementById('qt-login')?.remove();
  qtAfterLogin();
}
function qtLoginGate(next: () => void) {
  let saved: { name: string; role: string } | null = null, pw = '';
  try { saved = JSON.parse(localStorage.getItem(QT_USER_LS) || 'null'); pw = localStorage.getItem(QT_PW_LS) || ''; } catch {}
  if (saved && pw && QT_USERS.some(u => u.name === saved!.name)) return next();
  qtAfterLogin = next;
  const st = document.createElement('style');
  st.textContent = `#qt-login{position:fixed;inset:0;z-index:9999;background:var(--bg);display:flex;align-items:center;justify-content:center;padding:24px;overflow:auto}
  #qt-login .box{width:100%;max-width:420px;text-align:center}
  #qt-login img{height:60px;margin-bottom:18px}
  #qt-login h1{font-size:22px;color:var(--ink);letter-spacing:-.02em;margin-bottom:4px}
  #qt-login p.s{color:var(--muted);margin-bottom:20px}
  #qt-login form{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:22px;box-shadow:var(--shadow);text-align:left}
  #qt-login label{display:block;font-size:12px;font-weight:600;color:var(--muted);margin-bottom:6px}
  #qt-login input{width:100%;padding:11px 14px;border:1px solid var(--line);border-radius:10px;font:inherit;background:var(--surface);color:var(--ink);margin-bottom:14px}
  #qt-login input:focus{outline:none;border-color:var(--blue);box-shadow:0 0 0 3px var(--blue-l)}
  #qt-err{color:var(--red);font-size:13px;min-height:18px;margin:-4px 0 8px}
  #qt-login .go{width:100%;padding:12px;border:0;border-radius:10px;background:var(--blue);color:#fff;font:inherit;font-weight:700;cursor:pointer}
  #qt-login .go:hover{background:var(--blue-d)}
  #qt-login .q{margin:22px 0 10px;font-size:12px;font-weight:600;color:var(--dim);text-transform:uppercase;letter-spacing:.08em}
  #qt-login .grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
  #qt-login .card{display:flex;gap:10px;align-items:center;text-align:left;padding:12px;border:1px solid var(--line);border-radius:12px;background:var(--surface);cursor:pointer;transition:border-color .15s,box-shadow .15s;font:inherit}
  #qt-login .card:hover,#qt-login .card:focus-visible{border-color:var(--blue);box-shadow:var(--shadow-lg);outline:none}
  #qt-login .av{flex:none;width:36px;height:36px;border-radius:50%;background:var(--blue);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:12px}
  #qt-login .card b{display:block;color:var(--ink);font-size:13px;white-space:nowrap}
  #qt-login .r{display:block;color:var(--blue);font-size:11.5px;font-weight:600}
  @media(max-width:460px){#qt-login .grid{grid-template-columns:1fr}}`;
  document.head.appendChild(st);
  const demo = typeof QT_DEMO_PW === 'string' ? QT_DEMO_PW : '';
  const d = document.createElement('div');
  d.id = 'qt-login';
  d.innerHTML = `<div class="box"><img src="css/ed-logo.png" alt="Euro Desiigns">
    <h1>Sign in to Euro Desiigns</h1><p class="s">Enter your username and password</p>
    <form id="qt-form" onsubmit="qtSubmit(event)" autocomplete="off">
      <label for="qt-user">Username</label><input id="qt-user" placeholder="e.g. suresh" autocomplete="username" autofocus>
      <label for="qt-pw">Password</label><input id="qt-pw" type="password" autocomplete="current-password" value="${demo.replace(/"/g, '&quot;')}">
      <div id="qt-err" role="alert"></div>
      <button class="go" type="submit">Sign in</button>
    </form>
    <div class="q">Quick sign-in (demo users)</div>
    <div class="grid">${QT_USERS.map((u, i) => `<button type="button" class="card" onclick="qtSubmit(undefined, ${i})"><span class="av">${qtInitials(u.name)}</span><span><b>${u.name}</b><span class="r">${u.role}</span></span></button>`).join('')}</div></div>`;
  document.body.appendChild(d);
}

qtLoginGate(() => syncPull().then(ok => {
  syncMode = ok ? 'server' : 'local';
  syncLoadScripts(() => {
    const start = () => {
      try { qtApplyUser(JSON.parse(localStorage.getItem(QT_USER_LS) || 'null') || QT_USERS[0]); } catch { qtApplyUser(QT_USERS[0]); }
      boot(); syncSetStatus('saved'); if (syncMode === 'server') syncUploadMissing();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  });
}));
