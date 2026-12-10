'use strict';

/* Earnova admin panel.
 * Talks to Supabase directly with the publishable key plus the signed-in admin's
 * own session. Every privileged operation is a Postgres function that checks
 * admin membership server-side, so nothing here can do more than the database allows.
 */

const CONFIG = {
  url: 'https://stlhrznjyzwrhmoggawm.supabase.co',
  key: 'sb_publishable__JPqvNGrkfee1vv5Yq8pGw_2LfOx0XV',
  storageKey: 'earnova.admin.session',
};

const S = {
  session: null,
  me: null,
  view: 'overview',
  params: {},
  cache: {},
  menuOpen: false,
};

/* ------------------------------ helpers ------------------------------ */
const $root = document.getElementById('root');
const $overlay = document.getElementById('overlay');
const $toast = document.getElementById('toast');

const esc = (v) => String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));
const num = (v) => (v === null || v === undefined || v === '' ? '—' : Number(v).toLocaleString('en-US'));
const pts = (v) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('en-US') + ' pts');
const dt = (v) => {
  if (!v) return '—';
  const d = new Date(v);
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};
const rel = (v) => {
  if (!v) return '—';
  const s = Math.floor((Date.now() - new Date(v).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  if (s < 2592000) return Math.floor(s / 86400) + 'd ago';
  return dt(v);
};
const badge = (v) => '<span class="badge ' + esc(String(v || 'neutral').toLowerCase()) + '">' + esc(v || '—') + '</span>';
const initials = (email) => (email || '?').slice(0, 2).toUpperCase();

function toast(msg, kind) {
  $toast.textContent = msg;
  $toast.className = 'toast ' + (kind || '');
  $toast.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { $toast.hidden = true; }, 3800);
}

function closeOverlay() { $overlay.innerHTML = ''; }

function drawer(title, subtitle, bodyHtml) {
  $overlay.innerHTML =
    '<div class="drawer-backdrop" data-action="close-overlay">' +
      '<aside class="drawer" data-stop="1">' +
        '<div class="drawer-head">' +
          '<div class="grow" style="flex:1;min-width:0">' +
            '<h3>' + esc(title) + '</h3>' +
            (subtitle ? '<div class="dim" style="font-size:12px">' + esc(subtitle) + '</div>' : '') +
          '</div>' +
          '<button class="btn btn-sm" data-action="close-overlay">Close</button>' +
        '</div>' +
        '<div class="drawer-body">' + bodyHtml + '</div>' +
      '</aside>' +
    '</div>';
}

function modal(opts) {
  const danger = opts.danger ? 'btn-danger' : 'btn-primary';
  $overlay.innerHTML =
    '<div class="modal-backdrop" data-action="close-overlay">' +
      '<div class="modal" data-stop="1">' +
        '<div class="modal-head"><h3>' + esc(opts.title) + '</h3>' +
          (opts.subtitle ? '<p>' + esc(opts.subtitle) + '</p>' : '') + '</div>' +
        '<div class="modal-body">' + (opts.body || '') + '</div>' +
        '<div class="modal-foot">' +
          '<button class="btn" data-action="close-overlay">Cancel</button>' +
          '<button class="btn ' + danger + '" data-action="modal-confirm">' + esc(opts.confirm || 'Confirm') + '</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  const btn = $overlay.querySelector('[data-action="modal-confirm"]');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    const label = btn.textContent;
    btn.innerHTML = '<span class="spinner"></span>';
    try {
      await opts.onConfirm($overlay);
      closeOverlay();
    } catch (err) {
      btn.disabled = false;
      btn.textContent = label;
      toast(err.message || 'Action failed', 'bad');
    }
  });
}

/* ------------------------------ session ------------------------------ */
function loadSession() {
  try {
    const raw = localStorage.getItem(CONFIG.storageKey);
    if (!raw) return null;
    const s = JSON.parse(raw);
    if (!s || !s.refresh_token) return null;
    return s;
  } catch (e) { return null; }
}
function saveSession(s) {
  S.session = s;
  try { localStorage.setItem(CONFIG.storageKey, JSON.stringify(s)); } catch (e) {}
}
function clearSession() {
  S.session = null;
  S.me = null;
  try { localStorage.removeItem(CONFIG.storageKey); } catch (e) {}
}

async function authRequest(path, body, useSession) {
  const headers = { apikey: CONFIG.key, 'Content-Type': 'application/json' };
  if (useSession && S.session) headers.Authorization = 'Bearer ' + S.session.access_token;
  const res = await fetch(CONFIG.url + path, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = { message: text }; }
  if (!res.ok) throw new Error((data && (data.error_description || data.msg || data.message)) || ('Request failed (' + res.status + ')'));
  return data;
}

async function signIn(email, password) {
  const data = await authRequest('/auth/v1/token?grant_type=password', { email, password });
  saveSession({
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
    user: { id: data.user.id, email: data.user.email },
  });
  await assertAdmin();
}

async function refreshSession() {
  if (!S.session || !S.session.refresh_token) throw new Error('Session expired');
  const data = await authRequest('/auth/v1/token?grant_type=refresh_token', { refresh_token: S.session.refresh_token });
  saveSession({
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
    user: { id: data.user.id, email: data.user.email },
  });
}

async function assertAdmin() {
  const rows = await api('/rest/v1/admin_users?select=role,user_id&user_id=eq.' + encodeURIComponent(S.session.user.id));
  if (!rows.length) {
    clearSession();
    throw new Error('This account is not an Earnova administrator.');
  }
  S.me = { id: S.session.user.id, email: S.session.user.email, role: rows[0].role };
}

async function api(path, opts) {
  opts = opts || {};
  if (!S.session) throw new Error('Not signed in');
  if (S.session.expires_at && S.session.expires_at < Math.floor(Date.now() / 1000) + 20) {
    await refreshSession();
  }
  const headers = {
    apikey: CONFIG.key,
    Authorization: 'Bearer ' + S.session.access_token,
    'Content-Type': 'application/json',
  };
  if (opts.prefer) headers.Prefer = opts.prefer;
  const res = await fetch(CONFIG.url + path, {
    method: opts.method || 'GET',
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401) {
    await refreshSession();
    return api(path, opts);
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = { message: text }; }
  if (!res.ok) {
    const msg = (data && (data.message || data.hint || data.details)) || ('Request failed (' + res.status + ')');
    throw new Error(msg);
  }
  return data;
}

const q = (path) => api('/rest/v1/' + path);
const rpc = (fn, body) => api('/rest/v1/rpc/' + fn, { method: 'POST', body: body || {} });

/* ------------------------------ shell ------------------------------ */
const NAV = [
  ['overview', 'Overview'],
  ['users', 'Users'],
  ['withdrawals', 'Withdrawals'],
  ['offers', 'Offers'],
  ['providers', 'Providers'],
  ['transactions', 'Ledger'],
  ['fraud', 'Fraud review'],
  ['support', 'Support'],
  ['audit', 'Audit log'],
  ['settings', 'Payout methods'],
];
const TITLES = {
  overview: ['Overview', 'Live state of the Earnova platform'],
  users: ['Users', 'Balances, status and history for every account'],
  withdrawals: ['Withdrawals', 'Review, approve and settle payout requests'],
  offers: ['Offers', 'Catalogue that the app shows to users'],
  providers: ['Providers', 'Offerwall and survey partners'],
  transactions: ['Ledger', 'Every points movement, double-entry'],
  fraud: ['Fraud review', 'Signals computed from live data'],
  support: ['Support', 'Tickets raised from the app'],
  audit: ['Audit log', 'What administrators did and when'],
  settings: ['Payout methods', 'Destinations users can withdraw to'],
};

function renderShell() {
  const nav = NAV.map(([key, label]) =>
    '<button class="nav-item' + (S.view === key ? ' selected' : '') + '" data-nav="' + key + '">' +
      '<span>' + esc(label) + '</span>' +
      (key === 'withdrawals' ? '<span class="count" id="wd-count" hidden></span>' : '') +
    '</button>').join('');
  const t = TITLES[S.view] || TITLES.overview;
  $root.innerHTML =
    '<div class="shell">' +
      '<aside class="sidebar' + (S.menuOpen ? ' open' : '') + '">' +
        '<div class="brand"><div class="brand-mark"><svg width="18" height="18" viewBox="0 0 24 24" fill="white"><path d="M13 2 4 14h6l-1 8 9-12h-6z"/></svg></div>' +
          '<div><b>earnova</b><small>admin</small></div></div>' +
        '<div class="nav-label">Workspace</div>' + nav +
        '<div class="sidebar-bottom">' +
          '<div class="avatar">' + esc(initials(S.me && S.me.email)) + '</div>' +
          '<div class="who"><b>' + esc(S.me ? S.me.email : '') + '</b><small>' + esc(S.me ? S.me.role : '') + '</small></div>' +
        '</div>' +
        '<button class="btn btn-sm" data-action="sign-out" style="margin-top:10px">Sign out</button>' +
      '</aside>' +
      '<div class="main">' +
        '<div class="topbar">' +
          '<button class="btn btn-sm menu-btn" data-action="toggle-menu">Menu</button>' +
          '<h2>' + esc(t[0]) + '</h2>' +
          '<div class="spacer"></div>' +
          '<span class="dim" style="font-size:12px">' + esc(t[1]) + '</span>' +
        '</div>' +
        '<div class="content" id="view"></div>' +
      '</div>' +
    '</div>';
}

function setViewContent(html) {
  const el = document.getElementById('view');
  if (el) el.innerHTML = html;
}

async function navigate(view, params) {
  S.view = view;
  S.params = params || {};
  S.menuOpen = false;
  renderShell();
  setViewContent('<div class="loading"><span class="spinner"></span> Loading…</div>');
  try {
    await (VIEWS[view] || VIEWS.overview)();
  } catch (err) {
    setViewContent('<div class="panel"><div class="empty">' + esc(err.message || 'Could not load this view') + '</div></div>');
  }
}

/* ------------------------------ overview ------------------------------ */
async function viewOverview() {
  const [ov, ledger, fraud, wd] = await Promise.all([
    q('admin_overview?select=*'),
    q('admin_ledger_feed?select=*&order=created_at.desc&limit=8'),
    q('admin_fraud_signals?select=*&order=detected_at.desc&limit=5'),
    q('admin_withdrawal_queue?select=*&status=in.(requested,reviewing)&order=created_at.asc&limit=5'),
  ]);
  const o = ov[0] || {};
  const card = (label, value, note) =>
    '<div class="metric"><span>' + esc(label) + '</span><strong>' + esc(value) + '</strong>' +
      (note ? '<small>' + esc(note) + '</small>' : '') + '</div>';

  const ledgerRows = ledger.map((r) =>
    '<tr><td>' + esc(rel(r.created_at)) + '</td>' +
    '<td>' + esc(r.user_email || '—') + '</td>' +
    '<td><span class="tag">' + esc(r.account_code) + '</span></td>' +
    '<td class="num ' + (Number(r.points_delta) < 0 ? '' : '') + '">' + (Number(r.points_delta) > 0 ? '+' : '') + num(r.points_delta) + '</td>' +
    '<td class="muted">' + esc(r.source_type) + (r.description ? ' · ' + esc(r.description) : '') + '</td></tr>').join('') ||
    '<tr><td colspan="5" class="empty">No ledger activity yet</td></tr>';

  const wdRows = wd.map((r) =>
    '<tr class="clickable" data-action="open-withdrawal" data-id="' + esc(r.id) + '">' +
    '<td>' + esc(r.user_email || '—') + '</td>' +
    '<td class="num">' + pts(r.points) + '</td>' +
    '<td>' + esc(r.method_name) + '</td>' +
    '<td>' + badge(r.status) + '</td>' +
    '<td class="dim">' + esc(rel(r.created_at)) + '</td></tr>').join('') ||
    '<tr><td colspan="5" class="empty">Nothing waiting for review</td></tr>';

  const fraudRows = fraud.map((r) =>
    '<tr><td>' + badge(r.severity) + '</td><td>' + esc(String(r.signal).replace(/_/g, ' ')) + '</td>' +
    '<td class="muted">' + esc(r.detail) + '</td><td class="dim">' + esc(rel(r.detected_at)) + '</td></tr>').join('') ||
    '<tr><td colspan="4" class="empty">No fraud signals</td></tr>';

  setViewContent(
    '<div class="metrics">' +
      card('Users', num(o.total_users), num(o.new_users_7d) + ' joined in 7 days') +
      card('Points held by users', num(o.points_available), num(o.points_pending) + ' pending') +
      card('Withdrawals to review', num(o.withdrawals_to_review), num(o.withdrawal_points_open) + ' pts open') +
      card('Reward events', num(o.reward_events), num(o.rewards_pending) + ' pending') +
      card('Fraud signals', num(o.fraud_signals), 'auto-detected') +
      card('Active offers', num(o.offers_active), num(o.providers_enabled) + ' providers enabled') +
    '</div>' +
    '<div class="split">' +
      '<div class="panel"><div class="panel-head"><h3>Withdrawals waiting</h3><div class="spacer"></div>' +
        '<button class="btn btn-sm" data-nav="withdrawals">Open queue</button></div>' +
        '<div class="panel-body tight"><table><thead><tr><th>User</th><th class="num">Points</th><th>Method</th><th>Status</th><th>Age</th></tr></thead>' +
        '<tbody>' + wdRows + '</tbody></table></div></div>' +
      '<div class="panel"><div class="panel-head"><h3>Fraud signals</h3><div class="spacer"></div>' +
        '<button class="btn btn-sm" data-nav="fraud">Review</button></div>' +
        '<div class="panel-body tight"><table><thead><tr><th>Severity</th><th>Signal</th><th>Detail</th><th>When</th></tr></thead>' +
        '<tbody>' + fraudRows + '</tbody></table></div></div>' +
    '</div>' +
    '<div class="panel"><div class="panel-head"><h3>Latest ledger movements</h3><div class="spacer"></div>' +
      '<button class="btn btn-sm" data-nav="transactions">Full ledger</button></div>' +
      '<div class="panel-body tight"><table><thead><tr><th>When</th><th>User</th><th>Account</th><th class="num">Points</th><th>Source</th></tr></thead>' +
      '<tbody>' + ledgerRows + '</tbody></table></div></div>'
  );
}

/* ------------------------------ users ------------------------------ */
async function viewUsers() {
  const search = S.params.search || '';
  const status = S.params.status || '';
  let path = 'admin_user_directory?select=*&order=created_at.desc&limit=100';
  if (status) path += '&status=eq.' + encodeURIComponent(status);
  if (search) path += '&or=(email.ilike.*' + encodeURIComponent(search) + '*,display_name.ilike.*' + encodeURIComponent(search) + '*)';
  const rows = await q(path);

  const body = rows.map((u) =>
    '<tr class="clickable" data-action="open-user" data-id="' + esc(u.id) + '">' +
      '<td><b>' + esc(u.display_name || '—') + '</b><div class="dim" style="font-size:12px">' + esc(u.email || u.id) + '</div></td>' +
      '<td>' + badge(u.status) + '</td>' +
      '<td class="num">' + num(u.available_points) + '</td>' +
      '<td class="num dim">' + num(u.pending_points) + '</td>' +
      '<td class="num">' + num(u.reward_count) + '</td>' +
      '<td class="num">' + num(u.withdrawal_count) + '</td>' +
      '<td class="dim">' + esc(rel(u.created_at)) + '</td>' +
    '</tr>').join('') || '<tr><td colspan="7" class="empty">No users match</td></tr>';

  setViewContent(
    '<div class="panel"><div class="panel-head">' +
      '<div class="toolbar">' +
        '<input id="user-search" placeholder="Search email or name" value="' + esc(search) + '" />' +
        '<select id="user-status">' +
          ['', 'active', 'suspended', 'banned'].map((s) =>
            '<option value="' + s + '"' + (s === status ? ' selected' : '') + '>' + (s ? s[0].toUpperCase() + s.slice(1) : 'All statuses') + '</option>').join('') +
        '</select>' +
        '<button class="btn btn-sm" data-action="user-filter">Apply</button>' +
      '</div>' +
      '<div class="spacer"></div><span class="dim" style="font-size:12px">' + rows.length + ' shown (max 100)</span>' +
    '</div>' +
    '<div class="panel-body tight"><table><thead><tr><th>User</th><th>Status</th><th class="num">Available</th><th class="num">Pending</th>' +
    '<th class="num">Rewards</th><th class="num">Withdrawals</th><th>Joined</th></tr></thead><tbody>' + body + '</tbody></table></div></div>'
  );
}

async function openUser(id) {
  drawer('User', id, '<div class="loading"><span class="spinner"></span></div>');
  const [dir, ledger, rewards, withdrawals, referrals, tickets] = await Promise.all([
    q('admin_user_directory?select=*&id=eq.' + id),
    q('admin_ledger_feed?select=*&user_id=eq.' + id + '&order=created_at.desc&limit=12'),
    q('reward_events?select=*&user_id=eq.' + id + '&order=created_at.desc&limit=10'),
    q('admin_withdrawal_queue?select=*&user_id=eq.' + id + '&order=created_at.desc&limit=10'),
    q('referrals?select=*&or=(referrer_id.eq.' + id + ',referred_id.eq.' + id + ')&limit=10'),
    q('support_tickets?select=*&user_id=eq.' + id + '&order=created_at.desc&limit=5'),
  ]);
  const u = dir[0];
  if (!u) { drawer('User', id, '<div class="empty">User not found</div>'); return; }

  const ledgerRows = ledger.map((r) =>
    '<div class="list-row"><div class="grow"><b>' + (Number(r.points_delta) > 0 ? '+' : '') + num(r.points_delta) + ' pts</b> ' +
    '<span class="tag">' + esc(r.account_code) + '</span><div class="dim" style="font-size:12px">' + esc(r.description || r.source_type) + '</div></div>' +
    '<span class="dim" style="font-size:12px">' + esc(rel(r.created_at)) + '</span></div>').join('') ||
    '<div class="dim">No ledger entries</div>';
  const rewardRows = rewards.map((r) =>
    '<div class="list-row"><div class="grow"><b>' + num(r.points) + ' pts</b> · ' + esc(r.provider_code) +
    '<div class="dim" style="font-size:12px">' + esc(r.external_event_id) + '</div></div>' + badge(r.status) +
    '<span class="dim" style="font-size:12px">' + esc(rel(r.created_at)) + '</span></div>').join('') ||
    '<div class="dim">No reward events</div>';
  const wdRows = withdrawals.map((r) =>
    '<div class="list-row"><div class="grow"><b>' + num(r.points) + ' pts</b> · ' + esc(r.method_name) +
    '<div class="dim" style="font-size:12px">' + esc(rel(r.created_at)) + (r.failure_reason ? ' · ' + esc(r.failure_reason) : '') + '</div></div>' +
    badge(r.status) + '</div>').join('') || '<div class="dim">No withdrawals</div>';
  const refRows = referrals.map((r) =>
    '<div class="list-row"><div class="grow mono">' + esc(r.referrer_id === id ? 'referred ' + r.referred_id : 'referred by ' + r.referrer_id) + '</div>' +
    badge(r.status) + '</div>').join('') || '<div class="dim">No referrals</div>';
  const ticketRows = tickets.map((t) =>
    '<div class="list-row"><div class="grow"><b>' + esc(t.subject) + '</b><div class="dim" style="font-size:12px">' + esc(t.message.slice(0, 120)) + '</div></div>' +
    badge(t.status) + '</div>').join('') || '<div class="dim">No tickets</div>';

  const statusBtns = ['active', 'suspended', 'banned'].filter((s) => s !== u.status).map((s) =>
    '<button class="btn btn-sm ' + (s === 'active' ? 'btn-ok' : 'btn-danger') + '" data-action="set-user-status" data-id="' + esc(u.id) + '" data-status="' + s + '">' +
    (s === 'active' ? 'Reactivate' : s === 'suspended' ? 'Suspend' : 'Ban') + '</button>').join(' ');

  drawer(u.display_name || u.email || 'User', u.email || u.id,
    '<div class="kv">' +
      '<dt>Status</dt><dd>' + badge(u.status) + '</dd>' +
      '<dt>Available</dt><dd><b>' + pts(u.available_points) + '</b></dd>' +
      '<dt>Pending</dt><dd>' + pts(u.pending_points) + '</dd>' +
      '<dt>Joined</dt><dd>' + esc(dt(u.created_at)) + '</dd>' +
      '<dt>Last sign-in</dt><dd>' + esc(dt(u.last_sign_in_at)) + '</dd>' +
      '<dt>Activity</dt><dd>' + num(u.reward_count) + ' rewards · ' + num(u.click_count) + ' clicks · ' + num(u.withdrawal_count) + ' withdrawals</dd>' +
      (u.admin_note ? '<dt>Admin note</dt><dd>' + esc(u.admin_note) + '</dd>' : '') +
    '</div>' +
    '<div class="section-title">Account control</div>' +
    '<div class="pill-row">' + (statusBtns || '<span class="dim">No status change available</span>') +
      '<button class="btn btn-sm" data-action="adjust-points" data-id="' + esc(u.id) + '">Adjust points</button></div>' +
    '<div class="section-title">Ledger</div><div class="list">' + ledgerRows + '</div>' +
    '<div class="section-title">Rewards</div><div class="list">' + rewardRows + '</div>' +
    '<div class="section-title">Withdrawals</div><div class="list">' + wdRows + '</div>' +
    '<div class="section-title">Referrals</div><div class="list">' + refRows + '</div>' +
    '<div class="section-title">Support tickets</div><div class="list">' + ticketRows + '</div>'
  );
}

/* ------------------------------ withdrawals ------------------------------ */
const WD_FILTERS = [['requested,reviewing', 'To review'], ['processing', 'Processing'], ['paid', 'Paid'], ['rejected', 'Rejected'], ['', 'All']];

async function viewWithdrawals() {
  const filter = S.params.wd || 'requested,reviewing';
  let path = 'admin_withdrawal_queue?select=*&order=created_at.desc&limit=200';
  if (filter) path += '&status=in.(' + filter + ')';
  const rows = await q(path);

  const tabs = WD_FILTERS.map(([value, label]) =>
    '<button class="btn btn-sm' + (value === filter ? ' btn-primary' : '') + '" data-action="wd-filter" data-value="' + esc(value) + '">' + esc(label) + '</button>').join('');

  const actions = (r) => {
    const btns = [];
    if (r.status === 'requested') btns.push('<button class="btn btn-sm" data-action="wd-act" data-id="' + esc(r.id) + '" data-act="review">Start review</button>');
    if (r.status === 'requested' || r.status === 'reviewing') {
      btns.push('<button class="btn btn-sm btn-ok" data-action="wd-act" data-id="' + esc(r.id) + '" data-act="approve">Approve</button>');
      btns.push('<button class="btn btn-sm btn-danger" data-action="wd-act" data-id="' + esc(r.id) + '" data-act="reject">Reject</button>');
    }
    if (r.status === 'processing') {
      btns.push('<button class="btn btn-sm btn-ok" data-action="wd-act" data-id="' + esc(r.id) + '" data-act="mark_paid">Mark paid</button>');
      btns.push('<button class="btn btn-sm btn-danger" data-action="wd-act" data-id="' + esc(r.id) + '" data-act="reject">Reject + refund</button>');
    }
    return '<div class="pill-row">' + (btns.join('') || '<span class="dim">—</span>') + '</div>';
  };

  const body = rows.map((r) => {
    const short = r.user_available_points < r.points && (r.status === 'requested' || r.status === 'reviewing');
    return '<tr>' +
      '<td><b>' + esc(r.user_email || '—') + '</b><div class="dim" style="font-size:12px">' + esc(r.display_name || '') + ' ' + badge(r.user_status || 'active') + '</div></td>' +
      '<td class="num"><b>' + num(r.points) + '</b><div class="dim" style="font-size:11.5px">balance ' + num(r.user_available_points) + (short ? ' ⚠' : '') + '</div></td>' +
      '<td>' + esc(r.method_name) + '<div class="dim mono" style="font-size:11.5px">' + esc(r.destination_token || '—') + '</div></td>' +
      '<td>' + badge(r.status) + (r.failure_reason ? '<div class="dim" style="font-size:11.5px">' + esc(r.failure_reason) + '</div>' : '') + '</td>' +
      '<td class="dim">' + esc(rel(r.created_at)) + '</td>' +
      '<td>' + actions(r) + '</td></tr>';
  }).join('') || '<tr><td colspan="6" class="empty">No withdrawals in this filter</td></tr>';

  setViewContent(
    '<div class="panel"><div class="panel-head"><div class="toolbar">' + tabs + '</div>' +
      '<div class="spacer"></div><span class="dim" style="font-size:12px">' + rows.length + ' shown</span></div>' +
      '<div class="panel-body tight"><table><thead><tr><th>User</th><th class="num">Points</th><th>Method / destination</th><th>Status</th><th>Requested</th><th>Actions</th></tr></thead>' +
      '<tbody>' + body + '</tbody></table></div></div>' +
    '<div class="panel"><div class="panel-body" style="color:var(--muted);font-size:12.5px">' +
      'Approve reserves the points: the wallet is debited and a double-entry ledger transaction posts (user available → payouts payable). ' +
      'Mark paid settles the payout liability and stores the reference. Reject releases the points back with a reversing entry. ' +
      'Balances are never edited directly.' +
    '</div></div>'
  );
}

async function withdrawalAction(id, act) {
  const rows = await q('admin_withdrawal_queue?select=*&id=eq.' + id);
  const r = rows[0];
  if (!r) { toast('Withdrawal not found', 'bad'); return; }
  const titles = {
    approve: ['Approve withdrawal', 'Reserves ' + num(r.points) + ' pts and posts the ledger entry.'],
    reject: ['Reject withdrawal', r.status === 'processing' ? 'Refunds ' + num(r.points) + ' pts back to the user.' : 'The request is closed. Nothing is debited.'],
    mark_paid: ['Mark as paid', 'Confirms the payout was sent and settles the liability.'],
    review: ['Move to review', 'Marks the request as being reviewed.'],
  };
  const t = titles[act];
  const needsNote = act === 'reject' || act === 'approve';
  const body =
    '<div class="kv"><dt>User</dt><dd>' + esc(r.user_email || '') + '</dd>' +
    '<dt>Points</dt><dd><b>' + num(r.points) + '</b></dd>' +
    '<dt>Balance</dt><dd>' + num(r.user_available_points) + ' available</dd>' +
    '<dt>Method</dt><dd>' + esc(r.method_name) + '</dd>' +
    '<dt>Destination</dt><dd class="mono">' + esc(r.destination_token || '—') + '</dd></div>' +
    (needsNote ? '<div class="field"><label>' + (act === 'reject' ? 'Reason (required)' : 'Note (optional)') + '</label>' +
      '<textarea id="wd-note" rows="3" placeholder="' + (act === 'reject' ? 'Why is this being rejected?' : 'Optional note for the ledger') + '"></textarea></div>' : '') +
    (act === 'mark_paid' ? '<div class="field"><label>Payout reference</label><input id="wd-ref" placeholder="Transaction id, wallet reference, …" /></div>' : '');

  modal({
    title: t[0], subtitle: t[1], body, danger: act === 'reject',
    confirm: act === 'approve' ? 'Approve and debit' : act === 'reject' ? 'Reject' : act === 'mark_paid' ? 'Mark paid' : 'Move to review',
    onConfirm: async (root) => {
      const note = root.querySelector('#wd-note') ? root.querySelector('#wd-note').value.trim() : '';
      const ref = root.querySelector('#wd-ref') ? root.querySelector('#wd-ref').value.trim() : '';
      if (act === 'reject' && note.length < 3) throw new Error('A reason is required');
      const bodyJson = { p_request: id, p_action: act };
      if (note) bodyJson.p_note = note;
      if (ref) bodyJson.p_provider_reference = ref;
      await rpc('admin_withdrawal_action', bodyJson);
      toast('Withdrawal updated', 'ok');
      await navigate('withdrawals', S.params);
    },
  });
}

/* ------------------------------ offers ------------------------------ */
async function viewOffers() {
  const [offers, providers] = await Promise.all([
    q('offers?select=*,offer_providers(code,display_name)&order=created_at.desc&limit=200'),
    q('offer_providers?select=id,code,display_name&order=display_name'),
  ]);
  const body = offers.map((o) =>
    '<tr>' +
      '<td><b>' + esc(o.title) + '</b><div class="dim" style="font-size:12px">' + esc(o.description || '') + '</div></td>' +
      '<td>' + esc(o.offer_providers ? o.offer_providers.display_name : '—') + '</td>' +
      '<td><span class="tag">' + esc(o.kind) + '</span></td>' +
      '<td class="num">' + num(o.reward_points) + '</td>' +
      '<td class="dim">' + esc((o.country_codes || []).join(', ') || 'all') + '</td>' +
      '<td>' + badge(o.status) + '</td>' +
      '<td><div class="pill-row">' +
        '<button class="btn btn-sm" data-action="edit-offer" data-id="' + esc(o.id) + '">Edit</button>' +
        '<button class="btn btn-sm" data-action="toggle-offer" data-id="' + esc(o.id) + '" data-status="' + (o.status === 'active' ? 'paused' : 'active') + '">' + (o.status === 'active' ? 'Pause' : 'Activate') + '</button>' +
      '</div></td></tr>').join('') || '<tr><td colspan="7" class="empty">No offers yet</td></tr>';

  setViewContent(
    '<div class="panel"><div class="panel-head"><h3>Offers</h3><div class="spacer"></div>' +
      '<button class="btn btn-sm btn-primary" data-action="new-offer">New offer</button></div>' +
      '<div class="panel-body tight"><table><thead><tr><th>Offer</th><th>Provider</th><th>Kind</th><th class="num">Reward</th><th>Countries</th><th>Status</th><th></th></tr></thead>' +
      '<tbody>' + body + '</tbody></table></div></div>'
  );
  S.cache.providers = providers;
  S.cache.offers = offers;
}

function offerForm(offer) {
  const o = offer || { title: '', description: '', kind: 'survey', status: 'draft', reward_points: 0, estimated_minutes: '', country_codes: [], provider_id: '', external_offer_id: '' };
  const provs = (S.cache.providers || []).map((p) =>
    '<option value="' + esc(p.id) + '"' + (p.id === o.provider_id ? ' selected' : '') + '>' + esc(p.display_name) + '</option>').join('');
  const sel = (name, options, value) => '<select id="of-' + name + '">' + options.map((v) =>
    '<option value="' + esc(v) + '"' + (v === value ? ' selected' : '') + '>' + esc(v) + '</option>').join('') + '</select>';
  return '<div class="grid-2">' +
      '<div class="field"><label>Title</label><input id="of-title" value="' + esc(o.title) + '" /></div>' +
      '<div class="field"><label>Reward points</label><input id="of-points" type="number" min="0" value="' + esc(o.reward_points) + '" /></div>' +
    '</div>' +
    '<div class="field"><label>Description</label><textarea id="of-description" rows="2">' + esc(o.description || '') + '</textarea></div>' +
    '<div class="grid-2">' +
      '<div class="field"><label>Provider</label><select id="of-provider"><option value="">— none —</option>' + provs + '</select></div>' +
      '<div class="field"><label>Kind</label>' + sel('kind', ['survey', 'game', 'app', 'sponsored'], o.kind) + '</div>' +
    '</div>' +
    '<div class="grid-2">' +
      '<div class="field"><label>Status</label>' + sel('status', ['draft', 'active', 'paused', 'ended'], o.status) + '</div>' +
      '<div class="field"><label>Estimated minutes</label><input id="of-minutes" type="number" min="0" value="' + esc(o.estimated_minutes || '') + '" /></div>' +
    '</div>' +
    '<div class="field"><label>Country codes (comma separated, empty = all)</label><input id="of-countries" value="' + esc((o.country_codes || []).join(', ')) + '" /></div>' +
    '<div class="field"><label>External offer id (from the provider)</label><input id="of-external" value="' + esc(o.external_offer_id || '') + '" /></div>';
}

function openOfferForm(offer) {
  modal({
    title: offer ? 'Edit offer' : 'New offer',
    subtitle: 'Offers are shown in the app only while active.',
    confirm: offer ? 'Save changes' : 'Create offer',
    body: offerForm(offer),
    onConfirm: async (root) => {
      const countries = root.querySelector('#of-countries').value.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
      const payload = {
        title: root.querySelector('#of-title').value.trim(),
        description: root.querySelector('#of-description').value.trim() || null,
        provider_id: root.querySelector('#of-provider').value || null,
        kind: root.querySelector('#of-kind').value,
        status: root.querySelector('#of-status').value,
        reward_points: parseInt(root.querySelector('#of-points').value, 10) || 0,
        estimated_minutes: parseInt(root.querySelector('#of-minutes').value, 10) || null,
        country_codes: countries,
        external_offer_id: root.querySelector('#of-external').value.trim() || null,
      };
      if (!payload.title) throw new Error('Title is required');
      if (offer) {
        await api('/rest/v1/offers?id=eq.' + offer.id, { method: 'PATCH', body: payload, prefer: 'return=minimal' });
      } else {
        await api('/rest/v1/offers', { method: 'POST', body: payload, prefer: 'return=minimal' });
      }
      toast(offer ? 'Offer updated' : 'Offer created', 'ok');
      await navigate('offers');
    },
  });
}

/* ------------------------------ providers ------------------------------ */
async function viewProviders() {
  const rows = await q('offer_providers?select=*&order=display_name');
  const body = rows.map((p) =>
    '<tr><td><b>' + esc(p.display_name) + '</b><div class="dim mono" style="font-size:12px">' + esc(p.code) + '</div></td>' +
    '<td>' + badge(p.enabled ? 'enabled' : 'disabled') + '</td>' +
    '<td><span class="tag">' + esc(p.integration_mode) + '</span></td>' +
    '<td class="dim">' + esc(dt(p.created_at)) + '</td>' +
    '<td><div class="pill-row"><button class="btn btn-sm" data-action="toggle-provider" data-id="' + esc(p.id) + '" data-enabled="' + (p.enabled ? 'false' : 'true') + '">' +
      (p.enabled ? 'Disable' : 'Enable') + '</button>' +
      '<button class="btn btn-sm" data-action="edit-provider" data-id="' + esc(p.id) + '">Edit</button></div></td></tr>').join('') ||
    '<tr><td colspan="5" class="empty">No providers yet</td></tr>';

  setViewContent(
    '<div class="panel"><div class="panel-head"><h3>Offer providers</h3><div class="spacer"></div>' +
      '<button class="btn btn-sm btn-primary" data-action="new-provider">Add provider</button></div>' +
      '<div class="panel-body tight"><table><thead><tr><th>Provider</th><th>State</th><th>Integration</th><th>Added</th><th></th></tr></thead><tbody>' + body + '</tbody></table></div></div>' +
    '<div class="panel"><div class="panel-body" style="color:var(--muted);font-size:12.5px">' +
      'A provider stays disabled until its publisher account is approved and its callback secret is set as a Supabase secret. ' +
      'Callback events land in <span class="mono">provider_callbacks</span> and are verified before anything is credited.</div></div>'
  );
  S.cache.providers = rows;
}

function providerForm(p) {
  const v = p || { code: '', display_name: '', integration_mode: 'pending', enabled: false };
  return '<div class="field"><label>Display name</label><input id="pv-name" value="' + esc(v.display_name) + '" /></div>' +
    '<div class="field"><label>Code (unique, lowercase)</label><input id="pv-code" value="' + esc(v.code) + '" placeholder="bitlabs" /></div>' +
    '<div class="field"><label>Integration mode</label><select id="pv-mode">' +
      ['pending', 'postback', 'sdk', 'api'].map((m) => '<option value="' + m + '"' + (m === v.integration_mode ? ' selected' : '') + '>' + m + '</option>').join('') +
    '</select></div>';
}

function openProviderForm(p) {
  modal({
    title: p ? 'Edit provider' : 'Add provider',
    confirm: p ? 'Save' : 'Add provider',
    body: providerForm(p),
    onConfirm: async (root) => {
      const payload = {
        display_name: root.querySelector('#pv-name').value.trim(),
        code: root.querySelector('#pv-code').value.trim().toLowerCase(),
        integration_mode: root.querySelector('#pv-mode').value,
      };
      if (!payload.display_name || !payload.code) throw new Error('Name and code are required');
      if (p) await api('/rest/v1/offer_providers?id=eq.' + p.id, { method: 'PATCH', body: payload, prefer: 'return=minimal' });
      else await api('/rest/v1/offer_providers', { method: 'POST', body: payload, prefer: 'return=minimal' });
      toast('Provider saved', 'ok');
      await navigate('providers');
    },
  });
}

/* ------------------------------ ledger ------------------------------ */
async function viewTransactions() {
  const search = S.params.ledgerSearch || '';
  let path = 'admin_ledger_feed?select=*&order=created_at.desc&limit=200';
  if (search) path += '&or=(user_email.ilike.*' + encodeURIComponent(search) + '*,source_type.ilike.*' + encodeURIComponent(search) + '*,description.ilike.*' + encodeURIComponent(search) + '*)';
  const rows = await q(path);
  const body = rows.map((r) =>
    '<tr><td class="dim">' + esc(dt(r.created_at)) + '</td>' +
    '<td>' + esc(r.user_email || '—') + '</td>' +
    '<td><span class="tag">' + esc(r.account_code) + '</span></td>' +
    '<td class="num"><b>' + (Number(r.points_delta) > 0 ? '+' : '') + num(r.points_delta) + '</b></td>' +
    '<td>' + esc(r.source_type) + '<div class="dim" style="font-size:11.5px">' + esc(r.description || '') + '</div></td>' +
    '<td class="mono dim" style="font-size:11px">' + esc(r.idempotency_key) + '</td></tr>').join('') ||
    '<tr><td colspan="6" class="empty">No ledger entries</td></tr>';

  setViewContent(
    '<div class="panel"><div class="panel-head"><div class="toolbar">' +
      '<input id="ledger-search" placeholder="Search user, source or description" value="' + esc(search) + '" />' +
      '<button class="btn btn-sm" data-action="ledger-filter">Search</button></div>' +
      '<div class="spacer"></div><span class="dim" style="font-size:12px">' + rows.length + ' entries</span></div>' +
      '<div class="panel-body tight"><table><thead><tr><th>When</th><th>User</th><th>Account</th><th class="num">Points</th><th>Source</th><th>Idempotency key</th></tr></thead>' +
      '<tbody>' + body + '</tbody></table></div></div>'
  );
}

/* ------------------------------ fraud ------------------------------ */
async function viewFraud() {
  const rows = await q('admin_fraud_signals?select=*&order=detected_at.desc&limit=200');
  const bySev = { high: 0, medium: 0, low: 0 };
  rows.forEach((r) => { bySev[r.severity] = (bySev[r.severity] || 0) + 1; });
  const body = rows.map((r) =>
    '<tr><td>' + badge(r.severity) + '</td>' +
    '<td><b>' + esc(String(r.signal).replace(/_/g, ' ')) + '</b></td>' +
    '<td class="muted">' + esc(r.detail) + '</td>' +
    '<td class="mono dim">' + esc(r.value || '—') + '</td>' +
    '<td class="dim">' + esc(rel(r.detected_at)) + '</td>' +
    '<td><button class="btn btn-sm" data-action="open-user" data-id="' + esc(r.user_id) + '">Open user</button></td></tr>').join('') ||
    '<tr><td colspan="6" class="empty">No signals right now</td></tr>';

  setViewContent(
    '<div class="metrics">' +
      '<div class="metric"><span>High severity</span><strong>' + bySev.high + '</strong></div>' +
      '<div class="metric"><span>Medium</span><strong>' + bySev.medium + '</strong></div>' +
      '<div class="metric"><span>Low</span><strong>' + bySev.low + '</strong></div>' +
    '</div>' +
    '<div class="panel"><div class="panel-head"><h3>Signals</h3><div class="spacer"></div>' +
      '<button class="btn btn-sm" data-action="refresh">Refresh</button></div>' +
      '<div class="panel-body tight"><table><thead><tr><th>Severity</th><th>Signal</th><th>Detail</th><th>Value</th><th>Detected</th><th></th></tr></thead>' +
      '<tbody>' + body + '</tbody></table></div></div>' +
    '<div class="panel"><div class="panel-body" style="color:var(--muted);font-size:12.5px">' +
      'Signals are recomputed from live tables on every load: shared payout destinations, reward velocity, clicks with no reward, ' +
      'large pending balances, referral farming, and withdrawals from suspended accounts. Use them to decide who to open and inspect; ' +
      'they are not proof of fraud on their own.</div></div>'
  );
}

/* ------------------------------ support ------------------------------ */
async function viewSupport() {
  const rows = await q('support_tickets?select=*&order=created_at.desc&limit=100');
  const body = rows.map((t) =>
    '<tr><td><b>' + esc(t.subject) + '</b><div class="dim" style="font-size:12px">' + esc(t.message) + '</div></td>' +
    '<td class="mono dim" style="font-size:11.5px">' + esc(t.user_id) + '</td>' +
    '<td>' + badge(t.status) + '</td>' +
    '<td class="dim">' + esc(rel(t.created_at)) + '</td>' +
    '<td><select data-action="ticket-status" data-id="' + esc(t.id) + '">' +
      ['open', 'pending', 'resolved', 'closed'].map((s) => '<option value="' + s + '"' + (s === t.status ? ' selected' : '') + '>' + s + '</option>').join('') +
    '</select></td></tr>').join('') || '<tr><td colspan="5" class="empty">No tickets</td></tr>';

  setViewContent(
    '<div class="panel"><div class="panel-head"><h3>Tickets</h3><div class="spacer"></div><span class="dim" style="font-size:12px">' + rows.length + ' total</span></div>' +
    '<div class="panel-body tight"><table><thead><tr><th>Ticket</th><th>User id</th><th>Status</th><th>Age</th><th>Change status</th></tr></thead><tbody>' + body + '</tbody></table></div></div>'
  );
}

/* ------------------------------ audit ------------------------------ */
async function viewAudit() {
  const rows = await q('admin_audit_log?select=*&order=created_at.desc&limit=200');
  const body = rows.map((a) =>
    '<tr><td class="dim">' + esc(dt(a.created_at)) + '</td>' +
    '<td>' + esc(a.actor_email || '—') + '</td>' +
    '<td><span class="tag">' + esc(a.action) + '</span></td>' +
    '<td>' + esc(a.entity) + '<div class="mono dim" style="font-size:11px">' + esc(a.entity_id || '') + '</div></td>' +
    '<td class="mono dim" style="font-size:11.5px">' + esc(JSON.stringify(a.details)) + '</td></tr>').join('') ||
    '<tr><td colspan="5" class="empty">No admin actions recorded yet</td></tr>';

  setViewContent(
    '<div class="panel"><div class="panel-head"><h3>Administrator actions</h3><div class="spacer"></div><span class="dim" style="font-size:12px">' + rows.length + ' entries</span></div>' +
    '<div class="panel-body tight"><table><thead><tr><th>When</th><th>Admin</th><th>Action</th><th>Entity</th><th>Details</th></tr></thead><tbody>' + body + '</tbody></table></div></div>'
  );
}

/* ------------------------------ payout methods ------------------------------ */
async function viewSettings() {
  const [methods, admins] = await Promise.all([
    q('withdrawal_methods?select=*&order=display_name'),
    q('admin_users?select=*&order=created_at'),
  ]);
  const body = methods.map((m) =>
    '<tr><td><b>' + esc(m.display_name) + '</b><div class="dim mono" style="font-size:12px">' + esc(m.code) + '</div></td>' +
    '<td>' + badge(m.enabled ? 'enabled' : 'disabled') + '</td>' +
    '<td class="num">' + num(m.minimum_points) + '</td>' +
    '<td class="dim">' + esc((m.countries || []).join(', ') || 'all') + '</td>' +
    '<td><div class="pill-row">' +
      '<button class="btn btn-sm" data-action="toggle-method" data-id="' + esc(m.id) + '" data-enabled="' + (m.enabled ? 'false' : 'true') + '">' + (m.enabled ? 'Disable' : 'Enable') + '</button>' +
      '<button class="btn btn-sm" data-action="edit-method" data-id="' + esc(m.id) + '">Edit</button></div></td></tr>').join('') ||
    '<tr><td colspan="5" class="empty">No payout methods yet</td></tr>';
  const adminRows = admins.map((a) => '<div class="list-row"><div class="grow">' + esc(a.email || a.user_id) + '</div>' + badge(a.role) + '</div>').join('');

  setViewContent(
    '<div class="panel"><div class="panel-head"><h3>Payout methods</h3><div class="spacer"></div>' +
      '<button class="btn btn-sm btn-primary" data-action="new-method">Add method</button></div>' +
      '<div class="panel-body tight"><table><thead><tr><th>Method</th><th>State</th><th class="num">Minimum</th><th>Countries</th><th></th></tr></thead><tbody>' + body + '</tbody></table></div></div>' +
    '<div class="panel"><div class="panel-head"><h3>Administrators</h3></div><div class="panel-body"><div class="list">' + adminRows + '</div>' +
      '<p class="dim" style="font-size:12px;margin:14px 0 0">New administrators are added by inserting their auth user id into <span class="mono">admin_users</span> with the SQL editor. Everyone else who signs in is refused.</p></div></div>'
  );
}

function methodForm(m) {
  const v = m || { code: '', display_name: '', minimum_points: 1000, countries: [], enabled: false };
  return '<div class="field"><label>Display name</label><input id="mt-name" value="' + esc(v.display_name) + '" placeholder="Vodafone Cash" /></div>' +
    '<div class="field"><label>Code (unique)</label><input id="mt-code" value="' + esc(v.code) + '" placeholder="vodafone_cash" /></div>' +
    '<div class="grid-2"><div class="field"><label>Minimum points</label><input id="mt-min" type="number" min="0" value="' + esc(v.minimum_points) + '" /></div>' +
    '<div class="field"><label>Countries (comma separated)</label><input id="mt-countries" value="' + esc((v.countries || []).join(', ')) + '" placeholder="EG" /></div></div>';
}

function openMethodForm(m) {
  modal({
    title: m ? 'Edit payout method' : 'Add payout method',
    confirm: m ? 'Save' : 'Add method',
    body: methodForm(m),
    onConfirm: async (root) => {
      const payload = {
        display_name: root.querySelector('#mt-name').value.trim(),
        code: root.querySelector('#mt-code').value.trim().toLowerCase(),
        minimum_points: parseInt(root.querySelector('#mt-min').value, 10) || 0,
        countries: root.querySelector('#mt-countries').value.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean),
      };
      if (!payload.display_name || !payload.code) throw new Error('Name and code are required');
      if (m) await api('/rest/v1/withdrawal_methods?id=eq.' + m.id, { method: 'PATCH', body: payload, prefer: 'return=minimal' });
      else await api('/rest/v1/withdrawal_methods', { method: 'POST', body: payload, prefer: 'return=minimal' });
      toast('Payout method saved', 'ok');
      await navigate('settings');
    },
  });
}

/* ------------------------------ user actions ------------------------------ */
function openStatusModal(id, status) {
  modal({
    title: status === 'active' ? 'Reactivate account' : status === 'suspended' ? 'Suspend account' : 'Ban account',
    subtitle: status === 'active' ? 'The user can use the app again.' : 'The user is blocked from earning and withdrawing.',
    danger: status !== 'active',
    confirm: status === 'active' ? 'Reactivate' : status === 'suspended' ? 'Suspend' : 'Ban',
    body: '<div class="field"><label>Note (optional, kept on the account)</label><input id="st-note" placeholder="Why?" /></div>',
    onConfirm: async (root) => {
      const note = root.querySelector('#st-note').value.trim();
      await rpc('admin_set_user_status', { p_user: id, p_status: status, p_note: note || null });
      toast('Account status updated', 'ok');
      closeOverlay();
      if (S.view === 'users') await navigate('users', S.params); else await openUser(id);
    },
  });
}

function openAdjustModal(id) {
  modal({
    title: 'Adjust points',
    subtitle: 'Posts a double-entry ledger transaction. Use a negative number to remove points.',
    confirm: 'Post adjustment',
    body: '<div class="field"><label>Points (can be negative)</label><input id="adj-points" type="number" step="1" placeholder="500" /></div>' +
      '<div class="field"><label>Reason (required, kept in the audit log)</label><textarea id="adj-reason" rows="2" placeholder="Support goodwill after a failed survey"></textarea></div>',
    onConfirm: async (root) => {
      const points = parseInt(root.querySelector('#adj-points').value, 10);
      const reason = root.querySelector('#adj-reason').value.trim();
      if (!points) throw new Error('Enter a non-zero number of points');
      if (reason.length < 5) throw new Error('A reason of at least 5 characters is required');
      await rpc('admin_adjust_points', { p_user: id, p_points: points, p_reason: reason });
      toast('Adjustment posted', 'ok');
      closeOverlay();
      await openUser(id);
    },
  });
}

/* ------------------------------ events ------------------------------ */
document.addEventListener('click', async (ev) => {
  const nav = ev.target.closest('[data-nav]');
  if (nav) { await navigate(nav.getAttribute('data-nav')); return; }
  const act = ev.target.closest('[data-action]');
  if (!act) return;
  const a = act.getAttribute('data-action');
  const id = act.getAttribute('data-id');
  try {
    if (a === 'close-overlay') {
      if (ev.target.closest('[data-stop]') && ev.target !== act) return;
      closeOverlay();
    } else if (a === 'toggle-menu') {
      S.menuOpen = !S.menuOpen;
      document.querySelector('.sidebar').classList.toggle('open', S.menuOpen);
    } else if (a === 'sign-out') {
      clearSession();
      renderLogin();
    } else if (a === 'open-user') {
      await openUser(id);
    } else if (a === 'open-withdrawal') {
      await navigate('withdrawals');
    } else if (a === 'wd-filter') {
      await navigate('withdrawals', { wd: act.getAttribute('data-value') });
    } else if (a === 'wd-act') {
      await withdrawalAction(id, act.getAttribute('data-act'));
    } else if (a === 'user-filter') {
      await navigate('users', {
        search: document.getElementById('user-search').value.trim(),
        status: document.getElementById('user-status').value,
      });
    } else if (a === 'ledger-filter') {
      await navigate('transactions', { ledgerSearch: document.getElementById('ledger-search').value.trim() });
    } else if (a === 'refresh') {
      await navigate(S.view, S.params);
    } else if (a === 'set-user-status') {
      openStatusModal(id, act.getAttribute('data-status'));
    } else if (a === 'adjust-points') {
      openAdjustModal(id);
    } else if (a === 'new-offer') {
      openOfferForm(null);
    } else if (a === 'edit-offer') {
      openOfferForm((S.cache.offers || []).find((o) => o.id === id));
    } else if (a === 'toggle-offer') {
      await api('/rest/v1/offers?id=eq.' + id, { method: 'PATCH', body: { status: act.getAttribute('data-status') }, prefer: 'return=minimal' });
      toast('Offer updated', 'ok');
      await navigate('offers');
    } else if (a === 'new-provider') {
      openProviderForm(null);
    } else if (a === 'edit-provider') {
      openProviderForm((S.cache.providers || []).find((p) => p.id === id));
    } else if (a === 'toggle-provider') {
      await api('/rest/v1/offer_providers?id=eq.' + id, { method: 'PATCH', body: { enabled: act.getAttribute('data-enabled') === 'true' }, prefer: 'return=minimal' });
      toast('Provider updated', 'ok');
      await navigate('providers');
    } else if (a === 'new-method') {
      openMethodForm(null);
    } else if (a === 'edit-method') {
      const rows = await q('withdrawal_methods?select=*&id=eq.' + id);
      openMethodForm(rows[0]);
    } else if (a === 'toggle-method') {
      await api('/rest/v1/withdrawal_methods?id=eq.' + id, { method: 'PATCH', body: { enabled: act.getAttribute('data-enabled') === 'true' }, prefer: 'return=minimal' });
      toast('Payout method updated', 'ok');
      await navigate('settings');
    }
  } catch (err) {
    toast(err.message || 'Action failed', 'bad');
  }
});

document.addEventListener('change', async (ev) => {
  const sel = ev.target.closest('[data-action="ticket-status"]');
  if (!sel) return;
  try {
    await api('/rest/v1/support_tickets?id=eq.' + sel.getAttribute('data-id'), {
      method: 'PATCH', body: { status: sel.value }, prefer: 'return=minimal',
    });
    toast('Ticket updated', 'ok');
  } catch (err) { toast(err.message || 'Could not update ticket', 'bad'); }
});

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') closeOverlay();
  if (ev.key === 'Enter' && document.getElementById('login-form')) {
    ev.preventDefault();
    document.getElementById('login-form').requestSubmit();
  }
});

/* ------------------------------ login & boot ------------------------------ */
const VIEWS = {
  overview: viewOverview,
  users: viewUsers,
  withdrawals: viewWithdrawals,
  offers: viewOffers,
  providers: viewProviders,
  transactions: viewTransactions,
  fraud: viewFraud,
  support: viewSupport,
  audit: viewAudit,
  settings: viewSettings,
};

function renderLogin(message) {
  clearSession();
  $overlay.innerHTML = '';
  $root.innerHTML =
    '<div class="login-wrap"><div class="login-card">' +
      '<div class="brand"><div class="brand-mark"><svg width="18" height="18" viewBox="0 0 24 24" fill="white"><path d="M13 2 4 14h6l-1 8 9-12h-6z"/></svg></div>' +
        '<div><b>earnova</b><small>admin</small></div></div>' +
      '<h1>Sign in</h1><p class="sub">Administrator access only.</p>' +
      (message ? '<div class="err">' + esc(message) + '</div>' : '') +
      '<form id="login-form">' +
        '<div class="field"><label>Email</label><input id="login-email" type="email" autocomplete="username" required /></div>' +
        '<div class="field"><label>Password</label><input id="login-password" type="password" autocomplete="current-password" required /></div>' +
        '<button class="btn btn-primary btn-block" id="login-btn" type="submit">Sign in</button>' +
      '</form>' +
      '<p class="hint">Earnova operations console</p>' +
    '</div></div>';

  document.getElementById('login-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = document.getElementById('login-btn');
    const email = document.getElementById('login-email').value.trim();
    const password = document.getElementById('login-password').value;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>';
    try {
      await signIn(email, password);
      await navigate('overview');
    } catch (err) {
      renderLogin(err.message || 'Sign-in failed');
    }
  });
}

(async function boot() {
  const saved = loadSession();
  if (!saved) { renderLogin(); return; }
  S.session = saved;
  try {
    await assertAdmin();
    await navigate('overview');
  } catch (err) {
    renderLogin(err.message && /administrator/i.test(err.message) ? err.message : null);
  }
})();
