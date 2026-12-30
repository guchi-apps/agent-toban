'use strict';
// 動いている Claude Code を、会話と作業フォルダごと別の端末へ移す。
// このPCと接続先の違いは「場所」（localPlace / sshPlace）に閉じ込め、手順は1つにする。
// 順番: 移し先に作業フォルダを用意 → 元が変わっていないことを確認 → 元を止める → 会話を写す。
// 元を止める前に失敗したら、元はそのまま動き続ける。GitHub へは何も送らない
const { execFile } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { AGENTS } = require('./agents');
const { sshArgs, sshError, sq, UUID_RE, repoOf, originRepo, checkOrigin, worktreeSteps, endSessionScript, limiter } = require('./spec');

const MAX = 1 << 30;
const MINUTES = 60000;
const PATH_SH = 'PATH=$PATH:/opt/homebrew/bin:/usr/local/bin';
// 認証を聞かれて止まらないように。書きかけを写すコミットは手元にしか残らないので、名前は固定でよい
const GIT_ENV = { GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 'Agent Pit', GIT_AUTHOR_EMAIL: 'agent-pit@localhost', GIT_COMMITTER_NAME: 'Agent Pit', GIT_COMMITTER_EMAIL: 'agent-pit@localhost' };
// 会話の置き場の名前。Claude Code と同じく、パスの英数字以外を "-" にする
const projectName = (dir) => dir.replace(/[^A-Za-z0-9]/g, '-');

function run(file, args, { input, timeout = 10 * MINUTES, ...opts } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { windowsHide: true, encoding: 'buffer', maxBuffer: MAX, timeout, ...opts }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      const text = sshError(stderr.toString()) || (err.killed ? '時間内に終わりませんでした。' : typeof err.code === 'number' ? `処理が失敗しました（コード ${err.code}）。` : err.message); // err.message は手順の全文を含む
      reject(Object.assign(new Error(text), { code: err.code, stdout }));
    });
    child.stdin.on('error', () => {}); // 起動の失敗時の EPIPE。原因は上で伝える
    child.stdin.end(input);
  });
}

/* ---------- 場所 ---------- */
function localPlace({ workRoot, home = os.homedir(), env = process.env, platform = process.platform }) {
  const win = platform === 'win32', config = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), projects = path.join(config, 'projects');
  const logs = (id) => (fs.existsSync(projects) ? fs.readdirSync(projects) : []).map((d) => path.join(projects, d)).filter((d) => fs.existsSync(path.join(d, `${id}.jsonl`)));
  const stage = (key) => path.join(config, `agent-pit-move-${key}`);
  const mtime = (d, id) => fs.statSync(path.join(d, `${id}.jsonl`)).mtimeMs;
  return {
    ssh: false,
    async base(name) { return path.join(workRoot, 'repos', name); },
    async git(dir, args, { env: more } = {}) {
      return run('git', ['-C', dir, ...args], { env: { ...env, ...GIT_ENV, ...more } })
        .catch((e) => { throw e.code === 'ENOENT' ? new Error('git が見つかりません。') : e; });
    },
    async clone(args) { return run('git', args, { env: { ...env, ...GIT_ENV } }); },
    async exists(p) { return fs.existsSync(p); },
    async mkdir(p) { fs.mkdirSync(p, { recursive: true }); },
    async write(p, data) { fs.writeFileSync(p, data, { mode: 0o600 }); },
    async rm(p) { fs.rmSync(p, { force: true }); },
    async real(p) { return fs.realpathSync(p); },
    // 接続先のパスは "/" 区切り。続きの位置だけを足す
    join: (dir, sub) => (sub ? path.join(dir, ...sub.split('/')) : dir),
    shown: async (p) => p,
    async claude() {
      const cmd = 'claude --version && claude auth status';
      const opts = { env, cwd: home, timeout: 30000 };
      return String(await (win ? run('cmd.exe', `/d /s /c "${cmd}"`.split(' '), { ...opts, windowsVerbatimArguments: true }) : run('bash', ['-lc', cmd], opts)).catch((e) => e.stdout || ''));
    },
    async sessions() {
      const dir = path.join(config, 'sessions'), list = [];
      for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
        if (!f.endsWith('.json')) continue;
        try { const s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); if (await this.alive(s.pid)) list.push(s); } catch { /* 書きかけや、読めない形のもの */ }
      }
      return list;
    },
    async alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } },
    async pack(id) {
      const dir = logs(id).sort((a, b) => mtime(b, id) - mtime(a, id))[0];
      if (!dir) throw new Error('会話の記録が見つかりません。');
      return run('tar', ['-cf', '-', `${id}.jsonl`, ...(fs.existsSync(path.join(dir, id)) ? [id] : [])], { cwd: dir });
    },
    // 送られてきた会話を仮の置き場に入れる。いまある会話の記録には触らない
    async receive(id, key, data) {
      const dir = stage(key);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      await run('tar', ['-xf', '-'], { cwd: dir, input: data });
      if (!fs.existsSync(path.join(dir, `${id}.jsonl`))) throw new Error('会話の記録を書き込めませんでした。');
    },
    // 仮の置き場から、作業フォルダ cwd の会話として置く。
    // 前に移したときの古い写しがあると、同じ会話が2つになる。置けてから、消さずに名前を変える
    async adopt(id, key, cwd) {
      const dir = path.join(projects, projectName(cwd)), old = logs(id).filter((d) => d !== dir);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (fs.existsSync(path.join(stage(key), id))) fs.renameSync(path.join(stage(key), id), path.join(dir, id));
      fs.renameSync(path.join(stage(key), `${id}.jsonl`), path.join(dir, `${id}.jsonl`));
      for (const d of old) try { fs.renameSync(path.join(d, `${id}.jsonl`), path.join(d, `${id}.jsonl.old-${Date.now()}`)); } catch { /* 新しい方は置けているので続ける */ }
    },
    async discard(key) { fs.rmSync(stage(key), { recursive: true, force: true }); },
  };
}

function sshPlace(host, { ssh }) {
  const slot = limiter(3); // 一度につなぎすぎると、接続先に断られる
  // パスを接続先のログインシェルに解釈させないよう、手順は sh に渡す。データが無ければ標準入力で、あれば引数で渡す
  const sh = (script, input, timeout) => {
    const text = `${PATH_SH}\n${script}\n`, args = ['-T', '-o', 'BatchMode=yes', ...sshArgs(host)];
    return slot(() => (input ? run(ssh, [...args, `sh -c ${sq(text)}`], { input, timeout }) : run(ssh, [...args, 'sh -s'], { input: text, timeout })));
  };
  const vars = (o) => Object.entries(o).map(([k, v]) => `${k}=${sq(v)}`).join(' ');
  const git = (args, env) => sh(`${vars({ ...GIT_ENV, ...env })} git ${args.map(sq).join(' ')} </dev/null`);
  const CONFIG = 'c=${CLAUDE_CONFIG_DIR:-$HOME/.claude}';
  let home;
  const homeDir = () => (home ||= sh('printf %s "$HOME"').then(String).catch((e) => { home = null; throw e; }));
  const stage = (key) => { if (!/^[0-9a-z]+$/.test(key)) throw new Error('移動の番号が正しくありません。'); return `agent-pit-move-${key}`; };
  const checkId = (id) => { if (!UUID_RE.test(id)) throw new Error('会話のIDが正しくありません。'); };
  return {
    ssh: true,
    async base(name) { return `${await homeDir()}/apps/${name}`; },
    git: (dir, args, { env } = {}) => git(['-C', dir, ...args], env),
    clone: (args) => git(args),
    exists: (p) => sh(`[ -e ${sq(p)} ] && echo 1; :`).then((o) => o.length > 0),
    mkdir: (p) => sh(`mkdir -p ${sq(p)}`),
    write: (p, data) => sh(`umask 077; cat > ${sq(p)}`, data),
    rm: (p) => sh(`rm -f ${sq(p)}`),
    real: async (p) => {
      const d = p === '~' ? await homeDir() : p.startsWith('~/') ? `${await homeDir()}/${p.slice(2)}` : p;
      return String(await sh(`cd ${sq(d)} && pwd -P`)).replace(/\n$/, '');
    },
    join: (dir, sub) => (sub ? `${dir}/${sub}` : dir),
    shown: async (p) => { const h = await homeDir(); return p.startsWith(`${h}/`) ? `~/${p.slice(h.length + 1)}` : p; },
    // claude は対話ログインシェルでないと見つからないことがある（spec.js の REMOTE_RUN と同じ理由）
    claude: async () => String(await sh('"$SHELL" -lic "claude --version && claude auth status" </dev/null 2>/dev/null', null, 40000).catch((e) => { if (e.code === 255) throw e; return e.stdout || ''; })),
    sessions: async () => String(await sh(`${CONFIG}
for x in "$c"/sessions/*.json; do
p=$(sed -n 's/.*"pid": *\\([0-9][0-9]*\\).*/\\1/p' "$x" 2>/dev/null | head -n 1)
[ -n "$p" ] && kill -0 "$p" 2>/dev/null && { tr -d '\\n' < "$x"; echo; }
done; :`)).split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }),
    alive: async (pid) => String(await sh(`kill -0 ${Number(pid)} 2>/dev/null && echo 1; :`)).trim() === '1',
    end: (name) => sh(endSessionScript(name)),
    tmux: async () => String(await sh('command -v tmux >/dev/null 2>&1 && echo 1; :')).trim() === '1', // 移した先で起動するのに要る
    pack: (id) => {
      checkId(id);
      return sh(`${CONFIG}
f=$(ls -t "$c"/projects/*/${id}.jsonl 2>/dev/null | head -n 1)
[ -n "$f" ] || { echo '会話の記録が見つかりません。' >&2; exit 1; }
cd "$(dirname "$f")" || exit 1
s=; [ -d ${id} ] && s=${id}
COPYFILE_DISABLE=1 tar -cf - ${id}.jsonl $s`);
    },
    receive: (id, key, data) => {
      checkId(id);
      return sh(`${CONFIG}
umask 077; d="$c"/${stage(key)}; mkdir -p "$d" && cd "$d" && tar -xf - && [ -e ${id}.jsonl ]`, data);
    },
    adopt: (id, key, cwd) => {
      checkId(id);
      return sh(`${CONFIG}
umask 077; s="$c"/${stage(key)}; d="$c/projects/${projectName(cwd)}"; mkdir -p "$d" || exit 1
[ ! -e "$s"/${id} ] || mv "$s"/${id} "$d"/${id} || exit 1
mv "$s"/${id}.jsonl "$d"/${id}.jsonl || exit 1
for f in "$c"/projects/*/${id}.jsonl; do [ -e "$f" ] && [ "$(dirname "$f")" != "$d" ] && mv "$f" "$f.old-$(date +%s)"; done; :`);
    },
    discard: (key) => sh(`${CONFIG}\nrm -rf "$c"/${stage(key)}`),
  };
}

/* ---------- 調べる ---------- */
const text = async (p) => String(await p).trim();
const tryText = (p) => text(p).catch(() => '');
const ok = (p) => p.then(() => true, () => false);

// 画面で動いている会話を1つに決める。決められなければ null（取り違えるくらいなら移さない）
function findSession(list, pane, cwd) {
  const live = list.filter((s) => UUID_RE.test(s.sessionId || '') && s.cwd && (!s.kind || s.kind === 'interactive'));
  let hit;
  if (pane.place === 'ssh') hit = live.filter((s) => String(s.tmux || '').startsWith(`${pane.tmux}:`));
  else {
    // 途中で会話を変えると、起動したときのIDとは違ってくる。そのときは作業フォルダで決める
    hit = live.filter((s) => s.sessionId === pane.sessionId);
    if (!hit.length) hit = live.filter((s) => s.cwd === cwd);
  }
  return hit.length === 1 ? hit[0] : null;
}

// 移せない理由。種類だけで分かるもの
function kindError(pane) {
  const a = AGENTS[pane.agent];
  if (a?.run && !a.move) return `${a.name} は、まだ別の端末へ移せません（移せるのは Claude Code だけです）。`;
  // このPCの会話は作業フォルダでも探すので、何が動いているか分からない画面では、別の会話を取り違える
  return pane.place !== 'ssh' && !a?.move ? 'このPCの「ターミナル」「その他」の画面は移せません（移せるのは Claude Code の画面だけです）。' : '';
}

const refuse = (message) => { throw new Error(message); };

// 移す元の状態。会話と、Git の作業フォルダ
async function inspect(src, pane) {
  const kind = kindError(pane);
  if (kind) refuse(kind);
  const s = findSession(await src.sessions(), pane, pane.place === 'ssh' ? null : await src.real(pane.dir || os.homedir()));
  if (!s) refuse('この画面で動いている Claude Code の会話を特定できません。');
  if (s.status && !['idle', 'shell'].includes(s.status)) refuse('作業中か、返事を待っているところです。手が止まってから移してください。');
  const top = await tryText(src.git(s.cwd, ['rev-parse', '--show-toplevel']));
  const repo = top && originRepo(await tryText(src.git(top, ['config', '--get', 'remote.origin.url'])));
  if (!repo) refuse(`作業フォルダが GitHub のリポジトリではありません: ${s.cwd}`);
  const git = (...a) => src.git(top, a);
  const head = await tryText(git('rev-parse', '-q', '--verify', 'HEAD^{commit}'));
  if (!head) refuse('このリポジトリには、まだコミットがありません。');
  const [prefix, branch, main, files, modules, conflicts, ignored, commits, ...doing] = await Promise.all([
    text(src.git(s.cwd, ['rev-parse', '--show-prefix'])),
    tryText(git('symbolic-ref', '-q', '--short', 'HEAD')),
    tryText(git('rev-parse', '--abbrev-ref', 'origin/HEAD')),
    text(git('status', '--porcelain', '-uall')),
    text(git('ls-files', '-s')).then((t) => /^160000 /m.test(t)),
    text(git('ls-files', '-u')),
    text(git('-c', 'core.quotePath=false', 'ls-files', '-o', '-i', '--exclude-standard', '--directory')),
    text(git('rev-list', '--count', 'HEAD', '--not', '--remotes=origin')),
    ...['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'REBASE_HEAD'].map((r) => ok(git('rev-parse', '-q', '--verify', r))),
  ]);
  if (conflicts || doing.some(Boolean)) refuse('マージやリベースの途中です。終えてから移してください。');
  // 中にある別のリポジトリは中身が移らないので、欠けたまま続けさせない（末尾の / は、まだ追加していないもの）
  if (modules || files.split('\n').some((l) => /^\?\? .*\/"?$/.test(l))) refuse('サブモジュールや、中に別の Git リポジトリがあるフォルダは移せません。');
  return { session: s, top, repo, head, branch, prefix: prefix.replace(/\/$/, ''), main: main.replace(/^origin\//, ''), files: files ? files.split('\n').length : 0, commits: Number(commits), ignored: ignored ? ignored.split('\n') : [] };
}

// 移し先でそのブランチを使えるか。使えなければ、同じコミットをブランチ名なしで開く
async function branchMode(src, dst, base, s) {
  if (!s.branch) return 'none';
  if (!(await dst.exists(dst.join(base, '.git')))) return s.branch === s.main ? 'taken' : 'free';
  const open = await text(dst.git(base, ['worktree', 'list', '--porcelain']));
  if (open.split(/\r?\n/).includes(`branch refs/heads/${s.branch}`)) return 'taken';
  const sha = await tryText(dst.git(base, ['rev-parse', '-q', '--verify', `refs/heads/${s.branch}`]));
  if (sha && !(await ok(src.git(s.top, ['merge-base', '--is-ancestor', sha, s.head])))) refuse(`移し先に、内容の違う同じ名前のブランチ（${s.branch}）があります。どちらかの名前を変えてから移してください。`);
  return 'free';
}

const names = (list) => list.slice(0, 5).join('、') + (list.length > 5 ? ` ほか${list.length - 5}件` : '');

// 移せるかを調べる。{ ok, moves, notes } か { error } を返す。何も変えない
async function check(src, dst, pane) {
  try {
    const s = await inspect(src, pane);
    const claude = await dst.claude();
    if (!/\d+\.\d+\.\d+ \(Claude Code\)/.test(claude)) refuse('移し先に Claude Code が入っていません。');
    if (/"loggedIn": *false/.test(claude)) refuse('移し先の Claude Code がログインしていません。移し先の端末で claude を実行してログインしてください。');
    if (!/"loggedIn": *true/.test(claude)) refuse('移し先の Claude Code がログインしているかを確かめられません。もう一度試すか、移し先の Claude Code を更新してください。');
    if (dst.ssh && !(await dst.tmux())) refuse('移し先の接続先に tmux が入っていません。');
    const base = await dst.base(s.repo.split('/')[1]);
    if (await dst.exists(dst.join(base, '.git'))) checkOrigin(await tryText(dst.git(base, ['config', '--get', 'remote.origin.url'])), s.repo, base);
    const mode = await branchMode(src, dst, base, s);
    return {
      ok: true,
      moves: ['ここまでの会話', s.branch ? `ブランチ ${s.branch}` : 'いまのコミット（ブランチなし）', ...(s.commits ? [`まだ push していないコミット ${s.commits}件`] : []), ...(s.files ? [`コミットしていない変更 ${s.files}件`] : [])],
      notes: [
        ...(s.ignored.length ? [`Git が無視しているファイルは移りません: ${names(s.ignored)}`] : []),
        ...(mode === 'taken' ? [`ブランチ ${s.branch} は移し先で開かれているので、同じ内容をブランチ名なしで開きます。`] : []),
        ...(s.session.status === 'shell' ? ['裏で動いているコマンドは止まります。'] : []),
      ],
    };
  } catch (e) { return { error: e.message }; }
}

/* ---------- 移す ---------- */
// 作業フォルダのいまの中身（未コミットの変更と新しいファイルを含む）を、元の状態を変えずに記録する
async function snapshot(src, s) {
  const index = `${await text(src.git(s.top, ['rev-parse', '--absolute-git-dir']))}/agent-pit-move.index`;
  const env = { GIT_INDEX_FILE: index };
  try {
    // HEAD からではなく、いまのステージの内容から始める（無視の対象でも、強制的に追加したファイルを落とさないため）
    await src.git(s.top, ['read-tree', await text(src.git(s.top, ['write-tree']))], { env });
    await src.git(s.top, ['add', '-A'], { env });
    return { head: await text(src.git(s.top, ['rev-parse', 'HEAD'])), branch: await tryText(src.git(s.top, ['symbolic-ref', '-q', '--short', 'HEAD'])), tree: await text(src.git(s.top, ['write-tree'], { env })) };
  } finally { await src.rm(index).catch(() => {}); }
}
const same = (a, b) => a.head === b.head && a.branch === b.branch && a.tree === b.tree;

async function waitGone(place, pid, ms) {
  for (const end = Date.now() + ms; ;) {
    if (!(await place.alive(pid))) return true;
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 400));
  }
}

// 移す。stop は元のエージェントを止める関数、step は進み具合を伝える関数。
// 成功は { dir, sessionId }。失敗は { error }、元が止まった後なら { error, back: { dir, sessionId } }（元で続きから開くのに使う）
async function move(src, dst, pane, { id, stop, step = () => {}, wait = 15000 }) {
  const undo = [];
  let back;
  try {
    step('移す内容を確かめています…');
    const s = await inspect(src, pane), sid = s.session.sessionId;
    const ref = `refs/agent-pit/move-${id}`;
    const snap = await snapshot(src, s);
    if (snap.head !== s.head) refuse('調べている間に作業が進みました。もう一度やり直してください。');

    step('移し先に作業フォルダを用意しています…');
    const base = await dst.base(s.repo.split('/')[1]), dir = `${base}-worktrees${dst.ssh ? '/' : path.sep}toban-${id}`;
    for (const x of worktreeSteps({ repo: s.repo, dir }, base).slice(0, -1)) { // 最後の worktree add は、下で移す内容から作る
      if (x.unlessExists) { if (!(await dst.exists(dst.join(base, x.unlessExists)))) await dst.clone(x.git); continue; }
      const args = x.git.slice(2);
      if (x.originMustBe) { checkOrigin(await tryText(dst.git(base, args)), x.originMustBe, base); continue; }
      try { await dst.git(base, args); } catch (e) { if (!x.optional) throw e; }
    }
    const mode = await branchMode(src, dst, base, s);

    step('作業フォルダの中身を送っています…');
    // 移し先にもある共通のコミットから先だけを送る。見つからなければ全部を送る
    const common = await tryText(src.git(s.top, ['merge-base', s.head, 'origin/HEAD']));
    const has = common && await ok(dst.git(base, ['cat-file', '-e', `${common}^{commit}`]));
    const commit = await text(src.git(s.top, ['commit-tree', snap.tree, '-p', s.head, '-m', 'agent-pit move']));
    let bundle;
    await src.git(s.top, ['update-ref', ref, commit]);
    try { bundle = await src.git(s.top, ['bundle', 'create', '-', ref, ...(has ? [`^${common}`] : [])]); } finally { await src.git(s.top, ['update-ref', '-d', ref]).catch(() => {}); }
    const file = `${await text(dst.git(base, ['rev-parse', '--absolute-git-dir']))}/agent-pit-move-${id}.bundle`;
    undo.push(() => dst.git(base, ['update-ref', '-d', ref]));
    try { await dst.write(file, bundle); await dst.git(base, ['fetch', '-q', file, `${ref}:${ref}`]); } finally { await dst.rm(file).catch(() => {}); }
    const own = `refs/heads/${s.branch}`, old = mode === 'free' ? await tryText(dst.git(base, ['rev-parse', '-q', '--verify', own])) : '';
    // 失敗したら、移し先のブランチも元に戻す。前からあったものは、こちらが進めたときだけ戻す
    if (mode === 'free') undo.push(() => dst.git(base, old ? ['update-ref', own, old, s.head] : ['branch', '-q', '-D', s.branch]));
    undo.push(() => dst.git(base, ['worktree', 'remove', '--force', dir]));
    await dst.git(base, ['worktree', 'add', '-q', ...(mode === 'free' ? ['-B', s.branch] : ['--detach']), dir, s.head]);
    if (mode === 'free' && !old) await ok(dst.git(dir, ['branch', '-q', `--set-upstream-to=origin/${s.branch}`])); // GitHub に無いブランチなら付かない
    await dst.git(dir, ['read-tree', '-m', '-u', 'HEAD', commit]);
    await dst.git(dir, ['reset', '-q']); // 送るために作ったコミットは履歴に残さず、未コミットの変更に戻す
    await dst.git(base, ['update-ref', '-d', ref]);
    const cwd = dst.join(dir, s.prefix);
    if (s.prefix) await dst.mkdir(cwd);
    const real = await dst.real(cwd);

    const result = { dir: await dst.shown(cwd), sessionId: sid, repo: s.repo };

    // 元を止める前に会話も一度送り、読み書きできることを確かめておく
    undo.push(() => dst.discard(id));
    step('会話を送っています…');
    await dst.receive(sid, id, await src.pack(sid));

    step('元のエージェントを止めています…');
    const now = findSession(await src.sessions(), pane, s.session.cwd);
    if (now?.sessionId !== sid || (now.status && !['idle', 'shell'].includes(now.status)) || !same(await snapshot(src, s), snap)) refuse('準備している間に元の作業が進みました。もう一度やり直してください。');
    await stop();
    if (!(await waitGone(src, s.session.pid, wait))) throw new Error('元のエージェントが止まったことを確かめられませんでした。二重に動かないよう、移し先では開いていません。');
    back = { dir: s.session.cwd, sessionId: sid };
    if (!same(await snapshot(src, s), snap)) refuse('止めている間に、元の作業フォルダが変わりました。元の端末で続きから開いて、もう一度やり直してください。');
    await dst.receive(sid, id, await src.pack(sid)); // 止まるまでの分を含めて送り直す
    await dst.adopt(sid, id, real);
    await dst.discard(id).catch(() => {});
    return result;
  } catch (e) {
    for (const f of undo.reverse()) await f().catch(() => {});
    return { error: e.message, ...(back ? { back } : {}) };
  }
}

module.exports = { localPlace, sshPlace, check, move, findSession, kindError };
