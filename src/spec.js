'use strict';
// ペインの設定から、実際に起動するコマンドを組み立てる（副作用なし・単体テスト対象）
const HOST_RE = /^(?!-)[A-Za-z0-9._-]+(@[A-Za-z0-9._:-]+)?$/;
const TMUX_RE = /^[^:.\x00-\x1f'"]+$/;
const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// ssh の非ログインシェルでは Homebrew 等に PATH が通らないため補う
const TMUX = 'PATH=$PATH:/opt/homebrew/bin:/usr/local/bin tmux -u';

const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// "~" は引用符の中では展開されないので $HOME に置き換える
function remoteDir(dir) {
  const d = (dir || '~').trim();
  if (d === '~') return '$HOME';
  if (d.startsWith('~/')) return '$HOME/' + sq(d.slice(2));
  return sq(d);
}

function agentCommand(p, { resume = false } = {}) {
  const id = UUID_RE.test(p.sessionId || '') ? p.sessionId : null;
  switch (p.agent) {
    case 'claude':
      if (!id) return 'claude';
      return resume ? `claude --resume ${id}` : `claude --session-id ${id}`;
    case 'codex': return resume ? 'codex resume' : 'codex';
    case 'gemini': return resume ? 'gemini --resume latest' : 'gemini';
    case 'custom': {
      const c = (p.command || '').trim();
      if (!c || /[\r\n]/.test(c)) throw new Error('実行するコマンドを1行で入力してください。');
      return c;
    }
    case 'shell': return null;
    default: throw new Error(`不明なエージェントです: ${p.agent}`);
  }
}

function sshArgs(host) {
  if (!HOST_RE.test(host || '')) throw new Error(`接続先の形式が正しくありません: ${host || '(未入力)'}（例: user@100.64.0.1）`);
  return ['-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=10',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', host];
}

function buildLaunch(p, { platform = process.platform, resume = false } = {}) {
  const win = platform === 'win32';
  if (p.place === 'ssh') {
    const file = win ? 'ssh.exe' : 'ssh';
    if (!TMUX_RE.test(p.tmux || '')) throw new Error(`tmux のセッション名に使えない文字があります: ${p.tmux}`);
    let remote;
    if (p.attach) {
      remote = `${TMUX} attach-session -t ${sq('=' + p.tmux)}`;
    } else {
      const cmd = agentCommand(p);
      remote = `${TMUX} new-session -A -s ${sq(p.tmux)} -c ${remoteDir(p.dir)}`;
      // claude 等は ~/.local/bin にあり、対話ログインシェルでないと見つからないことがある
      if (cmd) remote += ' ' + sq(`exec $SHELL -lic ${sq(cmd)}`);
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

// 接続先の tmux セッション一覧と、それぞれの画面末尾を1回の ssh で取る。標準入力で sh に渡す
const LIST_SCRIPT = `PATH=$PATH:/opt/homebrew/bin:/usr/local/bin
command -v tmux >/dev/null 2>&1 || { echo '@@NOTMUX'; exit 0; }
tmux -u list-sessions -F '#{session_name}|#{session_activity}|#{session_path}' 2>/dev/null | while IFS= read -r l; do
printf '@@S|%s\\n' "$l"
tmux -u capture-pane -p -t "=\${l%%|*}:" </dev/null 2>/dev/null | grep -v '^[[:space:]]*$' | tail -n 15
done
echo '@@END'
`;

function parseSessions(out) {
  if (out.includes('@@NOTMUX')) throw new Error('接続先に tmux が入っていません。');
  if (!out.includes('@@END')) throw new Error('一覧の取得が途中で切れました。');
  const list = [];
  for (const line of out.split(/\r?\n/)) {
    if (line === '@@END') break;
    if (line.startsWith('@@S|')) {
      const [name, activity, ...path] = line.slice(4).split('|');
      list.push({ name, activity: Number(activity) || 0, path: path.join('|'), tail: [] });
    } else if (list.length) list[list.length - 1].tail.push(line);
  }
  return list;
}

// 原因の行（設定ファイルの行番号など）は最終行より前に出るので、末尾の数行をまとめて見せる
function sshError(stderr) {
  return (stderr || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^Warning: Permanently added/.test(l)).slice(-4).join('\n');
}

module.exports = { sshError, buildLaunch, agentCommand, sshArgs, remoteDir, parseSessions, LIST_SCRIPT };
