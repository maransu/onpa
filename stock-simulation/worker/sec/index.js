import { hashPassword, newSessionToken, randomId, sha256, verifyPassword } from './security.js';
import { inOrderWindow, jstParts, nextWeekday, normalizeLoginId, requestedTradingDay, sessionExpiry, validClose, validCode, validDay, validPassword, validShares } from './rules.js';

const SESSION_COOKIE = 'stockroom_session';
const SESSION_MS = 12 * 60 * 60 * 1000;
const INITIAL_CASH = 5_000_000;
const TABLES = ['app_settings', 'accounts', 'symbols', 'holdings', 'orders', 'prices', 'price_audit', 'trades', 'notifications', 'asset_audit', 'market_holidays', 'processing_runs'];

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return await route(request, env, url);
    } catch (error) {
      console.error('API error', error?.message || error);
      return json({ error: error?.publicMessage || 'サーバー処理に失敗しました。時間をおいて再度お試しください。' }, error?.status || 500);
    }
  },
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(createBackup(env, new Date(controller.scheduledTime)));
  },
};

async function route(request, env, url) {
  const path = url.pathname;
  const method = request.method;
  if (path === '/api/health' && method === 'GET') return json({ ok: true });
  if (path === '/api/setup/status' && method === 'GET') {
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM accounts WHERE role='admin' AND status='active'").first();
    return json({ setupRequired: !Number(count?.n || 0) });
  }
  if (path === '/api/setup/admin' && method === 'POST') return setupFirstAdmin(request, env);
  if (path === '/api/auth/login' && method === 'POST') return login(request, env);
  if (path === '/api/auth/logout' && method === 'POST') {
    await requireMutationOrigin(request);
    const token = getCookie(request, SESSION_COOKIE);
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run();
    return json({ ok: true }, 200, { 'Set-Cookie': expireCookie(request) });
  }

  const actor = await authenticate(request, env);
  if (path === '/api/auth/session' && method === 'GET') return json({ account: publicAccount(actor) });
  if (path === '/api/symbols' && method === 'GET') return listSymbols(env.DB, url.searchParams.get('q'));
  if (path === '/api/me/dashboard' && method === 'GET') return dashboard(env.DB, actor);
  if (path === '/api/me/orders' && method === 'GET') return listOrders(env.DB, actor);
  if (path === '/api/me/orders' && method === 'POST') return placeOrder(request, env, actor);
  const cancelMatch = path.match(/^\/api\/me\/orders\/([\w-]+)$/);
  if (cancelMatch && method === 'DELETE') return cancelOrder(request, env, actor, cancelMatch[1]);
  if (path === '/api/me/trades' && method === 'GET') return listTrades(env.DB, actor);
  if (path === '/api/me/notifications' && method === 'GET') return listNotifications(env.DB, actor);
  if (path === '/api/me/notifications/read' && method === 'POST') return markNotificationsRead(request, env, actor);
  if (path === '/api/ranking' && method === 'GET') return ranking(env.DB, actor);
  if (path === '/api/me/password' && method === 'POST') return changeOwnPassword(request, env, actor);

  requireAdmin(actor);
  if (path === '/api/admin/summary' && method === 'GET') return adminSummary(env.DB);
  if (path === '/api/admin/accounts' && method === 'GET') return listAccounts(env.DB);
  const accountDetail = path.match(/^\/api\/admin\/accounts\/([\w-]+)$/);
  if (accountDetail && method === 'GET') return participantDetail(env.DB, accountDetail[1]);
  if (path === '/api/admin/orders' && method === 'GET') return adminOrders(env.DB, url.searchParams.get('day'), url.searchParams.get('status'));
  if (path === '/api/admin/trades' && method === 'GET') return adminTrades(env.DB);
  if (path === '/api/admin/prices/audit' && method === 'GET') return priceAudit(env.DB, url.searchParams.get('day'));
  if (path === '/api/admin/accounts/bulk' && method === 'POST') return createAccounts(request, env, actor);
  const accountAction = path.match(/^\/api\/admin\/accounts\/([\w-]+)\/(suspend|resume|password)$/);
  if (accountAction && method === 'POST') return manageAccount(request, env, actor, accountAction[1], accountAction[2]);
  const deleteAccount = path.match(/^\/api\/admin\/accounts\/([\w-]+)\/delete$/);
  if (deleteAccount && method === 'POST') return deleteParticipant(request, env, actor, deleteAccount[1]);
  if (path === '/api/admin/symbols' && method === 'POST') return saveSymbols(request, env, actor);
  if (path === '/api/admin/symbols' && method === 'GET') return adminSymbols(env.DB);
  if (path === '/api/admin/prices/needs' && method === 'GET') return priceNeeds(env.DB, url.searchParams.get('day'));
  if (path === '/api/admin/prices' && method === 'POST') return savePrices(request, env, actor);
  if (path === '/api/admin/prices/confirm' && method === 'POST') return confirmPrices(request, env, actor);
  if (path === '/api/admin/process' && method === 'POST') return processDay(request, env, actor);
  if (path === '/api/admin/assets' && method === 'POST') return adjustAsset(request, env, actor);
  if (path === '/api/admin/period' && method === 'POST') return setPeriod(request, env, actor);
  if (path === '/api/admin/holidays' && method === 'GET') return listHolidays(env.DB);
  if (path === '/api/admin/holidays' && method === 'POST') return setHoliday(request, env, actor);
  if (path === '/api/admin/backup/export' && method === 'GET') return exportBackup(env.DB);
  if (path === '/api/admin/backups' && method === 'GET') return listBackups(env);
  if (path === '/api/admin/backup/restore' && method === 'POST') return restoreBackup(request, env, actor);
  throw httpError(404, 'ページが見つかりません。');
}

async function setupFirstAdmin(request, env) {
  await requireMutationOrigin(request);
  if (!env.SETUP_SECRET) throw httpError(503, '初期セットアップ用の秘密情報が未設定です。');
  const supplied = request.headers.get('x-setup-secret') || '';
  if (!(await safeStringEqual(supplied, env.SETUP_SECRET))) throw httpError(403, 'セットアップ認証に失敗しました。');
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM accounts WHERE role = 'admin' AND status != 'deleted'").first();
  if (count.n) throw httpError(409, '管理者はすでに登録されています。');
  const data = await body(request);
  const loginId = normalizeLoginId(data.loginId);
  const displayName = cleanText(data.displayName, 50);
  if (!validLoginId(loginId) || !displayName || !validPassword(data.password)) throw httpError(400, 'ログインID、表示名、10文字以上のパスワードを確認してください。');
  const now = new Date().toISOString();
  const id = randomId();
  await env.DB.prepare('INSERT INTO accounts (id, login_id, display_name, password_hash, role, cash_yen, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)')
    .bind(id, loginId, displayName, await hashPassword(data.password), 'admin', now, now).run();
  return json({ ok: true, message: '管理者アカウントを作成しました。ログインしてください。' }, 201);
}

async function login(request, env) {
  await requireMutationOrigin(request);
  const data = await body(request);
  const loginId = normalizeLoginId(data.loginId);
  const password = typeof data.password === 'string' ? data.password : '';
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const bucket = await sha256(`${ip}|${loginId.toLocaleLowerCase('en-US')}`);
  if (await isRateLimited(env.DB, bucket)) throw httpError(429, 'ログイン試行が続いたため一時停止しています。しばらくしてから再度お試しください。');
  const account = await env.DB.prepare('SELECT * FROM accounts WHERE login_id = ? COLLATE NOCASE').bind(loginId).first();
  if (!account || account.status !== 'active' || !(await verifyPassword(password, account.password_hash))) {
    await recordLoginFailure(env.DB, bucket);
    throw httpError(401, 'ログインIDまたはパスワードを確認してください。');
  }
  await env.DB.prepare('DELETE FROM login_attempts WHERE bucket_key = ?').bind(bucket).run();
  const token = newSessionToken();
  const now = new Date();
  const expires = sessionExpiry(now.getTime());
  await env.DB.prepare('INSERT INTO sessions (token_hash, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256(token), account.id, now.toISOString(), expires).run();
  return json({ account: publicAccount(account) }, 200, { 'Set-Cookie': sessionCookie(request, token, new Date(expires)) });
}

async function authenticate(request, env) {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token) throw httpError(401, 'ログインしてください。');
  const account = await env.DB.prepare(`SELECT a.* FROM sessions s JOIN accounts a ON a.id = s.account_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND a.status = 'active'`).bind(await sha256(token), new Date().toISOString()).first();
  if (!account) throw httpError(401, 'ログイン状態が無効です。再度ログインしてください。');
  return account;
}

async function dashboard(db, actor) {
  const [holdingRows, priceDay, settings] = await Promise.all([
    db.prepare(`SELECT h.symbol_code AS code, s.name, h.shares,
      (SELECT p.close_yen FROM prices p WHERE p.symbol_code = h.symbol_code AND p.status = 'confirmed' ORDER BY p.trading_day DESC LIMIT 1) AS close_yen
      FROM holdings h JOIN symbols s ON s.code = h.symbol_code WHERE h.account_id = ? ORDER BY s.name`).bind(actor.id).all(),
    db.prepare("SELECT MAX(trading_day) AS day FROM prices WHERE status = 'confirmed'").first(),
    db.prepare('SELECT trading_state FROM app_settings WHERE id = 1').first(),
  ]);
  const holdings = (holdingRows.results || []).map((row) => ({ ...row, closeYen: row.close_yen == null ? null : Number(row.close_yen), valueYen: row.close_yen == null ? null : row.shares * row.close_yen }));
  const holdingsValue = holdings.reduce((sum, item) => sum + (item.valueYen || 0), 0);
  const total = Number(actor.cash_yen) + holdingsValue;
  const [orders, notificationCount] = await Promise.all([
    db.prepare(`SELECT o.id, o.symbol_code AS code, s.name, o.side, o.shares, o.trading_day, o.status, o.created_at
      FROM orders o JOIN symbols s ON s.code=o.symbol_code WHERE o.account_id=? AND o.status='pending' ORDER BY o.created_at`).bind(actor.id).all(),
    db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE account_id = ? AND read_at IS NULL').bind(actor.id).first(),
  ]);
  return json({ account: publicAccount(actor), cashYen: Number(actor.cash_yen), holdingsValueYen: holdingsValue, totalYen: total,
    pnlYen: total - INITIAL_CASH, holdings, pendingOrders: orders.results || [], asOfDay: priceDay?.day || null,
    unreadNotifications: Number(notificationCount?.n || 0), tradingState: settings?.trading_state || 'not_started' });
}

async function placeOrder(request, env, actor) {
  await requireMutationOrigin(request);
  requireParticipant(actor);
  const data = await body(request);
  const code = String(data.code || '').trim();
  const shares = Number(data.shares);
  const side = data.side;
  if (!validCode(code) || !validShares(shares) || !['buy', 'sell'].includes(side)) throw httpError(400, '証券コード、売買区分、株数を確認してください。');
  if (shares % 100 !== 0) throw httpError(400, '注文株数は100株単位で入力してください。');
  const symbol = await env.DB.prepare("SELECT code, name FROM symbols WHERE code = ? AND status = 'active' AND market = 'prime'").bind(code).first();
  if (!symbol) throw httpError(400, '登録済みの東証プライム銘柄を選択してください。銘柄がない場合は管理者に登録を依頼してください。');
  const settings = await env.DB.prepare('SELECT trading_state FROM app_settings WHERE id = 1').first();
  if (settings?.trading_state !== 'active') throw httpError(409, '現在は注文を受け付けていません。');
  if (!inOrderWindow()) throw httpError(409, '注文受付時間は日曜日・JPX休業日を除く8:30〜22:00です。');
  const today = jstParts();
  const todayKey = `${today.year}-${today.month}-${today.day}`;
  const holiday = await env.DB.prepare('SELECT day FROM market_holidays WHERE day = ?').bind(todayKey).first();
  if (holiday) throw httpError(409, '本日はJPX休業日のため注文を受け付けていません。');
  let day = requestedTradingDay(new Date());
  for (let checked = 0; checked < 370; checked += 1) {
    const targetHoliday = await env.DB.prepare('SELECT day FROM market_holidays WHERE day=?').bind(day).first();
    if (!targetHoliday) break;
    day = nextWeekday(day);
  }
  if (side === 'sell') {
    const holding = await env.DB.prepare('SELECT shares FROM holdings WHERE account_id=? AND symbol_code=?').bind(actor.id, code).first();
    if (!holding || Number(holding.shares) < shares) throw httpError(409, '保有株数を超える売却注文はできません。');
  }
  const now = new Date().toISOString();
  const order = { id: randomId(), accountId: actor.id, code, side, shares, day, status: 'pending', createdAt: now };
  const old = await env.DB.prepare("SELECT id FROM orders WHERE account_id=? AND symbol_code=? AND trading_day=? AND status='pending'").bind(actor.id, code, day).first();
  const statements = [];
  if (old) statements.push(env.DB.prepare("UPDATE orders SET status='cancelled', updated_at=? WHERE id=? AND status='pending'").bind(now, old.id));
  statements.push(env.DB.prepare(`INSERT INTO orders (id, account_id, symbol_code, side, shares, trading_day, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`).bind(order.id, actor.id, code, side, shares, day, now, now));
  const result = await env.DB.batch(statements);
  if (result.some((item) => item.error)) throw httpError(409, '注文を保存できませんでした。再読み込みしてご確認ください。');
  if (old) await createNotification(env.DB, actor.id, 'order_replaced', `${symbol.name}の既存注文を新しい注文に置き換えました。`);
  return json({ order, replaced: Boolean(old) }, 201);
}

async function cancelOrder(request, env, actor, id) {
  await requireMutationOrigin(request);
  requireParticipant(actor);
  if (!inOrderWindow()) throw httpError(409, '注文受付時間内のみ取消できます。');
  const order = await env.DB.prepare("SELECT * FROM orders WHERE id=? AND account_id=? AND status='pending'").bind(id, actor.id).first();
  if (!order) throw httpError(404, '取消可能な注文が見つかりません。');
  const day = jstParts();
  const today = `${day.year}-${day.month}-${day.day}`;
  const holiday = await env.DB.prepare('SELECT day FROM market_holidays WHERE day=?').bind(today).first();
  if (holiday) throw httpError(409, 'JPX休業日は注文を取消できません。');
  const result = await env.DB.prepare("UPDATE orders SET status='cancelled', updated_at=? WHERE id=? AND status='pending'").bind(new Date().toISOString(), id).run();
  if (!result.meta?.changes) throw httpError(409, '注文はすでに処理されています。');
  await createNotification(env.DB, actor.id, 'order_cancelled', `${order.symbol_code}の注文を取り消しました。`);
  return json({ ok: true });
}

async function listOrders(db, actor) {
  const result = await db.prepare(`SELECT o.id,o.symbol_code AS code,s.name,o.side,o.shares,o.trading_day,o.status,o.error_code,o.created_at
    FROM orders o JOIN symbols s ON s.code=o.symbol_code WHERE o.account_id=? ORDER BY o.created_at DESC LIMIT 500`).bind(actor.id).all();
  return json({ orders: result.results || [] });
}
async function listSymbols(db, query) {
  const term = String(query || '').trim().slice(0, 100);
  const result = term
    ? await db.prepare("SELECT code,name,instrument_type AS instrumentType FROM symbols WHERE status='active' AND market='prime' AND (code LIKE ? OR name LIKE ?) ORDER BY name LIMIT 40").bind(`%${term}%`, `%${term}%`).all()
    : await db.prepare("SELECT code,name,instrument_type AS instrumentType FROM symbols WHERE status='active' AND market='prime' ORDER BY name LIMIT 5000").all();
  return json({ symbols: result.results || [] });
}
async function listTrades(db, actor) {
  const result = await db.prepare(`SELECT t.id,t.symbol_code AS code,s.name,t.trading_day,t.side,t.shares,t.price_yen,t.result,t.created_at
    FROM trades t JOIN symbols s ON s.code=t.symbol_code WHERE t.account_id=? ORDER BY t.created_at DESC LIMIT 5000`).bind(actor.id).all();
  return json({ trades: result.results || [] });
}
async function listNotifications(db, actor) {
  const result = await db.prepare('SELECT id,kind,message,read_at,created_at FROM notifications WHERE account_id=? ORDER BY created_at DESC LIMIT 100').bind(actor.id).all();
  return json({ notifications: result.results || [] });
}
async function markNotificationsRead(request, env, actor) {
  await requireMutationOrigin(request); const data = await body(request);
  if (data.all) await env.DB.prepare('UPDATE notifications SET read_at=? WHERE account_id=? AND read_at IS NULL').bind(new Date().toISOString(), actor.id).run();
  else if (Array.isArray(data.ids) && data.ids.length <= 100) {
    const statements = data.ids.map((id) => env.DB.prepare('UPDATE notifications SET read_at=? WHERE id=? AND account_id=?').bind(new Date().toISOString(), String(id), actor.id));
    if (statements.length) await env.DB.batch(statements);
  }
  return json({ ok: true });
}
async function ranking(db, actor) {
  const result = await db.prepare(`SELECT a.id,a.display_name,a.cash_yen + COALESCE(SUM(h.shares * (
    SELECT p.close_yen FROM prices p WHERE p.symbol_code=h.symbol_code AND p.status='confirmed' ORDER BY p.trading_day DESC LIMIT 1
  )),0) AS total_yen FROM accounts a LEFT JOIN holdings h ON h.account_id=a.id
    WHERE a.role='participant' AND a.status='active' GROUP BY a.id ORDER BY total_yen DESC,a.display_name COLLATE NOCASE`).all();
  let previous = null, place = 0;
  const participants = (result.results || []).map((item, index) => {
    const totalYen = Number(item.total_yen);
    if (totalYen !== previous) place = index + 1;
    previous = totalYen;
    return { place, displayName: item.display_name, totalYen };
  });
  return json({ ranking: participants, updatedAt: await db.prepare('SELECT ranking_updated_at FROM app_settings WHERE id=1').first().then((item) => item?.ranking_updated_at || null) });
}

async function changeOwnPassword(request, env, actor) {
  await requireMutationOrigin(request); const data = await body(request);
  if (!validPassword(data.newPassword)) throw httpError(400, '新しいパスワードは10〜128文字で入力してください。');
  if (!(await verifyPassword(data.currentPassword || '', actor.password_hash))) throw httpError(400, '現在のパスワードが正しくありません。');
  await env.DB.prepare('UPDATE accounts SET password_hash=?,updated_at=? WHERE id=?').bind(await hashPassword(data.newPassword), new Date().toISOString(), actor.id).run();
  await env.DB.prepare('DELETE FROM sessions WHERE account_id=? AND token_hash != ?').bind(actor.id, await sha256(getCookie(request, SESSION_COOKIE))).run();
  return json({ ok: true });
}

async function adminSummary(db) {
  const [accounts, settings, pending, day, lastProcess] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN status='active' THEN 1 ELSE 0 END) AS active, SUM(CASE WHEN status='suspended' THEN 1 ELSE 0 END) AS suspended FROM accounts WHERE role='participant' AND status!='deleted'").first(),
    db.prepare('SELECT * FROM app_settings WHERE id=1').first(),
    db.prepare("SELECT COUNT(*) AS n FROM orders WHERE status='pending'").first(),
    db.prepare("SELECT MAX(trading_day) AS day FROM prices WHERE status='confirmed'").first(),
    db.prepare('SELECT trading_day,status,started_at,completed_at,summary_json FROM processing_runs ORDER BY started_at DESC LIMIT 1').first(),
  ]);
  return json({ accounts, settings, pendingOrders: Number(pending?.n || 0), lastConfirmedPriceDay: day?.day || null, lastProcess });
}
async function listAccounts(db) {
  const result = await db.prepare(`SELECT a.id,a.login_id,a.display_name,a.status,a.cash_yen,a.created_at,
    COALESCE((SELECT SUM(h.shares * (SELECT p.close_yen FROM prices p WHERE p.symbol_code=h.symbol_code AND p.status='confirmed' ORDER BY p.trading_day DESC LIMIT 1)) FROM holdings h WHERE h.account_id=a.id),0) AS holdings_value
    FROM accounts a WHERE a.role='participant' AND a.status!='deleted' ORDER BY a.display_name COLLATE NOCASE`).all();
  return json({ accounts: result.results || [] });
}
async function participantDetail(db, id) {
  const account = await db.prepare("SELECT id,login_id,display_name,status,cash_yen FROM accounts WHERE id=? AND role='participant' AND status!='deleted'").bind(id).first();
  if (!account) throw httpError(404, '参加者が見つかりません。');
  const result = await db.prepare(`SELECT h.symbol_code AS code,s.name,h.shares,
    (SELECT p.close_yen FROM prices p WHERE p.symbol_code=h.symbol_code AND p.status='confirmed' ORDER BY p.trading_day DESC LIMIT 1) AS close_yen
    FROM holdings h JOIN symbols s ON s.code=h.symbol_code WHERE h.account_id=? ORDER BY s.name`).bind(id).all();
  const holdings = result.results || [];
  const holdingValue = holdings.reduce((sum, item) => sum + Number(item.shares) * Number(item.close_yen || 0), 0);
  return json({ account, holdings, holdingsValueYen: holdingValue, totalYen: Number(account.cash_yen) + holdingValue });
}
async function adminOrders(db, day, status) {
  const conditions = []; const params = [];
  if (day) { if (!validDay(day)) throw httpError(400, '日付を確認してください。'); conditions.push('o.trading_day=?'); params.push(day); }
  if (status && ['pending', 'filled', 'rejected', 'cancelled'].includes(status)) { conditions.push('o.status=?'); params.push(status); }
  const result = await db.prepare(`SELECT o.id,o.account_id,a.display_name,a.login_id,o.symbol_code AS code,s.name,o.side,o.shares,o.trading_day,o.status,o.error_code,o.created_at
    FROM orders o JOIN accounts a ON a.id=o.account_id JOIN symbols s ON s.code=o.symbol_code
    ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''} ORDER BY o.created_at DESC LIMIT 1000`).bind(...params).all();
  return json({ orders: result.results || [] });
}
async function adminTrades(db) {
  const result = await db.prepare(`SELECT t.id,t.account_id,a.display_name,t.symbol_code AS code,s.name,t.trading_day,t.side,t.shares,t.price_yen,t.result,t.created_at
    FROM trades t JOIN accounts a ON a.id=t.account_id JOIN symbols s ON s.code=t.symbol_code ORDER BY t.created_at DESC LIMIT 5000`).all();
  return json({ trades: result.results || [] });
}
async function priceAudit(db, day) {
  if (day && !validDay(day)) throw httpError(400, '日付を確認してください。');
  const result = day
    ? await db.prepare(`SELECT a.*,s.name,actor.display_name AS actor_name FROM price_audit a JOIN symbols s ON s.code=a.symbol_code JOIN accounts actor ON actor.id=a.actor_id WHERE a.trading_day=? ORDER BY a.created_at DESC`).bind(day).all()
    : await db.prepare(`SELECT a.*,s.name,actor.display_name AS actor_name FROM price_audit a JOIN symbols s ON s.code=a.symbol_code JOIN accounts actor ON actor.id=a.actor_id ORDER BY a.created_at DESC LIMIT 500`).all();
  return json({ history: result.results || [] });
}
async function createAccounts(request, env, actor) {
  await requireMutationOrigin(request); const data = await body(request);
  if (!Array.isArray(data.accounts) || data.accounts.length < 1 || data.accounts.length > 200) throw httpError(400, '1回につき1〜200名を登録してください。');
  const accounts = data.accounts.map((row, index) => ({ loginId: normalizeLoginId(row.loginId), displayName: cleanText(row.displayName, 50), password: row.password }));
  const seen = new Set();
  for (const account of accounts) {
    const key = account.loginId.toLocaleLowerCase('en-US');
    if (!validLoginId(account.loginId) || !account.displayName || !validPassword(account.password) || seen.has(key)) throw httpError(400, `登録データの${accounts.indexOf(account) + 1}行目を確認してください。ログインIDは英数字と._-、パスワードは10文字以上です。`);
    seen.add(key);
  }
  const now = new Date().toISOString();
  const statements = [];
  for (const account of accounts) statements.push(env.DB.prepare(`INSERT INTO accounts (id,login_id,display_name,password_hash,role,status,cash_yen,created_at,updated_at)
    VALUES (?,?,?,?,'participant','active',?,?,?)`).bind(randomId(), account.loginId, account.displayName, await hashPassword(account.password), INITIAL_CASH, now, now));
  try { await env.DB.batch(statements); } catch { throw httpError(409, 'ログインIDが既存のアカウントと重複しています。登録内容を確認してください。'); }
  return json({ created: accounts.length }, 201);
}
async function manageAccount(request, env, actor, id, action) {
  await requireMutationOrigin(request); const data = await body(request);
  const account = await env.DB.prepare("SELECT id,login_id,display_name,status FROM accounts WHERE id=? AND role='participant'").bind(id).first();
  if (!account) throw httpError(404, '参加者が見つかりません。');
  const now = new Date().toISOString();
  if (action === 'suspend' || action === 'resume') {
    const status = action === 'suspend' ? 'suspended' : 'active';
    await env.DB.prepare('UPDATE accounts SET status=?,updated_at=? WHERE id=?').bind(status, now, id).run();
    if (action === 'suspend') await env.DB.batch([
      env.DB.prepare('DELETE FROM sessions WHERE account_id=?').bind(id),
      env.DB.prepare("UPDATE orders SET status='cancelled',updated_at=? WHERE account_id=? AND status='pending'").bind(now, id),
    ]);
    return json({ account: { ...account, status } });
  }
  if (!validPassword(data.password)) throw httpError(400, 'パスワードは10〜128文字で入力してください。');
  await env.DB.prepare('UPDATE accounts SET password_hash=?,updated_at=? WHERE id=?').bind(await hashPassword(data.password), now, id).run();
  await env.DB.prepare('DELETE FROM sessions WHERE account_id=?').bind(id).run();
  await createNotification(env.DB, id, 'password_reset', '管理者がパスワードを再設定しました。');
  return json({ ok: true });
}
async function deleteParticipant(request, env, actor, id) {
  await requireMutationOrigin(request); const data = await body(request);
  const account = await env.DB.prepare("SELECT id,login_id FROM accounts WHERE id=? AND role='participant'").bind(id).first();
  if (!account || data.confirm !== account.login_id) throw httpError(400, '削除確認のログインIDが一致しません。');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE account_id=?').bind(id),
    env.DB.prepare('DELETE FROM notifications WHERE account_id=?').bind(id),
    env.DB.prepare('DELETE FROM holdings WHERE account_id=?').bind(id),
    env.DB.prepare('DELETE FROM trades WHERE account_id=?').bind(id),
    env.DB.prepare('DELETE FROM orders WHERE account_id=?').bind(id),
    env.DB.prepare('DELETE FROM asset_audit WHERE account_id=?').bind(id),
    env.DB.prepare('DELETE FROM accounts WHERE id=?').bind(id),
  ]);
  return json({ deleted: true });
}

async function saveSymbols(request, env, actor) {
  await requireMutationOrigin(request); const data = await body(request);
  if (!Array.isArray(data.symbols) || !data.symbols.length || data.symbols.length > 500) throw httpError(400, '銘柄を1〜500件指定してください。');
  const symbols = data.symbols.map((item) => ({ code: String(item.code || '').trim(), name: cleanText(item.name, 100), instrumentType: item.instrumentType === 'etf' ? 'etf' : 'stock', status: ['active', 'suspended', 'delisted'].includes(item.status) ? item.status : 'active' }));
  if (symbols.some((item) => !validCode(item.code) || !item.name)) throw httpError(400, '証券コードまたは銘柄名が正しくありません。');
  const now = new Date().toISOString();
  await env.DB.batch(symbols.map((item) => env.DB.prepare(`INSERT INTO symbols(code,name,instrument_type,market,status,updated_at) VALUES(?,?,?,'prime',?,?)
    ON CONFLICT(code) DO UPDATE SET name=excluded.name,instrument_type=excluded.instrument_type,status=excluded.status,updated_at=excluded.updated_at`)
    .bind(item.code, item.name, item.instrumentType, item.status, now)));
  return json({ updated: symbols.length });
}
async function adminSymbols(db) {
  const result = await db.prepare('SELECT code,name,instrument_type AS instrumentType,market,status,updated_at FROM symbols ORDER BY code LIMIT 5000').all();
  return json({ symbols: result.results || [] });
}
async function priceNeeds(db, day) {
  if (!validDay(day)) throw httpError(400, '対象取引日を指定してください。');
  const result = await db.prepare(`SELECT s.code,s.name,s.instrument_type,
    (SELECT COUNT(DISTINCT o.account_id) FROM orders o WHERE o.symbol_code=s.code AND o.trading_day=? AND o.status='pending') AS order_users,
    (SELECT COUNT(*) FROM orders o WHERE o.symbol_code=s.code AND o.trading_day=? AND o.status='pending') AS pending_orders,
    (SELECT COUNT(*) FROM holdings h WHERE h.symbol_code=s.code AND h.shares>0) AS holders,
    p.close_yen,p.status AS price_status,p.updated_at
    FROM symbols s LEFT JOIN prices p ON p.symbol_code=s.code AND p.trading_day=?
    WHERE s.status!='delisted' AND (EXISTS(SELECT 1 FROM holdings h WHERE h.symbol_code=s.code AND h.shares>0)
      OR EXISTS(SELECT 1 FROM orders o WHERE o.symbol_code=s.code AND o.trading_day=? AND o.status='pending')
      OR p.symbol_code IS NOT NULL)
    ORDER BY CASE WHEN p.status='confirmed' THEN 1 ELSE 0 END,s.code`).bind(day, day, day, day).all();
  return json({ day, symbols: result.results || [] });
}
async function savePrices(request, env, actor) {
  await requireMutationOrigin(request); const data = await body(request);
  const day = String(data.day || ''); const reason = cleanText(data.reason, 300);
  if (!validDay(day) || !reason) throw httpError(400, '対象日と入力理由を入力してください。');
  if (!Array.isArray(data.prices) || data.prices.length < 1 || data.prices.length > 500) throw httpError(400, '終値を1〜500件指定してください。');
  const unique = new Set();
  for (const price of data.prices) {
    if (!validCode(price.code) || !validClose(Number(price.closeYen)) || unique.has(price.code)) throw httpError(400, '証券コードの重複または終値の入力内容を確認してください。');
    unique.add(price.code);
  }
  const now = new Date().toISOString(); const statements = [];
  for (const price of data.prices) {
    const symbol = await env.DB.prepare("SELECT code FROM symbols WHERE code=? AND status!='delisted'").bind(price.code).first();
    if (!symbol) throw httpError(400, `${price.code}は銘柄マスターにありません。先に銘柄を登録してください。`);
    const old = await env.DB.prepare('SELECT close_yen,status FROM prices WHERE trading_day=? AND symbol_code=?').bind(day, price.code).first();
    const auditId = randomId();
    statements.push(env.DB.prepare(`INSERT INTO prices(trading_day,symbol_code,close_yen,status,created_by,updated_by,created_at,updated_at)
      VALUES(?,?,?,'draft',?,?,?,?) ON CONFLICT(trading_day,symbol_code) DO UPDATE SET close_yen=excluded.close_yen,status='draft',updated_by=excluded.updated_by,updated_at=excluded.updated_at`)
      .bind(day, price.code, Number(price.closeYen), actor.id, actor.id, now, now));
    statements.push(env.DB.prepare(`INSERT INTO price_audit(id,trading_day,symbol_code,before_yen,after_yen,actor_id,reason,created_at)
      VALUES(?,?,?,?,?,?,?,?)`).bind(auditId, day, price.code, old?.close_yen ?? null, Number(price.closeYen), actor.id, reason, now));
    if (old?.status === 'confirmed') {
      const processed = await env.DB.prepare("SELECT status FROM processing_runs WHERE trading_day=? AND status IN ('completed','partial')").bind(day).first();
      if (processed) throw httpError(409, '注文処理開始後は終値を修正できません。管理者記録を確認し、必要な補正は資産修正で行ってください。');
    }
  }
  await env.DB.batch(statements);
  return json({ saved: data.prices.length, day });
}
async function confirmPrices(request, env, actor) {
  await requireMutationOrigin(request); const data = await body(request); const day = String(data.day || '');
  if (!validDay(day)) throw httpError(400, '対象取引日を指定してください。');
  const needed = await env.DB.prepare(`SELECT symbol_code FROM orders WHERE trading_day=? AND status='pending'
    UNION SELECT h.symbol_code FROM holdings h WHERE h.shares>0`).bind(day).all();
  const missing = [];
  for (const row of needed.results || []) {
    const price = await env.DB.prepare("SELECT close_yen FROM prices WHERE trading_day=? AND symbol_code=? AND status IN ('draft','confirmed')").bind(day, row.symbol_code).first();
    if (!price || !validClose(Number(price.close_yen))) missing.push(row.symbol_code);
  }
  if (missing.length) throw httpError(409, `未入力の終値があります: ${missing.join(', ')}`);
  await env.DB.prepare("UPDATE prices SET status='confirmed',updated_by=?,updated_at=? WHERE trading_day=? AND status='draft'")
    .bind(actor.id, new Date().toISOString(), day).run();
  return json({ confirmed: true, day, symbols: (needed.results || []).length });
}

async function processDay(request, env, actor) {
  await requireMutationOrigin(request); const data = await body(request); const day = String(data.day || '');
  if (!validDay(day)) throw httpError(400, '対象取引日を指定してください。');
  const confirmed = await env.DB.prepare("SELECT COUNT(*) AS n FROM prices WHERE trading_day=? AND status='confirmed'").bind(day).first();
  const ordersResult = await env.DB.prepare("SELECT id,account_id,symbol_code,side,shares,created_at FROM orders WHERE trading_day=? AND status='pending' ORDER BY created_at,id").bind(day).all();
  const orders = ordersResult.results || [];
  if (!orders.length) {
    const now = new Date().toISOString();
    await env.DB.prepare('UPDATE app_settings SET ranking_updated_at=?,updated_at=? WHERE id=1').bind(now, now).run();
    return json({ processed: 0, remaining: 0, day });
  }
  const pricesResult = await env.DB.prepare("SELECT symbol_code,close_yen FROM prices WHERE trading_day=? AND status='confirmed'").bind(day).all();
  const prices = new Map((pricesResult.results || []).map((row) => [row.symbol_code, Number(row.close_yen)]));
  const ready = orders.filter((order) => prices.has(order.symbol_code));
  if (!ready.length) throw httpError(409, 'この取引日の注文に使える確定終値がありません。');
  const now = new Date().toISOString();
  const run = randomId();
  const processMark = `${now}|${run}`;
  await env.DB.prepare(`INSERT INTO processing_runs(trading_day,status,started_by,started_at,summary_json,run_id) VALUES(?,'running',?,?,?,?)
    ON CONFLICT(trading_day) DO UPDATE SET status='running',started_by=excluded.started_by,started_at=excluded.started_at,completed_at=NULL,summary_json=excluded.summary_json,run_id=excluded.run_id`)
    .bind(day, actor.id, now, JSON.stringify({ run }), run).run();

  let processed = 0;
  try {
  for (const order of ready) {
    const price = prices.get(order.symbol_code); const amount = price * Number(order.shares);
    const statements = [];
    if (order.side === 'buy') {
      statements.push(env.DB.prepare(`UPDATE orders SET status='filled',updated_at=? WHERE id=? AND status='pending'
        AND EXISTS(SELECT 1 FROM accounts a WHERE a.id=orders.account_id AND a.status='active' AND a.cash_yen>=?)`).bind(processMark, order.id, amount));
      statements.push(env.DB.prepare(`UPDATE orders SET status='rejected',error_code='insufficient_cash',updated_at=? WHERE id=? AND status='pending'
        AND EXISTS(SELECT 1 FROM accounts a WHERE a.id=orders.account_id AND a.cash_yen<?)`).bind(processMark, order.id, amount));
      statements.push(env.DB.prepare(`UPDATE accounts SET cash_yen=cash_yen-?,updated_at=? WHERE id=? AND EXISTS(SELECT 1 FROM orders o WHERE o.id=? AND o.status='filled' AND o.updated_at=?)`).bind(amount, processMark, order.account_id, order.id, processMark));
      statements.push(env.DB.prepare(`INSERT INTO holdings(account_id,symbol_code,shares,updated_at)
        SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM orders WHERE id=? AND status='filled' AND updated_at=?)
        ON CONFLICT(account_id,symbol_code) DO UPDATE SET shares=holdings.shares+excluded.shares,updated_at=excluded.updated_at`).bind(order.account_id, order.symbol_code, order.shares, processMark, order.id, processMark));
      statements.push(insertTradeFromOrder(env.DB, order, day, price, now, processMark));
      statements.push(insertResultNotification(env.DB, order, price, amount, now, processMark));
    } else {
      statements.push(env.DB.prepare(`UPDATE orders SET status='filled',updated_at=? WHERE id=? AND status='pending'
        AND EXISTS(SELECT 1 FROM holdings h WHERE h.account_id=orders.account_id AND h.symbol_code=orders.symbol_code AND h.shares>=?)`).bind(processMark, order.id, order.shares));
      statements.push(env.DB.prepare(`UPDATE orders SET status='rejected',error_code='insufficient_shares',updated_at=? WHERE id=? AND status='pending'
        AND NOT EXISTS(SELECT 1 FROM holdings h WHERE h.account_id=orders.account_id AND h.symbol_code=orders.symbol_code AND h.shares>=?)`).bind(processMark, order.id, order.shares));
      statements.push(env.DB.prepare(`UPDATE accounts SET cash_yen=cash_yen+?,updated_at=? WHERE id=? AND EXISTS(SELECT 1 FROM orders o WHERE o.id=? AND o.status='filled' AND o.updated_at=?)`).bind(amount, processMark, order.account_id, order.id, processMark));
      statements.push(env.DB.prepare(`DELETE FROM holdings WHERE account_id=? AND symbol_code=? AND shares<=?
        AND EXISTS(SELECT 1 FROM orders o WHERE o.id=? AND o.status='filled' AND o.updated_at=?)`).bind(order.account_id, order.symbol_code, order.shares, order.id, processMark));
      statements.push(env.DB.prepare(`UPDATE holdings SET shares=shares-?,updated_at=? WHERE account_id=? AND symbol_code=? AND shares>?
        AND EXISTS(SELECT 1 FROM orders o WHERE o.id=? AND o.status='filled' AND o.updated_at=?)`).bind(order.shares, processMark, order.account_id, order.symbol_code, order.shares, order.id, processMark));
      statements.push(insertTradeFromOrder(env.DB, order, day, price, now, processMark));
      statements.push(insertResultNotification(env.DB, order, price, amount, now, processMark));
    }
    await env.DB.batch(statements);
    processed += 1;
  }
  } catch (error) {
    try {
      await env.DB.prepare("UPDATE processing_runs SET status='failed',completed_at=?,summary_json=? WHERE trading_day=? AND run_id=?")
        .bind(new Date().toISOString(), JSON.stringify({ processed, error: String(error?.message || error).slice(0, 300) }), day, run).run();
    } catch (logError) { console.error('Could not persist processing failure', logError?.message || logError); }
    throw error;
  }
  const remaining = await env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE trading_day=? AND status='pending'").bind(day).first();
  const rejected = await env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE trading_day=? AND status='rejected' AND updated_at=?").bind(day, processMark).first();
  const filled = await env.DB.prepare("SELECT COUNT(*) AS n FROM trades t JOIN orders o ON o.id=t.order_id WHERE t.trading_day=? AND o.updated_at=? AND t.result='filled'").bind(day, processMark).first();
  const totalRows = Number(remaining?.n || 0);
  const summary = { filled: Number(filled?.n || 0), rejected: Number(rejected?.n || 0), pending: totalRows,
    missingPrice: orders.length - ready.length, confirmedPriceCount: Number(confirmed?.n || 0) };
  await env.DB.batch([
    env.DB.prepare(`UPDATE processing_runs SET status=?,completed_at=?,summary_json=? WHERE trading_day=? AND run_id=?`)
      .bind(totalRows ? 'partial' : 'completed', new Date().toISOString(), JSON.stringify(summary), day, run),
    env.DB.prepare('UPDATE app_settings SET ranking_updated_at=?,updated_at=? WHERE id=1').bind(new Date().toISOString(), new Date().toISOString()),
  ]);
  return json({ day, processed, ...summary });
}

function insertTradeFromOrder(db, order, day, price, now, processMark) {
  return db.prepare(`INSERT OR IGNORE INTO trades(id,order_id,account_id,symbol_code,trading_day,side,shares,price_yen,result,created_at)
    SELECT ?,o.id,o.account_id,o.symbol_code,o.trading_day,o.side,o.shares,?,
      CASE WHEN o.status='filled' THEN 'filled' WHEN o.error_code='insufficient_cash' THEN 'insufficient_cash' ELSE 'insufficient_shares' END,?
    FROM orders o WHERE o.id=? AND o.status IN ('filled','rejected') AND o.updated_at=?`).bind(randomId(), price, now, order.id, processMark);
}
function insertResultNotification(db, order, price, amount, now, processMark) {
  return db.prepare(`INSERT INTO notifications(id,account_id,kind,message,created_at)
    SELECT ?,o.account_id,CASE WHEN o.status='filled' THEN 'order_filled' ELSE o.error_code END,
      CASE WHEN o.status='filled' THEN ? ELSE ? END,? FROM orders o
      WHERE o.id=? AND o.status IN ('filled','rejected') AND o.updated_at=?`)
    .bind(randomId(), `${order.symbol_code}を${order.side === 'buy' ? '購入' : '売却'}しました。${order.shares}株 × ${price}円`,
      `${order.symbol_code}の注文は${order.side === 'buy' ? '購入資金' : '保有株数'}不足で成立しませんでした。`, now, order.id, processMark);
}

async function adjustAsset(request, env, actor) {
  await requireMutationOrigin(request); const data = await body(request);
  const accountId = String(data.accountId || ''); const value = Number(data.value); const reason = cleanText(data.reason, 300);
  if (!Number.isSafeInteger(value) || value < 0 || !reason || !['cash', 'holding'].includes(data.assetType)) throw httpError(400, '修正内容と理由を確認してください。');
  const account = await env.DB.prepare("SELECT id FROM accounts WHERE id=? AND role='participant' AND status!='deleted'").bind(accountId).first();
  if (!account) throw httpError(404, '参加者が見つかりません。');
  const code = data.assetType === 'holding' ? String(data.code || '') : null;
  if (data.assetType === 'holding' && !validCode(code)) throw httpError(400, '証券コードを確認してください。');
  if (code && !(await env.DB.prepare('SELECT code FROM symbols WHERE code=?').bind(code).first())) throw httpError(404, '銘柄がありません。');
  const before = data.assetType === 'cash'
    ? Number((await env.DB.prepare('SELECT cash_yen AS n FROM accounts WHERE id=?').bind(accountId).first()).n)
    : Number((await env.DB.prepare('SELECT shares AS n FROM holdings WHERE account_id=? AND symbol_code=?').bind(accountId, code).first())?.n || 0);
  if (before === value) return json({ before, after: value, unchanged: true });
  const now = new Date().toISOString();
  const audit = data.assetType === 'cash'
    ? env.DB.prepare(`INSERT INTO asset_audit(id,account_id,asset_type,symbol_code,before_value,after_value,actor_id,reason,created_at)
      SELECT ?,?,? ,NULL,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM accounts WHERE id=? AND cash_yen=?)`)
      .bind(randomId(), accountId, data.assetType, before, value, actor.id, reason, now, accountId, before)
    : env.DB.prepare(`INSERT INTO asset_audit(id,account_id,asset_type,symbol_code,before_value,after_value,actor_id,reason,created_at)
      SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM accounts WHERE id=?) AND
      ( (?=0 AND NOT EXISTS(SELECT 1 FROM holdings WHERE account_id=? AND symbol_code=?)) OR
        EXISTS(SELECT 1 FROM holdings WHERE account_id=? AND symbol_code=? AND shares=?) )`)
      .bind(randomId(), accountId, data.assetType, code, before, value, actor.id, reason, now, accountId, before, accountId, code, accountId, code, before);
  const update = data.assetType === 'cash'
    ? env.DB.prepare('UPDATE accounts SET cash_yen=?,updated_at=? WHERE id=? AND cash_yen=?').bind(value, now, accountId, before)
    : value === 0
      ? env.DB.prepare('DELETE FROM holdings WHERE account_id=? AND symbol_code=? AND shares=?').bind(accountId, code, before)
      : before === 0
        ? env.DB.prepare(`INSERT INTO holdings(account_id,symbol_code,shares,updated_at) VALUES(?,?,?,?) ON CONFLICT(account_id,symbol_code) DO NOTHING`).bind(accountId, code, value, now)
        : env.DB.prepare(`INSERT INTO holdings(account_id,symbol_code,shares,updated_at) VALUES(?,?,?,?)
        ON CONFLICT(account_id,symbol_code) DO UPDATE SET shares=excluded.shares,updated_at=excluded.updated_at
        WHERE holdings.shares=?`).bind(accountId, code, value, now, before);
  const results = await env.DB.batch([audit, update]);
  if (!results[1]?.meta?.changes) throw httpError(409, '資産が別の処理で更新されました。画面を再読み込みして再度お試しください。');
  await createNotification(env.DB, accountId, 'asset_adjustment', '管理者が資産を修正しました。');
  return json({ before, after: value });
}

async function setPeriod(request, env, actor) {
  await requireMutationOrigin(request); const data = await body(request); const now = new Date().toISOString();
  if (data.action === 'start') {
    const result = await env.DB.prepare("UPDATE app_settings SET trading_state='active',started_at=?,ended_at=NULL,updated_at=? WHERE id=1 AND trading_state='not_started'").bind(now, now).run();
    if (!result.meta?.changes) throw httpError(409, '取引期間を開始できない状態です。');
  } else if (data.action === 'end') {
    await env.DB.batch([
      env.DB.prepare("UPDATE app_settings SET trading_state='ended',ended_at=?,updated_at=? WHERE id=1").bind(now, now),
      env.DB.prepare("UPDATE orders SET status='cancelled',updated_at=? WHERE status='pending'").bind(now),
    ]);
  } else if (data.action === 'resume') {
    if (!['carry', 'reset'].includes(data.mode)) throw httpError(400, '再開方法を選んでください。');
    if (data.mode === 'reset') {
      const participants = await env.DB.prepare("SELECT id FROM accounts WHERE role='participant' AND status!='deleted'").all();
      const statements = [env.DB.prepare("UPDATE accounts SET cash_yen=5000000,updated_at=? WHERE role='participant' AND status!='deleted'").bind(now),
        env.DB.prepare('DELETE FROM holdings'), env.DB.prepare("UPDATE orders SET status='cancelled',updated_at=? WHERE status='pending'").bind(now)];
      await env.DB.batch(statements);
      for (const item of participants.results || []) await createNotification(env.DB, item.id, 'period_reset', '新しい取引期間が始まり、資産が500万円にリセットされました。');
    }
    await env.DB.prepare("UPDATE app_settings SET trading_state='active',started_at=?,ended_at=NULL,updated_at=? WHERE id=1").bind(now, now).run();
  } else throw httpError(400, '取引期間の操作が正しくありません。');
  return adminSummary(env.DB);
}

async function listHolidays(db) {
  const result = await db.prepare('SELECT day,reason,updated_at FROM market_holidays ORDER BY day').all();
  return json({ holidays: result.results || [] });
}
async function setHoliday(request, env, actor) {
  await requireMutationOrigin(request); const data = await body(request);
  if (!validDay(data.day) || !cleanText(data.reason, 100)) throw httpError(400, '休業日と理由を入力してください。');
  const now = new Date().toISOString();
  if (data.remove) await env.DB.prepare('DELETE FROM market_holidays WHERE day=?').bind(data.day).run();
  else await env.DB.prepare(`INSERT INTO market_holidays(day,reason,updated_by,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(day) DO UPDATE SET reason=excluded.reason,updated_by=excluded.updated_by,updated_at=excluded.updated_at`).bind(data.day, cleanText(data.reason, 100), actor.id, now).run();
  return listHolidays(env.DB);
}

async function exportBackup(db) {
  const backup = await snapshot(db);
  return new Response(JSON.stringify(backup), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="stock-simulation-${backup.createdAt.slice(0, 10)}.json"`, 'Cache-Control': 'no-store' } });
}
async function snapshot(db) {
  const tables = {};
  for (const table of TABLES) {
    const rows = await db.prepare(`SELECT * FROM ${table}`).all();
    tables[table] = rows.results || [];
  }
  return { format: 'stock-simulation-backup', version: 1, createdAt: new Date().toISOString(), tables };
}
async function createBackup(env, date) {
  if (!env.BACKUPS) throw new Error('BACKUPS R2 binding is missing');
  const backup = await snapshot(env.DB);
  const day = jstParts(date); const key = `daily/${day.year}-${day.month}-${day.day}.json`;
  await env.BACKUPS.put(key, JSON.stringify(backup), { httpMetadata: { contentType: 'application/json' }, customMetadata: { createdAt: backup.createdAt } });
  const old = await env.BACKUPS.list({ prefix: 'daily/' });
  const retention = new Date(date); retention.setUTCDate(retention.getUTCDate() - 60);
  const remove = (old.objects || []).filter((object) => object.uploaded && new Date(object.uploaded) < retention).map((object) => object.key);
  if (remove.length) await env.BACKUPS.delete(remove);
}
async function listBackups(env) {
  if (!env.BACKUPS) throw httpError(503, 'バックアップ保存先が未接続です。');
  const result = await env.BACKUPS.list({ prefix: 'daily/', limit: 1000 });
  return json({ backups: (result.objects || []).map((item) => ({ key: item.key, size: item.size, uploaded: item.uploaded })) });
}
async function restoreBackup(request, env, actor) {
  await requireMutationOrigin(request); const data = await body(request);
  if (data.confirm !== 'RESTORE') throw httpError(400, '復元確認の入力が一致しません。');
  if (!env.BACKUPS || !String(data.key || '').startsWith('daily/')) throw httpError(400, 'バックアップを選択してください。');
  const object = await env.BACKUPS.get(data.key);
  if (!object) throw httpError(404, 'バックアップが見つかりません。');
  const backup = await object.json();
  if (!isBackup(backup)) throw httpError(400, 'バックアップの形式が正しくありません。');
  if (!(backup.tables.accounts || []).some((account) => account.role === 'admin' && account.status === 'active')) throw httpError(400, 'バックアップに有効な管理者アカウントがありません。');
  const beforeAdmin = await env.DB.prepare("SELECT id FROM accounts WHERE role='admin' AND status='active'").first();
  const rows = backup.tables;
  // Restore runs only after the authenticated administrator confirms the destructive operation.
  await env.DB.prepare("UPDATE app_settings SET trading_state='ended',updated_at=? WHERE id=1").bind(new Date().toISOString()).run();
  const order = [...TABLES].reverse().filter((table) => table !== 'app_settings');
  for (const table of order) await env.DB.prepare(`DELETE FROM ${table}`).run();
  await env.DB.prepare('DELETE FROM app_settings').run();
  for (const table of TABLES) {
    const tableRows = rows[table] || [];
    const columns = await tableColumns(env.DB, table);
    for (let offset = 0; offset < tableRows.length; offset += 40) {
      const statements = tableRows.slice(offset, offset + 40).map((row) => {
        const keys = columns.filter((column) => Object.hasOwn(row, column));
        if (!keys.length) throw httpError(400, `復元テーブル ${table} の列が一致しません。`);
        return env.DB.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).bind(...keys.map((key) => row[key]));
      });
      await env.DB.batch(statements);
    }
  }
  if (!beforeAdmin) throw httpError(409, 'バックアップに管理者アカウントがありません。初期セットアップをやり直してください。');
  return json({ restored: true, createdAt: backup.createdAt, note: '復元後、ログイン状態は無効です。再ログインしてください。' });
}
async function tableColumns(db, table) {
  const result = await db.prepare(`PRAGMA table_info(${table})`).all();
  return (result.results || []).map((item) => item.name);
}
function isBackup(value) {
  return value?.format === 'stock-simulation-backup' && value?.version === 1 && TABLES.every((table) => Array.isArray(value.tables?.[table]));
}

async function isRateLimited(db, key) {
  const row = await db.prepare('SELECT failures,window_started_at,blocked_until FROM login_attempts WHERE bucket_key=?').bind(key).first();
  const now = Date.now();
  if (!row) return false;
  if (row.blocked_until && new Date(row.blocked_until).getTime() > now) return true;
  return Number(row.failures) >= 12 && now - new Date(row.window_started_at).getTime() < 15 * 60_000;
}
async function recordLoginFailure(db, key) {
  const now = new Date(); const threshold = new Date(now.getTime() + 15 * 60_000).toISOString();
  await db.prepare(`INSERT INTO login_attempts(bucket_key,failures,window_started_at,blocked_until) VALUES(?,1,?,NULL)
    ON CONFLICT(bucket_key) DO UPDATE SET
      failures=CASE WHEN julianday(excluded.window_started_at)-julianday(login_attempts.window_started_at)>0.0104167 THEN 1 ELSE login_attempts.failures+1 END,
      blocked_until=CASE WHEN login_attempts.failures+1>=12 THEN ? ELSE NULL END,
      window_started_at=CASE WHEN julianday(excluded.window_started_at)-julianday(login_attempts.window_started_at)>0.0104167 THEN excluded.window_started_at ELSE login_attempts.window_started_at END`)
    .bind(key, now.toISOString(), threshold).run();
}

async function createNotification(db, accountId, kind, message) {
  await db.prepare('INSERT INTO notifications(id,account_id,kind,message,created_at) VALUES(?,?,?,?,?)').bind(randomId(), accountId, kind, message, new Date().toISOString()).run();
}
function publicAccount(account) { return { id: account.id, loginId: account.login_id, displayName: account.display_name, role: account.role, status: account.status, cashYen: Number(account.cash_yen) }; }
function requireAdmin(actor) { if (actor.role !== 'admin') throw httpError(403, '管理者権限が必要です。'); }
function requireParticipant(actor) { if (actor.role !== 'participant') throw httpError(403, '参加者アカウントでログインしてください。'); }
function validLoginId(value) { return value.length >= 3 && value.length <= 40 && /^[A-Za-z0-9._-]+$/.test(value); }
function cleanText(value, max) { return typeof value === 'string' ? value.trim().replace(/[\u0000-\u001f]/g, '').slice(0, max) : ''; }
async function body(request) {
  if (Number(request.headers.get('content-length') || 0) > 1_000_000) throw httpError(413, '入力データが大きすぎます。');
  try { return await request.json(); } catch { throw httpError(400, 'JSON形式の入力を確認してください。'); }
}
async function requireMutationOrigin(request) {
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) throw httpError(403, 'リクエスト元を確認できません。');
  if (!origin && request.headers.get('sec-fetch-site') === 'cross-site') throw httpError(403, 'リクエスト元を確認できません。');
}
function getCookie(request, name) {
  const pair = (request.headers.get('cookie') || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return pair ? decodeURIComponent(pair.slice(name.length + 1)) : '';
}
function sessionCookie(request, token, expires) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Expires=${expires.toUTCString()}${secure}`;
}
function expireCookie(request) { return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${new URL(request.url).protocol === 'https:' ? '; Secure' : ''}`; }
async function safeStringEqual(a, b) { return constantTime(await sha256(a), await sha256(b)); }
function constantTime(a, b) { if (a.length !== b.length) return false; let value = 0; for (let i = 0; i < a.length; i += 1) value |= a.charCodeAt(i) ^ b.charCodeAt(i); return value === 0; }
function json(value, status = 200, headers = {}) { return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', ...headers } }); }
function httpError(status, publicMessage) { const error = new Error(publicMessage); error.status = status; error.publicMessage = publicMessage; return error; }
