const STOCKS = {
  '7203': { name: 'トヨタ自動車', short: 'トヨタ', price: 2_786, change: '+1.24%', icon: 'T' },
  '6758': { name: 'ソニーグループ', short: 'ソニーG', price: 3_412, change: '+0.86%', icon: 'S' },
  '9432': { name: '日本電信電話', short: 'NTT', price: 156, change: '-0.32%', icon: 'N' },
  '9984': { name: 'ソフトバンクグループ', short: 'SBG', price: 9_870, change: '+2.08%', icon: 'S' },
  '8306': { name: '三菱ＵＦＪフィナンシャル・グループ', short: '三菱UFJ', price: 1_824, change: '+0.55%', icon: 'M' },
  '8058': { name: '三菱商事', short: '三菱商事', price: 2_940, change: '-0.41%', icon: 'M' },
  '2914': { name: '日本たばこ産業', short: 'JT', price: 4_312, change: '+0.19%', icon: 'J' },
};
const seed = {
  cash: 2_416_200,
  holdings: { '7203': 300, '6758': 200, '9432': 1000 },
  orders: [
    { id: 1, code: '9984', side: 'buy', shares: 100, date: '2026/12/19 18:42', status: '受付中' },
    { id: 2, code: '8058', side: 'sell', shares: 100, date: '2026/12/19 15:16', status: '受付中' },
  ],
  trades: [
    { code: '8306', side: 'buy', shares: 200, price: 1789, date: '2026/12/18 21:58' },
    { code: '2914', side: 'sell', shares: 100, price: 4268, date: '2026/12/17 22:04' },
    { code: '7203', side: 'buy', shares: 100, price: 2744, date: '2026/12/16 20:11' },
    { code: '9432', side: 'buy', shares: 500, price: 153, date: '2026/12/15 19:32' },
  ],
  prices: {},
  priceHistory: [],
  priceDay: '2026-12-19',
  processedDay: '',
};
const KEY = 'stockroom-prototype-v1';
let state;
try { state = JSON.parse(localStorage.getItem(KEY)) || structuredClone(seed); } catch { state = structuredClone(seed); }
const content = document.querySelector('#content');
let currentView = 'home';
let orderSide = 'buy';

function save() { localStorage.setItem(KEY, JSON.stringify(state)); }
function yen(value) { return `${Math.round(value).toLocaleString('ja-JP')}円`; }
function assetTotal() { return state.cash + Object.entries(state.holdings).reduce((sum, [code, shares]) => sum + shares * currentPrice(code), 0); }
function currentPrice(code) { return Number(state.prices[code]?.close || STOCKS[code]?.price || 0); }
function stock(code) { return STOCKS[code] || { name: `銘柄 ${code}`, short: `銘柄 ${code}`, price: 0, change: '—', icon: '株' }; }
function name(code) { return stock(code).name; }
function holdingValue(code, shares) { return shares * currentPrice(code); }
function nav(view) { currentView = view; render(); document.querySelector('#sidebar').classList.remove('open'); }
function showToast(message) { const toast = document.querySelector('#toast'); toast.textContent = message; toast.classList.add('show'); setTimeout(() => toast.classList.remove('show'), 2600); }

function render() {
  document.querySelectorAll('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.view === currentView));
  const labels = { home: 'ダッシュボード', trade: '株を売買する', history: '取引履歴', ranking: 'ランキング', admin: '運営者メニュー' };
  document.querySelector('#crumb').textContent = labels[currentView] || labels.home;
  const pages = { home: renderHome, trade: renderTrade, history: renderHistory, ranking: renderRanking, admin: renderAdmin };
  (pages[currentView] || renderHome)();
}

function renderHome() {
  const total = assetTotal();
  const holdingsTotal = total - state.cash;
  const pnl = total - 5_000_000;
  const rows = Object.entries(state.holdings).filter(([, shares]) => shares > 0).map(([code, shares]) => {
    const item = stock(code), price = currentPrice(code), change = item.change;
    return `<tr><td><div class="stock-cell"><span class="stock-icon">${item.icon}</span><span><span class="stock-name">${item.short}</span><span class="stock-code">${code}</span></span></div></td><td class="right">${shares.toLocaleString()}株</td><td class="right">${yen(price)}</td><td class="right">${yen(price * shares)}</td><td class="right ${change.startsWith('-') ? 'change-down' : 'change-up'}">${change}</td></tr>`;
  }).join('');
  const activity = state.trades.slice(0, 3).map((trade) => activityRow(trade)).join('');
  content.innerHTML = `
    <div class="page-heading"><div><div class="eyebrow">YOUR PORTFOLIO</div><h1>おかえりなさい、花子さん</h1><p class="subheading">現在の資産状況を確認できます。</p></div><div class="date-label">最終更新　${state.priceDay.replaceAll('-', '/')}</div></div>
    <section class="hero-card"><div class="hero-top"><span class="hero-label">総資産額</span><span class="live-label">本日の評価額</span></div><div class="total-amount">${yen(total)}</div><div class="amount-change">初期資金から <span class="${pnl >= 0 ? 'positive' : ''}">${pnl >= 0 ? '+' : ''}${yen(pnl)}</span></div><div class="hero-stats"><div class="hero-stat"><span>現金残高</span><strong>${yen(state.cash)}</strong></div><div class="hero-stat"><span>保有株式評価額</span><strong>${yen(holdingsTotal)}</strong></div><div class="hero-stat"><span>保有銘柄数</span><strong>${Object.values(state.holdings).filter((v) => v > 0).length}銘柄</strong></div></div></section>
    <div class="dashboard-grid"><section class="panel"><div class="panel-header"><div><div class="panel-title">保有銘柄</div><div class="panel-caption">現在保有している銘柄と評価額</div></div><button class="inline-link" data-view="trade">売買する　↗</button></div>${rows ? `<table class="holdings-table"><thead><tr><th>銘柄</th><th class="right">保有数</th><th class="right">現在株価</th><th class="right">評価額</th><th class="right">前日比</th></tr></thead><tbody>${rows}</tbody></table>` : '<div class="empty-state">保有している銘柄はありません。</div>'}<div class="action-row"><button class="button buy quick-action" data-trade="buy"><span>＋</span>株を買う</button><button class="button sell quick-action" data-trade="sell"><span>−</span>株を売る</button></div></section>
    <div class="right-column"><section class="panel"><div class="panel-header"><div class="panel-title">資産内訳</div><span class="panel-caption">初期資金 500万円</span></div><div class="mini-metric"><span>現金</span><strong>${yen(state.cash)}<small>${(state.cash / total * 100 || 0).toFixed(1)}%</small></strong></div><div class="mini-metric"><span>株式</span><strong>${yen(holdingsTotal)}<small>${(holdingsTotal / total * 100 || 0).toFixed(1)}%</small></strong></div><div class="mini-metric"><span>評価損益</span><strong class="${pnl >= 0 ? 'change-up' : 'change-down'}">${pnl >= 0 ? '+' : ''}${yen(pnl)}</strong></div></section><section class="panel"><div class="panel-header"><div class="panel-title">注文状況</div><button class="inline-link" data-view="history">履歴を見る</button></div>${state.orders.length ? state.orders.slice(0, 2).map((o) => `<div class="activity-row"><div class="activity-sign ${o.side}">${o.side === 'buy' ? '↗' : '↘'}</div><div class="activity-main"><strong>${name(o.code)}　${o.shares}株</strong><small>${o.side === 'buy' ? '買い注文' : '売り注文'} · ${o.status}</small></div></div>`).join('') : '<div class="empty-state">未処理の注文はありません。</div>'}</section></div></div>
    <section class="panel activity-panel"><div class="panel-header"><div><div class="panel-title">最近の取引</div><div class="panel-caption">直近の約定を表示しています</div></div><button class="inline-link" data-view="history">すべて見る　→</button></div>${activity || '<div class="empty-state">取引履歴はありません。</div>'}</section>`;
  wirePage();
}

function renderTrade() {
  content.innerHTML = `<div class="page-heading"><div><div class="eyebrow">TRADE</div><h1>株を売買する</h1><p class="subheading">証券コードと株数を指定して注文します。終値確定後に約定します。</p></div></div><div class="callout">注文は受付時間内に入力できます。同じ銘柄の注文は最後の入力が有効になります。取引日の終値は運営者が登録・確定した後に反映されます。</div><div class="trade-layout" style="margin-top:16px"><section class="panel trade-card"><h2>株を買う</h2><p>現金残高の範囲で注文できます。</p><div class="mini-metric"><span>利用可能な現金</span><strong>${yen(state.cash)}</strong></div><button class="button buy" data-trade="buy">＋　購入注文を入力</button></section><section class="panel trade-card"><h2>株を売る</h2><p>保有株数の範囲で注文できます。</p><div class="mini-metric"><span>保有銘柄</span><strong>${Object.keys(state.holdings).filter((c) => state.holdings[c] > 0).length}銘柄</strong></div><button class="button sell" data-trade="sell">−　売却注文を入力</button></section><section class="panel trade-card"><h2>注文の流れ</h2><div class="instruction"><b>01</b> 銘柄コードと株数を入力</div><div class="instruction"><b>02</b> 注文締切後、管理者が終値を登録</div><div class="instruction"><b>03</b> 終値確定後に注文を順番に処理</div></section><section class="panel trade-card"><h2>銘柄を調べる</h2><p>売買対象の銘柄はJPXの銘柄一覧から確認してください。</p><a class="button secondary" href="https://quote.jpx.co.jp/jpxhp/main/index.aspx?f=stock_list&key3=0050%2C1050%2C2050%2C3050%2C3100%2C3150%2C3200%2C3250%2C3300%2C3350%2C3400%2C3450%2C3500%2C3550%2C3600%2C3650%2C3700%2C3750%2C3800%2C4050%2C5050%2C5100%2C5150%2C5200%2C5250%2C6050%2C6100%2C7050%2C7100%2C7150%2C7200%2C8050%2C9050%2C9999" target="_blank" rel="noreferrer">JPX 銘柄一覧を開く ↗</a></section></div>`;
  wirePage();
}

function activityRow(trade) {
  const item = stock(trade.code), buy = trade.side === 'buy';
  return `<div class="activity-row"><div class="activity-sign ${buy ? '' : 'sell'}">${buy ? '↗' : '↘'}</div><div class="activity-main"><strong>${item.name}　${buy ? '購入' : '売却'}</strong><small>${trade.date} · ${trade.shares}株 × ${yen(trade.price)}</small></div><div class="activity-value">${buy ? '−' : '+'}${yen(trade.shares * trade.price)}<small>約定済み</small></div></div>`;
}
function renderHistory() {
  const rows = state.trades.map((t) => `<div class="history-item"><div class="history-date">${t.date}</div><div class="history-stock"><strong>${name(t.code)}</strong><small>${t.code}</small></div><div><span class="pill ${t.side === 'sell' ? 'sell' : ''}">${t.side === 'buy' ? '購入' : '売却'}</span></div><div class="history-price">${t.shares}株 × ${yen(t.price)}<br><span style="font-weight:400;color:#8994a2">${t.side === 'buy' ? '−' : '+'}${yen(t.shares * t.price)}</span></div></div>`).join('');
  content.innerHTML = `<div class="page-heading"><div><div class="eyebrow">ACTIVITY</div><h1>取引履歴</h1><p class="subheading">注文の約定・取消などを確認できます。</p></div></div><div class="page-tabs"><button class="page-tab active">すべて</button><button class="page-tab">約定済み</button><button class="page-tab">受付中</button></div><section class="panel">${rows || '<div class="empty-state">取引履歴はありません。</div>'}</section>`;
  wirePage();
}
function renderRanking() {
  const people = [
    ['高', '高橋 陸', 5_842_310], ['山', '山田 美咲', 5_523_800], ['佐', '佐藤 花子', assetTotal()], ['鈴', '鈴木 悠真', 4_961_550], ['田', '田中 莉子', 4_825_000], ['伊', '伊藤 蓮', 4_708_420], ['小', '小林 葵', 4_523_190], ['渡', '渡辺 翔', 4_310_000]
  ].sort((a, b) => b[2] - a[2]);
  let last = null, rank = 0;
  const rows = people.map((person, index) => { if (person[2] !== last) rank = index + 1; last = person[2]; return `<div class="ranking-row"><div class="rank-number ${rank < 4 ? ['gold','silver','bronze'][rank - 1] : ''}">${rank}<small style="font-size:8px;font-weight:400">位</small></div><div class="rank-user"><span class="rank-avatar">${person[0]}</span><strong>${person[1]}${person[1] === '佐藤 花子' ? '　<span style="color:#3075d2;font-size:8px">あなた</span>' : ''}</strong></div><div class="rank-assets">${yen(person[2])}<small>総資産</small></div></div>`; }).join('');
  content.innerHTML = `<div class="page-heading"><div><div class="eyebrow">LEADERBOARD</div><h1>ランキング</h1><p class="subheading">総資産額の多い順に表示しています。</p></div><div class="date-label">最終更新　${state.priceDay.replaceAll('-', '/')}</div></div><section class="panel"><div class="panel-header"><div><div class="panel-title">全体ランキング</div><div class="panel-caption">同じ総資産額は同順位で表示されます</div></div><span class="market-pill">参加者 128名</span></div>${rows}</section>`;
  wirePage();
}

function renderAdmin() {
  const codes = new Set([...Object.keys(state.holdings).filter((c) => state.holdings[c] > 0), ...state.orders.map((o) => o.code), ...Object.keys(state.prices)]);
  const rows = [...codes].sort().map((code) => { const price = state.prices[code]?.day === state.priceDay ? state.prices[code] : null; return `<tr><td>${code}</td><td>${name(code)}</td><td><input class="price-input" data-price-code="${code}" type="number" min="1" placeholder="終値" value="${price?.close ?? ''}" /></td><td>${price ? '入力済み' : '未入力'}</td><td>${price?.updatedAt || '—'}</td></tr>`; }).join('');
  const history = state.priceHistory.slice().reverse().slice(0, 6).map((p) => `<div class="activity-row"><div class="activity-sign">¥</div><div class="activity-main"><strong>${name(p.code)}　${p.close.toLocaleString()}円</strong><small>${p.day} · ${p.updatedAt} · ${p.actor}</small></div><div class="activity-value">${p.action}</div></div>`).join('');
  content.innerHTML = `<div class="page-heading"><div><div class="eyebrow">ADMINISTRATION</div><h1>運営者メニュー</h1><p class="subheading">終値の登録・確認と、対象日の注文処理を行います。</p></div><span class="market-pill"><i></i> 管理者モード</span></div><div class="callout">このプロトタイプでは、入力内容をこのブラウザのローカルストレージに保存します。本番運用の共有DB・認証・サーバー処理は未接続です。</div><div class="dashboard-grid"><section class="panel"><div class="panel-header"><div><div class="panel-title">営業日終値の登録</div><div class="panel-caption">注文または保有銘柄を含む対象銘柄を表示</div></div><button class="inline-link" id="addPriceRow">＋ 銘柄を追加</button></div><div style="display:flex;align-items:center;gap:10px;margin:0 0 14px"><label class="field-label" style="margin:0" for="priceDay">対象取引日</label><input id="priceDay" type="date" value="${state.priceDay}" class="date-input" /></div><div class="responsive-table"><table class="holdings-table admin-table"><thead><tr><th>コード</th><th>銘柄名</th><th>終値（円）</th><th>状態</th><th>更新</th></tr></thead><tbody id="priceRows">${rows}</tbody></table></div><div class="admin-actions"><button class="button secondary" id="savePrices">入力内容を保存</button><button class="button primary" id="processOrders">価格を確定して注文処理</button></div></section><section class="panel"><div class="panel-header"><div><div class="panel-title">処理チェック</div><div class="panel-caption">確定前に価格不足を確認してください</div></div></div><div class="mini-metric"><span>対象日</span><strong id="adminTargetDay">${state.priceDay}</strong></div><div class="mini-metric"><span>未処理注文</span><strong>${state.orders.length}件</strong></div><div class="mini-metric"><span>入力済み終値</span><strong>${Object.keys(state.prices).filter((c) => state.prices[c]?.day === state.priceDay).length}銘柄</strong></div><div class="mini-metric"><span>処理状態</span><strong>${state.processedDay === state.priceDay ? '処理済み' : '未処理'}</strong></div><p class="subheading" style="line-height:1.8;margin-top:16px">入力を保存した後、価格を確定すると注文受付順に処理します。未入力銘柄がある場合、その銘柄の注文は保留します。</p></section></div><section class="panel activity-panel"><div class="panel-header"><div><div class="panel-title">終値の更新履歴</div><div class="panel-caption">直近の入力・修正を表示</div></div></div>${history || '<div class="empty-state">終値の変更履歴はありません。</div>'}</section>`;
  wirePage();
  document.querySelector('#priceDay').addEventListener('change', (e) => { state.priceDay = e.target.value; renderAdmin(); });
  document.querySelector('#addPriceRow').addEventListener('click', () => {
    const code = prompt('証券コードを入力してください'); if (!code) return;
    const clean = code.trim(); if (!/^\d{4,5}$/.test(clean)) return showToast('4桁または5桁の証券コードを入力してください');
    if (!STOCKS[clean]) {
      const displayName = prompt('銘柄名を入力してください') || `銘柄 ${clean}`;
      STOCKS[clean] = { name: displayName, short: displayName, price: 0, change: '—', icon: displayName.slice(0, 1) };
    }
    state.holdings[clean] ??= 0; renderAdmin();
  });
  document.querySelector('#savePrices').addEventListener('click', () => { if (savePrices()) showToast('終値を保存しました'); });
  document.querySelector('#processOrders').addEventListener('click', processOrders);
}

function savePrices() {
  const day = document.querySelector('#priceDay').value;
  if (!day) { showToast('対象取引日を指定してください'); return false; }
  state.priceDay = day;
  const inputs = [...document.querySelectorAll('[data-price-code]')];
  const values = inputs.map((input) => ({ code: input.dataset.priceCode, close: Number(input.value) }));
  const invalid = values.find((v) => inputValuePresent(v.code) && (!Number.isFinite(v.close) || v.close <= 0));
  if (invalid) { showToast(`${invalid.code}の終値を1円以上で入力してください`); return false; }
  const now = new Date().toLocaleString('ja-JP', { hour12: false });
  values.filter((v) => inputValuePresent(v.code)).forEach(({ code, close }) => {
    const old = state.prices[code];
    if (!old || old.close !== close || old.day !== day) {
      state.priceHistory.push({ code, close, previous: old?.close ?? null, day, updatedAt: now, actor: '管理者', action: old ? '修正' : '登録' });
      state.prices[code] = { close, day, updatedAt: now, actor: '管理者' };
    }
  });
  save(); renderAdmin(); return true;
}
function inputValuePresent(code) { return document.querySelector(`[data-price-code="${code}"]`)?.value.trim() !== ''; }
function processOrders() {
  if (!savePrices()) return;
  const day = state.priceDay;
  const due = state.orders.filter((order) => state.prices[order.code]?.day === day);
  if (!state.orders.length) return showToast('処理する注文はありません');
  if (!due.length) return showToast('注文対象の終値を入力してください');
  let successful = 0;
  const remaining = [];
  for (const order of state.orders) {
    const price = state.prices[order.code]?.day === day ? state.prices[order.code].close : null;
    if (!price) { remaining.push(order); continue; }
    const amount = price * order.shares;
    if (order.side === 'buy' && amount > state.cash) {
      state.trades.unshift({ ...order, price, date: `${day.replaceAll('-', '/')} 22:00`, status: '購入資金不足' });
      continue;
    }
    if (order.side === 'sell' && (state.holdings[order.code] || 0) < order.shares) {
      state.trades.unshift({ ...order, price, date: `${day.replaceAll('-', '/')} 22:00`, status: '売却株数不足' });
      continue;
    }
    if (order.side === 'buy') { state.cash -= amount; state.holdings[order.code] = (state.holdings[order.code] || 0) + order.shares; }
    else { state.cash += amount; state.holdings[order.code] -= order.shares; if (!state.holdings[order.code]) delete state.holdings[order.code]; }
    state.trades.unshift({ ...order, price, date: `${day.replaceAll('-', '/')} 22:00`, status: '約定' }); successful += 1;
  }
  state.orders = remaining; state.processedDay = day; save(); renderAdmin();
  showToast(`${successful}件の注文を処理しました${remaining.length ? `。価格未入力の注文${remaining.length}件は保留` : ''}`);
}

function wirePage() {
  content.querySelectorAll('[data-view]').forEach((el) => el.addEventListener('click', () => nav(el.dataset.view)));
  content.querySelectorAll('[data-trade]').forEach((el) => el.addEventListener('click', () => openTrade(el.dataset.trade)));
}
function openTrade(side) {
  orderSide = side;
  const dialog = document.querySelector('#tradeDialog');
  document.querySelector('#dialogTitle').textContent = side === 'buy' ? '株を買う' : '株を売る';
  document.querySelector('#stockCode').value = '';
  document.querySelector('#shares').value = '100';
  document.querySelector('#stockPreview').innerHTML = '<span class="preview-icon">⌕</span><span>銘柄コードを入力してください</span>';
  document.querySelector('#estimatedPrice').textContent = '—';
  dialog.showModal();
}
function updatePreview() {
  const code = document.querySelector('#stockCode').value.trim();
  const preview = document.querySelector('#stockPreview');
  const shares = Number(document.querySelector('#shares').value || 0);
  if (!STOCKS[code]) { preview.innerHTML = '<span class="preview-icon">⌕</span><span>銘柄コードを入力してください</span>'; document.querySelector('#estimatedPrice').textContent = '—'; return; }
  const item = stock(code), price = currentPrice(code);
  preview.innerHTML = `<span class="stock-icon">${item.icon}</span><span><strong>${item.name}</strong><br><span>${code} · 終値は管理者入力後に確定</span></span>`;
  document.querySelector('#estimatedPrice').textContent = state.prices[code]?.day === state.priceDay ? yen(price * shares) : '終値確定後';
}
document.querySelector('#lookupButton').addEventListener('click', updatePreview);
document.querySelector('#stockCode').addEventListener('input', updatePreview);
document.querySelector('#shares').addEventListener('input', updatePreview);
document.querySelector('#tradeForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const code = document.querySelector('#stockCode').value.trim();
  const shares = Number(document.querySelector('#shares').value);
  if (!/^\d{4,5}$/.test(code)) return showToast('4桁または5桁の証券コードを入力してください');
  if (!STOCKS[code]) STOCKS[code] = { name: `銘柄 ${code}`, short: `銘柄 ${code}`, price: 0, change: '—', icon: '株' };
  if (shares < 100 || shares % 100 !== 0) return showToast('注文株数は100株単位で入力してください');
  const existing = state.orders.findIndex((o) => o.code === code);
  const order = { id: Date.now(), code, side: orderSide, shares, date: new Date().toLocaleString('ja-JP', { hour12: false }), status: '受付中' };
  if (existing >= 0) state.orders[existing] = order; else state.orders.push(order);
  save(); document.querySelector('#tradeDialog').close(); render(); showToast('注文を受け付けました');
});
document.querySelectorAll('.nav-item').forEach((item) => item.addEventListener('click', () => nav(item.dataset.view)));
document.querySelector('#mobileMenu').addEventListener('click', () => document.querySelector('#sidebar').classList.toggle('open'));
render();
