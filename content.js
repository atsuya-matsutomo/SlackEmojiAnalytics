// Slack Emoji Analytics
// /customize/emoji ページに「登録数ランキング」と「人物別の絵文字一覧」を追加する。
// ページをスクロールする代わりに Slack 内部 API (emoji.adminList) で全件を一括取得する。

(() => {
  'use strict';

  const PAGE_SIZE = 1000;
  const PANEL_ID = 'sea-panel';

  let allEmoji = null; // 取得済みキャッシュ

  // サイズ設定は localStorage に永続化する
  function loadPref(key, fallback) {
    const v = Number(localStorage.getItem(`sea:${key}`));
    return Number.isFinite(v) && v > 0 ? v : fallback;
  }
  function savePref(key, value) {
    try { localStorage.setItem(`sea:${key}`, String(value)); } catch (_) {}
  }

  let state = {
    includeAliases: false,
    selectedUser: null, // user_id
    query: '',
    sortBy: 'created_desc', // created_desc | created_asc | name
    fullscreen: false,
    cellSize: loadPref('cellSize', 72), // グリッド1マスの幅(px)
  };

  // ---- API ----

  function getApiToken() {
    // customize ページの boot_data にワークスペーストークンが入っている
    const bd = window.boot_data;
    if (bd && bd.api_token) return bd.api_token;
    // フォールバック: ページ内スクリプトから api_token を探す
    const m = document.documentElement.innerHTML.match(/"api_token"\s*:\s*"(xox[a-z]-[^"]+)"/);
    return m ? m[1] : null;
  }

  async function fetchPage(token, page) {
    const body = new FormData();
    body.append('token', token);
    body.append('page', String(page));
    body.append('count', String(PAGE_SIZE));
    const res = await fetch('/api/emoji.adminList', { method: 'POST', body, credentials: 'same-origin' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (!json.ok) throw new Error(`API error: ${json.error || 'unknown'}`);
    return json;
  }

  async function fetchAllEmoji(onProgress) {
    const token = getApiToken();
    if (!token) throw new Error('APIトークンが見つかりませんでした。ページを再読み込みしてください。');
    const first = await fetchPage(token, 1);
    const pages = first.paging ? first.paging.pages : 1;
    const total = first.paging ? first.paging.total : first.emoji.length;
    let list = first.emoji.slice();
    onProgress(list.length, total);
    for (let p = 2; p <= pages; p++) {
      const json = await fetchPage(token, p);
      list = list.concat(json.emoji);
      onProgress(list.length, total);
    }
    return list;
  }

  // ---- 集計 ----

  function buildRanking(emoji) {
    const byUser = new Map();
    for (const e of emoji) {
      if (!state.includeAliases && e.is_alias) continue;
      const key = e.user_id || e.user_display_name || '不明';
      let entry = byUser.get(key);
      if (!entry) {
        entry = { userId: key, name: e.user_display_name || '不明', count: 0, aliasCount: 0, latest: 0 };
        byUser.set(key, entry);
      }
      entry.count++;
      if (e.is_alias) entry.aliasCount++;
      if (e.created > entry.latest) entry.latest = e.created;
    }
    return [...byUser.values()].sort((a, b) => b.count - a.count);
  }

  function filteredEmoji(emoji) {
    let list = emoji;
    if (!state.includeAliases) list = list.filter((e) => !e.is_alias);
    if (state.selectedUser) list = list.filter((e) => (e.user_id || e.user_display_name || '不明') === state.selectedUser);
    if (state.query) {
      const q = state.query.toLowerCase();
      list = list.filter((e) => e.name.toLowerCase().includes(q));
    }
    switch (state.sortBy) {
      case 'created_asc': list = list.slice().sort((a, b) => a.created - b.created); break;
      case 'name': list = list.slice().sort((a, b) => a.name.localeCompare(b.name)); break;
      default: list = list.slice().sort((a, b) => b.created - a.created);
    }
    return list;
  }

  // ---- UI ----

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    for (const c of children) node.appendChild(c);
    return node;
  }

  // 左サイドバー（固定配置のナビ）の幅を検出して、パネルがその下に潜らないようにする
  let sidebarWidth = null;
  function getSidebarWidth() {
    if (sidebarWidth !== null) return sidebarWidth;
    const panel = document.getElementById(PANEL_ID);
    const prevPointerEvents = panel ? panel.style.pointerEvents : null;
    if (panel) panel.style.pointerEvents = 'none'; // 自分自身に当たらないように
    try {
      let node = document.elementFromPoint(8, Math.floor(window.innerHeight / 2));
      while (node && node !== document.body && node !== document.documentElement) {
        const cs = getComputedStyle(node);
        const r = node.getBoundingClientRect();
        if (
          (cs.position === 'fixed' || cs.position === 'sticky' || cs.position === 'absolute') &&
          r.left <= 4 &&
          r.width >= 40 && r.width <= window.innerWidth * 0.4 &&
          r.height >= window.innerHeight * 0.5
        ) {
          sidebarWidth = Math.round(r.right);
          return sidebarWidth;
        }
        node = node.parentElement;
      }
    } finally {
      if (panel) panel.style.pointerEvents = prevPointerEvents;
    }
    sidebarWidth = 0;
    return sidebarWidth;
  }
  window.addEventListener('resize', () => { sidebarWidth = null; applyLayout(); });

  // サイドバー分のオフセットを通常表示・全画面表示の両方に反映する
  function applyLayout() {
    const panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    const sw = getSidebarWidth();
    if (state.fullscreen) {
      panel.style.marginLeft = '';
      panel.style.left = sw ? `${sw}px` : '0';
    } else {
      panel.style.left = '';
      // 一旦マージンなしで測り、サイドバーと重なっている場合だけ左マージンで避ける
      panel.style.marginLeft = '';
      const r = panel.getBoundingClientRect();
      if (sw && r.left < sw) panel.style.marginLeft = `${sw + 16}px`;
    }
  }

  // CSS の resize でドラッグされた高さを保存し、次回も同じサイズで開く
  function watchResize(node, prefKey) {
    if (typeof ResizeObserver === 'undefined') return;
    let first = true;
    const ro = new ResizeObserver(() => {
      if (first) { first = false; return; } // 初期描画は無視
      if (state.fullscreen) return; // 全画面時は自動レイアウトなので保存しない
      const h = Math.round(node.offsetHeight);
      if (h > 100) savePref(prefKey, h);
    });
    ro.observe(node);
  }

  function fmtDate(ts) {
    if (!ts) return '';
    const d = new Date(ts * 1000);
    return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
  }

  function ensurePanel() {
    let panel = document.getElementById(PANEL_ID);
    if (panel) return panel;
    panel = el('div', { id: PANEL_ID });
    // 既存のカスタマイズUIの上に差し込む
    const anchor =
      document.querySelector('.p-customize_emoji_wrapper') ||
      document.querySelector('#page_contents') ||
      document.body;
    anchor.parentNode ? anchor.parentNode.insertBefore(panel, anchor) : document.body.prepend(panel);
    return panel;
  }

  function renderLoading(loaded, total) {
    const panel = ensurePanel();
    panel.innerHTML = '';
    panel.appendChild(el('div', { class: 'sea-loading' }, [
      el('div', { class: 'sea-spinner' }),
      el('div', { text: total ? `絵文字を読み込み中… ${loaded} / ${total}` : '絵文字を読み込み中…' }),
      el('div', { class: 'sea-progressbar' }, [
        el('div', { class: 'sea-progressbar-fill', style: `width:${total ? Math.round((loaded / total) * 100) : 0}%` }),
      ]),
    ]));
    applyLayout();
  }

  function renderError(err) {
    const panel = ensurePanel();
    panel.innerHTML = '';
    panel.appendChild(el('div', { class: 'sea-error', text: `Slack Emoji Analytics: ${err.message || err}` }));
    panel.appendChild(el('button', { class: 'sea-btn', text: '再試行', onclick: () => load(true) }));
    applyLayout();
  }

  function render() {
    const panel = ensurePanel();
    panel.innerHTML = '';
    const emoji = allEmoji || [];
    const ranking = buildRanking(emoji);
    const originals = emoji.filter((e) => !e.is_alias).length;
    const aliases = emoji.length - originals;

    // ヘッダー
    const header = el('div', { class: 'sea-header' }, [
      el('span', { class: 'sea-title', text: '📊 Emoji Analytics' }),
      el('span', {
        class: 'sea-stats',
        text: `全 ${emoji.length} 件（オリジナル ${originals} / エイリアス ${aliases}）・登録者 ${ranking.length} 人`,
      }),
      el('label', { class: 'sea-toggle' }, [
        (() => {
          const cb = el('input', { type: 'checkbox' });
          cb.checked = state.includeAliases;
          cb.addEventListener('change', () => { state.includeAliases = cb.checked; render(); });
          return cb;
        })(),
        el('span', { text: 'エイリアスを含む' }),
      ]),
      el('button', { class: 'sea-btn', text: '↻ 再取得', onclick: () => load(true) }),
      el('button', {
        class: 'sea-btn',
        text: state.fullscreen ? '✕ 全画面を閉じる' : '⛶ 全画面',
        title: state.fullscreen ? 'Esc でも閉じられます' : '画面いっぱいに表示',
        onclick: () => { state.fullscreen = !state.fullscreen; render(); },
      }),
    ]);
    panel.appendChild(header);
    panel.classList.toggle('sea-fullscreen', state.fullscreen);
    panel.style.setProperty('--sea-cell', `${state.cellSize}px`);

    const body = el('div', { class: 'sea-body' });
    panel.appendChild(body);

    // 左: ランキング
    const maxCount = ranking.length ? ranking[0].count : 1;
    const rankingList = el('div', { class: 'sea-ranking' });
    rankingList.appendChild(el('div', { class: 'sea-section-title', text: '登録数ランキング' }));

    const allRow = el('div', {
      class: 'sea-rank-row' + (state.selectedUser === null ? ' sea-selected' : ''),
      onclick: () => { state.selectedUser = null; render(); },
    }, [
      el('span', { class: 'sea-rank-pos', text: '' }),
      el('span', { class: 'sea-rank-name', text: '全員' }),
      el('span', { class: 'sea-rank-count', text: String(state.includeAliases ? emoji.length : originals) }),
    ]);
    rankingList.appendChild(allRow);

    ranking.forEach((r, i) => {
      const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}`;
      const row = el('div', {
        class: 'sea-rank-row' + (state.selectedUser === r.userId ? ' sea-selected' : ''),
        title: `最終登録: ${fmtDate(r.latest)}`,
        onclick: () => { state.selectedUser = state.selectedUser === r.userId ? null : r.userId; render(); },
      }, [
        el('span', { class: 'sea-rank-pos', text: medal }),
        el('span', { class: 'sea-rank-name', text: r.name }),
        el('span', { class: 'sea-rank-count', text: String(r.count) }),
      ]);
      const bar = el('div', { class: 'sea-rank-bar', style: `width:${Math.max(2, (r.count / maxCount) * 100)}%` });
      row.appendChild(bar);
      rankingList.appendChild(row);
    });
    rankingList.style.height = `${loadPref('rankH', 480)}px`;
    watchResize(rankingList, 'rankH');
    body.appendChild(rankingList);

    // 右: 絵文字グリッド
    const gridWrap = el('div', { class: 'sea-grid-wrap' });
    const selectedName = state.selectedUser
      ? (ranking.find((r) => r.userId === state.selectedUser) || {}).name || '選択ユーザー'
      : '全員';

    const list = filteredEmoji(emoji);

    const gridHeader = el('div', { class: 'sea-grid-header' }, [
      el('div', { class: 'sea-section-title', text: `${selectedName} の絵文字（${list.length} 件）` }),
      (() => {
        const input = el('input', { class: 'sea-search', type: 'search', placeholder: '名前で絞り込み…' });
        input.value = state.query;
        input.addEventListener('input', () => { state.query = input.value; renderGridOnly(); });
        return input;
      })(),
      (() => {
        const sel = el('select', { class: 'sea-sort' });
        for (const [v, label] of [['created_desc', '新しい順'], ['created_asc', '古い順'], ['name', '名前順']]) {
          const opt = el('option', { value: v, text: label });
          if (state.sortBy === v) opt.selected = true;
          sel.appendChild(opt);
        }
        sel.addEventListener('change', () => { state.sortBy = sel.value; renderGridOnly(); });
        return sel;
      })(),
      el('label', { class: 'sea-size', title: '絵文字の表示サイズ' }, [
        el('span', { text: '🔍' }),
        (() => {
          const slider = el('input', { type: 'range', min: '40', max: '120', step: '4' });
          slider.value = String(state.cellSize);
          slider.addEventListener('input', () => {
            state.cellSize = Number(slider.value);
            panel.style.setProperty('--sea-cell', `${state.cellSize}px`);
            grid.classList.toggle('sea-tiny', state.cellSize < 56);
            savePref('cellSize', state.cellSize);
          });
          return slider;
        })(),
      ]),
    ]);
    gridWrap.appendChild(gridHeader);

    const grid = el('div', { class: 'sea-grid' + (state.cellSize < 56 ? ' sea-tiny' : '') });
    grid.style.height = `${loadPref('gridH', 480)}px`;
    watchResize(grid, 'gridH');
    gridWrap.appendChild(grid);
    body.appendChild(gridWrap);

    function fillGrid() {
      grid.innerHTML = '';
      const items = filteredEmoji(emoji);
      gridHeader.querySelector('.sea-section-title').textContent = `${selectedName} の絵文字（${items.length} 件）`;
      const frag = document.createDocumentFragment();
      for (const e of items) {
        const cell = el('div', {
          class: 'sea-cell' + (e.is_alias ? ' sea-alias' : ''),
          title: `:${e.name}:${e.is_alias ? `（alias → ${e.alias_for}）` : ''}\n${e.user_display_name || ''} / ${fmtDate(e.created)}`,
          onclick: () => {
            navigator.clipboard && navigator.clipboard.writeText(`:${e.name}:`);
            cell.classList.add('sea-copied');
            setTimeout(() => cell.classList.remove('sea-copied'), 600);
          },
        });
        const img = el('img', { loading: 'lazy', alt: e.name });
        img.src = e.url && e.url.startsWith('alias:') ? '' : e.url;
        if (e.is_alias && (!e.url || e.url.startsWith('alias:'))) {
          // エイリアスで画像URLがない場合は名前だけ表示
          cell.appendChild(el('span', { class: 'sea-alias-label', text: '🔗' }));
        } else {
          cell.appendChild(img);
        }
        cell.appendChild(el('span', { class: 'sea-cell-name', text: e.name }));
        frag.appendChild(cell);
      }
      grid.appendChild(frag);
    }

    // グリッドだけ再描画（検索入力のフォーカスを保つため）
    window.__seaRenderGridOnly = fillGrid;
    fillGrid();
    applyLayout();
  }

  function renderGridOnly() {
    if (window.__seaRenderGridOnly) window.__seaRenderGridOnly();
  }

  async function load(force = false) {
    if (allEmoji && !force) { render(); return; }
    try {
      renderLoading(0, 0);
      allEmoji = await fetchAllEmoji((loaded, total) => renderLoading(loaded, total));
      render();
    } catch (err) {
      console.error('[Slack Emoji Analytics]', err);
      renderError(err);
    }
  }

  // customize ページはロードに少し時間がかかることがあるので、アンカーが出るまで待つ
  function start() {
    if (document.getElementById(PANEL_ID)) return;
    load();
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.fullscreen) {
      state.fullscreen = false;
      render();
    }
  });

  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    start();
  } else {
    document.addEventListener('DOMContentLoaded', start);
  }
})();
