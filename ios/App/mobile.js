'use strict';
// iPhone 版の、接続先で実行する手順と、その出力の読み取り（副作用なし）。
// iOS では JavaScriptCore で、テストでは node で読み込む。状態の判定と一覧の読み取りは Windows 版（src/）のものを使う
(function (root) {
  const spec = require('../../src/spec');
  const { AGENTS } = require('../../src/agents');
  const { classify, choices, confirmText, turnState, sessionRepo, modelLabel, originOf } = require('../../src/classify');
  const chat = require('./chat');

  const STATUS = { waiting: '確認待ち', busy: '作業中', ask: '指示待ち', idle: '待機中', failed: '失敗' };
  const PATHS = 'PATH=$PATH:/opt/homebrew/bin:/usr/local/bin';
  const NEED_TMUX = "command -v tmux >/dev/null 2>&1 || { echo '接続先に tmux が見つかりません。' >&2; exit 1; }";
  const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  // tmux の操作先。名前の検査は src/spec.js の TMUX_RE と同じ
  function target(name) {
    if (!/^[^:.\x00-\x1f'"]+$/.test(name || '')) throw new Error(`tmux のセッション名に使えない文字があります: ${name}`);
    return `'=${name}:'`;
  }

  /* ---------- 一覧 ---------- */
  const listScript = () => spec.LIST_SCRIPT;

  function describe(s) {
    const agent = !!(s.issue || s.model || s.topic);
    // PR は調べないので、手が止まっているエージェントは「指示待ち」
    const status = s.failed ? 'failed' : turnState(s.waits ? 'waiting' : classify(s.tail.join('\n')), { agent, pr: null });
    const repo = s.issue?.repo || s.repo || sessionRepo(s.name)?.repo || '';
    return {
      name: s.name, path: s.path, activity: s.activity, issue: s.issue || null, waits: !!s.waits, agent,
      title: s.issue ? `#${s.issue.number} ${s.issue.repo.split('/')[1]}` : s.topic || s.name,
      group: repo ? repo.split('/').pop() : 'その他',
      model: modelLabel(s.model), status, statusText: STATUS[status],
      // 「あなたの番」に出すもの。Windows 版と同じく、指示待ちは IssueDeck の Issue に限る
      todo: status === 'waiting' || (status === 'ask' && !!s.issue),
    };
  }
  const parseList = (out) => spec.parseSessions(out).map(describe);

  /* ---------- 画面 ---------- */
  const HISTORY_LINES = 500;
  // 会話表示で読む記録の長さ。画像などの長い base64 を落としてから末尾を取る
  const SCAN_BYTES = 4 * 1024 * 1024;
  // 落とした場所には印を残す（確認カードのコマンドや計画が、黙って欠けないように）。
  // 先の2つは、JSON の \n や \uXXXX の直後から始まる並び。エスケープごと消すと、その行が読めなくなる。
  // 区切りを # にするのは、[ ] の中に \\/ と書くと \\ まで対象になり、直後の \\n や \\" を消してしまうため。
  // 繰り返し回数は 255 まで（macOS の sed はそれを超えると失敗して、出力が空になる）
  const OMITTED = '（長いデータを省略）';
  const slimRule = (escape, min) => `-e 's#${escape}[A-Za-z0-9+/]\\{${min},\\}=*#${escape ? '\\1' : ''}${OMITTED}#g'`;
  const SLIM = `LC_ALL=C sed ${slimRule('\\(\\\\[bfnrt]\\)', 254)} ${slimRule('\\(\\\\u[0-9a-fA-F]\\{4\\}\\)', 250)} ${slimRule('', 255)}`;
  const tailSlim = (filter = '') => `tail -c ${SCAN_BYTES} "$f" ${filter}| ${SLIM} | tail -c ${spec.TRANSCRIPT_BYTES}`;

  // そのペインで動いている Codex（codex）か Gemini（agy）を探す。Claude Code から呼ばれたものは数えないよう、
  // 根に近いものから見て、先に claude があれば何も返さない。引数はペインの最初のプロセス
  const FIND_AGENT = `toban_agent() {
ps -A -o pid=,ppid=,comm= | awk -v r="$1" '{ p[$1] = $2; n = $3; sub(/.*\\//, "", n); c[$1] = n }
END { for (i in c) { if (c[i] != "claude" && c[i] != "codex" && c[i] != "agy") continue
j = i; for (d = 0; j > 1 && d < 32; d++) { if (j == r) { if (best == "" || d < min) { best = i; min = d } break } j = p[j] } }
if (best != "" && c[best] != "claude") print c[best], best }'
}`;

  // Codex は画面側のプロセスが記録を開いていないので、作業フォルダと開始時刻で探す。
  // 同じフォルダで Codex が2つ以上動いていると取り違えるので、そのときは読まない
  function codexScript(t) {
    return `w=$(tmux -u display-message -p -t ${t} '#{pane_current_path}' </dev/null)
since=$(tmux -u display-message -p -t ${t} '#{session_created}' </dev/null)
n=$(tmux -u list-panes -a -F '#{pane_pid} #{pane_current_path}' </dev/null | while read -r q d; do [ "$d" = "$w" ] && case $(toban_agent "$q") in (codex*) echo x ;; esac; done | grep -c x)
[ "$n" = 1 ] && f=$(ls -t "\${CODEX_HOME:-$HOME/.codex}"/sessions/*/*/*/rollout-*.jsonl 2>/dev/null | head -n 40 | while IFS= read -r x; do
m=$(stat -c %Y "$x" 2>/dev/null || stat -f %m "$x" 2>/dev/null); [ "\${m:-0}" -ge "\${since:-0}" ] || break
h=$(head -n 1 "$x" | head -c 4000)
case $h in (*'"originator":"codex_exec"'*|*'"subagent"'*) continue ;; esac
case $h in (*"\\"cwd\\":\\"$w\\""*) printf %s "$x"; break ;; esac
done)`;
  }

  // agy は会話ごとの印のファイルを開いたままにするので、プロセスから会話が分かる。複数あれば最初に作られたもの
  const GEMINI_SCRIPT = `a="$HOME/.gemini/antigravity-cli"
l=$({ ls -l /proc/"$pid"/fd 2>/dev/null || lsof -p "$pid" 2>/dev/null; } | sed -n 's#.*/presence/\\([0-9a-f-]\\{36\\}\\)\\.lock$#\\1#p' | while IFS= read -r i; do printf '%s\\n' "$a/presence/$i.lock"; done)
[ -n "$l" ] && i=$(printf '%s\\n' "$l" | tr '\\n' '\\0' | xargs -0 ls -tr 2>/dev/null | head -n 1) && i=\${i##*/} && f="$a/brain/\${i%.lock}/.system_generated/logs/transcript.jsonl"`;

  // 画面（いま見えている分と履歴）と、会話ログの末尾を1回で読む。nonce は区切りが画面の文字と重ならないようにする印。
  // chat なら、会話表示に使う記録の種類（と、Claude 以外はその中身）も読む
  function screenScript({ name, path, issue }, nonce, { chat: talk = false } = {}) {
    const t = target(name), mark = (k) => `printf '\\n%s\\n' '@@${nonce}${k}'`;
    const byDir = issue && path && !/[\x00-\x1f]/.test(path)
      ? `[ -n "$f" ] || [ -n "$kind" ] || f=$(ls -t "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/projects/"$(printf '%s' ${sq(path)} | sed 's/[^A-Za-z0-9]/-/g')"/*.jsonl 2>/dev/null | head -n 1)\n` : '';
    const detect = talk ? `${FIND_AGENT}
set -- $(toban_agent "$(tmux -u display-message -p -t ${t} '#{pane_pid}' </dev/null)")
kind=$1 pid=$2
` : 'kind=\n';
    const other = talk ? `${mark('C')}
case $kind in
codex)
${codexScript(t)}
echo codex
[ -n "$f" ] && ${tailSlim(`| LC_ALL=C grep -a -E '"type":"(item_completed|custom_tool_call|custom_tool_call_output|function_call|function_call_output|turn_aborted|task_complete)"' `)} ;;
agy)
${GEMINI_SCRIPT}
echo gemini
[ -f "$f" ] && ${tailSlim()} ;;
*) [ -n "$f" ] && echo claude ;;
esac
` : '';
    return `${PATHS}
${NEED_TMUX}
tmux -u capture-pane -p -J -t ${t} </dev/null || exit 1
${mark('H')}
tmux -u capture-pane -p -J -S -${HISTORY_LINES} -t ${t} </dev/null
${mark('L')}
${detect}f=
[ -n "$kind" ] || for c in "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}" "$HOME/.claude-deepseek"; do
r=$(ls -t "$c"/sessions/*.json 2>/dev/null | while IFS= read -r x; do grep -qF -- ${sq(`"tmux":"${name}:`)} "$x" && { printf %s "$x"; break; }; done)
[ -n "$r" ] || continue
i=$(sed -n 's/.*"sessionId":"\\([0-9a-f-]\\{36\\}\\)".*/\\1/p' "$r")
[ -n "$i" ] && f=$(ls -t "$c"/projects/*/"$i".jsonl 2>/dev/null | head -n 1)
[ -n "$f" ] && break
done
${byDir}[ -n "$f" ] && ${talk ? tailSlim() : `tail -c ${spec.TRANSCRIPT_BYTES} "$f"`}
${other}exit 0
`;
  }

  const trimLines = (s) => s.split('\n').map((l) => l.replace(/\s+$/, ''));
  const KIND = { plan: '計画の確認', question: '質問' };

  function detailOf(info) {
    if (info?.kind === 'plan') return info.plan;
    if (info?.kind === 'tool') return info.detail;
    if (info?.kind === 'question') {
      return info.questions.map((q) => [q.question, ...q.options.map((o) => `・${o.label}${o.description ? `　${o.description}` : ''}`)].join('\n')).join('\n\n');
    }
    return '';
  }

  // session は parseList の1件
  function parseScreen(out, nonce, session) {
    const [visible, rest = ''] = String(out).split(`\n@@${nonce}H\n`);
    const [history = '', tailed = ''] = rest.split(`\n@@${nonce}L\n`);
    // 会話表示で読んだときだけ、記録の区切りがある
    const [log, section] = tailed.split(`\n@@${nonce}C\n`);
    // Windows 版の tailText と同じく、見えている画面の空でない行を末尾から40行
    const tail = trimLines(visible).filter((l) => l.trim()).slice(-40).join('\n');
    const info = spec.pendingFromTranscript(log);
    // IssueDeck の計画・質問は、返事を待つあいだ端末に選択肢が出ない。会話ログで待ちを知る。
    // 一覧の印は開いたあと更新されないので、会話ログを読めないときにだけ使う
    const issueWaiting = !!session.issue && (log.trim() ? ['plan', 'question'].includes(info?.kind) || !!info?.waits : session.waits);
    const status = session.status === 'failed' ? 'failed' : turnState(issueWaiting ? 'waiting' : classify(tail), { agent: session.agent, pr: null });
    const waiting = status === 'waiting';
    let found = waiting ? choices(tail) : null;
    // 返事待ちの間は、本文の番号の並びをボタンにしないよう、選んでいる印の付いた並びだけを使う
    if (issueWaiting && !found?.cursor) found = null;
    const multi = (info?.kind === 'question' && info.questions.some((q) => q.multiSelect)) || !!found?.options.some((o) => /^\[[ x✔✓]?\]/i.test(o.label));
    if (multi) found = null;
    let note = '';
    if (waiting && !found) {
      note = multi ? '複数選ぶ質問は、パソコンで答えてください。'
        : issueWaiting ? 'IssueDeck の返事を待っています。IssueDeck で答えてください。'
          : '選択肢を読み取れません。画面を確認してください。';
    }
    const lines = trimLines(history);
    while (lines.length && !lines.at(-1)) lines.pop();
    return {
      chat: section === undefined ? null : chat.build(section, log, lines.join('\n')),
      history: lines.join('\n'), status, statusText: STATUS[status],
      question: found?.question || '', options: (found?.options || []).map(({ key, label }) => ({ key, label: /^\d+$/.test(key) ? `${key}. ${label}` : label })),
      // 押す前に画面が変わっていないかを比べる。画面に確認が無ければ空
      confirm: waiting ? confirmText(tail) : '',
      note,
      detailTitle: !waiting || !info ? '' : info.kind === 'tool' ? `${info.tool} の許可` : KIND[info.kind] || '確認待ち',
      detail: waiting ? detailOf(info) : '',
    };
  }

  /* ---------- 入力 ---------- */
  const PREPARE = (t) => `${PATHS}
${NEED_TMUX}
[ "$(tmux -u display-message -p -t ${t} '#{pane_in_mode}' </dev/null)" = 1 ] && tmux -u send-keys -t ${t} -X cancel`;

  // 文章は貼り付けとして入れてから Enter。貼り付けの印を偽れる制御文字は落とす
  function textScript(name, text) {
    const t = target(name), clean = String(text).replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
    if (!clean.trim()) throw new Error('送る文章がありません。');
    return `${PREPARE(t)}
printf %s ${sq(clean)} | tmux -u load-buffer -b toban-ios - || exit 1
tmux -u paste-buffer -p -d -b toban-ios -t ${t} || exit 1
sleep 0.3
tmux -u send-keys -t ${t} Enter
`;
  }
  // 画面のボタンからそのまま送るキー（tmux の名前）
  const KEYS = ['Up', 'Down', 'Left', 'Right', 'Enter', 'Space', 'Tab'];
  // key は 'Escape'、KEYS の1つ、選択肢の番号、'y\r' か 'n\r'
  function keyScript(name, key) {
    const t = target(name);
    if (key === 'Escape') return `${PREPARE(t)}\ntmux -u send-keys -t ${t} Escape\n`;
    // 直後に画面を読み直すので、描き直されるのを少し待つ
    if (KEYS.includes(key)) return `${PREPARE(t)}\ntmux -u send-keys -t ${t} ${key} || exit 1\nsleep 0.3\n`;
    const m = String(key).match(/^(\d{1,2}|[yn])(\r?)$/);
    if (!m) throw new Error('送れないキーです。');
    return `${PREPARE(t)}
tmux -u send-keys -t ${t} -l ${sq(m[1])} || exit 1
${m[2] ? `tmux -u send-keys -t ${t} Enter\n` : ''}`;
  }

  /* ---------- 終了する ---------- */
  // 手順は Windows 版の「終了する」と同じ。確認の文章は、始めた場所で変える
  const END_WARNING = {
    deck: 'IssueDeck の作業が途中で止まるかもしれません。',
    other: 'Pit の外で始めたものです。作業中の処理は中断されます。',
  };
  const endScript = (name) => spec.endSessionScript(name);
  const endMessage = (session, host) => END_WARNING[originOf({ name: session.name })] || `${host}で動いているエージェントを止めます。作業中の処理は中断されます。`;

  /* ---------- 新しく始める ---------- */
  // 選べる種類。src/agents.js のうち、起動コマンドが決まっているもの
  const agentList = () => Object.entries(AGENTS).filter(([, a]) => a.run).map(([id, a]) => {
    const list = (models = []) => models.map(([value, label]) => ({ value, label }));
    return { id, name: a.name, note: a.note || '', models: list(a.models), older: list(a.older), efforts: a.efforts };
  });

  const BAD_NAME = /[\\/:*?"<>|\x00-\x1f]|^[.-]|[. ]$/;
  // 追加画面の入力（mode は new / repo / dir）から、起動の手順と、開いた直後に出すセッションを作る。
  // 作業フォルダと tmux の名前は Windows 版（src/renderer.js）と同じ形。id が同じなら同じ名前になる
  function startPlan({ id, sessionId, agent, mode, name = '', repo = '', dir = '', model = '', effort = '' }) {
    const a = Object.hasOwn(AGENTS, agent) && AGENTS[agent];
    if (!a || !a.run) throw new Error('エージェントを選んでください。');
    if (!spec.UUID_RE.test(id)) throw new Error('IDが正しくありません。');
    const p = { agent, sessionId, model, effort, tmux: `toban-${agent}-${id.slice(0, 6)}` };
    let label = '', group = '';
    if (mode === 'new') {
      label = name.trim() || p.tmux;
      if (BAD_NAME.test(label) || label.length > 60) throw new Error('名前に使えない文字があります（\\ / : * ? " < > | と、先頭の . - は使えません）。');
      Object.assign(p, { dir: `~/agent-work/${label}`, prep: 'mkdir' });
    } else if (mode === 'repo') {
      const r = spec.repoOf(repo);
      if (!r) throw new Error('リポジトリを「owner/repo」か GitHub の URL で入力してください。');
      group = label = r.split('/')[1];
      Object.assign(p, { repo: r, dir: `~/apps/${label}-worktrees/toban-${id.slice(0, 8)}`, prep: 'worktree' });
    } else {
      p.dir = dir.trim() || '~';
      if (!/^(~(\/|$)|\/)/.test(p.dir) || /[\x00-\x1f]/.test(p.dir)) throw new Error('フォルダは / か ~/ で始まる形で入力してください。');
      label = p.dir.split('/').filter((x) => x && x !== '~').pop() || '';
    }
    if (a.api && /^~\/*$/.test(p.dir)) throw new Error(`${a.name} はホームフォルダでは動かせません。別のフォルダを選んでください。`);
    return {
      script: spec.remoteStartScript(p),
      session: {
        name: p.tmux, path: p.dir, activity: 0, issue: null, waits: false, agent: true,
        title: label ? `${label} · ${a.name}` : a.name, group: group || 'その他', model: modelLabel(model),
        status: 'idle', statusText: STATUS.idle, todo: false,
      },
    };
  }

  const repoScript = () => spec.REPO_LIST_SCRIPT;
  function parseRepoList(out) {
    if (out.includes('@@NOGH')) throw new Error('接続先に GitHub CLI（gh）を入れてログインすると、ここから選べます。');
    if (!out.includes('@@END')) throw new Error('一覧の取得が途中で切れました。');
    return spec.parseRepos(out).map((r) => r.name);
  }

  const api = { listScript, parseList, screenScript, parseScreen, textScript, keyScript, endScript, endMessage, sshError: spec.sshError, agentList, startPlan, repoScript, parseRepoList };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.toban = api;
})(typeof window !== 'undefined' ? window : globalThis);
