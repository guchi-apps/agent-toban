'use strict';
// 画面の末尾の文字から「確認待ち / 作業中 / それ以外」を推定する。各CLIの表示が変わったらここを直す
(function (root) {
  const WAITING = [
    /Do you want to /i, /Would you like to /i, /Do you trust /i,
    /\benter to (select|confirm|continue)\b/i, /\(y\/n\)|\[y\/n\]/i,
    /^\s*[│|]?\s*[❯›>●]\s*1[.)]\s/m,
  ];
  const BUSY = [
    /\besc to (interrupt|cancel)\b/i,
    /^\s*[✻✽✶✳✢·*]\s.+…/m,
    /…\s*\(\d+[hms]/,
    /^\s*[•◦]\s.+\(\d+[hms][^)]*[•·]/m,
  ];
  function classify(text) {
    if (WAITING.some((r) => r.test(text))) return 'waiting';
    if (BUSY.some((r) => r.test(text))) return 'busy';
    return 'idle';
  }
  // 画面に出ている選択肢を拾う。番号付きの並び（1. 2. …）か (y/n)。押すキーと見出しを返す
  const ITEM = /^\s*[│|]?\s*([❯›>●]\s*)?(\d{1,2})[.)]\s+(.*?)\s*[│|]?\s*$/;
  function choices(text) {
    const lines = String(text || '').split('\n');
    let start = -1;
    for (let i = lines.length - 1; i >= 0; i--) { const m = lines[i].match(ITEM); if (m && m[2] === '1') { start = i; break; } }
    if (start >= 0) {
      const options = [];
      // cursor は、選んでいる印（Claude Code の ❯、Codex の ›）が付いた並びか。> と ● は本文にも出るので含めない
      let cursor = false;
      for (let i = start; i < lines.length; i++) {
        const m = lines[i].match(ITEM);
        if (m && Number(m[2]) === options.length + 1 && m[3]) {
          options.push({ key: m[2], label: m[3], current: !!m[1] });
          cursor ||= /[❯›]/.test(m[1] || '');
        }
      }
      let question = '';
      for (let i = start - 1; i >= 0 && i >= start - 4; i--) {
        const l = lines[i].replace(/^[\s│|╭╰─]+|[\s│|╮╯─]+$/g, '');
        if (l) { question = l; break; }
      }
      if (options.length >= 2) return { question, options, cursor };
    }
    const yn = lines.map((l) => l.trim()).reverse().find((l) => /\(y\/n\)|\[y\/n\]/i.test(l));
    if (yn) return { question: yn, options: [{ key: 'y\r', label: 'はい (y)' }, { key: 'n\r', label: 'いいえ (n)' }] };
    return null;
  }
  // 確認が変わったかを比べるための、選択肢とその上の本文。下の行と、経過秒が動く作業中の表示は含めない
  const COUNTER = /\btool uses?\b|\d[\d.]*k? tokens\b/; // 裏で動く処理の件数表示
  function confirmText(text) {
    const lines = String(text || '').split('\n').filter((l) => !COUNTER.test(l) && !BUSY.some((r) => r.test(l)));
    const found = choices(lines.join('\n'));
    if (!found) return '';
    const num = (l) => l.match(ITEM)?.[2];
    let start = lines.findLastIndex((l) => num(l) === '1'), end = start, n = 1;
    for (let i = start + 1; start >= 0 && i < lines.length; i++) if (Number(num(lines[i])) === n + 1) { n++; end = i; }
    if (n < 2) start = end = lines.findLastIndex((l) => /\(y\/n\)|\[y\/n\]/i.test(l));
    // 画面は末尾40行を読むので、行の増減で上端がずれても同じ確認と分かるよう、上は30行までにする。
    // カーソルの移動と、実行中の行の点滅（● の有無）は無視する
    return lines.slice(Math.max(0, start - 30), end + 1).map((l) => l.replace(/^[\s│|]*[●○⏺]?\s*/, '').replace(/^[❯›>]\s*(?=\d)/, '')).join('\n');
  }
  // 端末のタイトルから、何をしている会話かを取り出す。Claude Code は「✳ 要約」（作業中は回る点字）の形で付ける。
  // 印の無いもの（PC名やシェルが付けるもの）と、中身の分からない名前（既定の名前・セッション名・"repo #番号"）は使わない
  function agentTitle(raw, name) {
    const t = String(raw || '').match(/^[✳\u2800-\u28ff]\s*(.+)$/)?.[1].trim();
    return !t || t === 'Claude Code' || t === name || /^[\w.-]+ #\d+$/.test(t) ? '' : t;
  }
  // モデルの識別子を画面に出す名前にする。"claude-opus-5-5" → "Claude Opus 5.5"、起動時の指定の "opus[1m]" → "Claude Opus"。
  // Claude 以外の名前はそのまま返す
  function modelLabel(id) {
    const s = String(id || '').replace(/\[[^\]]*\]$/, '');
    if (/^(fable|opus|sonnet|haiku)$/.test(s)) return `Claude ${s[0].toUpperCase()}${s.slice(1)}`;
    const m = s.match(/^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?$/) || s.match(/^claude-(\d)(?:-(\d))?-([a-z]+)(?:-\d{8})?$/);
    if (!m) return s;
    const [name, major, minor] = /^\d/.test(m[1]) ? [m[3], m[1], m[2]] : [m[1], m[2], m[3]];
    return `Claude ${name[0].toUpperCase()}${name.slice(1)} ${major}${minor ? `.${minor}` : ''}`;
  }
  // IssueDeck のセッション名は "<リポジトリ名>-<用途>-…"。作業フォルダからリポジトリが分からないときのまとめ先に使う。
  // 持ち主は名前に無いので、分かっている "owner/repo" が1つに決まればそれに合わせ、決まらなければ名前だけを返す。
  // ここで分かる issue は一覧の表示用。ペインには持たせない（共有フォルダの別の会話ログを読んでしまう）
  const SESSION = /^(.+?)-(?:issue-([1-9]\d{0,8})|remote-[a-z0-9]+|(?:code|plan)-review-\d+|review-fix-\d+|(?:codex-pr-review|release-verify|release-review)-\d+-[0-9a-f]+|release-fix-\d+-[\w-]+)$/;
  const safeName = (s) => s.replace(/[^A-Za-z0-9_-]/g, '-').toLowerCase(); // IssueDeck が名前を作るときの置き換え
  function sessionRepo(name, known = []) {
    const m = String(name || '').match(SESSION);
    if (!m) return null;
    const found = new Map(known.filter((r) => r && safeName(r.split('/').pop()) === m[1].toLowerCase()).map((r) => [r.toLowerCase(), r]));
    const full = found.size === 1 ? [...found.values()][0] : null;
    return { repo: full || m[1], issue: full && m[2] ? { repo: full, number: Number(m[2]) } : null };
  }
  // どこで始めたセッションか。'toban'（このアプリ）/ 'deck'（IssueDeck）/ 'other'。
  // x はペインか接続先のセッション。このPCのペインはこのアプリが起こしたもの。接続先は tmux の名前の付け方で見分ける
  const TOBAN = /^toban-[a-z]+-[0-9a-f]{6}$/;
  function originOf(x) {
    if (x.place && x.place !== 'ssh') return 'toban';
    const name = String((x.place ? x.tmux : x.name) || '');
    return TOBAN.test(name) ? 'toban' : SESSION.test(name) ? 'deck' : 'other';
  }
  // 手が止まっているとき（idle・done）に、一覧と見出しへ出す状態。それ以外は元の状態のまま返す。
  //   agent  AI のエージェントか（ただの端末は「待機中」のまま）
  //   pr     作業ブランチのPR { number, state: 'open' | 'merged' }。無ければ null、まだ調べていなければ undefined
  function turnState(status, { agent, pr } = {}) {
    if (status !== 'idle' && status !== 'done') return status;
    if (!agent || pr === undefined) return 'idle';
    return pr ? { open: 'review', merged: 'merged' }[pr.state] : 'ask';
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { turnState, classify, choices, confirmText, agentTitle, modelLabel, sessionRepo, originOf };
  else { root.originOf = originOf; root.sessionRepo = sessionRepo; root.turnState = turnState; root.modelLabel = modelLabel; root.classify = classify; root.choices = choices; root.confirmText = confirmText; root.agentTitle = agentTitle; }
})(typeof window !== 'undefined' ? window : globalThis);
