'use strict';
// ペインの設定から、実際に起動するコマンドを組み立てる（副作用なし・単体テスト対象）
const { agentTitle } = require('./classify');
const { AGENTS, usableModel } = require('./agents');
const HOST_RE = /^(?!-)[A-Za-z0-9._-]+(@[A-Za-z0-9._:-]+)?$/;
const TMUX_RE = /^[^:.\x00-\x1f'"]+$/;
const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// ssh の非ログインシェルでは Homebrew 等に PATH が通らないため補う
// 端末内のリンク（OSC 8）は、対応していると伝えないと tmux が落とす。-T の無い古い tmux には付けない
// このコマンドを読むのは接続先のログインシェル（fish などもある）なので、判定は sh に任せる。
// 引用符の中に ' と \ を書かない（シェルごとに解釈が違う）。末尾の "toban" は sh の $0 で、続く引数が tmux に渡る
const TMUX_PATH = 'PATH=$PATH:/opt/homebrew/bin:/usr/local/bin';
const TMUX = `sh -c '${TMUX_PATH}; tmux -T hyperlinks -V >/dev/null 2>&1 && exec tmux -u -Thyperlinks "$@"; exec tmux -u "$@"' toban`;

const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// "~" は引用符の中では展開されないので $HOME に置き換える
function remoteDir(dir) {
  const d = (dir || '~').trim();
  if (d === '~') return '$HOME';
  if (d.startsWith('~/')) return '$HOME/' + sq(d.slice(2));
  return sq(d);
}

// 追加するときに選んだモデルとエフォート。指定が無ければ何も付けず、CLI 側の設定に任せる
// モデル名は "opus[1m]" のような角かっこを含むことがあり、sh に展開されないよう引用符で囲む（cmd.exe でも通る）
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:\/@-]*(\[[A-Za-z0-9]+\])?$/;
const EFFORT_RE = /^[a-z]+$/;
function modelOf(p) {
  const model = usableModel(p.agent, p.model);
  if (model && !MODEL_RE.test(model)) throw new Error(`モデル名に使えない文字があります: ${model}`);
  return model;
}
function agentOptions(p) {
  const a = AGENTS[p.agent], model = modelOf(p);
  let out = '';
  if (model && !a.api) out += ` --model ${model.includes('[') ? `"${model}"` : model}`; // api のある種類は環境変数で渡す
  if (p.effort && a.effort) {
    if (!EFFORT_RE.test(p.effort)) throw new Error(`エフォートの指定が正しくありません: ${p.effort}`);
    out += a.effort(p.effort);
  }
  return out;
}

function agentCommand(p, { resume = false } = {}) {
  const a = Object.hasOwn(AGENTS, p.agent || '') ? AGENTS[p.agent] : null;
  if (!a) throw new Error(`不明なエージェントです: ${p.agent}`);
  if (a.run) return a.run({ id: UUID_RE.test(p.sessionId || '') ? p.sessionId : null, resume }) + agentOptions(p);
  if (p.agent === 'shell') return null;
  const c = (p.command || '').trim();
  if (!c || /[\r\n]/.test(c)) throw new Error('実行するコマンドを1行で入力してください。');
  return c;
}

/* ---------- 別の会社のモデルにつなぐ Claude Code ---------- */
// 個人の Claude の認証情報や設定を相手に送らないよう、認証の変数は外し、設定フォルダも分ける。
// ホームで動かすと ~/.claude が「作業フォルダの設定」として読まれて送られるので、ホームでの起動は断る
const API_UNSET = ['ANTHROPIC_API_KEY', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];
const apiError = {
  key: (a) => `環境変数 ${a.api.key} がありません。${a.name} の APIキーを設定してください。`,
  home: (a) => `${a.name} はホームフォルダでは動かせません（個人の Claude の設定が ${a.name} に送られるため）。別のフォルダを選んでください。`,
};
function apiVars(p) {
  const { url, model, small, window } = AGENTS[p.agent].api;
  const main = `${modelOf(p) || model}[1m]`; // [1m] は、Claude Code に100万トークンまで使えることを伝える印
  return {
    ANTHROPIC_BASE_URL: url, ANTHROPIC_MODEL: main, ANTHROPIC_DEFAULT_OPUS_MODEL: main, ANTHROPIC_DEFAULT_SONNET_MODEL: main,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: small, CLAUDE_CODE_SUBAGENT_MODEL: small, CLAUDE_CODE_EFFORT_LEVEL: 'max', CLAUDE_CODE_AUTO_COMPACT_WINDOW: window,
  };
}
// このPC用。起動するプロセスの環境変数を返す。cwd と home は実際のパス（リンクを解決したもの）
function localEnv(p, env, { cwd, home }, pathMod = require('node:path')) {
  const a = AGENTS[p.agent];
  if (!a?.api) return env;
  if (pathMod.relative(home, cwd) === '') throw new Error(apiError.home(a));
  if (!env[a.api.key]) throw new Error(`${apiError.key(a)}設定したら、アプリを開き直してください。`);
  // Windows の変数名は大文字と小文字を区別しない
  const kept = Object.entries(env).filter(([k]) => !API_UNSET.includes(k.toUpperCase()));
  return { ...Object.fromEntries(kept), ...apiVars(p), ANTHROPIC_AUTH_TOKEN: env[a.api.key], CLAUDE_CONFIG_DIR: pathMod.join(home, a.configDir) };
}
// 接続先用の同じ準備。sh で実行する。' と \ は書かない（REMOTE_RUN と同じ理由）
function apiScript(p, cmd) {
  const a = AGENTS[p.agent];
  return [
    `if [ "$(pwd -P)" = "$(cd && pwd -P)" ]; then echo "${apiError.home(a)}"; exit 1; fi`,
    `if [ -z "$${a.api.key}" ]; then echo "${apiError.key(a)}"; exit 1; fi`,
    `unset ${API_UNSET.join(' ')}`,
    `export ${Object.entries(apiVars(p)).map(([k, v]) => `${k}="${v}"`).join(' ')} ANTHROPIC_AUTH_TOKEN="$${a.api.key}" CLAUDE_CONFIG_DIR="$HOME/${a.configDir}"`,
    `exec ${cmd}`,
  ].join('; ');
}

// 接続先でエージェントを起動する。失敗してすぐ終わると tmux ごと画面が消えて理由が分からないので、その場合だけ表示を残す。
// claude 等は ~/.local/bin にあり、対話ログインシェルでないと見つからないことがある。環境変数もそこで読まれる。
// set -m は、終わったシェルから端末の操作を取り戻すため（無いと Enter を読めない）。代わりに Ctrl+Z で止まるようになるので、すぐ続きに戻す（145〜150 は止められた印）。
// fish なども読むのは引用符の中の1段だけにし、判定は sh で行う。引数: ログインシェルに渡すコマンド、見つからないときの案内、その中で動かす sh の手順
const REMOTE_RUN = [
  'export TOBAN_RUN="$3"; t=$(date +%s); [ -t 0 ] && set -m; "$SHELL" -lic "$1"; c=$?',
  'while [ $c -ge 145 ] && [ $c -le 150 ]; do fg >/dev/null 2>&1; c=$?; done',
  '[ $c = 0 ] && exit 0',
  '[ $c = 127 ] || { [ $c -lt 128 ] && [ $(($(date +%s) - t)) -lt 10 ]; } || exit $c',
  'echo; if [ $c = 127 ]; then echo "$2"; else echo "起動してすぐに終了しました（コード ${c}）。上の表示を確認してください。"; fi',
  'printf "%s" "Enter キーを押すと閉じます。"; read -r x; exit $c',
].join('; ');
function remoteRun(p, cmd) {
  const a = AGENTS[p.agent];
  const args = [a.api ? 'exec sh -c "$TOBAN_RUN"' : cmd, `コマンドが見つかりません。${a.help || 'コマンドの名前と、接続先に入っているかを確認してください。'}`, a.api ? apiScript(p, cmd) : ''];
  return `exec sh -c ${[REMOTE_RUN, 'toban', ...args].map(sq).join(' ')}`;
}

function sshArgs(host) {
  if (!HOST_RE.test(host || '')) throw new Error(`接続先の形式が正しくありません: ${host || '(未入力)'}（例: user@100.64.0.1）`);
  return ['-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=10',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', host];
}

// "owner/repo" か GitHub の URL を "owner/repo" にそろえる。使えない形なら null
function repoOf(s) {
  const m = String(s || '').trim().replace(/\.git$/, '').match(/^(?:https:\/\/github\.com\/)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/?$/);
  if (!m || /^\./.test(m[1]) || /^\./.test(m[2])) return null;
  return `${m[1]}/${m[2]}`;
}
const cloneUrl = (repo) => `https://github.com/${repo}.git`;

// 本体の origin がどのリポジトリを指すか。GitHub でないと分かる形は null
// SSH は ~/.ssh/config の別名（github-work:owner/repo など）を使えるので、ドットの無いホスト名と github.com-◯◯ も通す
function originRepo(url) {
  const u = String(url || '').trim().replace(/\/$/, '').replace(/\.git$/i, '');
  const https = u.match(/^https:\/\/(?:[^/@]*@)?github\.com\/(.+)$/i);
  if (https) return repoOf(https[1]);
  const ssh = u.match(/^ssh:\/\/(?:[^/@]*@)?([^/:]+)(?::\d+)?\/(.+)$/i) || (!u.includes('://') && u.match(/^(?:[^/@:]*@)?([^/:]+):(.+)$/));
  return ssh && /^(github\.com|ssh\.github\.com|github\.com-[^.]+|[^.]+)$/i.test(ssh[1]) ? repoOf(ssh[2]) : null;
}

// 同じ名前の本体に持ち主の違うリポジトリが入っていたら止める（GitHub は大文字小文字を区別しない）
const ORIGIN_HELP = '別のリポジトリを使うには、このフォルダを移してから起動してください（このフォルダから作った作業用コピーは使えなくなります）。';
function checkOrigin(url, repo, base) {
  if (originRepo(url)?.toLowerCase() === repo.toLowerCase()) return;
  const shown = String(url || '').trim().replace(/\/\/[^/@]*@/, '//') || 'なし'; // URL に埋め込まれた認証情報は出さない
  throw new Error(`本体のフォルダに、選んだものと違うリポジトリが入っています: ${base}\n選んだリポジトリ: ${repo}\n入っているもの（origin）: ${shown}\n${ORIGIN_HELP}`);
}

// 接続先用の同じ検査（originRepo と判定をそろえる）。引数: 本体の場所、選んだリポジトリ
const ORIGIN_CHECK_SH = [
  'toban_origin() { u=$(git -C "$1" config --get remote.origin.url 2>/dev/null)',
  `n=$(printf '%s' "$u" | tr 'A-Z' 'a-z'); n=\${n%/}; n=\${n%.git}; h=; r=`,
  'case $n in https://*) r=${n#https://}; h=${r%%/*}; h=${h#*@}; r=${r#*/}; [ "$h" = github.com ] || r= ;; *) case $n in ssh://*) r=${n#ssh://}; h=${r%%/*}; h=${h#*@}; h=${h%:*}; r=${r#*/} ;; *://*) ;; *:*) h=${n%%:*}; h=${h#*@}; r=${n#*:} ;; esac; case $h in github.com|ssh.github.com) ;; github.com-*) case ${h#github.com-} in *.*) r= ;; esac ;; *.*|*/*) r= ;; esac ;; esac',
  `[ "$r" = "$(printf '%s' "$2" | tr 'A-Z' 'a-z')" ] && return 0`,
  `u=$(printf '%s' "$u" | sed 's#//[^/@]*@#//#')`,
  `printf '%s\\n' "本体のフォルダに、選んだものと違うリポジトリが入っています: $1" "選んだリポジトリ: $2" "入っているもの（origin）: \${u:-なし}" ${sq(ORIGIN_HELP)}`,
  'return 1; }',
].join('; ');

// 作業フォルダの準備（初回だけ効く。フォルダがあれば何もしない）
// worktree の元になる本体は「<worktree の親>-worktrees」の "-worktrees" を除いた場所に置く
//   例: ~/apps/foo-worktrees/toban-1a2b3c4d の本体は ~/apps/foo（IssueDeck と同じ並び）
function worktreeSteps(p, base) {
  const repo = repoOf(p.repo);
  if (!repo) throw new Error(`リポジトリの形式が正しくありません: ${p.repo || '(未入力)'}（例: guchi-apps/agent-toban）`);
  return [
    { git: ['clone', cloneUrl(repo), base], unlessExists: '.git' },
    { git: ['-C', base, 'config', '--get', 'remote.origin.url'], originMustBe: repo },
    { git: ['-C', base, 'fetch', '-q', 'origin'] },
    { git: ['-C', base, 'remote', 'set-head', 'origin', '-a'], optional: true },
    { git: ['-C', base, 'worktree', 'add', '-q', '--detach', p.dir, 'origin/HEAD'] },
  ];
}
const worktreeBase = (dir, dirname) => {
  const parent = dirname(dir);
  if (!/-worktrees$/.test(parent)) throw new Error(`作業用コピーの置き場が想定と違います: ${dir}`);
  return parent.replace(/-worktrees$/, '');
};

// このPC用。main プロセスが順に実行する
function localPrep(p, pathMod = require('node:path')) {
  if (p.prep === 'mkdir') return [{ mkdir: p.dir }];
  if (p.prep === 'worktree') return worktreeSteps(p, worktreeBase(p.dir, pathMod.dirname));
  return [];
}

// SSH 接続先用。tmux を起こす前に同じ ssh の中で sh として実行する
function remotePrep(p) {
  if (!p.prep) return '';
  const dir = remoteDir(p.dir);
  if (p.prep === 'mkdir') return `mkdir -p ${dir}`;
  if (p.prep !== 'worktree') throw new Error(`不明な準備です: ${p.prep}`);
  const base = worktreeBase(p.dir, (d) => d.replace(/\/+[^/]*\/*$/, ''));
  const steps = worktreeSteps(p, '@@BASE').map((s) => {
    if (s.originMustBe) return `toban_origin ${remoteDir(base)} ${sq(s.originMustBe)}`;
    const cmd = 'git ' + s.git.map((a) => (a === '@@BASE' ? remoteDir(base) : a === p.dir ? dir : sq(a))).join(' ');
    if (s.unlessExists) return `{ [ -e ${remoteDir(base)}/${s.unlessExists} ] || ${cmd}; }`;
    return s.optional ? `{ ${cmd} >/dev/null 2>&1; true; }` : cmd;
  });
  return `PATH=$PATH:/opt/homebrew/bin:/usr/local/bin; ${ORIGIN_CHECK_SH}; if [ ! -e ${dir} ]; then echo 'リポジトリを準備しています…'; ${steps.join(' && ')} || { echo 'リポジトリの準備に失敗しました。上のメッセージを確認してください。'; false; }; fi`;
}

// p.resumed は、別の端末から移してきた会話。初めて開くときも続きから開く
function buildLaunch(p, { platform = process.platform, resume = false } = {}) {
  resume ||= !!p.resumed;
  const win = platform === 'win32';
  if (p.place === 'ssh') {
    const file = win ? 'ssh.exe' : 'ssh';
    if (!TMUX_RE.test(p.tmux || '')) throw new Error(`tmux のセッション名に使えない文字があります: ${p.tmux}`);
    let remote;
    // 一度存在を確かめたセッションは、つなぐだけにする（終わらせたエージェントが開き直しで立ち上がらないように）
    if (p.attach || p.seen) {
      remote = `${TMUX} attach-session -t ${sq('=' + p.tmux)}`;
    } else {
      const cmd = agentCommand(p, { resume: !!p.resumed });
      remote = `${TMUX} new-session -A -s ${sq(p.tmux)} -c ${remoteDir(p.dir)}`;
      if (cmd) remote += ' ' + sq(remoteRun(p, cmd));
      const prep = remotePrep(p);
      if (prep) remote = `${prep} && ${remote}`;
    }
    return { file, args: ['-t', ...sshArgs(p.host), remote] };
  }
  const cmd = agentCommand(p, { resume });
  if (win) {
    if (!cmd) return { file: 'powershell.exe', args: ['-NoLogo'] };
    // npm の .cmd と単体の .exe のどちらでも動くよう cmd.exe に解決させる
    return { file: 'cmd.exe', args: `/d /s /c "${cmd}"` };
  }
  return cmd ? { file: 'bash', args: ['-lc', cmd] } : { file: 'bash', args: ['-l'] };
}

// 画面を開かずに、接続先の tmux にエージェントを起こす（iPhone 版。標準入力で sh に渡す）。
// 準備（取得）は時間がかかるので tmux の中で行う。SSH が切れても続き、同じ名前でやり直しても二重に起動しない。
// -c はまだ無いフォルダでも渡す。一覧のまとめ先や会話ログは、セッションのフォルダ（session_path）から調べるため。
// tmux には sh -c を引数に分けて渡し、手順をログインシェルに解釈させない
function remoteStartScript(p) {
  if (!TMUX_RE.test(p.tmux || '')) throw new Error(`tmux のセッション名に使えない文字があります: ${p.tmux}`);
  const cmd = agentCommand(p), dir = remoteDir(p.dir), prep = remotePrep(p);
  const fail = (message) => `{ echo; ${message}printf %s ${sq('Enter キーを押すと閉じます。')}; read -r x; exit 1; }`;
  const steps = [
    prep && `{ ${prep}; } || ${fail('')}`,
    `cd ${dir} || ${fail(`echo ${sq('作業フォルダを開けません。')}; `)}`,
    remoteRun(p, cmd),
  ].filter(Boolean).join('\n');
  return `PATH=$PATH:/opt/homebrew/bin:/usr/local/bin
command -v tmux >/dev/null 2>&1 || { echo '接続先に tmux が見つかりません。' >&2; exit 1; }
tmux -u has-session -t ${sq('=' + p.tmux)} 2>/dev/null && exit 0
tmux -u new-session -d -s ${sq(p.tmux)} -c ${dir} sh -c ${sq(steps)} </dev/null
`;
}

// 自分が使える GitHub リポジトリの一覧を、GitHub CLI のログインで取る（このPCは引数で、接続先は sh で同じことをする）
const REPO_ENDPOINT = 'user/repos?per_page=100&sort=pushed';
const REPO_JQ = '.[] | select(.archived | not) | [.full_name, .private, .pushed_at] | @tsv';
const REPO_LIST_ARGS = ['api', '--paginate', REPO_ENDPOINT, '--jq', REPO_JQ];
const REPO_LIST_SCRIPT = `PATH=$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin
command -v gh >/dev/null 2>&1 || { echo '@@NOGH'; exit 0; }
gh ${REPO_LIST_ARGS.map(sq).join(' ')} </dev/null || exit
echo '@@END'
`;

// 1行 = "owner/repo<TAB>非公開か<TAB>最後に push した日時"。想定外の行は捨てる
function parseRepos(out) {
  const list = [];
  for (const line of String(out || '').split(/\r?\n/)) {
    const [name, priv, pushedAt] = line.split('\t');
    if (priv === undefined || repoOf(name) !== name) continue;
    list.push({ name, private: priv === 'true', pushedAt: pushedAt || '' });
  }
  return list;
}

const TRANSCRIPT_BYTES = 512 * 1024;

// 接続先の tmux セッション一覧と、それぞれの画面末尾を1回の ssh で取る。標準入力で sh に渡す。
// IssueDeck のリモートセッション（"<repo>-remote-…"）は名前を指定して起こすので要約が付かない。
// 代わりに会話ログから、最初の指示を含むはずの発話の行を渡す
const LIST_SCRIPT = `PATH=$PATH:/opt/homebrew/bin:/usr/local/bin
command -v tmux >/dev/null 2>&1 || { echo '@@NOTMUX'; exit 0; }
fmt='#{session_name}|#{session_activity}|#{session_path}'
if ! s=$(tmux -u list-sessions -F "$fmt" 2>/dev/null); then
# サーバーが動いていないだけなら0件。それ以外の失敗を0件にすると、開いている画面が閉じてしまう
m=$(tmux -u list-sessions -F "$fmt" 2>&1 >/dev/null)
case $m in *'no server running'*|*'no sessions'*|*'(No such file or directory)'*) s= ;; *) printf '@@ERR|%s\\n' "$m"; exit 0 ;; esac
fi
[ -n "$s" ] && printf '%s\\n' "$s" | while IFS= read -r l; do
printf '@@S|%s\\n' "$l"
printf '@@D|%s\\n' "$(tmux -u display-message -p -t "=\${l%%|*}:" '#{pane_dead}:#{pane_dead_status}' </dev/null 2>/dev/null)"
p=\${l#*|}; p=\${p#*|}; printf '@@O|%s\\n' "$(git -C "$p" config --get remote.origin.url 2>/dev/null)"
printf '@@T|%s\\n' "$(tmux -u display-message -p -t "=\${l%%|*}:" '#{pane_title}' </dev/null 2>/dev/null)"
case \${l%%|*} in *-remote-*)
d=$(printf '%s' "$p" | sed 's/[^A-Za-z0-9]/-/g')
f=$(ls -t "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/projects/"$d"/*.jsonl 2>/dev/null | head -n 1)
[ -n "$f" ] && grep -F '"type":"user"' "$f" | grep -v '"tool_use_id"' | head -n 5 | cut -c1-65536 | sed 's/^/@@P|/' ;;
esac
# Claude Code が使っているモデル。セッション名から会話を引き、本体の最後の応答を読む
c=\${CLAUDE_CONFIG_DIR:-$HOME/.claude}
f=
r=$(ls -t "$c"/sessions/*.json 2>/dev/null | while IFS= read -r x; do grep -qF -- "\\"tmux\\":\\"\${l%%|*}:" "$x" && { printf %s "$x"; break; }; done)
if [ -n "$r" ]; then
i=$(sed -n 's/.*"sessionId":"\\([0-9a-f-]\\{36\\}\\)".*/\\1/p' "$r")
f=$(ls -t "$c"/projects/*/"$i".jsonl 2>/dev/null | head -n 1)
[ -n "$i" ] && [ -n "$f" ] && printf '@@M|%s\\n' "$(tail -c ${TRANSCRIPT_BYTES} "$f" | LC_ALL=C grep -a -v '"isSidechain":true' | LC_ALL=C sed -n 's/.*"message":{"model":"\\([^"<]*\\)".*/\\1/p' | tail -n 1)"
fi
# 計画・質問に答えていないか。IssueDeck のセッションは返事を待つあいだ画面に選択肢が出ないので、会話ログで知る
[ -n "$f" ] || case \${l%%|*} in *-issue-*) f=$(ls -t "$c"/projects/"$(printf '%s' "$p" | sed 's/[^A-Za-z0-9]/-/g')"/*.jsonl 2>/dev/null | head -n 1) ;; esac
if [ -n "$f" ]; then
i=$(tail -c ${TRANSCRIPT_BYTES} "$f" | LC_ALL=C grep -a -o '"type":"tool_use","id":"[^"]*","name":"\\(ExitPlanMode\\|AskUserQuestion\\)"' | tail -n 1 | cut -d '"' -f 8)
[ -n "$i" ] && ! tail -c ${TRANSCRIPT_BYTES} "$f" | LC_ALL=C grep -a -qF "\\"tool_use_id\\":\\"$i\\"" && echo '@@W|'
fi
tmux -u capture-pane -p -t "=\${l%%|*}:" </dev/null 2>/dev/null | grep -v '^[[:space:]]*$' | tail -n 15
done
echo '@@END'
`;

// 接続先のセッションを終了する（標準入力で sh に渡す）。もう無ければ成功扱い。
// tmux が見つからないときは、止まったと誤解させないよう失敗にする
function endSessionScript(name) {
  if (!TMUX_RE.test(name || '')) throw new Error(`tmux のセッション名に使えない文字があります: ${name}`);
  const t = sq('=' + name);
  return `PATH=$PATH:/opt/homebrew/bin:/usr/local/bin
command -v tmux >/dev/null 2>&1 || { echo '接続先に tmux が見つかりません。' >&2; exit 1; }
tmux -u has-session -t ${t} 2>/dev/null || exit 0
tmux -u kill-session -t ${t}
`;
}

// 接続先の画面の履歴を読む（標準入力で sh に渡す）。読むだけで、tmux の設定にも、開いている画面にも触らない。
// 1行目が全画面表示のプログラムを開いているか（0 / 1）、続きが色付きの履歴といまの画面
const HISTORY_LINES = 8000;
function historyScript(name) {
  if (!TMUX_RE.test(name || '')) throw new Error(`tmux のセッション名に使えない文字があります: ${name}`);
  const t = sq(`=${name}:`);
  return `PATH=$PATH:/opt/homebrew/bin:/usr/local/bin
command -v tmux >/dev/null 2>&1 || { echo '接続先に tmux が見つかりません。' >&2; exit 1; }
a=$(tmux -u display-message -p -t ${t} '#{alternate_on}' </dev/null) || exit 1
printf '%s\\n' "$a"
tmux -u capture-pane -p -e -S -${HISTORY_LINES} -t ${t} </dev/null
`;
}
// 末尾の空行は、最後まで流したときに何も無い画面にならないよう落とす
function parseHistory(out) {
  const [full, ...lines] = String(out).split('\n');
  while (lines.length && !lines.at(-1).replace(/\x1b\[[\d;:]*m/g, '').trim()) lines.pop();
  return { full: full.trim() === '1', lines };
}

// IssueDeck が起こしたセッション（tmux 名が "<repo>-issue-<番号>"）なら、どの Issue かを返す。
// owner は tmux の名前に無いので、作業フォルダの origin から取る
function issueOf(name, originUrl) {
  const n = String(name || '').match(/-issue-([1-9]\d{0,8})$/);
  const repo = githubRepo(originUrl);
  return n && repo ? { repo, number: Number(n[1]) } : null;
}

// git の origin が GitHub なら "owner/repo"。それ以外は null
function githubRepo(originUrl) {
  const m = String(originUrl || '').trim().match(/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
  return (m && repoOf(m[1])) || null;
}

// issue-deck が自動で動かすレビューの tmux 名。失敗したものは、原因を読めるように画面が残る
const REVIEW_RE = /-(?:(?:plan|code)-review-\d+|(?:release-review|release-verify|codex-pr-review)-\d+-[0-9a-f]{12}|release-fix-\d+-[\w-]{1,8})$/;

function parseSessions(out) {
  if (out.includes('@@NOTMUX')) throw new Error('接続先に tmux が入っていません。');
  const failed = out.match(/^@@ERR\|(.*)$/m);
  if (failed) throw new Error(`接続先のセッションを確認できません: ${failed[1]}`);
  if (!out.includes('@@END')) throw new Error('一覧の取得が途中で切れました。');
  const list = [];
  for (const line of out.split(/\r?\n/)) {
    if (line === '@@END') break;
    if (line.startsWith('@@S|')) {
      const [name, activity, ...path] = line.slice(4).split('|');
      list.push({ name, activity: Number(activity) || 0, path: path.join('|'), tail: [] });
    } else if (line.startsWith('@@D|') && list.length && !list[list.length - 1].tail.length) {
      // "終了済みか:終了コード"。シグナルで止まると終了コードは空になる
      const s = list[list.length - 1], [dead, code] = line.slice(4).split(':');
      if (dead === '1' && code !== '0' && REVIEW_RE.test(s.name)) s.failed = true;
    } else if (line.startsWith('@@O|') && list.length) {
      const s = list[list.length - 1];
      const repo = githubRepo(line.slice(4)), issue = issueOf(s.name, line.slice(4));
      if (repo) s.repo = repo;
      if (issue) s.issue = issue;
    } else if (line.startsWith('@@T|') && list.length && !list[list.length - 1].tail.length) {
      const s = list[list.length - 1], topic = agentTitle(line.slice(4), s.name);
      if (topic) s.topic = topic;
    } else if (line.startsWith('@@M|') && list.length && !list[list.length - 1].tail.length) {
      if (line.length > 4) list[list.length - 1].model = line.slice(4);
    } else if (line === '@@W|' && list.length && !list[list.length - 1].tail.length) {
      if (list[list.length - 1].issue) list[list.length - 1].waits = true;
    } else if (line.startsWith('@@P|') && list.length && !list[list.length - 1].tail.length) {
      const s = list[list.length - 1], topic = s.topic || promptTitle(line.slice(4));
      if (topic) s.topic = topic;
    } else if (list.length) list[list.length - 1].tail.push(line);
  }
  return list;
}

// 会話ログの1行が利用者の発話なら、その1行目を返す。コマンドの記録や中断の印は指示ではないので使わない
function promptTitle(line) {
  let o; try { o = JSON.parse(line); } catch { return ''; }
  if (o?.type !== 'user' || o.isMeta || o.isCompactSummary) return '';
  const c = o.message?.content;
  const text = (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '').trim();
  if (/^(<|\[Request interrupted|Caveat:)/.test(text)) return '';
  return (text.split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean) || '').slice(0, 120);
}

// Issue の見出しを、接続先の GitHub CLI で読む（標準入力で sh に渡す）
function issueTitleScript({ repo, number } = {}) {
  const r = repoOf(repo);
  if (!r || r !== repo || !Number.isInteger(number) || number < 1) throw new Error('Issue の指定が正しくありません。');
  return `PATH=$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin\ngh api ${sq(`repos/${r}/issues/${number}`)} --jq .title </dev/null\n`;
}

/* ---------- 作業ブランチのPR ---------- */
// 常設のブランチは、公開用のPRを拾ってしまうので調べない（既定のブランチも除く）
const FIXED_BRANCHES = ['main', 'master', 'develop'];
const PR_JQ = '.[] | [.number, .state, (.merged_at != null), .head.sha] | @tsv';
const prArgs = (repo, branch) => ['api', '-X', 'GET', `repos/${repo}/pulls`, '-f', 'state=all', '-f', `head=${repo.split('/')[0]}:${branch}`, '-f', 'per_page=20', '--jq', PR_JQ];
// rows は新しい順。開いているPRを優先し、無ければマージ済みのもの。
// マージのあとに手元で進んだ（ahead）なら、そのPRはもう今の作業を表さない
function choosePr(rows) {
  const open = rows.find((r) => r.state === 'open'), hit = open || rows.find((r) => r.merged && !r.ahead);
  return hit ? { number: hit.number, state: open ? 'open' : 'merged' } : null;
}
function parsePrRow(line) {
  const [number, state, merged, sha] = line.split('\t');
  return /^\d+$/.test(number) && sha ? { number: Number(number), state, merged: merged === 'true', sha } : null;
}
// 接続先の作業フォルダ（items: [{ dir, repo }]）のPRをまとめて調べる（標準入力で sh に渡す）。
// 調べ終えたものだけ @@E を出す。gh の失敗は「PRなし」と区別し、画面側は前の結果を残す
function prScript(items) {
  const calls = items.map(({ dir, repo }, i) => {
    if (repoOf(repo) !== repo || !dir || /[\x00-\x1f]/.test(dir)) throw new Error('PR を調べるフォルダの指定が正しくありません。');
    return `( pr ${i} ${remoteDir(dir)} ${sq(repo)} )`;
  });
  return `PATH=$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin
pr() {
cd "$2" 2>/dev/null && b=$(git symbolic-ref -q --short HEAD 2>/dev/null) || { echo "@@E|$1"; return; }
case $b in ${FIXED_BRANCHES.join('|')}) echo "@@E|$1"; return ;; esac
[ "origin/$b" = "$(git rev-parse --abbrev-ref origin/HEAD 2>/dev/null)" ] && { echo "@@E|$1"; return; }
o=$(gh api -X GET "repos/$3/pulls" -f state=all -f "head=\${3%%/*}:$b" -f per_page=20 --jq ${sq(PR_JQ)} </dev/null 2>/dev/null) || return
printf '%s\\n' "$o" | while IFS= read -r l; do
[ -n "$l" ] || continue
h=\${l##*[!0-9a-f]}; a=
git cat-file -e "$h^{commit}" 2>/dev/null && ! git merge-base --is-ancestor HEAD "$h" 2>/dev/null && a=ahead
printf '@@R|%s|%s|%s\\n' "$1" "$a" "$l"
done
echo "@@E|$1"
}
${calls.join('\n')}
exit 0
`;
}
// 結果は items と同じ並び。ok でないものは調べられなかった
function parsePrs(out, count) {
  const list = Array.from({ length: count }, () => ({ ok: false, rows: [] }));
  for (const line of String(out || '').split(/\r?\n/)) {
    const m = line.match(/^@@([RE])\|(\d+)(?:\|(ahead)?\|(.*))?$/), at = m && list[Number(m[2])];
    if (!at) continue;
    if (m[1] === 'E') at.ok = true;
    else { const r = parsePrRow(m[4] || ''); if (r) at.rows.push({ ...r, ahead: !!m[3] }); }
  }
  return list.map(({ ok, rows }) => (ok ? { ok, pr: choosePr(rows) } : { ok }));
}

// 原因の行（設定ファイルの行番号など）は最終行より前に出るので、末尾の数行をまとめて見せる
function sshError(stderr) {
  return (stderr || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^Warning: Permanently added/.test(l)).slice(-4).join('\n');
}

// Claude Code の会話ログ（jsonl の末尾）から、まだ結果の返っていないツール呼び出しを取り出す。
// 2件以上あると端末がどれを確認しているか分からないので、内容は返さない（waits は計画・質問が混じるか）。
// 形式は非公開なので、読めない行や想定外の形は黙って飛ばす（カードが出ないだけで端末では答えられる）
function pendingFromTranscript(text) {
  const done = new Set(), calls = [];
  for (const line of String(text || '').split('\n')) {
    let o; try { o = JSON.parse(line); } catch { continue; }
    const c = o?.message?.content;
    if (!Array.isArray(c)) continue;
    for (const b of c) {
      if (b?.type === 'tool_result' && b.tool_use_id) done.add(b.tool_use_id);
      else if (o.type === 'assistant' && b?.type === 'tool_use' && b.id) calls.push(b);
    }
  }
  const open = calls.filter((b) => !done.has(b.id));
  if (open.length > 1) return { kind: 'multiple', waits: open.some((b) => b.name === 'ExitPlanMode' || b.name === 'AskUserQuestion') };
  const t = open[0];
  if (!t) return null;
  const i = t.input && typeof t.input === 'object' ? t.input : {};
  const str = (v) => (typeof v === 'string' ? v : '');
  if (t.name === 'ExitPlanMode') return str(i.plan) ? { kind: 'plan', tool: t.name, plan: i.plan } : null;
  if (t.name === 'AskUserQuestion' && Array.isArray(i.questions)) {
    const questions = i.questions.filter((q) => q && str(q.question)).map((q) => ({
      question: q.question, header: str(q.header), multiSelect: !!q.multiSelect,
      options: (Array.isArray(q.options) ? q.options : []).map((o) => ({ label: str(o?.label), description: str(o?.description) })).filter((o) => o.label),
    }));
    return questions.length ? { kind: 'question', tool: t.name, questions } : null;
  }
  const detail = str(i.command) || str(i.file_path) || str(i.url) || str(i.pattern) || str(i.description) || str(i.prompt);
  return { kind: 'tool', tool: String(t.name || ''), detail: detail.slice(0, 2000) };
}

// 会話ログの末尾から、最後に応答したモデルを返す（サブエージェントの応答と、CLI が自分で作った行は除く）
function transcriptModel(text) {
  const lines = String(text || '').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    let o; try { o = JSON.parse(lines[i]); } catch { continue; }
    const m = o?.type === 'assistant' && !o.isSidechain && o.message?.model;
    if (typeof m === 'string' && m && !m.startsWith('<')) return m;
  }
  return '';
}

// 接続先で、会話ログの末尾を出す（標準入力で sh に渡す）。
// セッションIDが分かればそのファイル、分からなければ（IssueDeck が起こしたセッション）作業フォルダの最新のもの。
// Claude Code はフォルダごとの置き場の名前を、パスの英数字以外を "-" に置き換えて作る
function transcriptScript({ sessionId, dir, configDir } = {}) {
  const root = configDir ? `"$HOME/${configDir}"/projects` : '"${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/projects';
  let find;
  if (sessionId) {
    if (!UUID_RE.test(sessionId)) throw new Error('セッションIDが正しくありません。');
    find = `f=$(ls -t ${root}/*/${sessionId}.jsonl 2>/dev/null | head -n 1)`;
  } else {
    if (!dir || /[\x00-\x1f]/.test(dir)) throw new Error('作業フォルダが正しくありません。');
    find = `d=$(printf '%s' ${remoteDir(dir)} | sed 's/[^A-Za-z0-9]/-/g')\nf=$(ls -t ${root}/"$d"/*.jsonl 2>/dev/null | head -n 1)`;
  }
  return `${find}\n[ -n "$f" ] && tail -c ${TRANSCRIPT_BYTES} "$f"\nexit 0\n`;
}

/* ---------- 貼り付けた画像・ファイルの保存 ---------- */
// このアプリが作ったファイルだけを消せるよう、名前は必ず PASTE_PREFIX で始める。
// パスをそのまま端末へ貼るので、空白や記号は名前に残さない
const PASTE_PREFIX = 'toban-paste-';
const PASTE_NAME_RE = /^toban-paste-[A-Za-z0-9_-]+(\.[A-Za-z0-9]+)?$/;
const PASTE_MAX_BYTES = 20 * 1024 * 1024;
const PASTE_KEEP_DAYS = 7;
function pasteName(original, unique) {
  const m = String(original || '').match(/^(.*?)(?:\.([A-Za-z0-9]{1,10}))?$/s);
  const stem = m[1].replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return `${PASTE_PREFIX}${unique}${stem ? `-${stem}` : ''}${m[2] ? `.${m[2].toLowerCase()}` : ''}`;
}
// 接続先で標準入力の中身を保存し、できたファイルの絶対パスを出すコマンド
function remoteSaveCommand(name) {
  if (!PASTE_NAME_RE.test(name)) throw new Error(`保存するファイル名が正しくありません: ${name}`);
  const script = `umask 077; d="$HOME/.cache/agent-toban"; mkdir -p "$d" || exit 1; find "$d" -type f -name '${PASTE_PREFIX}*' -mtime +${PASTE_KEEP_DAYS} -exec rm -f {} + 2>/dev/null; cat > "$d/${name}" && printf %s "$d/${name}"`;
  return `sh -c ${sq(script)}`;
}
const quotePath = (p) => (/\s/.test(p) ? `"${p}"` : p);

// 同時に動かす数を max までに抑える。超えた分は順番を待つ。run は Promise を返す関数
function limiter(max) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= max || !queue.length) return;
    active++;
    const { run, resolve, reject } = queue.shift();
    new Promise((r) => r(run())).then(resolve, reject).finally(() => { active--; next(); });
  };
  return (run) => new Promise((resolve, reject) => { queue.push({ run, resolve, reject }); next(); });
}

/* ---------- 端末のリンクから開くファイル ---------- */
const FILE_MAX_BYTES = 50 * 1024 * 1024;
// 接続先のファイルを標準出力へ出すスクリプト（標準入力で sh に渡す。パスを接続先のログインシェルに解釈させない）。1行目が絶対パス、続きが中身。
// path は links.js の fileTarget を通した、絶対パス・"~/…"・"./…"。"./…" は tmux のペインが今いるフォルダから数え、
// 分からなければ起動したフォルダ（dir）から。終了コード: 2 = 無い（探したパスを stderr に出す）、3 = 大きすぎる、4 = 読めない
function remoteReadCommand(path, { tmux, dir } = {}) {
  if (!/^(~(\/|$)|\.?\/)/.test(path || '') || /[\x00-\x1f]/.test(path)) throw new Error(`開けないパスです: ${path}`);
  let find = `f=${remoteDir(path)}`;
  if (path.startsWith('./')) {
    const now = TMUX_RE.test(tmux || '') ? `b=$(${TMUX_PATH} tmux -u display-message -p -t ${sq(`=${tmux}:`)} '#{pane_current_path}' 2>/dev/null); ` : '';
    find = `${now}[ -n "$b" ] || b=${remoteDir(dir)}; f="$b"/${sq(path.slice(2))}`;
  }
  const script = `${find}; [ -f "$f" ] || { printf %s "$f" >&2; exit 2; }; [ -r "$f" ] || exit 4; [ "$(wc -c < "$f")" -le ${FILE_MAX_BYTES} ] || exit 3; printf '%s\\n' "$f"; cat "$f"`;
  return `${script}\n`;
}

module.exports = { sq, worktreeSteps, historyScript, parseHistory, HISTORY_LINES, FIXED_BRANCHES, prArgs, parsePrRow, choosePr, prScript, parsePrs, localEnv, transcriptModel, limiter, remoteReadCommand, FILE_MAX_BYTES, promptTitle, issueTitleScript, endSessionScript, pasteName, remoteSaveCommand, quotePath, PASTE_PREFIX, PASTE_MAX_BYTES, PASTE_KEEP_DAYS, originRepo, checkOrigin, parseRepos, REPO_LIST_ARGS, REPO_LIST_SCRIPT, issueOf, githubRepo, pendingFromTranscript, transcriptScript, TRANSCRIPT_BYTES, UUID_RE, sshError, buildLaunch, localPrep, remotePrep, repoOf, agentCommand, sshArgs, remoteDir, parseSessions, LIST_SCRIPT, remoteStartScript };
