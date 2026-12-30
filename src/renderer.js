'use strict';
/* global Terminal, FitAddon, Unicode11Addon, WebLinksAddon, AGENTS, usableModel, turnState, classify, choices, confirmText, agentTitle, modelLabel, sessionRepo, originOf, fileTarget, findPaths, imageType, readKey, readLines, bridge */
const $ = (s, r = document) => r.querySelector(s);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const STATUS = { starting: '起動中', busy: '作業中', waiting: '確認待ち', ask: '指示待ち', review: 'レビュー中', merged: '完了', idle: '待機中', stopped: '停止', failed: '失敗' };
const THEME = {
  background: '#0c0f14', foreground: '#d7dde6', cursor: '#d7dde6', cursorAccent: '#0c0f14', selectionBackground: '#2b3550',
  black: '#1b2029', red: '#f0897b', green: '#6fd39a', yellow: '#e6bd62', blue: '#8fa6ff', magenta: '#c69adb', cyan: '#6cc3d6', white: '#cdd9dc',
  brightBlack: '#6f868f', brightRed: '#f6a99b', brightGreen: '#9fe3bb', brightYellow: '#f5d385', brightBlue: '#aab9ff', brightMagenta: '#dab7ea', brightCyan: '#95d6e4', brightWhite: '#ffffff',
};

let state = { hosts: [], panes: [], stars: [], columns: 0, fontSize: 13, recent: [], recentRepos: [], lastNew: {}, issueDeckUrl: '', rightWidth: 0 };
let home = '', workRoot = '', sep = '/';
const views = new Map(); // pane.id -> 画面側の実体（端末・状態）
const remote = new Map(); // host.target -> { sessions, error, loading }
let focused = null;
// これより早く終わったものは自動で閉じない（コマンドが無いなどのエラー表示が消えないように）
const QUICK_EXIT = 10000;

let saveTimer;
function save() { clearTimeout(saveTimer); saveTimer = setTimeout(() => bridge.save(state), 200); }
const cleanErr = (e) => String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const hostName = (t) => state.hosts.find((h) => h.target === t)?.name || t;
const deviceOf = (p) => (p.place === 'ssh' ? hostName(p.host) : 'このPC');
const optsText = (p) => { const o = [p.model, p.effort].filter(Boolean).join(' / '); return o ? `\n起動時の指定: ${o}` : ''; };
const placeText = (p) => (p.place === 'ssh' ? hostName(p.host) + (p.dir ? `  ${p.dir}` : '') : p.dir || home);

/* ---------- 起動元の印 ---------- */
// このアプリで始めたものは、好きなときに終了してよいので印を付けない
const ORIGIN = {
  deck: { label: 'IssueDeck で開始', path: 'M5 2.5h8.5V11M2.5 5H11v8.5H2.5z', warn: 'IssueDeck の作業が途中で止まるかもしれません。' },
  other: { label: 'Pit の外で開始', path: 'M3 4l4 4-4 4M9 12.5h4.5', warn: 'Pit の外で始めたものです。作業中の処理は中断されます。' },
};
const svg = (tag, attrs = {}, ...kids) => { const n = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); n.append(...kids); return n; };
function originIcon(x) {
  const kind = originOf(x), o = ORIGIN[kind];
  if (!o) return '';
  const title = svg('title'); title.textContent = o.label;
  return svg('svg', { class: `origin ${kind}`, viewBox: '0 0 16 16', role: 'img', 'aria-label': o.label }, title, svg('path', { d: o.path }));
}

/* ---------- ペイン ---------- */
function addPane(pane) { state.panes.push(pane); mount(pane); layout(); focusPane(pane.id); start(pane, false); save(); }

// エージェントの画面と、接続先の履歴を読む画面で同じ見た目・同じリンクの端末を作る
function makeTerm(pane, more) {
  const term = new Terminal({
    allowProposedApi: true, theme: THEME, fontSize: state.fontSize, scrollback: 8000, minimumContrastRatio: 3,
    ...more,
    fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--mono').trim(),
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new Unicode11Addon.Unicode11Addon());
  term.unicode.activeVersion = '11';
  term.loadAddon(new WebLinksAddon.WebLinksAddon((_e, url) => window.open(url)));
  // 端末内のリンク（OSC 8）。http はブラウザへ、ファイルはアプリ内で開く
  term.options.linkHandler = {
    allowNonHttpProtocols: true,
    activate: (e, uri) => openLink(pane, uri, e),
    hover: (e, uri) => linkTip(pane, e, /^https?:/i.test(uri) ? uri : targetOf(pane, uri)),
    leave: () => linkTip(pane),
  };
  term.registerLinkProvider({ provideLinks: (y, done) => done(pathLinks(pane, y, term)) });
  return { term, fit };
}

function mount(pane) {
  const { term, fit } = makeTerm(pane);

  const title = el('span', { className: 'title', textContent: pane.title, title: 'ダブルクリックで名前を変更' });
  const st = el('span', { className: 'st' });
  const model = el('span', { className: 'model', hidden: true });
  const prBtn = el('button', { className: 'pr', hidden: true });
  // 閉じる = 画面から外すだけ。終了する = エージェントを止める
  const closeBtn = el('button', { textContent: '閉じる', title: pane.place === 'ssh' ? '画面から外します。エージェントは動き続けます' : '', onclick: () => removePane(pane.id) });
  const endBtn = el('button', { className: 'end', textContent: '終了する', title: 'エージェントを止めます', onclick: () => endPane(pane.id) });
  const moveBtn = el('button', { className: 'move', textContent: '移す', title: '会話と作業フォルダを別の端末へ移して、続きから開きます', onclick: () => openMove(pane.id) });
  const head = el('header', {}, el('span', { className: 'lamp' }), title, originIcon(pane), model,
    el('span', { className: 'where', textContent: placeText(pane), title: placeText(pane) + optsText(pane) }), prBtn, st, moveBtn, closeBtn, endBtn);
  const box = el('div', { className: 'term' });
  const root = el('section', { className: 'pane' }, head, box);
  root.dataset.id = pane.id;
  root.setAttribute('aria-label', pane.title);
  $('#grid').append(root);
  term.open(box);
  box.terminal = term; // 中ボタンの自動スクロール（autoscroll.js）が使う

  const v = { pane, term, fit, root, box, st, model, prBtn, used: '', polledModelAt: 0, title, moveBtn, closeBtn, endBtn, card: null, status: 'starting', running: false, lastOut: 0, quietSince: 0, over: null, reading: null };
  views.set(pane.id, v);

  term.onData((d) => { if (v.running) bridge.write(pane.id, d); });
  term.onResize(({ cols, rows }) => bridge.resize(pane.id, cols, rows));
  term.onTitleChange((s) => setTopic(pane, agentTitle(s, pane.tmux)));
  term.onBell(() => { if (v.running && v.status !== 'busy') alertUser(v, 'から通知があります'); });
  term.textarea.addEventListener('focus', () => { focusPane(pane.id, false); v.reading?.bar.focus(); }); // 履歴を読んでいる間は端末に入力させない
  term.attachCustomKeyEventHandler((e) => keyInTerm(e, v));
  term.parser.registerOscHandler(52, copyFromTerm);
  // 右クリックはコピー・貼り付けに使うので、端末の中のプログラムへは渡さない
  for (const type of ['mousedown', 'mouseup']) box.addEventListener(type, (e) => { if (e.button === 2) e.stopPropagation(); }, true);
  title.ondblclick = () => rename(v);
  let t;
  new ResizeObserver(() => { clearTimeout(t); t = setTimeout(() => refit(v), 60); }).observe(box);
  setStatus(v, 'starting');
  return v;
}

function refit(v) { if (v.root.offsetParent && views.has(v.pane.id)) { try { v.fit.fit(); v.reading?.fit?.fit(); } catch { /* 非表示中は測れない */ } } }

async function start(pane, resume) {
  const v = views.get(pane.id);
  stopReading(v);
  v.over?.remove(); v.over = null;
  v.keep = false;
  if (!resume) v.used = ''; // 新しい会話には、前のモデル名を残さない
  refit(v);
  setStatus(v, 'starting');
  v.running = true; v.lastOut = v.startedAt = Date.now(); // 起動直後の出力・入力を取りこぼさない
  try {
    await bridge.start(pane.id, pane, { cols: v.term.cols, rows: v.term.rows, resume });
    bridge.resize(pane.id, v.term.cols, v.term.rows); // 起動中に変わったサイズを反映
    pane.started = true; save();
    learnRepo(pane);
    // 接続先のセッションは、一覧で一度確かめてから「無くなったら閉じる」対象にする
    if (pane.place === 'ssh' && !pane.attach && !pane.seen) setTimeout(() => refreshHost(pane.host), QUICK_EXIT + 2000);
  } catch (e) { v.running = false; stopped(v, cleanErr(e), !resume); }
}

// 一覧に出すタイトル（会話の要約）。次に開いたときもすぐ出せるよう、ペインの設定に残す
function setTopic(pane, topic) {
  if (!topic || pane.topic === topic) return;
  pane.topic = topic; save(); renderSide();
}
// どのリポジトリで動いているかは、一度分かったらペインの設定に残す（接続が切れても一覧の場所が動かないように）
function setRepo(pane, repo) {
  if (!repo || pane.repo || pane.issue) return;
  pane.repo = repo; save(); renderSide();
}
// このPCは作業フォルダの git から、接続先はセッションの一覧から調べる
function learnRepo(pane) {
  if (pane.repo || pane.issue) return;
  if (pane.place === 'ssh') setTimeout(() => refreshHost(pane.host), 3000);
  else if (pane.dir) bridge.repoOf(pane.dir).then((repo) => setRepo(pane, repo), () => {});
}

function stopped(v, msg, sameAgain) {
  setStatus(v, 'stopped');
  v.over?.remove();
  const p = v.pane, ssh = p.place === 'ssh';
  const kids = [el('p', { textContent: msg })];
  const canResume = !ssh && AGENTS[p.agent].resume && p.started;
  if (canResume && !sameAgain) kids.push(el('button', { textContent: '続きから開く', onclick: () => start(p, true) }));
  kids.push(el('button', {
    textContent: ssh ? '再接続' : canResume ? '新しい会話で開く' : 'もう一度開く',
    onclick: () => { if (!ssh) delete p.topic; if (AGENTS[p.agent].log && p.started && !ssh) { p.sessionId = crypto.randomUUID(); delete p.resumed; } v.term.reset(); start(p, false); },
  }));
  v.over = el('div', { className: 'over' }, ...kids);
  v.root.append(v.over);
}

bridge.onData((id, d) => { const v = views.get(id); if (v) { v.lastOut = Date.now(); v.term.write(d); } });
bridge.onExit((id, code) => {
  const v = views.get(id); if (!v) return;
  v.running = false;
  if (v.moving) return; // 移すために止めた。続きは runMove が決める
  const ssh = v.pane.place === 'ssh';
  let msg = code === 0 ? '終了しました。' : `終了しました（コード ${code}）。`;
  if (ssh && code === 255) msg = 'SSH接続が切れました。接続先のエージェントは動き続けています。';
  else if (code === 9009 || code === 127 || (code === 1 && /認識されていません|not recognized/.test(tailText(v)))) msg = `${AGENTS[v.pane.agent].name} のコマンドが見つかりません。${AGENTS[v.pane.agent].help || 'インストールしてください。'}\n入れたあとは、アプリを開き直してください。`;
  stopped(v, msg);
  // 接続先は、切れただけか終わったのかを一覧で確かめる（refreshHost が閉じる）。取得中の一覧は終了前のものかもしれない
  if (ssh) {
    const r = remote.get(v.pane.host);
    if (r?.loading) r.stale = true; else refreshHost(v.pane.host);
  } else if (code === 0 && Date.now() - v.startedAt >= QUICK_EXIT) removePane(id, false);
});
bridge.onFocusPane((id) => focusPane(id));

async function endPane(id) {
  const v = views.get(id); if (!v || v.ending) return;
  const p = v.pane, ssh = p.place === 'ssh';
  const who = !ssh ? 'このPCで動いているエージェント' : p.issue ? `${hostName(p.host)}で動いている、IssueDeck の #${p.issue.number} のエージェント` : `${hostName(p.host)}で動いているエージェント`;
  const warn = ORIGIN[originOf(p)]?.warn;
  const body = warn ? `${warn}画面から外すだけなら「閉じる」を使ってください。`
    : `${who}を止めます。作業中の処理は中断されます。${ssh ? '画面から外すだけなら「閉じる」を使ってください。' : ''}`;
  if (!(await confirmBox(`「${p.title}」を終了しますか？`, body, '終了する'))) return;
  if (!views.has(id)) return;
  if (ssh) {
    v.ending = true;
    const res = await bridge.endRemote(p.host, p.tmux);
    v.ending = false;
    if (res.error) {
      // 止まっていないのに画面から消えないよう、ペインは残す
      if (await confirmBox(`「${p.title}」を終了できませんでした`, res.error, 'もう一度試す')) endPane(id);
      return;
    }
    const r = remote.get(p.host);
    if (r?.sessions) r.sessions = r.sessions.filter((s) => s.name !== p.tmux);
    if (r?.loading) r.stale = true; // 取得中の一覧は終了前のものかもしれないので、捨てて取り直させる
    unstar(starKey(p));
  }
  await removePane(id);
}

// grab: 次の画面に入力の焦点を移すか。自動で閉じるときは移さない（打ちかけの Enter が別のエージェントに届かないように）
async function removePane(id, grab = true) {
  const v = views.get(id); if (!v) return;
  const local = v.pane.place !== 'ssh';
  await bridge.kill(id);
  if (!views.has(id)) return;
  stopReading(v); v.term.dispose(); v.root.remove(); views.delete(id);
  if (local) unstar(starKey(v.pane)); // 接続先のものは一覧に残って開き直せるので、★も残す
  state.panes = state.panes.filter((p) => p.id !== id);
  if (focused === id) { focused = null; const next = orderedPanes()[0]; if (next) focusPane(next.id, grab); }
  layout(); save();
  if (!local) refreshHost(v.pane.host);
}

/* ---------- 別の端末へ移す ---------- */
let moving = null; // 開いている「移す」画面 { v, to, running }。to は接続先、このPCなら ''
const canMoveNow = (v) => v.running && !['starting', 'busy', 'waiting'].includes(v.status);
function openMove(id) {
  const v = views.get(id), p = v?.pane; if (!v || v.ending) return;
  const places = [['', 'このPC'], ...state.hosts.map((h) => [h.target, `${h.name}（SSH）`])].filter(([to]) => to !== paneHost(p));
  $('#m-title').textContent = `「${p.title}」を移す`;
  $('#m-place').replaceChildren(...places.map(([value, textContent]) => el('option', { value, textContent })));
  $('#row-move-place').hidden = !places.length;
  moving = { v };
  $('#dlg-move').showModal();
  if (places.length) checkMove(); else drawMove({ error: '移し先がありません。設定（⚙）の「SSH接続先」で追加してください。' });
}
// res: { ok, moves, notes } か { error }。渡さなければ調べている途中
function drawMove(res, busy = '') {
  const list = (title, items) => (items.length ? [el('h2', { textContent: title }), el('ul', {}, ...items.map((t) => el('li', { textContent: t })))] : []);
  $('#move-info').replaceChildren(...(res?.ok ? [...list('移るもの', res.moves), ...list('確認してください', res.notes)] : []));
  $('#move-info').hidden = !res?.ok;
  $('#move-status').textContent = busy || (res ? '' : '移せるかを調べています…');
  $('#move-error').textContent = res?.error || '';
  $('#move-go').disabled = !res?.ok || !!busy;
  $('#m-place').disabled = $('#move-cancel').disabled = !!busy;
}
async function checkMove() {
  const m = moving = { v: moving.v, to: $('#m-place').value }, p = m.v.pane;
  drawMove();
  const res = canMoveNow(m.v) ? await bridge.moveCheck(p, m.to || null).catch((e) => ({ error: cleanErr(e) })) : { error: '作業中か、返事を待っているところです。手が止まってから移してください。' };
  if (moving !== m) return;
  if (res.ok) {
    if (originOf(p) === 'deck') res.notes.push('IssueDeck からは、このセッションが終了したように見えます。');
    res.notes.push(`${deviceOf(p)}のエージェントは止まります。作業フォルダはそのまま残ります。`);
  }
  m.res = res; drawMove(res);
}
// 移した先（または元）で続きから開くペイン
function movedPane(v, place, host, { dir, sessionId, repo }) {
  const p = v.pane, id = crypto.randomUUID(), mine = p.agent === 'claude';
  const known = [...AGENTS.claude.models, ...AGENTS.claude.older].map(([value]) => value);
  const used = v.used || sessionOf(p)?.model, model = known.includes(used) ? used : mine && p.model;
  const { num, name } = paneLabel(p, ''), named = p.renamed || !!p.issue;
  const pane = { id, title: named ? [num, name].filter(Boolean).join(' ') : p.title === p.tmux || !mine ? `${baseName(repo || p.repo || p.title)} · ${AGENTS.claude.name}` : p.title, agent: 'claude', command: '', dir, place, sessionId, resumed: true };
  if (named) pane.renamed = true;
  if (model) pane.model = model;
  if (mine && p.effort) pane.effort = p.effort;
  if (repo || prRepo(p)) pane.repo = repo || prRepo(p);
  if (p.topic) pane.topic = p.topic;
  if (place === 'ssh') Object.assign(pane, { host, tmux: `toban-claude-${id.slice(0, 6)}` });
  return pane;
}
async function replacePane(v, pane) {
  const key = starKey(v.pane), star = starred(key);
  await removePane(v.pane.id, false);
  unstar(key);
  addPane(pane);
  if (star) toggleStar(starKey(pane));
}
async function runMove() {
  const m = moving, { v, to } = m, p = v.pane;
  if (!canMoveNow(v)) return checkMove();
  m.running = v.moving = v.ending = true; // 終わっても、画面を自動で閉じない
  drawMove(m.res, '準備しています…');
  const res = await bridge.moveRun(p.id, p, to || null).catch((e) => ({ error: cleanErr(e) }));
  m.running = v.moving = v.ending = false;
  if (!res.error) {
    $('#dlg-move').close();
    return replacePane(v, movedPane(v, to ? 'ssh' : 'local', to, res));
  }
  const msg = `移せませんでした。${res.error}`;
  if (res.back || !v.running) {
    $('#dlg-move').close();
    v.keep = true; // 元のセッションは無くなっていても、理由と「続きから開く」を残す
    stopped(v, msg);
    if (res.back) v.over.replaceChildren(el('p', { textContent: msg }), el('button', { textContent: `${deviceOf(p)}で続きから開く`, onclick: () => replacePane(v, movedPane(v, p.place, p.host, res.back)) }));
    return;
  }
  drawMove({ error: msg });
  if (!$('#dlg-move').open) toast(v, msg, true, false); // Esc の連打では、止めても閉じることがある
}
bridge.onMoveStep((id, text) => { if (moving?.running && moving.v.pane.id === id) $('#move-status').textContent = text; });
$('#m-place').onchange = checkMove;
$('#dlg-move form').onsubmit = (e) => { e.preventDefault(); if (!$('#move-go').disabled) runMove(); };
$('#dlg-move').addEventListener('cancel', (e) => { if (moving?.running) e.preventDefault(); }); // 途中では閉じさせない
$('#dlg-move').onclose = () => { if (!moving?.running) moving = null; };

function rename(v) {
  const input = el('input', { value: v.pane.title });
  let over = false;
  const done = (ok) => {
    if (over) return; over = true;
    if (ok && input.value.trim() && input.value.trim() !== v.pane.title) { v.pane.renamed = true; v.pane.title = v.title.textContent = input.value.trim(); v.root.setAttribute('aria-label', v.pane.title); save(); }
    input.replaceWith(v.title); renderSide();
  };
  input.onkeydown = (e) => { if (e.isComposing) return; if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); };
  input.onblur = () => done(true);
  v.title.replaceWith(input); input.focus(); input.select();
}

/* ---------- 配置とフォーカス ---------- */
// 右の一覧で最後に選んだ 1 枚だけを左に大きく出す（CSS が .focus 以外を隠す）
function layout() {
  $('#empty').hidden = state.panes.length > 0;
  if (!state.panes.length) $('#cast').hidden = true;
  renderSide();
}
function focusPane(id, grab = true) {
  const v = views.get(id); if (!v) return;
  focused = id;
  for (const o of views.values()) o.root.classList.toggle('focus', o === v);
  if (grab && !$('#deck').hidden) closeDeck(); // IssueDeck は左の画面を覆うので、選んだら閉じて見せる
  if (v.status === 'done') setStatus(v, 'idle');
  requestAnimationFrame(() => refit(v)); // 隠れていた端末を、表示されてから測り直す
  if (grab) v.term.focus();
  renderSide();
}

/* ---------- 状態の判定 ---------- */
function tailText(v, max = 15) {
  const b = v.term.buffer.active, out = [];
  for (let y = b.baseY + v.term.rows - 1; y >= b.baseY && out.length < max; y--) {
    const s = b.getLine(y)?.translateToString(true);
    if (s && s.trim()) out.unshift(s);
  }
  return out.join('\n');
}
function setStatus(v, s) {
  if (v.status === s && v.root.dataset.s) return;
  v.status = s; v.root.dataset.s = s;
  if (s === 'busy') { v.worked = true; stalePr(v.pane); }
  drawState(v);
  // このPCのエージェントは裏に残せないので、動いている間は「終了する」、止まったら「閉じる」だけを出す。
  // 接続先は接続が切れても動いていることがあるので、常に両方を出す
  const ssh = v.pane.place === 'ssh';
  v.closeBtn.hidden = !ssh && s !== 'stopped';
  v.endBtn.hidden = !ssh && s === 'stopped';
  // このPCの「ターミナル」「その他」は、どの会話かを取り違えるので移せない（move.js の kindError）
  v.moveBtn.hidden = s === 'stopped' || s === 'failed' || (!ssh && !AGENTS[v.pane.agent].run);
  renderSide();
}
// data-s は端末の動き、data-turn は人に見せる状態。未読の返答（done）は太字にする
function drawState(v) {
  const turn = turnOf(v);
  v.root.dataset.turn = turn; v.st.textContent = STATUS[turn];
  const pr = prOf(v.pane);
  v.prBtn.hidden = !pr;
  if (!pr) return;
  const url = `https://github.com/${prRepo(v.pane)}/pull/${pr.number}`;
  v.prBtn.textContent = `PR #${pr.number} ↗`; v.prBtn.title = `${url}\nいつものブラウザで開きます`;
  v.prBtn.onclick = () => window.open(url);
}
const lookingAt = (v) => focused === v.pane.id && document.hasFocus();
function alertUser(v, what) { if (!lookingAt(v)) bridge.notify(v.pane.id, v.pane.title, `${v.pane.title}${what}`); }

// 接続先の一覧で、失敗して画面だけが残っていると分かったレビュー
// 一覧の取得に失敗している間は、最後に取れた一覧で判定する（表示が外れて、復旧後にもう一度通知しないように）
const failedRemote = (p) => {
  const r = p.place === 'ssh' && remote.get(p.host);
  return !!r && !!(r.sessions || r.last)?.some((s) => s.name === p.tmux && s.failed);
};

function tick() {
  const now = Date.now();
  for (const v of views.values()) {
    if (!v.running) continue;
    const plain = v.pane.agent === 'shell' && !v.pane.attach;
    if (failedRemote(v.pane)) {
      v.quietSince = 0;
      if (v.status !== 'failed') { setStatus(v, 'failed'); alertUser(v, 'が失敗しました'); }
      continue;
    }
    if (v.pane.issue) pollIssue(v, now);
    pollModel(v, now);
    let s = plain ? 'idle' : classify(tailText(v));
    // IssueDeck の計画・質問は、フックが IssueDeck の返事を待つあいだ端末に選択肢を出さない。会話ログで待ちを知る
    if (issueWaiting(v)) s = 'waiting';
    if (s === 'idle') {
      if (v.status === 'idle' || v.status === 'done') continue;
      if (v.status === 'starting') { if (now - v.lastOut > 1500) setStatus(v, 'idle'); continue; }
      // 描き直しの一瞬を「完了」と誤らないよう、3秒続いてから確定する
      v.quietSince ||= now;
      if (now - v.quietSince < 3000) continue;
      const finished = v.status === 'busy';
      setStatus(v, finished && !lookingAt(v) ? 'done' : 'idle');
      if (finished) alertUser(v, 'の作業が終わりました');
    } else {
      v.quietSince = 0;
      if (s === v.status) continue;
      setStatus(v, s);
      if (s === 'waiting') alertUser(v, 'が確認を待っています');
    }
  }
  for (const v of views.values()) { if (v.status === 'waiting' && v.running) updateCard(v); else dropCard(v); }
  pollPrs(now);
}

/* ---------- 作業ブランチのPR ---------- */
// 手が止まっているエージェントが「指示待ち」か、PRを出し終えたのかを見分ける
const prs = new Map(); // 場所・フォルダ -> { pr, tried, at }。pr は { number, state } か null
const prKey = (host, dir) => `${host || ''}|${dir}`;
const prRepo = (x) => x.issue?.repo || x.repo || ''; // 作業フォルダの origin から分かったものだけを使う（ペインと、接続先のセッションに共通）
const paneHost = (p) => (p.place === 'ssh' ? p.host : '');
function prState(host, dir, repo) {
  if (!repo || !dir) return null;
  const e = prs.get(prKey(host, dir));
  return e?.tried ? e.pr || null : undefined; // 一度も調べていない間は、どちらとも決めない
}
const prOf = (p) => prState(paneHost(p), p.dir, prRepo(p));
// また動き始めたら、止まったときにすぐ調べ直す（前の結果は、調べ直すまで残す）
function stalePr(p) { const e = prs.get(prKey(paneHost(p), p.dir)); if (e) e.at = 0; }
// AI のエージェントか。接続先で開いただけの端末（attach）は、中で動いているものから見分ける
function isAgent(v) {
  const p = v.pane, s = sessionOf(p);
  if (AGENTS[p.agent].run || p.issue) return true;
  return (p.attach || p.agent === 'custom') && !!(v.worked || v.used || s?.model || s?.topic);
}
const turnOf = (v) => turnState(v.status, { agent: isAgent(v), pr: prOf(v.pane) });
const restAgent = (s) => !!(s.issue || s.model || s.topic);
const restTurn = (h, s) => s.failed ? 'failed' : turnState(s.waits ? 'waiting' : classify(s.tail.join('\n')), { agent: restAgent(s), pr: prState(h.target, s.path, prRepo(s)) });
const prLoading = new Set(); // 調べている途中の接続先
// 止まっているものだけを、接続先ごとに1回の接続にまとめて調べる
function pollPrs(now) {
  const want = new Map(); // 接続先 -> Map(キー -> { dir, repo })
  const add = (host, dir, repo) => {
    if (!repo || !dir) return;
    if (!want.has(host)) want.set(host, new Map());
    want.get(host).set(prKey(host, dir), { dir, repo });
  };
  for (const v of views.values()) if (['idle', 'done'].includes(v.status) && isAgent(v)) add(paneHost(v.pane), v.pane.dir, prRepo(v.pane));
  for (const g of groups()) for (const { h, s } of g.rest) if (!['busy', 'waiting'].includes(restTurn(h, s)) && restAgent(s)) add(h.target, s.path, prRepo(s));
  for (const [host, items] of want) {
    if (prLoading.has(host) || ![...items.keys()].some((k) => now - (prs.get(k)?.at || 0) >= 60000)) continue;
    const keys = [...items.keys()];
    prLoading.add(host);
    for (const k of keys) prs.set(k, { ...prs.get(k), at: now });
    bridge.listPrs(host, [...items.values()]).catch(() => []).then((res) => {
      prLoading.delete(host);
      keys.forEach((k, i) => {
        const e = prs.get(k);
        e.tried = true;
        if (res[i]?.ok) e.pr = res[i].pr; // 調べられなかったときは、前の結果を残す
      });
      renderSide();
    });
  }
}

/* ---------- 確認待ちのカード ---------- */
// 何を待っているかは会話ログ（Claude Code のみ）から、押せる選択肢は画面から取る。
// 選択肢を画面から取るのは、いま端末が受け付けている入力とずれないようにするため
const KIND = { plan: '計画の確認', question: '質問', tool: '許可の確認' };
const issueUrl = (i) => (deckRoot() ? `${deckRoot()}/issues/${i.repo}/${i.number}` : '');
// 状態の判定には v.wait を使う。カードに出す v.info は画面の確認が変わると消すので、根拠にすると状態が往復する
const issueWaiting = (v) => !!v.pane.issue && (['plan', 'question'].includes(v.wait?.kind) || !!v.wait?.waits);
function pollIssue(v, now) {
  if (v.fetching || now - (v.polledAt || 0) < 10000) return;
  v.fetching = true; v.polledAt = now;
  const screen = v.screen;
  bridge.pending(v.pane).then((info) => {
    v.fetching = false;
    v.wait = info;
    // 読んでいる間に画面の確認が変わったら、古い内容は捨てて読み直す
    if (v.screen !== screen) { v.polledAt = 0; return; }
    if (JSON.stringify(info) !== JSON.stringify(v.info)) { v.info = info; v.cardKey = ''; }
  }, () => { v.fetching = false; }); // 読めなかったときは「待ちなし」とせず、前の結果のまま次の回で読み直す
}
/* ---------- 使っているモデル ---------- */
// このPCは会話ログから、接続先はセッションの一覧（refreshHost）から分かる
function pollModel(v, now) {
  const p = v.pane;
  if (p.place === 'ssh' || !AGENTS[p.agent].log || now - v.polledModelAt < 10000) return;
  v.polledModelAt = now;
  bridge.model(p).then((m) => setModel(v, m), () => {});
}
// 読めなかったときは、分かっている名前を残す
function setModel(v, m) {
  if (!m || v.used === m) return;
  v.used = m; renderSide();
}
const sessionOf = (p) => (p.place === 'ssh' ? remote.get(p.host)?.sessions?.find((s) => s.name === p.tmux) : null);
// 実際に使っているモデルが分からなければ、追加するときに指定した名前を出す
const askedModel = (p) => usableModel(p.agent, p.model); // 起動に使われない名前は出さない
const modelOf = (v) => modelLabel(v.used || sessionOf(v.pane)?.model || askedModel(v.pane));
// 接続先の名札の色。このPCは灰色のまま、接続先は登録順に色を分ける
const toneOf = (host) => { const i = state.hosts.findIndex((h) => h.target === host); return i < 0 ? '' : ` tone${i % 4}`; };
function dropCard(v) {
  v.cardOff = false;
  v.screen = undefined;
  if (!v.pane.issue) { v.info = undefined; v.polledAt = 0; } // IssueDeck のセッションは pollIssue が持ち続ける
  if (!v.card) return;
  v.card.remove(); v.card = null; v.cardKey = '';
}
function updateCard(v) {
  if (v.cardOff) return;
  const text = tailText(v, 40);
  let c = choices(text);
  // IssueDeck の返事待ちの間は端末に選択肢が出ない。本文の番号の並びをボタンにしないよう、選んでいる印の付いた並びだけを使う
  if (issueWaiting(v) && !c?.cursor) c = null;
  // 選択肢が同じでも確認の本文が変われば別の確認
  const screen = confirmText(text);
  if (screen !== v.screen) {
    v.screen = screen;
    if (screen) { v.info = undefined; v.polledAt = 0; v.cardKey = ''; }
  }
  // 画面が同じでも会話ログの呼び出しは変わりうるので、確認待ちの間は読み直し続ける
  if (v.pane.issue || (AGENTS[v.pane.agent].log && !v.pane.attach)) pollIssue(v, Date.now());
  const key = JSON.stringify(c);
  if (key === v.cardKey) return;
  v.cardKey = key;
  drawCard(v, c);
}
function drawCard(v, c) {
  const info = v.info;
  if (!c && !info) { v.card?.remove(); v.card = null; return; }
  const head = el('div', { className: 'card-head' },
    el('b', { textContent: (info?.kind === 'tool' ? `${info.tool} の許可` : KIND[info?.kind]) || '確認待ち' }),
    el('span', { className: 'q', textContent: c?.question || '' }),
    el('button', { className: 'quiet', textContent: '隠す', title: 'カードを隠す（次に確認を待つまで出しません）', onclick: () => { v.cardOff = true; v.card?.remove(); v.card = null; v.term.focus(); } }));
  const body = [];
  if (info?.kind === 'multiple') body.push(el('div', { className: 'card-body', textContent: '端末で内容を確認してください。' }));
  if (info?.kind === 'plan') body.push(el('div', { className: 'card-body plan', textContent: info.plan }));
  if (info?.kind === 'tool' && info.detail) body.push(el('div', { className: 'card-body mono', textContent: info.detail }));
  if (info?.kind === 'question') {
    body.push(el('div', { className: 'card-body' }, ...info.questions.map((q) => el('div', { className: 'qa' },
      el('p', {}, q.header ? el('span', { className: 'tag', textContent: q.header }) : '', q.question, q.multiSelect ? el('span', { className: 'tag', textContent: '複数選べる' }) : ''),
      el('ul', {}, ...q.options.map((o) => el('li', {}, el('b', { textContent: o.label }), o.description ? `　${o.description}` : '')))))));
  }
  const multi = info?.kind === 'question' && info.questions.some((q) => q.multiSelect);
  const acts = el('div', { className: 'card-acts' });
  const issue = v.pane.issue;
  if (issue) {
    const url = issueUrl(issue);
    acts.append(el('button', { className: c ? '' : 'primary', textContent: 'IssueDeck で答える', title: url, onclick: () => openDeck(issue) }));
  }
  if (c && !multi) {
    for (const o of c.options) {
      acts.append(el('button', { className: o.current ? 'primary' : '', textContent: /^\d+$/.test(o.key) ? `${o.key}. ${o.label}` : o.label,
        onclick: () => { if (v.running) bridge.write(v.pane.id, o.key); v.term.focus(); } }));
    }
    acts.append(el('button', { className: 'quiet', textContent: 'Esc', title: 'Esc キーを送る（取り消し・計画を続ける）', onclick: () => { if (v.running) bridge.write(v.pane.id, '\x1b'); v.term.focus(); } }));
  } else if (issue && !c && issueWaiting(v)) {
    acts.append(el('span', { className: 'note', textContent: 'IssueDeck の返事を待っています。IssueDeck で「端末で答える」を選ぶと、ここに選択肢が出ます。' }));
  } else acts.append(el('span', { className: 'note', textContent: multi ? '複数選ぶ質問は、端末で選んでから Enter で確定してください。' : '選択肢は端末で選んでください。' }));
  const card = el('section', { className: 'card', ariaLabel: `${v.pane.title} の確認` }, head, ...body, acts);
  if (v.card) v.card.replaceWith(card); else v.box.after(card);
  v.card = card;
}

/* ---------- サイドバー ---------- */
// 開いているペインと、接続先で動いていてまだ開いていないセッションを、リポジトリごとにまとめる。
// グループは名前順（分からないものは末尾の「その他」）、中は開いた順 → 未オープンの名前順。定期的な更新で並びが動かないようにする
// 持ち主が分からないまとめ先は "repo" だけになる
const baseName = (repo) => repo.split('/').pop();
const knownRepos = () => [...state.panes, ...[...remote.values()].flatMap((r) => r.sessions || [])].map((x) => x.issue?.repo || x.repo).concat(state.recentRepos);
// 作業フォルダから分からないときは、接続先のセッション名から決める（ペインは place と tmux、一覧のセッションは name を持つ）
const byName = (x, known) => sessionRepo(x.place ? x.place === 'ssh' && x.tmux : x.name, known);
const repoOfItem = (x, known) => x.issue?.repo || x.repo || byName(x, known)?.repo || '';
// 一覧に「#番号 見出し」を出すための Issue。名前から分かったものは表示にしか使わない
const shownIssue = (x) => x.issue || byName(x, knownRepos())?.issue;
function groups() {
  const map = new Map(), known = knownRepos();
  const at = (repo) => {
    const key = repo.toLowerCase();
    if (!map.has(key)) map.set(key, { repo, panes: [], rest: [] });
    return map.get(key);
  };
  for (const p of state.panes) at(repoOfItem(p, known)).panes.push(p);
  for (const h of state.hosts) {
    const opened = new Set(state.panes.filter((p) => p.place === 'ssh' && p.host === h.target).map((p) => p.tmux));
    for (const s of remote.get(h.target)?.sessions || []) if (!opened.has(s.name)) at(repoOfItem(s, known)).rest.push({ h, s });
  }
  const list = [...map.values()];
  for (const g of list) {
    const same = g.repo && list.filter((o) => o.repo && baseName(o.repo).toLowerCase() === baseName(g.repo).toLowerCase()).length > 1;
    g.name = !g.repo ? 'その他' : same ? g.repo : baseName(g.repo);
    g.rest.sort((a, b) => a.s.name.localeCompare(b.s.name) || a.h.target.localeCompare(b.h.target));
  }
  return list.sort((a, b) => !a.repo - !b.repo || a.name.localeCompare(b.name));
}
// 画面に出ている順（★を付けたものが先）
const orderedPanes = () => {
  const panes = groups().flatMap((g) => g.panes);
  return [...panes.filter((p) => starred(starKey(p))), ...panes.filter((p) => !starred(starKey(p)))];
};
/* ---------- ★（あとで見る） ---------- */
// 接続先のものは、開いていてもいなくても同じセッションを指すように、接続先とセッション名で覚える
const starKey = (p) => (p.place === 'ssh' ? `${p.host}|${p.tmux}` : p.id);
const restKey = (h, s) => `${h.target}|${s.name}`;
const starred = (key) => state.stars.includes(key);
function unstar(key) {
  if (!starred(key)) return;
  state.stars = state.stars.filter((k) => k !== key); save(); renderSide();
}
function toggleStar(key) {
  if (starred(key)) return unstar(key);
  state.stars = [...state.stars, key].slice(-100); // 終わったセッションの分が溜まり続けないように
  save(); renderSide();
}
// 接続先で終わったセッションの★を外す（同じ名前で始まる別のセッションに引き継がないように）。
// 開いているペインの分は、一覧に無くても残す（準備中・再接続で同じ名前を使う）
function pruneStars(target, sessions) {
  const keep = new Set([...sessions.map((s) => `${target}|${s.name}`), ...state.panes.filter((p) => p.place === 'ssh' && p.host === target).map(starKey)]);
  const stars = state.stars.filter((k) => !k.startsWith(`${target}|`) || keep.has(k));
  if (stars.length !== state.stars.length) { state.stars = stars; save(); }
}
function starButton(key, label) {
  const on = starred(key), text = on ? '★を外す' : '★を付けて「あとで見る」に固定';
  const b = el('button', { className: 'star', textContent: on ? '★' : '☆', title: text, ariaLabel: `${label}: ${text}` });
  b.setAttribute('aria-pressed', on);
  b.dataset.star = key;
  b.onmousedown = (e) => e.preventDefault(); // 端末の入力の焦点を奪わない
  b.onclick = (e) => {
    toggleStar(key);
    // キーボードで押したときは、描き直した同じ星に焦点を戻す
    if (!e.detail) requestAnimationFrame(() => [...document.querySelectorAll('#session-list .star')].find((x) => x.dataset.star === key)?.focus());
  };
  return b;
}
// 見出しにリポジトリ名が出るので、自動で付けた名前からは省く
function shortName(title, repo) {
  if (!repo) return title;
  const base = baseName(repo);
  if (title.startsWith(`${base} · `)) return title.slice(base.length + 3);
  const m = title.match(/^(#\d+) (.+)$/);
  return m && m[2] === base ? m[1] : title;
}
// Issue の見出し。取れなかったものは10分おいて読み直す
const issueTitles = new Map(); // "owner/repo#番号" -> { title, at }
function issueTitle(host, issue) {
  const key = `${issue.repo}#${issue.number}`, cur = issueTitles.get(key);
  if (!cur || (!cur.title && !cur.loading && Date.now() - cur.at > 600000)) {
    const next = { loading: true };
    issueTitles.set(key, next);
    bridge.issueTitle(host, issue).catch(() => null).then((title) => {
      Object.assign(next, { title, loading: false, at: Date.now() });
      if (!title) return;
      for (const p of state.panes) if (p.issue && `${p.issue.repo}#${p.issue.number}` === key && p.issueTitle !== title) { p.issueTitle = title; save(); }
      renderSide();
    });
  }
  return issueTitles.get(key).title;
}
// 追加するときに「新しいフォルダ」の名前を入力したか。名前を空欄にすると日時（stamp）がフォルダ名になる
const typedName = (p) => {
  if (p.prep !== 'mkdir') return false;
  const folder = p.dir.split(/[\\/]/).pop();
  return !/^\d{8}-\d{6}$/.test(folder) && p.title === `${folder} · ${AGENTS[p.agent].name}`;
};
// 自動で付けた名前か。利用者が付けた名前は、タイトルで置き換えない
const autoNamed = (p) => !p.renamed && !typedName(p) && (p.title === p.tmux || p.title === AGENTS[p.agent].name || p.title.endsWith(` · ${AGENTS[p.agent].name}`) || (!!p.issue && p.title === `#${p.issue.number} ${baseName(p.issue.repo)}`));
function paneLabel(p, repo) {
  const name = shortName(p.title, repo);
  if (!autoNamed(p)) return { name };
  if (p.issue) {
    const title = (p.place === 'ssh' && issueTitle(p.host, p.issue)) || p.issueTitle;
    return title ? { num: `#${p.issue.number}`, name: title } : { name };
  }
  const guess = shownIssue(p), guessed = guess && issueTitle(p.host, guess);
  if (guessed) return { num: `#${guess.number}`, name: guessed };
  return { name: p.topic || name };
}
function item({ status, fresh, num, name, repo, device, tone = '', origin, model, tip, onclick, current, key }) {
  const b = el('button', { onclick, title: tip }, el('span', { className: 'lamp' }), el('span', { className: 'name' }, num ? el('span', { className: 'num', textContent: num }) : '', name),
    el('span', { className: 'meta' }, repo ? el('span', { className: 'repo', textContent: repo }) : '', el('span', { className: 'st', textContent: STATUS[status] }), el('span', { className: `dev${tone}`, textContent: device }), originIcon(origin),
      model ? el('span', { className: 'model', textContent: model }) : ''));
  b.dataset.s = status; b.classList.toggle('fresh', !!fresh); if (current) b.setAttribute('aria-current', 'true');
  return el('li', {}, b, starButton(key, [num, name].filter(Boolean).join(' ')));
}
// 「あなたの番」: 返事をしないと進まないもの。下の一覧の並びは変えず、同じものを1行で重ねて出す。
// リポジトリの見出しが無いので、名前からリポジトリ名を省かない
function todoItems(gs) {
  const list = [];
  for (const g of gs) {
    for (const p of g.panes) {
      const v = views.get(p.id);
      if (v) list.push({ turn: turnOf(v), fresh: v.status === 'done', ...paneLabel(p, ''), device: deviceOf(p), origin: p, key: starKey(p), current: p.id === focused, onclick: () => focusPane(p.id) });
    }
    // 開いていないものは自動で動くセッションも多いので、手が止まっているだけなら IssueDeck の Issue に限る
    for (const { h, s } of g.rest) {
      const turn = restTurn(h, s);
      if (turn === 'waiting' || s.issue) list.push({ turn, ...restLabel(h, s), device: h.name, origin: s, key: restKey(h, s), onclick: () => openRemote(h, s) });
    }
  }
  return ['waiting', 'ask'].flatMap((t) => list.filter((x) => x.turn === t));
}
function todoItem({ turn, fresh, num, name, device, origin, key, current, onclick }) {
  const b = el('button', { className: 'mini', onclick, title: `${[num, name].filter(Boolean).join(' ')}\n${device}` }, el('span', { className: 'lamp' }),
    // IssueDeck でも返事できるものを見分けられるように、IssueDeck で始めた印だけを出す
    el('span', { className: 'name' }, originOf(origin) === 'deck' ? originIcon(origin) : '', num ? el('span', { className: 'num', textContent: num }) : '', name), el('span', { className: 'st', textContent: STATUS[turn] }),
    el('span', { className: 'starred', textContent: starred(key) ? '★' : '' }));
  b.dataset.s = turn; b.classList.toggle('fresh', !!fresh); if (current) b.setAttribute('aria-current', 'true');
  return el('li', {}, b);
}
function todoSection(gs) {
  const list = todoItems(gs);
  return list.length ? [el('section', { className: 'todo', ariaLabel: 'あなたの番' }, el('h2', { title: '返事を待っているエージェント' }, 'あなたの番', el('b', { textContent: list.length })),
    el('ul', { className: 'list' }, ...list.map(todoItem)))] : [];
}
// repoTag: リポジトリの見出しの外（あとで見る）に出すときの、行に添える名前
function paneItem(p, repo, repoTag) {
  const v = views.get(p.id);
  const { num, name } = paneLabel(p, repo);
  const full = [num, name].filter(Boolean).join(' ');
  const li = item({ key: starKey(p), repo: repoTag, status: turnOf(v), fresh: v.status === 'done', num, name, device: deviceOf(p), tone: p.place === 'ssh' ? toneOf(p.host) : '', origin: p, model: modelOf(v), tip: `${full}\n${full === p.title ? '' : `${p.title}\n`}${placeText(p)}${optsText(p)}`, onclick: () => focusPane(p.id), current: p.id === focused });
  li.firstChild.dataset.pane = p.id;
  return li;
}
function restLabel(h, s) {
  const issue = shownIssue(s), title = issue && issueTitle(h.target, issue);
  return { title, num: title ? `#${issue.number}` : '', name: title || (s.issue ? `#${s.issue.number}` : s.topic || s.name) };
}
function restItem({ h, s }, repoTag) {
  const { title, num, name } = restLabel(h, s);
  const tip = `${title || s.topic ? `${[num, name].filter(Boolean).join(' ')}\n` : ''}${s.name}\n${s.issue ? `IssueDeck ${s.issue.repo}#${s.issue.number}\n` : ''}${s.path}\n押すと開きます`;
  const li = item({ key: restKey(h, s), repo: repoTag, status: restTurn(h, s), num, name, device: h.name, tone: toneOf(h.target), origin: s, model: modelLabel(s.model), tip, onclick: () => openRemote(h, s) });
  li.firstChild.classList.add('closed');
  li.firstChild.dataset.tmux = s.name;
  return li;
}
function hostRow(h) {
  const r = remote.get(h.target) || {};
  const [mark, note] = r.error ? ['bad', `接続できません: ${r.error}`] : r.sessions ? ['ok', `${h.target}・接続できています`] : ['', `${h.target}・確認しています…`];
  return el('div', { className: 'set-row host' }, el('span', { className: `led ${mark}` }),
    el('div', { className: 't' }, el('b', { textContent: h.name, title: h.target }), el('small', { className: mark === 'bad' ? 'bad' : '', textContent: note })),
    el('button', { type: 'button', className: 'quiet', textContent: '更新', onclick: () => refreshHost(h.target) }),
    el('button', { type: 'button', className: 'quiet', textContent: '削除', onclick: () => removeHost(h) }));
}
// 一覧の描き直しのたびに作り直すとボタンの焦点が外れるので、中身が変わったときだけ描く
let hostsKey = '';
function drawHosts() {
  const key = JSON.stringify(state.hosts.map((h) => { const r = remote.get(h.target); return [h.name, h.target, r?.error, !!r?.sessions]; }));
  if (key === hostsKey) return;
  hostsKey = key;
  $('#hosts').replaceChildren(...state.hosts.map(hostRow));
  const bad = state.hosts.some((h) => remote.get(h.target)?.error), label = bad ? '設定（接続できない接続先があります）' : '設定';
  const b = $('#settings'); b.classList.toggle('bad', bad); b.title = label; b.setAttribute('aria-label', label);
}
// ★を付けたものは「あとで見る」へ移し、残りをリポジトリごとに並べる
function listSections(gs) {
  const pinned = [], sections = [];
  for (const g of gs) {
    const items = [];
    for (const p of g.panes) {
      if (!views.has(p.id)) continue;
      if (starred(starKey(p))) pinned.push(paneItem(p, g.repo, g.name)); else items.push(paneItem(p, g.repo));
    }
    for (const x of g.rest) {
      if (starred(restKey(x.h, x.s))) pinned.push(restItem(x, g.name)); else items.push(restItem(x));
    }
    if (items.length) sections.push(el('section', { className: 'group' }, el('h2', { textContent: g.name, title: g.repo || 'リポジトリが分からないもの' }), el('ul', { className: 'list' }, ...items)));
  }
  if (pinned.length) {
    sections.unshift(el('section', { className: 'pinned', ariaLabel: 'あとで見る' }, el('h2', { title: '★を付けたエージェント' }, '★ あとで見る', el('b', { textContent: pinned.length })),
      el('ul', { className: 'list' }, ...pinned)));
  }
  return sections;
}
let sideQueued = false;
function renderSide() { if (!sideQueued) { sideQueued = true; requestAnimationFrame(() => { sideQueued = false; drawSide(); }); } }
function drawSide() {
  const vs = state.panes.map((p) => views.get(p.id)).filter(Boolean);
  const gs = groups();
  $('#session-list').replaceChildren(...todoSection(gs), ...(gs.length ? listSections(gs) : [el('p', { className: 'note', textContent: '開いているエージェントはありません' })]));
  drawHosts();
  for (const v of vs) {
    drawState(v);
    const m = modelOf(v);
    v.model.textContent = m; v.model.title = m; v.model.hidden = !m;
  }

  const c = (s) => vs.filter((v) => v.status === s).length;
  const sum = $('#summary'); sum.replaceChildren();
  if (vs.length) {
    if (c('waiting')) sum.append(el('b', { textContent: `確認待ち ${c('waiting')}件` }), '　');
    const asks = vs.filter((v) => turnOf(v) === 'ask').length;
    if (asks) sum.append(`指示待ち ${asks}件　`);
    sum.append(`作業中 ${c('busy')}件　全 ${vs.length}件`);
  }
  $('#cast-toggle').disabled = !vs.length;
  if (!$('#cast').hidden) drawTargets();
}
function openRemote(h, s) {
  addPane({ id: crypto.randomUUID(), title: s.issue ? `#${s.issue.number} ${s.issue.repo.split('/')[1]}` : s.name, agent: 'shell', place: 'ssh', host: h.target, dir: s.path, tmux: s.name, attach: true, ...(s.issue ? { issue: s.issue } : {}), ...(s.repo ? { repo: s.repo } : {}), ...(s.topic ? { topic: s.topic } : {}), ...(s.issue && issueTitle(h.target, s.issue) ? { issueTitle: issueTitle(h.target, s.issue) } : {}) });
}
async function refreshHost(target) {
  const r = remote.get(target) || {};
  if (r.loading || !state.hosts.some((h) => h.target === target)) return;
  const cur = { ...r, loading: true, stale: false };
  remote.set(target, cur);
  const res = await bridge.listRemote(target);
  if (cur.stale) { cur.loading = false; return refreshHost(target); }
  remote.set(target, res.sessions ? res : { ...res, last: cur.sessions || cur.last });
  if (res.sessions) { closeGone(target, res.sessions); pruneStars(target, res.sessions); }
  for (const s of res.sessions || []) {
    for (const p of state.panes) if (p.place === 'ssh' && p.host === target && p.tmux === s.name) { setRepo(p, s.repo); setTopic(p, s.topic); const v = views.get(p.id); if (v) setModel(v, s.model); }
  }
  renderSide();
}
// 一覧で存在を確かめたことのあるセッションが無くなり、画面も止まっていれば閉じる。
// 一度も確かめていないもの（準備中・すぐ失敗したもの）は、メッセージを読めるように残す
function closeGone(target, sessions) {
  for (const v of views.values()) {
    const p = v.pane;
    if (p.place !== 'ssh' || p.host !== target) continue;
    if (sessions.some((s) => s.name === p.tmux)) {
      if (!p.seen && !p.attach && Date.now() - v.startedAt >= QUICK_EXIT) { p.seen = true; save(); }
    } else if ((p.seen || p.attach) && v.status === 'stopped' && !v.ending && !v.keep) { unstar(starKey(p)); removePane(p.id, false); }
  }
}
async function removeHost(h) {
  if (!(await confirmBox(`「${h.name}」を一覧から削除しますか？`, '接続先で動いているエージェントには影響しません。', '削除'))) return;
  state.hosts = state.hosts.filter((x) => x !== h); remote.delete(h.target);
  pruneStars(h.target, []);
  save(); renderSide();
}

/* ---------- ダイアログ ---------- */
function confirmBox(title, body, yes) {
  const d = $('#dlg-confirm');
  $('#c-title').textContent = title; $('#c-body').textContent = body; $('#c-yes').textContent = yes;
  d.returnValue = ''; d.showModal();
  return new Promise((r) => { d.onclose = () => r(d.returnValue === 'yes'); });
}
$('#f-agent .seg-row').replaceChildren(...Object.entries(AGENTS).map(([value, a], i) => el('label', {}, el('input', { type: 'radio', name: 'agent', value, checked: !i }), el('span', { textContent: a.name }))));
const agentVal = () => $('input[name=agent]:checked').value;
const modeVal = () => $('input[name=mode]:checked').value;
const REPO_RE = /^(?:https:\/\/github\.com\/)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;
const repoOf = (s) => { const m = s.trim().match(REPO_RE); return m && !/^\./.test(m[1]) && !/^\./.test(m[2]) ? `${m[1]}/${m[2]}` : null; };
const BAD_NAME = /[\\/:*?"<>|\x00-\x1f]|^[.-]|[. ]$/;
const stamp = () => { const d = new Date(), z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`; };

// 入力から、作業フォルダと準備のしかたを決める。決められなければ error を返す
function plan(id) {
  const place = $('#f-place').value, ssh = place !== 'local', mode = modeVal();
  const j = (...a) => (ssh ? a.join('/') : a.join(sep));
  const root = ssh ? '~/agent-work' : workRoot;
  if (mode === 'new') {
    const name = $('#f-name').value.trim() || stamp();
    if (BAD_NAME.test(name) || name.length > 60) return { error: '名前に使えない文字があります（\\ / : * ? " < > | と、先頭の . - は使えません）。' };
    return { dir: j(root, name), prep: 'mkdir', label: name };
  }
  if (mode === 'repo') {
    const repo = chosenRepo();
    if (!repo) return { error: $('#f-repo').value.trim() ? '一覧から選ぶか、「owner/repo」か GitHub の URL を入力してください。' : 'リポジトリを選ぶか、「owner/repo」の形で入力してください。' };
    const name = repo.split('/')[1];
    // SSH 接続先は IssueDeck と同じ ~/apps/<repo> を本体にし、作業は必ず別の worktree で行う
    const base = ssh ? `~/apps/${name}` : j(root, 'repos', name);
    return { dir: j(`${base}-worktrees`, `toban-${id.slice(0, 8)}`), base, prep: 'worktree', repo, label: name };
  }
  const dir = $('#f-dir').value.trim().replace(/^"(.*)"$/, '$1');
  return { dir, label: dir.split(/[\\/]/).filter((x) => x && x !== '~').pop() };
}

/* ---------- リポジトリの選択肢 ---------- */
const repoLists = new Map(); // 動かす場所 -> { repos, reason, error, loading }。アプリを開いている間だけ持つ
let picked = null; // クリックか ↑↓ で選んだもの。打ち直すと消える
async function loadRepos(place, again) {
  const cur = repoLists.get(place);
  if (cur?.loading || (cur && !again)) return;
  repoLists.set(place, { repos: cur?.repos, loading: true });
  let res;
  try { res = await bridge.listRepos(place === 'local' ? null : place); } catch (e) { res = { reason: 'other', error: cleanErr(e) }; }
  repoLists.set(place, res);
  if ($('#dlg-new').open && $('#f-place').value === place) syncNew();
}
const needle = () => { const q = $('#f-repo').value.trim(); return (repoOf(q) || q).toLowerCase(); };
// 一覧に出す行。最近使ったものを先頭に、残りは更新が新しい順（取得した順）
function repoRows() {
  const list = repoLists.get($('#f-place').value)?.repos || [], n = needle();
  const hit = (name) => name.toLowerCase().includes(n);
  const known = new Map(list.map((r) => [r.name, r]));
  const recent = state.recentRepos.filter(hit).slice(0, n ? undefined : 5);
  const rows = [...recent.map((name) => ({ name, ...known.get(name), group: '最近使った' })),
    ...list.filter((r) => hit(r.name) && !recent.includes(r.name)).map((r) => ({ ...r, group: 'すべて（更新が新しい順）' }))];
  // 打った owner/repo が一覧に無いときは、そのまま使う行を先頭に足す（他人の公開リポジトリなど）。
  // 打ちかけとは区別できないので、名前の似た別のリポジトリを黙って選ばないほうを取る
  const typed = repoOf($('#f-repo').value);
  if (typed && !rows.some((r) => r.name.toLowerCase() === typed.toLowerCase())) rows.unshift({ name: typed, group: '入力したまま使う' });
  return rows;
}
// 追加されるリポジトリ。一覧で印の付いている行と必ず一致させる
function chosenRepo(rows = repoRows()) {
  if (picked && rows.some((r) => r.name === picked)) return picked;
  const n = needle();
  return (rows.find((r) => r.name.toLowerCase() === n) || rows[0])?.name || null;
}
const age = (iso) => {
  const h = (Date.now() - Date.parse(iso)) / 3600000;
  if (Number.isNaN(h)) return '';
  if (h < 24) return h < 1 ? '1時間以内' : `${Math.floor(h)}時間前`;
  const d = Math.floor(h / 24);
  return d < 7 ? `${d}日前` : d < 30 ? `${Math.floor(d / 7)}週間前` : d < 365 ? `${Math.floor(d / 30)}か月前` : `${Math.floor(d / 365)}年前`;
};
function repoName(name) {
  const cut = name.indexOf('/') + 1, n = needle(), at = n ? name.toLowerCase().indexOf(n) : -1;
  // 持ち主の部分は薄く、打った文字は色を付ける
  const part = (from, to) => {
    const a = Math.max(from, at), b = Math.min(to, at + n.length);
    return at < 0 || a >= b ? [name.slice(from, to)] : [name.slice(from, a), el('b', { textContent: name.slice(a, b) }), name.slice(b, to)];
  };
  return el('span', { className: 'name', title: name }, el('i', {}, ...part(0, cut)), ...part(cut, name.length));
}
function repoMessage(r) {
  const place = $('#f-place').value === 'local' ? 'このPC' : hostName($('#f-place').value);
  if (r.loading) return [`${place} からリポジトリの一覧を読んでいます…`];
  if (r.reason) {
    const why = r.reason === 'nogh' ? `${place} に GitHub CLI（gh）を入れてログインすると、ここから選べます。`
      : r.reason === 'auth' ? `${place} で GitHub CLI（gh）にログインすると、ここから選べます。`
      : '時間をおいて「読み直す」を押してください。';
    return [`一覧を取れませんでした。${why}「owner/repo」か URL を入力しても追加できます。`, r.error ? el('small', { textContent: r.error }) : ''];
  }
  if (!repoRows().length) return ['当てはまるリポジトリがありません。「owner/repo」か URL を入力してください。'];
  return null;
}
function drawRepos() {
  const r = repoLists.get($('#f-place').value) || {};
  const rows = repoRows(), sel = chosenRepo(rows), items = [];
  let group, current;
  for (const [i, row] of rows.entries()) {
    if (row.group !== group) items.push(el('li', { className: 'grp', role: 'presentation', textContent: group = row.group }));
    const li = el('li', { id: `repo-${i}`, role: 'option' }, repoName(row.name),
      row.private ? el('span', { className: 'tag', textContent: '非公開' }) : '',
      row.pushedAt ? el('span', { className: 'age', textContent: age(row.pushedAt) }) : '');
    li.setAttribute('aria-selected', row.name === sel);
    li.onmousedown = (e) => e.preventDefault(); // 入力欄から焦点を移さない
    li.onclick = () => { picked = row.name; $('#new-error').textContent = ''; syncNew(); };
    if (row.name === sel) current = li;
    items.push(li);
  }
  const msg = repoMessage(r);
  if (msg) items.push(el('li', { className: 'msg', role: 'presentation' }, ...msg));
  const box = $('#repo-list'), top = box.scrollTop;
  box.replaceChildren(...items);
  box.scrollTop = top;
  $('#f-repo').setAttribute('aria-activedescendant', current?.id || '');
  $('#f-repo-reload').disabled = !!r.loading;
}
$('#f-repo').onkeydown = (e) => {
  if (e.isComposing || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
  e.preventDefault();
  const rows = repoRows(); if (!rows.length) return;
  const i = rows.findIndex((r) => r.name === chosenRepo(rows));
  picked = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))].name;
  syncNew();
  $('#repo-list [aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
};
$('#f-repo-reload').onclick = () => { loadRepos($('#f-place').value, true); syncNew(); };

function syncNew() {
  const place = $('#f-place').value, ssh = place !== 'local', mode = modeVal();
  $('#row-command').hidden = agentVal() !== 'custom';
  $('#row-name').hidden = mode !== 'new';
  $('#row-repo').hidden = mode !== 'repo';
  $('#row-dir').hidden = mode !== 'dir';
  $('#f-pick').hidden = ssh;
  $('#f-dir').placeholder = ssh ? '~/apps/project' : home;
  $('#recent').replaceChildren(...state.recent.filter((r) => r.place === place).map((r) => el('option', { value: r.dir })));
  if (mode === 'repo') { loadRepos(place); drawRepos(); }
  const w = $('#f-where'), p = plan('00000000');
  const code = (t) => el('b', { textContent: t });
  if (p.error) w.replaceChildren();
  else if (mode === 'new') w.replaceChildren('作るフォルダ: ', code(p.dir), el('br'), '同じ名前のフォルダがあれば、それをそのまま使います。');
  else if (mode === 'repo') w.replaceChildren('本体: ', code(p.base), '（無ければ取得）', el('br'), '作業用コピー（worktree）を ', code(p.dir.replace(/toban-0+$/, 'toban-…')), ' に作ります。本体には触りません。');
  else if (ssh && /^~\/apps\/[^/]+\/?$/.test(p.dir)) w.replaceChildren(el('span', { className: 'warn', textContent: 'ここは IssueDeck のレビュー・統合用の本体フォルダです。「リポジトリで作業」なら作業用コピーを作ります。' }));
  else w.replaceChildren(p.dir ? '' : `空欄なら ${ssh ? 'ホームフォルダ' : home} で動かします。`);
}
// モデルとエフォートは種類ごとに覚える。ダイアログの中で種類を切り替えても、入れた値は残す
let newOpts = {};
function drawOpts() {
  const agent = agentVal(), o = AGENTS[agent], cur = newOpts[agent] || {};
  $('#row-opts').hidden = !o.models;
  $('#f-note').textContent = o.note || ''; $('#f-note').hidden = !o.note;
  if (!o.models) return;
  $('#row-effort').hidden = !o.efforts.length;
  const option = ([value, textContent]) => el('option', { value, textContent });
  $('#f-model').replaceChildren(option(['', '指定しない']), ...o.models.map(option),
    ...(o.older ? [el('optgroup', { label: '前の世代' }, ...o.older.map(option))] : []));
  $('#f-effort').replaceChildren(el('option', { value: '', textContent: '指定しない' }), ...o.efforts.map((value) => el('option', { value, textContent: value })));
  const model = o.alias?.[cur.model] || cur.model;
  $('#f-model').value = [...o.models, ...(o.older || [])].some(([value]) => value === model) ? model : '';
  $('#f-effort').value = o.efforts.includes(cur.effort) ? cur.effort : '';
  keepOpts(); // 一覧に無い前回の値が、見えないまま使われないように
}
function keepOpts() { newOpts[agentVal()] = { model: $('#f-model').value, effort: $('#f-effort').value }; }
$('#f-model').onchange = $('#f-effort').onchange = () => { keepOpts(); $('#new-error').textContent = ''; };
function openNew() {
  const last = state.lastNew || {};
  newOpts = { ...last.options };
  $('#f-place').replaceChildren(el('option', { value: 'local', textContent: 'このPC' }), ...state.hosts.map((h) => el('option', { value: h.target, textContent: `${h.name}（SSH）` })));
  if (last.place && [...$('#f-place').options].some((o) => o.value === last.place)) $('#f-place').value = last.place;
  for (const [name, v] of [['agent', last.agent], ['mode', last.mode]]) { const r = v && $(`input[name=${name}][value=${v}]`); if (r) r.checked = true; }
  $('#f-name').value = ''; $('#f-repo').value = ''; $('#new-error').textContent = '';
  picked = null; $('#repo-list').scrollTop = 0;
  for (const [k, v] of repoLists) if (v.reason) repoLists.delete(k); // 前回取れなかった場所は、開き直したら読み直す
  $('#f-dir').value = state.recent.find((r) => r.place === $('#f-place').value)?.dir || '';
  drawOpts(); syncNew(); $('#dlg-new').showModal();
}
$('#f-place').onchange = () => { picked = null; $('#f-dir').value = state.recent.find((r) => r.place === $('#f-place').value)?.dir || ''; syncNew(); };
$('#f-agent').onchange = () => { $('#new-error').textContent = ''; drawOpts(); syncNew(); };
$('#f-mode').onchange = syncNew;
for (const f of ['#f-name', '#f-repo', '#f-dir']) $(f).oninput = () => { if (f === '#f-repo') { picked = null; $('#repo-list').scrollTop = 0; } $('#new-error').textContent = ''; syncNew(); };
$('#f-pick').onclick = async () => { const d = await bridge.pickDir($('#f-dir').value); if (d) { $('#f-dir').value = d; syncNew(); } };
$('#dlg-new form').onsubmit = (e) => {
  e.preventDefault();
  const agent = agentVal(), place = $('#f-place').value, mode = modeVal(), command = $('#f-command').value.trim();
  if (agent === 'custom' && !command) { $('#new-error').textContent = '実行するコマンドを入力してください。'; return; }
  const { model, effort } = (AGENTS[agent].models && newOpts[agent]) || {};
  const id = crypto.randomUUID(), p = plan(id);
  if (!p.error && AGENTS[agent].api && /^(~[\\/]*)?$/.test(p.dir)) p.error = `${AGENTS[agent].name} はホームフォルダでは動かせません。別のフォルダを選んでください。`;
  if (p.error) { $('#new-error').textContent = p.error; return; }
  const pane = { id, title: p.label ? `${p.label} · ${AGENTS[agent].name}` : AGENTS[agent].name, agent, command, dir: p.dir, place: place === 'local' ? 'local' : 'ssh', sessionId: crypto.randomUUID() };
  if (model) pane.model = model;
  if (effort) pane.effort = effort;
  if (p.prep) pane.prep = p.prep;
  if (p.repo) { pane.repo = p.repo; state.recentRepos = [p.repo, ...state.recentRepos.filter((r) => r !== p.repo)].slice(0, 30); }
  if (pane.place === 'ssh') Object.assign(pane, { host: place, tmux: `toban-${agent}-${id.slice(0, 6)}` });
  if (mode === 'dir' && p.dir) state.recent = [{ place, dir: p.dir }, ...state.recent.filter((r) => r.place !== place || r.dir !== p.dir)].slice(0, 30);
  state.lastNew = { agent, place, mode, options: newOpts };
  $('#dlg-new').close(); addPane(pane);
};
$('#dlg-host form').onsubmit = (e) => {
  e.preventDefault();
  const target = $('#h-target').value.trim();
  if (!/^(?!-)[A-Za-z0-9._-]+(@[A-Za-z0-9._:-]+)?$/.test(target)) { $('#host-error').textContent = '「ユーザー名@ホスト名」の形で入力してください。'; return; }
  if (state.hosts.some((h) => h.target === target)) { $('#host-error').textContent = 'この接続先は登録済みです。'; return; }
  state.hosts.push({ name: $('#h-name').value.trim() || target, target });
  $('#dlg-host').close(); save(); renderSide(); refreshHost(target);
};
document.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => b.closest('dialog').close(); });
$('#new').onclick = $('#new2').onclick = openNew;
$('#add-host').onclick = () => { $('#h-name').value = $('#h-target').value = $('#host-error').textContent = ''; $('#dlg-host').showModal(); };

/* ---------- まとめて指示 ---------- */
const castOff = new Set();
function drawTargets() {
  $('#cast-targets').replaceChildren(...state.panes.map((p) => {
    const cb = el('input', { type: 'checkbox', checked: !castOff.has(p.id), disabled: !views.get(p.id).running });
    cb.dataset.id = p.id;
    cb.onchange = () => (cb.checked ? castOff.delete(p.id) : castOff.add(p.id));
    return el('label', {}, cb, p.title);
  }));
}
function toggleCast() {
  const c = $('#cast');
  if (!state.panes.length) return;
  // IssueDeck の後ろに隠れている間は、開閉ではなく必ず表に出す
  if (!$('#deck').hidden) { closeDeck(); c.hidden = true; }
  c.hidden = !c.hidden; $('#cast-toggle').setAttribute('aria-pressed', !c.hidden);
  if (!c.hidden) { drawTargets(); $('#cast-text').focus(); }
}
$('#cast-toggle').onclick = toggleCast;
$('#cast-text').onkeydown = (e) => { if (e.key === 'Enter' && e.ctrlKey && !e.isComposing) { e.preventDefault(); $('#cast').requestSubmit(); } };
let castFiles = [];
function drawCastFiles() {
  $('#cast-files').replaceChildren(...castFiles.map((file) => el('span', { className: 'chip' }, file.name,
    el('button', { type: 'button', className: 'quiet', textContent: '×', title: `${file.name} を外す`, ariaLabel: `${file.name} を外す`,
      onclick: () => { castFiles = castFiles.filter((x) => x !== file); drawCastFiles(); } }))));
}
function addCastFiles(files) {
  $('#cast-error').textContent = files.some(tooBig) ? '20MB より大きいファイルは添付できません。' : '';
  castFiles.push(...files.filter((f) => !tooBig(f)));
  drawCastFiles();
}
let casting = false;
$('#cast').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('#cast-text').value.trim(), files = [...castFiles];
  if (casting || (!text && !files.length)) return;
  const targets = [...document.querySelectorAll('#cast-targets input:checked:not(:disabled)')].map((c) => views.get(c.dataset.id));
  if (!targets.length) return;
  casting = true; $('#cast button[type=submit]').disabled = true;
  $('#cast-error').textContent = '';
  try {
    // 添付は接続先ごとに保存する。どこかで失敗したら、二重送信にならないようどこにも送らない
    const paths = files.length ? await Promise.all(targets.map((v) => saveFiles(v.pane, files).catch((err) => { throw new Error(`${v.pane.title}: ${cleanErr(err)}`); }))) : [];
    targets.forEach((v, i) => {
      if (!v.running) return;
      // 貼り付けをまとめて受け取れない画面では、改行がそのまま実行になるので空白でつなぐ
      v.term.paste([text, paths[i]].filter(Boolean).join(v.term.modes.bracketedPasteMode ? '\n' : ' '));
      // 貼り付けの処理が終わる前の Enter は改行扱いになるCLIがあるため少し待つ
      setTimeout(() => { if (v.running) bridge.write(v.pane.id, '\r'); }, 250);
    });
    if ($('#cast-text').value.trim() === text) $('#cast-text').value = '';
    castFiles = castFiles.filter((f) => !files.includes(f)); drawCastFiles();
  } catch (err) { $('#cast-error').textContent = `送れませんでした。${cleanErr(err)}`; }
  casting = false; $('#cast button[type=submit]').disabled = false;
};

/* ---------- IssueDeck の枠 ----------
 * 中身は main 側の WebContentsView で、アプリの画面より手前に描かれる。
 * 枠（#deck-body）の位置と大きさを送って重ね、ダイアログを開いている間は隠す */
const deckRoot = () => String(state.issueDeckUrl || '').replace(/\/+$/, '');
function deckLayout() {
  const shown = !$('#deck').hidden && !document.querySelector('dialog[open]') && !$('#deck-msg').textContent;
  const r = $('#deck-body').getBoundingClientRect();
  bridge.deckLayout(shown ? { x: r.left, y: r.top, width: r.width, height: r.height } : null);
}
// issue を渡すとその Issue を開く。IssueDeck の場所が未設定なら先に聞く
async function openDeck(issue) {
  if (!deckRoot() && !(await askDeckUrl())) return;
  $('#deck-msg').textContent = '';
  $('#deck').hidden = false; document.body.classList.add('deck-open');
  try { await bridge.deckOpen(issue ? issueUrl(issue) : deckRoot()); } catch (e) { $('#deck-msg').textContent = cleanErr(e); }
  requestAnimationFrame(deckLayout);
}
function askDeckUrl() {
  const d = $('#dlg-deck');
  $('#d-url').value = state.issueDeckUrl || ''; $('#deck-error').textContent = '';
  d.returnValue = ''; d.showModal();
  return new Promise((r) => { d.onclose = () => r(d.returnValue === 'ok'); });
}
$('#dlg-deck form').onsubmit = (e) => {
  e.preventDefault();
  let u;
  try { u = new URL($('#d-url').value.trim()); } catch { u = null; }
  if (!u || !/^https?:$/.test(u.protocol)) { $('#deck-error').textContent = '「https://」から始まる URL を入力してください。'; return; }
  state.issueDeckUrl = u.origin + u.pathname.replace(/\/+$/, ''); save();
  for (const v of views.values()) v.cardKey = ''; // カードのリンクを描き直す
  $('#dlg-deck').close('ok');
};
function closeDeck() {
  $('#deck').hidden = true; document.body.classList.remove('deck-open'); deckLayout();
  // 答えてから閉じたなら、待ちが解けたかをすぐ確かめる
  for (const v of views.values()) if (v.pane.issue) v.polledAt = 0;
  const v = focused && views.get(focused);
  if (v) { requestAnimationFrame(() => refit(v)); v.term.focus(); }
}
const toggleDeck = () => ($('#deck').hidden ? openDeck() : closeDeck());
new ResizeObserver(deckLayout).observe($('#deck-body'));
window.addEventListener('resize', deckLayout);
new MutationObserver(deckLayout).observe(document.body, { subtree: true, attributeFilter: ['open'] });
bridge.onDeckUrl((u) => { $('#deck-url').textContent = u; $('#deck-url').title = u; });
bridge.onDeckError((m) => { $('#deck-msg').textContent = `開けませんでした: ${m}`; deckLayout(); });
$('#open-deck').onclick = () => openDeck();
$('#deck-close').onclick = closeDeck;
$('#deck-back').onclick = () => bridge.deckNav('back');
$('#deck-reload').onclick = () => { $('#deck-msg').textContent = ''; deckLayout(); bridge.deckNav('reload'); };
$('#deck-ext').onclick = () => bridge.deckNav('external');
$('#deck-where').onclick = async () => { if (await askDeckUrl()) openDeck(); };

/* ---------- コピーと貼り付け ---------- */
// 端末の中のプログラム（tmux のコピーなど）からのコピー（OSC 52）。クリップボードの読み取りには応じない
function copyFromTerm(data) {
  const b64 = data.slice(data.indexOf(';') + 1);
  if (b64 && b64 !== '?' && b64.length < 1 << 20) {
    try { bridge.copy(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))); } catch { /* 形式が違えば何もしない */ }
  }
  return true;
}
const viewAt = (node) => [...views.values()].find((v) => v.box.contains(node));
window.addEventListener('contextmenu', (e) => {
  e.preventDefault(); e.stopPropagation();
  const v = viewAt(e.target);
  if (v) {
    const { term } = v.reading || v;
    if (term.hasSelection()) return copySelection(term);
    if (v.reading) return;
    v.term.focus(); return bridge.paste();
  }
  const field = e.target.closest?.('textarea, input:not([type=radio]):not([type=checkbox])');
  if (field) {
    const sel = field.value.slice(field.selectionStart, field.selectionEnd);
    if (sel) return bridge.copy(sel);
    field.focus(); return bridge.paste();
  }
  const sel = String(getSelection());
  if (sel) bridge.copy(sel);
}, true);
// 画像やファイルの貼り付け。文字があるときは、これまでどおり文字として貼る
window.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (!files.length || e.clipboardData.getData('text/plain')) return;
  const v = viewAt(e.target), cast = $('#cast').contains(e.target);
  if (!v && !cast) return;
  e.preventDefault(); e.stopPropagation();
  if (v?.reading) return; // 履歴を読んでいる間は、画像・ファイルもエージェントへ送らない
  if (v) pasteFiles(v, files); else addCastFiles(files);
}, true);
const tooBig = (f) => f.size > 20 * 1024 * 1024;
async function saveFiles(pane, files) {
  const paths = [];
  for (const f of files) paths.push(await bridge.saveFile(pane, f.name, new Uint8Array(await f.arrayBuffer())));
  return paths.join(' ');
}
// brief: 時間がたったら消す
function toast(v, text, bad, brief = bad) {
  v.toast?.remove(); clearTimeout(v.toastTimer);
  if (!text) return;
  v.toast = el('p', { className: bad ? 'toast bad' : 'toast', textContent: text, role: bad ? 'alert' : 'status' });
  v.root.append(v.toast);
  if (brief) v.toastTimer = setTimeout(() => toast(v), 8000);
}
async function pasteFiles(v, files) {
  if (!v.running) return;
  if (files.some(tooBig)) return toast(v, '20MB より大きいファイルは貼り付けられません。', true);
  toast(v, '添付を保存しています…');
  try {
    const paths = await saveFiles(v.pane, files);
    toast(v);
    if (v.running && views.get(v.pane.id) === v) v.term.paste(`${paths} `);
  } catch (err) { toast(v, `貼り付けられませんでした: ${cleanErr(err)}`, true); }
}

/* ---------- 端末のリンクから開くファイル ---------- */
// 接続先の相対パスは "./…" のまま渡し、接続先がいまいるフォルダから数える（cd していても合うように）
const targetOf = (pane, raw) => fileTarget(raw, pane.place === 'ssh' ? '.' : pane.dir);
// 行 y（1始まり）にかかる画像のパス。折り返した行はつなげて探し、文字の位置を画面の列に戻す（全角は2列）
function pathLinks(pane, y, term) {
  const buf = term.buffer.active;
  let first = y - 1;
  while (first > 0 && buf.getLine(first)?.isWrapped) first--;
  let text = ''; const at = [];
  for (let row = first, line; (line = buf.getLine(row)) && (row === first || line.isWrapped); row++) {
    for (let x = 0; x < term.cols; x++) {
      const cell = line.getCell(x);
      if (!cell || !cell.getWidth()) continue;
      for (const ch of cell.getChars() || ' ') {
        for (let i = 0; i < ch.length; i++) at.push({ x: x + 1, end: x + cell.getWidth(), y: row + 1 });
        text += ch;
      }
    }
  }
  return findPaths(text).map((m) => {
    const from = at[m.start], to = at[m.start + m.text.length - 1], target = targetOf(pane, m.text);
    return { text: m.text, range: { start: { x: from.x, y: from.y }, end: { x: to.end, y: to.y } },
      activate: (e) => openLink(pane, m.text, e), hover: (e) => linkTip(pane, e, target), leave: () => linkTip(pane) };
  }).filter((l) => l.range.start.y <= y && l.range.end.y >= y);
}
// 表示の文字と行き先は違うことがあるので、押す前に行き先を出す
function linkTip(pane, e, text) {
  const v = views.get(pane.id); if (!v) return;
  v.tip?.remove(); v.tip = null;
  if (!text) return;
  v.tip = el('p', { className: 'link-tip', textContent: text });
  v.root.append(v.tip);
  const r = v.root.getBoundingClientRect();
  v.tip.style.left = `${Math.max(8, Math.min(e.clientX - r.left, r.width - v.tip.offsetWidth - 8))}px`;
  v.tip.style.top = `${Math.max(8, e.clientY - r.top + 18 + v.tip.offsetHeight > r.height ? e.clientY - r.top - v.tip.offsetHeight - 10 : e.clientY - r.top + 18)}px`;
}
function openLink(pane, raw, e) {
  if (e.button !== 0) return;
  linkTip(pane);
  if (/^https?:/i.test(raw)) return void window.open(raw);
  const target = targetOf(pane, raw);
  if (target) showFile(pane, target);
}
let shown = null; // 表示中のファイル { name, data }
const fileSize = (n) => (n < 1024 ? `${n}B` : n < 1048576 ? `${Math.round(n / 1024)}KB` : `${(n / 1048576).toFixed(1)}MB`);
async function showFile(pane, target) {
  const d = $('#dlg-file'), img = $('#file-img'), msg = $('#file-msg');
  const me = shown = {};
  const name = target.split(/[\\/]/).pop();
  const where = (path) => `${deviceOf(pane)}  ${path}`;
  $('#file-name').textContent = name; $('#file-where').textContent = where(target); $('#file-saved').textContent = '';
  img.hidden = true; img.removeAttribute('src'); msg.className = ''; msg.textContent = '読み込んでいます…';
  $('#file-save').hidden = true;
  if (!d.open) d.showModal();
  try {
    const { path, data } = await bridge.readFile(pane, target);
    if (shown !== me) return;
    Object.assign(me, { name, data });
    $('#file-where').textContent = `${where(path)}　${fileSize(data.length)}`;
    $('#file-save').hidden = false;
    const type = imageType(name), unreadable = () => { img.hidden = true; msg.textContent = 'このファイルは中身を表示できません。\n「保存」でパソコンに取り出せます。'; };
    if (!type) return unreadable();
    const reader = new FileReader();
    reader.onload = () => {
      if (shown !== me) return;
      img.onload = () => { msg.textContent = ''; img.hidden = false; if (img.naturalWidth) $('#file-where').textContent += `・${img.naturalWidth}×${img.naturalHeight}`; };
      img.onerror = unreadable;
      img.alt = name; img.src = reader.result;
    };
    reader.readAsDataURL(new Blob([data], { type }));
  } catch (err) {
    if (shown !== me) return;
    msg.className = 'bad'; msg.textContent = `開けませんでした。${cleanErr(err)}`;
  }
}
$('#file-save').onclick = async () => {
  const me = shown;
  try {
    const saved = await bridge.saveAs(me.name, me.data);
    if (saved && shown === me) $('#file-saved').textContent = `保存しました: ${saved}`;
  } catch (err) { if (shown === me) $('#file-saved').textContent = `保存できませんでした。${cleanErr(err)}`; }
};
$('#dlg-file').onclose = () => { shown = null; $('#file-img').removeAttribute('src'); };

/* ---------- 履歴を読むモード ----------
 * このPCの画面は、端末に残っている履歴をそのまま流す。接続先の画面は履歴が端末に残らないので、
 * 接続先から写しを取り、読むだけの端末を上に重ねる。
 * 読んでいる間は入力の焦点を下の帯（bar）に置き、キー・貼り付け・日本語入力をエージェントへ届かせない */
let heldKey = null; // 終わるのに使ったキー。押しっぱなしの続きがエージェントに届かないよう、離すまで捨てる
function toggleReading() {
  const v = focused && views.get(focused); if (!v) return;
  if (!$('#deck').hidden) closeDeck();
  if (v.reading) stopReading(v, true); else startReading(v);
}
async function startReading(v) {
  const where = el('span', { className: 'at' }); where.setAttribute('role', 'status');
  const bar = el('div', { className: 'reader', tabIndex: -1 }, el('b', { textContent: '履歴' }), where,
    el('span', { className: 'keys', textContent: 'j / k 行　Ctrl+D / U 半画面　gg / G 先頭・末尾　? 一覧' }),
    el('button', { textContent: '戻る（q）', onclick: () => stopReading(v, true) }));
  bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', '履歴を読んでいます。q で入力に戻ります');
  const ssh = v.pane.place === 'ssh';
  const r = v.reading = { term: v.term, bar, where, msg: ssh ? '読み込んでいます…' : '', prev: null, fit: null, box: null, watch: null };
  v.box.classList.add('reading'); v.box.append(bar); bar.focus();
  if (ssh) {
    const res = await bridge.history(v.pane.host, v.pane.tmux).catch((e) => ({ error: cleanErr(e) }));
    if (v.reading !== r) return;
    r.msg = res.error ? `履歴を読めませんでした。${res.error}` : res.full ? NO_HISTORY : '';
    if (r.msg) return drawReading(v);
    const { term, fit } = makeTerm(v.pane, { disableStdin: true, cursorInactiveStyle: 'none', scrollback: 10000 });
    const box = el('div', { className: 'term past' });
    v.box.insertBefore(box, bar);
    term.open(box); box.terminal = term;
    term.textarea.addEventListener('focus', () => { focusPane(v.pane.id, false); bar.focus(); });
    Object.assign(r, { term, fit, box });
    refit(v);
    term.write(res.lines.join('\r\n'));
  }
  r.watch = r.term.onRender(() => drawReading(v)); // 流れた・新しい出力が来た、のどちらでも描き直される
  drawReading(v);
}
const NO_HISTORY = 'この画面には、さかのぼれる履歴がありません';
function drawReading(v) {
  const r = v.reading; if (!r) return;
  const { type, baseY, viewportY } = r.term.buffer.active;
  const back = baseY - viewportY;
  // このPCの画面は帯が最後の行に重なるので、末尾にいる間だけ上へずらす（下が空いている画面では、先頭の行が隠れるだけなのでずらさない）
  const full = baseY > 0 || r.term.buffer.active.cursorY >= r.term.rows - 3;
  v.box.classList.toggle('at-end', v.pane.place !== 'ssh' && !back && full);
  const text = r.msg || (type === 'alternate' || !baseY ? NO_HISTORY : !back ? '末尾' : !viewportY ? '先頭' : `${back}行前`);
  if (r.where.textContent !== text) r.where.textContent = r.where.title = text;
}
// grab: 入力の焦点を必ず端末へ戻すか。人の操作以外で終わるときは、帯に焦点があったときだけ戻す
function stopReading(v, grab) {
  const r = v.reading; if (!r) return;
  const had = grab || r.bar.contains(document.activeElement);
  v.reading = null;
  r.watch?.dispose();
  if (r.box) { r.term.dispose(); r.box.remove(); } else v.term.scrollToBottom();
  r.bar.remove(); v.box.classList.remove('reading', 'at-end');
  if (had) v.term.focus();
}
function keyInReading(e, v) {
  const r = v.reading, act = readKey(e, r.prev);
  if (['Shift', 'Control'].includes(e.key)) return;
  r.prev = act;
  if (!act) return;
  e.preventDefault(); e.stopPropagation();
  if (act === 'exit') { heldKey = e.code; return stopReading(v, true); }
  if (act === 'help') return showKeys();
  if (act === 'copy') { if (r.term.hasSelection()) copySelection(r.term); return; }
  const n = readLines(act, r.term.rows);
  if (n) r.term.scrollLines(n);
  else if (act === 'top') r.term.scrollToTop();
  else if (act === 'bottom') r.term.scrollToBottom();
}

/* ---------- キー操作・表示設定 ---------- */
const showKeys = () => $('#dlg-keys').showModal();
$('#keys').onclick = showKeys;
// 閉じたあと、焦点が閉じた一覧の中に残るとキーが誰にも届かない。読んでいる最中は帯へ、そうでなければ端末へ戻す
$('#dlg-keys').addEventListener('close', () => {
  if (document.activeElement && $('#dlg-keys').contains(document.activeElement)) document.activeElement.blur();
  const v = focused && views.get(focused);
  if (v?.reading) v.reading.bar.focus();
});
function shortcut(e) {
  const act = !e.isComposing && appKey({ code: e.code, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey });
  if (!act) return false;
  runAppKey(act, e.repeat); return true;
}
// 何かを動かしたら true
function runAppKey(act, repeat) {
  const f = { new: openNew, cast: toggleCast, deck: toggleDeck, read: toggleReading, keys: showKeys }[act];
  if (f) { if (repeat) return false; f(); return true; } // 押しっぱなしで開閉を繰り返さない
  // 切り替えは開いているものだけを、右の一覧の並び順で
  const list = orderedPanes(), n = list.length, i = list.findIndex((p) => p.id === focused);
  const p = typeof act === 'number' ? list[act - 1] : list[(i + (act === 'prev' ? n - 1 : 1) + n) % n];
  if (!p) return false;
  focusPane(p.id); return true;
}
// IssueDeck の中で押されたもの。入力の行き先は枠に残っているので、動かしたときだけアプリに戻す
bridge.onAppKey((act, repeat) => { if (!document.querySelector('dialog[open]') && runAppKey(act, repeat)) bridge.focusApp(); });
window.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  if (e.repeat && e.code === heldKey) { e.preventDefault(); e.stopPropagation(); return; }
  heldKey = null;
  if (shortcut(e)) { e.preventDefault(); e.stopPropagation(); return; }
  const v = focused && views.get(focused);
  // 一覧を閉じた直後などで焦点がどこにも無い・ボタンに残っていても、読んでいる間のキーは帯へ。ほかの入力欄の文字入力は邪魔しない
  if (v?.reading && (v.box.contains(e.target) || !e.target.closest?.('input, textarea, select, [contenteditable]'))) keyInReading(e, v);
}, true);
window.addEventListener('keyup', (e) => { if (e.code === heldKey) heldKey = null; }, true);
function copySelection(term) { bridge.copy(term.getSelection()); term.clearSelection(); }
function keyInTerm(e, v) {
  if (e.type !== 'keydown') return !(e.key === 'Enter' && e.shiftKey);
  if (e.ctrlKey && !e.altKey && e.code === 'KeyC' && (e.shiftKey || v.term.hasSelection())) { if (v.term.hasSelection()) copySelection(v.term); e.preventDefault(); return false; }
  // 音声入力などがキー操作を代わりに送ると、e.code が空で届くので keyCode でも見る
  if (e.ctrlKey && !e.altKey && (e.code === 'KeyV' || (!e.code && e.keyCode === 86))) {
    // ブラウザ標準の貼り付けは Windows で効かないことがあるので、Shift の有無によらず自分で貼る。
    // preventDefault で標準の方を止めて、二重に貼らないようにする
    e.preventDefault(); bridge.paste(); return false;
  }
  // 続けて届くとエージェントが終了する。履歴の半画面送りと同じキーで押し間違えやすいので、AI の画面では送らない（文字の判定は xterm と同じ keyCode）
  if (e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && e.keyCode === 68 && isAgent(v)) {
    e.preventDefault();
    if (v.running) toast(v, 'Ctrl+D は、終了を防ぐため送りませんでした。止めるには「終了する」、履歴を読むには Ctrl+Shift+H を使ってください。', false, true);
    return false;
  }
  if (e.key === 'Enter' && e.shiftKey && !e.isComposing) { e.preventDefault(); if (v.running) bridge.write(v.pane.id, '\n'); return false; }
  return true;
}
function drawFont() { $('#font-size').textContent = state.fontSize; $('#font-sample').style.fontSize = `${state.fontSize}px`; }
function font(d) { state.fontSize = Math.min(24, Math.max(8, state.fontSize + d)); for (const v of views.values()) { v.term.options.fontSize = state.fontSize; if (v.reading) v.reading.term.options.fontSize = state.fontSize; refit(v); } drawFont(); save(); }
$('#font-down').onclick = () => font(-1);
$('#font-up').onclick = () => font(1);
function drawDeckPlace() {
  $('#set-deck-url').textContent = state.issueDeckUrl || '未設定';
  $('#set-deck').textContent = state.issueDeckUrl ? '変更' : '設定する';
}
$('#set-deck').onclick = async () => { if (await askDeckUrl()) drawDeckPlace(); };
$('#settings').onclick = () => { drawFont(); drawDeckPlace(); $('#dlg-settings').showModal(); };

/* 右一覧の幅を、境界のドラッグで変える */
const RIGHT_MIN = 220, RIGHT_MAX = 520;
function setRightWidth(w) { document.documentElement.style.setProperty('--right-w', `${Math.max(RIGHT_MIN, Math.min(RIGHT_MAX, w))}px`); }
$('#resizer').addEventListener('pointerdown', (e) => {
  const rz = e.currentTarget;
  e.preventDefault(); rz.setPointerCapture(e.pointerId); rz.classList.add('drag');
  const move = (ev) => {
    const w = Math.max(RIGHT_MIN, Math.min(RIGHT_MAX, window.innerWidth - ev.clientX - 3));
    setRightWidth(w); state.rightWidth = w;
    const v = focused && views.get(focused); if (v) refit(v);
  };
  const up = () => { rz.classList.remove('drag'); document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); save(); };
  document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
});

/* ---------- 更新 ---------- */
let version = '';
function drawUpdate(u) {
  const text = { checking: '確認しています…', latest: '最新です', error: '更新を確認できません', downloading: `取得中 ${u.percent || 0}%`, ready: '更新の準備ができました' }[u.state];
  $('#ver-name').textContent = `Agent Pit ${version}`;
  $('#ver-text').textContent = text || '';
  $('#ver-check').hidden = ['checking', 'downloading', 'ready'].includes(u.state);
  $('#update').hidden = u.state !== 'ready';
  $('#update').title = `再起動して${u.version}に更新`;
  $('#update').replaceChildren(el('span', { className: 'long', textContent: `再起動して${u.version}に` }), '更新');
}
bridge.onUpdate(drawUpdate);
$('#ver-check').onclick = () => bridge.checkUpdate();
$('#update').onclick = async () => {
  const n = [...views.values()].filter((v) => v.running && v.pane.place !== 'ssh').length;
  if (n && !(await confirmBox('再起動して更新しますか？', `このPCで動いているエージェント ${n}件は、作業中でも止まります。SSH接続先のエージェントは動き続けます。`, '再起動して更新'))) return;
  await bridge.save(state);
  bridge.installUpdate();
};

/* ---------- 起動 ---------- */
(async () => {
  const r = await bridge.load(); ({ home, workRoot, sep } = r); version = r.version; drawUpdate(r.update);
  if (r.data) state = { ...state, ...r.data };
  if (state.rightWidth) setRightWidth(state.rightWidth);
  // 端末は開いた時点の文字の幅を覚えるので、同梱フォントを読み込んでから作る
  await Promise.allSettled(['400', '700'].map((w) => document.fonts.load(`${w} 13px "UDEV Gothic"`)));
  for (const p of state.panes) mount(p);
  layout();
  if (state.panes.length) focusPane(orderedPanes()[0].id);
  await new Promise((f) => setTimeout(f, 100)); // 配置が決まってから端末サイズを測る
  for (const p of state.panes) start(p, !!p.started);
  for (const h of state.hosts) refreshHost(h.target);
  setInterval(tick, 700);
  setInterval(() => state.hosts.forEach((h) => refreshHost(h.target)), 30000);
})();
