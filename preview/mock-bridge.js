'use strict';
// ブラウザで見た目を確認するための偽の bridge。実際のプロセスは起動しない。
// ?empty を付けると、何も開いていない画面になる
(() => {
  const empty = new URLSearchParams(location.search).has('empty');
  let onData = () => {}, onExit = () => {}, onUpdate = () => {};
  const d = '\x1b[2m', r = '\x1b[0m', c = '\x1b[36m', g = '\x1b[32m', b = '\x1b[1m';
  const intro = `${b}Claude Code${r} ${d}（見本）${r}\r\n\r\n`;
  const pane = (id, title, agent, place, dir, more) => ({ id, title, agent, place: place ? 'ssh' : 'local', host: place, dir, tmux: id, sessionId: id, ...more });
  const panes = [
    pane('wait', '予約サイト #12', 'claude', 'me@subpc', '~/apps/booking', { repo: 'example/booking', model: 'opus', effort: 'high', tmux: 'toban-claude-1a2b3c' }),
    pane('plan', '#56 blog', 'shell', 'me@subpc', '~/apps/blog-worktrees/issue-56', { attach: true, tmux: 'blog-issue-56', issue: { repo: 'example/blog', number: 56 } }),
    pane('merged', '#53 blog', 'shell', 'me@subpc', '~/apps/blog-worktrees/issue-53', { attach: true, tmux: 'blog-issue-53', issue: { repo: 'example/blog', number: 53 } }),
    pane('review', '#61 booking', 'shell', 'me@subpc', '~/apps/booking-worktrees/issue-61', { attach: true, tmux: 'booking-issue-61', issue: { repo: 'example/booking', number: 61 } }),
    pane('busy', 'tools · Claude Code', 'claude', 'me@subpc', '~/apps/tools', { repo: 'example/tools', tmux: 'toban-claude-4d5e6f' }),
    pane('done', 'booking · Codex', 'codex', '', 'D:\\work\\booking', { model: 'gpt-6.3-astra' }),
    pane('idle', 'tools · Gemini', 'gemini', '', 'D:\\work\\tools'),
    pane('deepseek', 'blog · DeepSeek', 'deepseek', 'me@subpc', '~/apps/blog', { repo: 'example/blog', model: 'deepseek-v4-pro', tmux: 'toban-deepseek-7a8b9c' }),
    pane('missing', 'docs · Gemini', 'gemini', 'me@subpc', '~/apps/docs', { repo: 'example/docs', tmux: 'toban-gemini-0d1e2f' }),
    pane('stop', '画像の一括変換', 'custom', '', 'D:\\work\\images'),
  ];
  const script = {
    wait: () => onData('wait', `${intro}> 予定の並び順を直して\r\n\r\n${g}●${r} 並び替えの処理を修正しました。テストを実行します。\r\n\r\n${c}Bash command${r}\r\n  pnpm test src/lib/sort.test.ts\r\n\r\nDo you want to proceed?\r\n${c}❯ 1. Yes${r}\r\n  2. No\r\n`),
    plan: () => onData('plan', `${intro}> #56 を計画から進めて\r\n\r\n${g}●${r} 計画をまとめました。\r\n\r\n${d}Running PreToolUse hook…${r}\r\n`),
    merged: () => onData('merged', `${intro}> #53 を実装して\r\n\r\n${g}●${r} 一覧にモデル名を表示するようにして、PR を作りました。\r\n  https://github.com/example/blog/pull/57\r\n\r\n> `),
    // 作業を終えたところを、まだ見ていない
    review: () => {
      onData('review', `${intro}> #61 を実装して\r\n\r\n• Working (8s • esc to interrupt)`);
      setTimeout(() => onData('review', `\r\x1b[K${g}●${r} CSVの列の並びを直して、PR を作りました。\r\n\r\n> `), 2000);
    },
    busy: () => {
      let t = 41;
      onData('busy', `${intro}> 一覧の余白を詰めて\r\n\r\n${g}●${r} 対象の部品を読んでいます\r\n  ${d}src/components/list.tsx${r}\r\n\r\n`);
      const draw = () => onData('busy', `\r\x1b[K${c}✻ Pondering… (${t++}s · ↓ 2.4k tokens · esc to interrupt)${r}`);
      draw(); setInterval(draw, 1000);
    },
    done: () => {
      onData('done', `> 12月分を集計して\r\n\r\n• Working (8s • esc to interrupt)`);
      setTimeout(() => onData('done', `\r\x1b[K• 12月分を集計し、summary.csv に保存しました。\r\n\r\n  食費      48,210円\r\n  光熱費    17,935円\r\n\r\n  \x1b]8;;file://pc/D:/work/booking/report/chart.svg\x1b\\\x1b[4;34mグラフを開く\x1b[0m\x1b]8;;\x1b\\　report/chart.svg\r\n\r\n› `), 2000);
    },
    idle: () => onData('idle', `${b}Gemini${r} ${d}（見本）${r}\r\n\r\n何をしますか？\r\n> `),
    deepseek: () => onData('deepseek', `${b}Claude Code${r} ${d}（見本・DeepSeek V4 Pro）${r}\r\n\r\n> `),
    // 接続先にコマンドが無いとき（src/spec.js の remoteRun が出す表示）
    missing: () => onData('missing', `bash: agy: command not found\r\n\r\nコマンドが見つかりません。${AGENTS.gemini.help}\r\nEnter キーを押すと閉じます。`),
    stop: () => { onData('stop', '120 / 340 件を変換しました\r\nエラー: 空き容量が足りません\r\n'); setTimeout(() => onExit('stop', 1), 300); },
  };
  // 確認待ちのカードに出す中身（会話ログから読んだ体）
  const pending = {
    wait: { kind: 'tool', tool: 'Bash', detail: 'pnpm test src/lib/sort.test.ts' },
    plan: { kind: 'plan', tool: 'ExitPlanMode', plan: '# 記事一覧のページ送り\n\n1. 一覧の取得を20件ずつに分ける\n2. 「もっと見る」ボタンを付ける\n3. 既存のテストに件数の確認を足す\n\n懸念: 下書きの記事を数えないようにする' },
  };
  const tail = { ask: ['Do you want to proceed?', '❯ 1. Yes'], run: ['✻ Pondering… (12s · ↓ 1k tokens)'], none: ['> '] };
  // 端末のリンクから開くファイルの見本（画像は架空の図）
  const chart = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" viewBox="0 0 600 400"><rect width="600" height="400" fill="#f4f1ea"/>'
    + [120, 190, 150, 260, 210, 300].map((h, i) => `<rect x="${50 + i * 88}" y="${350 - h}" width="56" height="${h}" fill="#5f8f74"/>`).join('') + '<rect x="30" y="350" width="540" height="3" fill="#39414e"/></svg>';
  const ago = (days) => new Date(Date.now() - days * 86400000).toISOString();
  const repos = [['example/booking', true, 0.1], ['example/tools', true, 1], ['example-team/shop', false, 3], ['example/blog', false, 6], ['example/docs', false, 9], ['example/dotfiles', false, 40]]
    .map(([name, priv, days]) => ({ name, private: priv, pushedAt: ago(days) }));
  window.bridge = {
    // Mac mini は「一覧を取れないとき」の見本
    listRepos: async (h) => (h === 'me@macmini' ? { reason: 'auth', error: 'To get started with GitHub CLI, please run:  gh auth login' } : { repos }),
    load: async () => ({
      home: 'C:\\Users\\me', workRoot: 'C:\\Users\\me\\agent-work', sep: '\\', version: '1.2.3', update: { state: empty ? 'latest' : 'ready', version: '1.3.0' },
      data: { hosts: [{ name: 'サブPC', target: 'me@subpc' }, { name: 'Mac mini', target: 'me@macmini' }], panes: empty ? [] : panes, stars: empty ? [] : ['me@subpc|booking-issue-61', 'me@subpc|tools-issue-80'], columns: 0, fontSize: 13, recent: [{ place: 'local', dir: 'D:\\work\\kakeibo' }], recentRepos: ['example/blog'], lastNew: { options: { claude: { model: 'opus', effort: 'high' } } }, issueDeckUrl: 'https://issuedeck.example.com' },
    }),
    readFile: async (_p, file) => ({ path: file, data: new TextEncoder().encode(chart) }), saveAs: async (name) => `C:\\Users\\me\\Downloads\\${name}`,
    save: async () => {}, resize() {}, copy() {}, paste() {},
    saveFile: async (_p, name) => `/tmp/agent-toban-paste/toban-paste-sample-${name}`, notify() {}, onFocusPane() {}, checkUpdate: () => onUpdate({ state: 'latest' }), installUpdate: async () => true,
    start: async (id) => { setTimeout(() => (script[id] || (() => onData(id, `${intro}> `)))(), 50); },
    write: (id, s) => onData(id, s.replace(/\r/g, '\r\n> ')),
    repoOf: async (dir) => ({ 'D:\\work\\booking': 'example/booking', 'D:\\work\\tools': 'example/tools' }[dir] || null),
    kill: async () => {}, pickDir: async () => 'D:\\work\\sample',
    pending: async (p) => pending[p.id] || null,
    model: async () => '',
    deckOpen: async () => {}, deckLayout() {}, deckNav() {}, onDeckUrl() {}, onDeckError() {}, onAppKey() {}, focusApp() {},
    endRemote: async () => ({}),
    // 別の端末へ移す（Codex と Gemini は移せない見本）
    moveCheck: async (p) => (['codex', 'gemini'].includes(p.agent) ? { error: `${AGENTS[p.agent].name} は、まだ別の端末へ移せません（移せるのは Claude Code だけです）。` }
      : { ok: true, moves: ['ここまでの会話', 'ブランチ issue-53', 'まだ push していないコミット 2件', 'コミットしていない変更 3件'], notes: ['Git が無視しているファイルは移りません: .env.local、node_modules/'] }),
    moveRun: async () => ({ dir: 'C:\\Users\\me\\agent-work\\repos\\blog-worktrees\\toban-1a2b3c4d', sessionId: 'moved', repo: 'example/blog' }), onMoveStep() {},
    // 接続先の画面の履歴（docs は、さかのぼれる履歴が無いとき）
    history: async (_h, name) => (name === 'toban-gemini-0d1e2f' ? { full: true, lines: [] } : { full: false, lines: [`${b}Claude Code${r} ${d}（見本）${r}`, '',
      ...Array.from({ length: 40 }, (_, i) => [`${g}●${r} 手順 ${i + 1}: 対象の部品を直しました`, `  ${d}src/components/part-${i + 1}.tsx${r}`, `  ${c}✓${r} テスト ${i + 3} 件が通りました`, '']).flat(), '> '] }),
    // 作業フォルダのPR（53 はマージ済み、61・80 は開いている）
    listPrs: async (_h, items) => items.map(({ dir }) => ({ ok: true, pr: { 'issue-53': { number: 57, state: 'merged' }, 'issue-61': { number: 62, state: 'open' }, 'issue-80': { number: 81, state: 'open' } }[dir.split('/').pop()] || null })),
    issueTitle: async (_h, i) => ({ 53: '一覧に使用中のモデル名を表示する', 61: 'CSVの列の並びを直す', 80: '一覧の余白を詰める', 82: '集計の単位を選べるようにする', 56: '記事一覧にページ送りを付ける', 78: 'CSVの取り込みで文字化けを直す' }[i.number] || null),
    listRemote: async (h) => (h === 'me@macmini' ? { error: 'connect to host macmini port 22: Connection timed out' } : { sessions: [
      { name: 'blog-issue-53', model: 'claude-opus-5-6', path: '~/apps/blog-worktrees/issue-53', issue: { repo: 'example/blog', number: 53 }, tail: tail.none }, { name: 'booking-issue-61', model: 'claude-opus-5-6', path: '~/apps/booking-worktrees/issue-61', issue: { repo: 'example/booking', number: 61 }, tail: tail.none },
      { name: 'tools-issue-80', model: 'claude-sonnet-5-6', path: '~/apps/tools-worktrees/issue-80', repo: 'example/tools', issue: { repo: 'example/tools', number: 80 }, tail: tail.none },
      // 計画の返事待ち。画面は作業中に見える
      { name: 'tools-issue-82', model: 'claude-opus-5-6', path: '~/apps/tools-worktrees/issue-82', repo: 'example/tools', issue: { repo: 'example/tools', number: 82 }, waits: true, tail: tail.run },
      { name: 'toban-deepseek-7a8b9c', path: '~/apps/blog', repo: 'example/blog', tail: tail.none }, { name: 'toban-gemini-0d1e2f', path: '~/apps/docs', repo: 'example/docs', tail: tail.none },
      { name: 'toban-claude-4d5e6f', model: 'claude-sonnet-5-6', path: '~/apps/tools', repo: 'example/tools', topic: '一覧の余白を詰める', tail: tail.run }, { name: 'toban-claude-1a2b3c', model: 'claude-opus-5-5', path: '~/apps/booking', repo: 'example/booking', tail: tail.ask },
      { name: 'blog-issue-56', model: 'claude-opus-5-5', path: '~/apps/blog-worktrees/issue-56', tail: tail.ask, issue: { repo: 'example/blog', number: 56 } }, { name: 'blog-release-review', path: '~/apps/blog', repo: 'example/blog', tail: tail.none }, { name: 'tools-issue-78', model: 'claude-haiku-5-5', path: '~/apps/tools-worktrees/issue-78', repo: 'example/tools', issue: { repo: 'example/tools', number: 78 }, tail: tail.run }, { name: 'toban-codex-9f21ab', path: '~/agent-work/20261201-101500', topic: '家計簿の集計を見直す', model: 'gpt-6.3-astra', tail: tail.none }, { name: 'scratch', path: '~', tail: tail.none }, { name: 'blog-plan-review-78', path: '~/apps/blog', repo: 'example/blog', failed: true, tail: tail.none }, { name: 'tools-release-review-90-0eb1b08ebe92', path: '~', tail: tail.none }, { name: 'blog-issue-78', path: '~/work/_session-blog', tail: tail.none }, { name: 'shop-issue-4', path: '~/work/_session-shop', tail: tail.run }, { name: 'blog-remote-k3m9', model: 'claude-sonnet-5-5', path: '~/apps/blog-worktrees/remote-k3m9', repo: 'example/blog', topic: '下書きの自動保存の間隔を見直してほしい', tail: tail.none }] }),
    onData: (f) => { onData = f; }, onExit: (f) => { onExit = f; }, onUpdate: (f) => { onUpdate = f; },
  };
})();
