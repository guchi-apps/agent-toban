'use strict';
const test = require('node:test'), assert = require('node:assert');
const { execFileSync, spawnSync } = require('node:child_process');
const { localEnv, parseRepos, REPO_LIST_SCRIPT, buildLaunch, sshError, parseSessions, localPrep, remotePrep, repoOf, originRepo, checkOrigin, pendingFromTranscript, transcriptScript, issueOf, LIST_SCRIPT, choosePr, prScript, parsePrs, endSessionScript, historyScript, parseHistory, issueTitleScript, limiter, remoteReadCommand, transcriptModel } = require('../src/spec');
const { fileTarget, findPaths, imageType } = require('../src/links');
const { createResizer } = require('../src/resize');
const path = require('node:path'), fs = require('node:fs'), os = require('node:os');
const { turnState, classify, choices, confirmText, agentTitle, modelLabel, sessionRepo, originOf } = require('../src/classify');
const id = '11111111-2222-3333-4444-555555555555';

// 起動コマンドは sh -c の中で tmux を呼ぶので、偽物はシェル関数ではなく実行ファイルにする
function withFakeTmux(body, fn) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'toban-bin-'));
  fs.writeFileSync(path.join(bin, 'tmux'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  try { return fn(`${bin}:${process.env.PATH}`); } finally { fs.rmSync(bin, { recursive: true, force: true }); }
}

test('Windowsでは cmd.exe 経由で起動し、再開時は同じ会話を開く', () => {
  const p = { agent: 'claude', place: 'local', sessionId: id };
  assert.deepEqual(buildLaunch(p, { platform: 'win32' }), { file: 'cmd.exe', args: `/d /s /c "claude --session-id ${id}"` });
  assert.match(buildLaunch(p, { platform: 'win32', resume: true }).args, /--resume 1111/);
});
test('モデルとエフォートの指定を、種類ごとのオプションにして渡す', () => {
  const cmd = (p, o) => buildLaunch({ place: 'local', ...p }, { platform: 'linux', ...o }).args[1];
  const claude = { agent: 'claude', sessionId: id, model: 'opus', effort: 'high' };
  assert.equal(cmd(claude), `claude --session-id ${id} --model opus --effort high`);
  assert.equal(cmd(claude, { resume: true }), `claude --resume ${id} --model opus --effort high`);
  assert.equal(cmd({ agent: 'codex', model: 'gpt-x', effort: 'low' }), 'codex --model gpt-x -c model_reasoning_effort=low');
  assert.equal(cmd({ agent: 'codex', effort: 'low' }, { resume: true }), 'codex resume -c model_reasoning_effort=low');
  assert.equal(cmd({ agent: 'gemini', model: 'gemini-4-neon-high', effort: 'low' }), 'agy --model gemini-4-neon-high');
  assert.equal(cmd({ agent: 'gemini', model: 'pro' }, { resume: true }), 'agy --continue'); // 前の版で選んだ名前は使わない
  assert.equal(cmd({ agent: 'gemini', model: 'gemini-2.5-pro' }), 'agy'); // 前の版で自由入力した、一覧に無い名前も使わない
  assert.equal(cmd({ agent: 'deepseek', sessionId: id, model: 'deepseek-v4-pro' }), `claude --session-id ${id}`); // モデルは環境変数で渡す
  assert.throws(() => cmd({ agent: 'toString' }), /不明なエージェント/);
  assert.equal(cmd({ agent: 'claude', model: 'opus[1m]' }), 'claude --model "opus[1m]"');
  for (const model of ['a b', 'a;ls', '$(ls)', 'a&b', '"x', '-x', 'a\nb', '%PATH%']) assert.throws(() => cmd({ agent: 'claude', model }), /モデル名/);
  assert.throws(() => cmd({ agent: 'claude', effort: 'low;ls' }), /エフォート/);
});
test('一度確かめた接続先のセッションは、作り直さずにつなぐ', () => {
  const p = { place: 'ssh', host: 'me@host', tmux: 'toban-claude-1a2b3c', agent: 'claude', dir: '~' };
  assert.match(buildLaunch(p).args.at(-1), /new-session -A/);
  assert.match(buildLaunch({ ...p, seen: true }).args.at(-1), /attach-session -t '=toban-claude-1a2b3c'$/);
});

test('一覧の取得は、サーバーが無ければ0件、ほかの失敗はエラーにする', { skip: process.platform === 'win32' }, () => {
  const run = (msg) => execFileSync('sh', ['-c', `tmux() { echo '${msg}' >&2; return 1; }\n${LIST_SCRIPT}`]).toString();
  for (const m of ['no server running on /tmp/tmux-1000/default', 'error connecting to /tmp/tmux-1000/default (No such file or directory)']) assert.deepEqual(parseSessions(run(m)), []);
  assert.throws(() => parseSessions(run('error connecting to /tmp/tmux-1000/default (Permission denied)')), /Permission denied/);
});

test('SSH先のコマンドは引用符が入れ子でも sh として正しい', { skip: process.platform === 'win32' }, () => {
  const p = { agent: 'custom', command: `echo 'a b' "$X"`, place: 'ssh', host: 'u@h', tmux: `x y`, dir: `~/it's here` };
  const cmd = buildLaunch(p, { platform: 'win32' }).args.at(-1);
  const out = withFakeTmux(`printf '%s\\n' "$@"`, (PATH) => execFileSync('sh', ['-c', cmd], { env: { HOME: '/H', PATH } }).toString().split('\n'));
  assert.deepEqual(out.slice(0, 8), ['-u', '-Thyperlinks', 'new-session', '-A', '-s', 'x y', '-c', `/H/it's here`]);
  // tmux が受け取るのは1つのコマンド。それを動かすと、入力したとおりに実行される
  assert.equal(out[8].startsWith('exec sh -c '), true);
  // 対話シェルは、端末を持つ裏のプロセスから起こすと止まったまま戻らないので、端末から切り離し（detached）、個人の設定も読ませない
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'toban-home-'));
  try {
    fs.writeFileSync(path.join(home, '.hushlogin'), '');
    assert.equal(execFileSync('sh', ['-c', out[8]], { env: { ...process.env, HOME: home, SHELL: '/bin/bash', X: 'x  y' }, stdio: ['ignore', 'pipe', 'ignore'], detached: true }).toString(), 'a b x  y\n');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

// 接続先で tmux が動かすコマンドを、偽のコマンドと空のホームで実際に動かす
function runRemote(p, { files = {}, env = {}, cwd = 'work' } = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'toban-home-')));
  try {
    fs.mkdirSync(path.join(home, 'bin')); fs.mkdirSync(path.join(home, 'work'));
    for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(home, 'bin', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(home, '.hushlogin'), ''); // Ubuntu の案内文を出さない
    // 環境変数は、接続先のログインシェルの設定で読まれる
    fs.writeFileSync(path.join(home, '.bash_profile'), `export PATH="${home}/bin:/usr/bin:/bin"\n${Object.entries(env).map(([k, v]) => `export ${k}='${v}'`).join('\n')}\n`);
    const cmd = buildLaunch({ place: 'ssh', host: 'u@h', tmux: 't', dir: '~/work', sessionId: id, ...p }).args.at(-1);
    const shell = withFakeTmux(`for a in "$@"; do :; done; printf %s "$a"`, (PATH) => execFileSync('sh', ['-c', cmd], { env: { HOME: home, PATH } }).toString());
    const r = spawnSync('sh', ['-c', shell], { cwd: path.join(home, cwd), env: { HOME: home, SHELL: '/bin/bash', PATH: '/usr/bin:/bin' }, input: '\n', detached: true }); // detached の理由は上の引用符のテストと同じ
    return { code: r.status, out: r.stdout.toString().replaceAll(home, '~') };
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
}
test('接続先で起動に失敗したら、理由を残して Enter を待つ', { skip: process.platform === 'win32' }, () => {
  const missing = runRemote({ agent: 'gemini' });
  assert.equal(missing.code, 127);
  assert.match(missing.out, /コマンドが見つかりません。Gemini は Antigravity CLI（agy）で動かします。.*\nEnter キーを押すと閉じます。/);
  const failed = runRemote({ agent: 'gemini' }, { files: { agy: 'echo boom; exit 3' } });
  assert.equal(failed.code, 3);
  assert.match(failed.out, /boom\n\n起動してすぐに終了しました（コード 3）。/);
  assert.deepEqual(runRemote({ agent: 'gemini', model: 'gemini-4-neon-low' }, { files: { agy: 'echo "$*"' } }), { code: 0, out: '--model gemini-4-neon-low\n' });
});
test('接続先の DeepSeek は、個人の認証情報を渡さず専用の設定で動かす', { skip: process.platform === 'win32' }, () => {
  const p = { agent: 'deepseek', model: 'deepseek-v4-pro' }, files = { claude: 'echo "$*"; env' };
  const env = { DEEPSEEK_API_KEY: 'ds-key', ANTHROPIC_API_KEY: 'personal', CLAUDE_CODE_OAUTH_TOKEN: 'personal', ANTHROPIC_BASE_URL: 'https://personal.example' };
  const { code, out } = runRemote(p, { files, env });
  assert.equal(code, 0);
  for (const l of [`--session-id ${id}`, 'ANTHROPIC_BASE_URL=https://api.deepseek.com/anthropic', 'ANTHROPIC_AUTH_TOKEN=ds-key', 'ANTHROPIC_MODEL=deepseek-v4-pro[1m]', 'CLAUDE_CONFIG_DIR=~/.claude-deepseek']) assert.ok(out.split('\n').includes(l), l);
  assert.doesNotMatch(out, /personal/);
  assert.match(runRemote(p, { files }).out, /^環境変数 DEEPSEEK_API_KEY がありません/);
  assert.match(runRemote(p, { files, env, cwd: '.' }).out, /^DeepSeek はホームフォルダでは動かせません/);
  assert.match(runRemote(p, { env }).out, /コマンドが見つかりません。DeepSeek は Claude Code を使って/);
});
test('このPCの DeepSeek も同じ条件で動かす', () => {
  const env = { DEEPSEEK_API_KEY: 'ds-key', Anthropic_Api_Key: 'personal', Path: 'x' }, at = { cwd: '/h/work', home: '/h' };
  const got = localEnv({ agent: 'deepseek' }, env, at, path.posix);
  assert.equal(got.Path, 'x'); assert.equal(got.ANTHROPIC_AUTH_TOKEN, 'ds-key'); assert.equal(got.ANTHROPIC_MODEL, 'deepseek-flash[1m]'); assert.equal(got.CLAUDE_CONFIG_DIR, '/h/.claude-deepseek');
  assert.ok(!Object.values(got).includes('personal'));
  assert.throws(() => localEnv({ agent: 'deepseek' }, env, { cwd: 'C:\\Users\\ME', home: 'c:\\users\\me' }, path.win32), /ホームフォルダ/);
  assert.throws(() => localEnv({ agent: 'deepseek' }, {}, at, path.posix), /DEEPSEEK_API_KEY/);
  assert.equal(localEnv({ agent: 'claude' }, env, at), env);
  assert.match(transcriptScript({ sessionId: id, configDir: '.claude-deepseek' }), /"\$HOME\/\.claude-deepseek"\/projects/);
});
test('接続先のログインシェルが fish でも読めるように、tmux の判定は sh に任せる', () => {
  const p = { place: 'ssh', host: 'u@h', tmux: 't', agent: 'shell', dir: '~' };
  for (const cmd of [buildLaunch(p), buildLaunch({ ...p, seen: true })].map((l) => l.args.at(-1))) {
    assert.match(cmd, /^sh -c '[^'\\]*' toban (new|attach)-session /);
    assert.doesNotMatch(cmd.replace(/'[^']*'/, ''), /\$\(|&&/);
  }
});
test('-T の無い古い tmux には、付けずにつなぐ', { skip: process.platform === 'win32' }, () => {
  const cmd = buildLaunch({ place: 'ssh', host: 'u@h', tmux: 't', seen: true }).args.at(-1);
  const out = withFakeTmux(`[ "$1" = -T ] && exit 1; echo "$*"`, (PATH) => execFileSync('sh', ['-c', cmd], { env: { PATH } }).toString());
  assert.equal(out, '-u attach-session -t =t\n');
});
test('ssh のオプションに化ける接続先や不正な名前は拒否する', () => {
  for (const host of ['-oProxyCommand=x', 'a b', '', 'u@h;ls']) assert.throws(() => buildLaunch({ agent: 'shell', place: 'ssh', host, tmux: 'a' }));
  assert.throws(() => buildLaunch({ agent: 'shell', place: 'ssh', host: 'h', tmux: "a'b" }));
});
test('一覧の解析', () => {
  assert.deepEqual(parseSessions('@@S|a|10|/p|q\nx\n@@S|b|11|/z\n@@END\n').map((s) => [s.name, s.path, s.tail.length]), [['a', '/p|q', 1], ['b', '/z', 0]]);
  assert.throws(() => parseSessions('@@S|a|1|/p\n'));
});
test('失敗して残ったレビューだけに印を付ける', () => {
  const row = (name, dead) => `@@S|${name}|1|/z\n@@D|${dead}\n画面\n`;
  const failed = (name, dead) => !!parseSessions(`${row(name, dead)}@@END\n`)[0].failed;
  for (const n of ['a-plan-review-26', 'a-code-review-3', 'a-release-review-5-0123456789ab', 'a-release-verify-5-0123456789ab', 'a-codex-pr-review-5-0123456789ab', 'a-release-fix-5-ab12cd34']) assert.equal(failed(n, '1:1'), true, n);
  assert.equal(failed('a-plan-review-26', '1:'), true);
  assert.equal(failed('a-plan-review-26', '1:0'), false);
  assert.equal(failed('a-plan-review-26', '0:'), false);
  assert.equal(failed('a-issue-26', '1:1'), false);
  assert.deepEqual(parseSessions(`${row('a-plan-review-1', '1:1')}@@END\n`)[0].tail, ['画面']);
});
test('状態の判定', () => {
  assert.equal(classify('Do you want to proceed?\n❯ 1. Yes\n  2. No'), 'waiting');
  assert.equal(classify('> 1. Sign in with ChatGPT\n  Press enter to continue'), 'waiting');
  assert.equal(classify('↑/↓ to navigate · enter to continue'), 'waiting');
  assert.equal(classify('✻ Pondering… (12s · ↓ 1.2k tokens)'), 'busy');
  assert.equal(classify('• Working (3s • esc to interrupt)'), 'busy');
  assert.equal(classify('❯ \n  ? for shortcuts'), 'idle');
});
test('SSHのエラーは原因の行も残す', () => {
  assert.equal(sshError("Warning: Permanently added 'h'\r\nconfig line 27: no argument after keyword \"ip\"\r\nconfig: terminating, 1 bad configuration options\r\n"), 'config line 27: no argument after keyword "ip"\nconfig: terminating, 1 bad configuration options');
});

test('リポジトリの指定は owner/repo か GitHub の URL', () => {
  assert.equal(repoOf('guchi-apps/agent-toban'), 'guchi-apps/agent-toban');
  assert.equal(repoOf(' https://github.com/a/b.git '), 'a/b');
  for (const bad of ['a', 'a/b/c', '../x', 'a/..', 'a/b;ls', 'git@github.com:a/b']) assert.equal(repoOf(bad), null, bad);
});
test('このPCの準備: 新規はフォルダを作り、リポジトリは本体を取得して worktree を作る', () => {
  assert.deepEqual(localPrep({ prep: 'mkdir', dir: '/w/x' }, path.posix), [{ mkdir: '/w/x' }]);
  const steps = localPrep({ prep: 'worktree', repo: 'a/b', dir: '/w/repos/b-worktrees/toban-1' }, path.posix);
  assert.deepEqual(steps.map((s) => s.git), [
    ['clone', 'https://github.com/a/b.git', '/w/repos/b'], ['-C', '/w/repos/b', 'config', '--get', 'remote.origin.url'], ['-C', '/w/repos/b', 'fetch', '-q', 'origin'],
    ['-C', '/w/repos/b', 'remote', 'set-head', 'origin', '-a'], ['-C', '/w/repos/b', 'worktree', 'add', '-q', '--detach', '/w/repos/b-worktrees/toban-1', 'origin/HEAD']]);
  assert.equal(steps[0].unlessExists, '.git');
  assert.deepEqual(localPrep({ prep: 'worktree', repo: 'a/b', dir: 'C:\\w\\repos\\b-worktrees\\toban-1' }, path.win32)[2].git.slice(0, 2), ['-C', 'C:\\w\\repos\\b']);
  assert.throws(() => localPrep({ prep: 'worktree', repo: 'a/b', dir: '/w/elsewhere/toban-1' }, path.posix));
  assert.throws(() => localPrep({ prep: 'worktree', repo: 'bad', dir: '/w/b-worktrees/t' }, path.posix));
  assert.deepEqual(localPrep({ dir: '/w' }), []);
});
test('SSH先の準備: tmux の前に sh で実行され、作業用コピーが既にあれば何もしない', { skip: process.platform === 'win32' }, () => {
  const run = (p, extra = '', home = '/nonexistent-home') => {
    const cmd = buildLaunch({ agent: 'shell', place: 'ssh', host: 'u@h', tmux: 't', ...p }, { platform: 'win32' }).args.at(-1);
    return withFakeTmux('echo "tmux $*"', (PATH) => execFileSync('sh', ['-c', `cd /tmp; git() { case "$3" in config) echo https://github.com/a/b.git;; *) echo "git $*";; esac; }; ${extra}\n${cmd}`], { env: { HOME: home, PATH } }).toString());
  };
  const out = run({ prep: 'worktree', repo: 'a/b', dir: '~/apps/b-worktrees/toban-1' });
  assert.equal(out, ['リポジトリを準備しています…', 'git clone https://github.com/a/b.git /nonexistent-home/apps/b',
    'git -C /nonexistent-home/apps/b fetch -q origin', 'git -C /nonexistent-home/apps/b worktree add -q --detach /nonexistent-home/apps/b-worktrees/toban-1 origin/HEAD',
    'tmux -u -Thyperlinks new-session -A -s t -c /nonexistent-home/apps/b-worktrees/toban-1', ''].join('\n'));
  // 既にある（再接続・再開）なら準備は飛ばす
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'toban-')); fs.mkdirSync(path.join(h, 'apps/b-worktrees/toban-1'), { recursive: true });
  try { assert.match(run({ prep: 'worktree', repo: 'a/b', dir: '~/apps/b-worktrees/toban-1' }, '', h), /^tmux -u -Thyperlinks new-session[^\n]*\n$/); }
  finally { fs.rmSync(h, { recursive: true, force: true }); }
  // git が失敗したら tmux は起こさない
  assert.throws(() => run({ prep: 'worktree', repo: 'a/b', dir: '~/apps/b-worktrees/toban-1' }, 'git() { return 1; };'));
  assert.equal(remotePrep({ prep: 'mkdir', dir: "~/agent-work/it's" }), `mkdir -p $HOME/'agent-work/it'\\''s'`);
  assert.equal(remotePrep({ dir: '~' }), '');
});

test('画面から選択肢を拾う', () => {
  const c = choices(' Bash command\n   rm -rf dist\n Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and don\'t ask again for rm\n   3. No, and tell Claude what to do differently (esc)');
  assert.equal(c.question, 'Do you want to proceed?');
  assert.deepEqual(c.options.map((o) => [o.key, o.current]), [['1', true], ['2', false], ['3', false]]);
  // 説明の行が挟まっても続きの番号を拾い、枠線は落とす
  const q = choices('╭────╮\n│ どの方式にしますか？ │\n│ ❯ 1. A案 │\n│      速い │\n│   2. B案 │\n╰────╯');
  assert.equal(q.question, 'どの方式にしますか？'); assert.deepEqual(q.options.map((o) => o.label), ['A案', 'B案']);
  // 古い並びではなく最後の並びを使う
  assert.deepEqual(choices('1. old\n2. old2\nNext?\n❯ 1. new\n  2. new2').options.map((o) => o.label), ['new', 'new2']);
  assert.deepEqual(choices('Overwrite? (y/n)').options.map((o) => o.key), ['y\r', 'n\r']);
  assert.equal(choices('❯ 1. Only one'), null);
  assert.equal(choices('作業が終わりました'), null);
  // 選んでいる印の有無で、本文の番号の並びと区別する
  assert.equal(choices('❯ 1. Yes\n  2. No').cursor, true);
  assert.equal(choices('› 1. Yes\n  2. No').cursor, true);
  for (const body of ['1. 調べる\n2. 直す', '● 1. 調べる\n  2. 直す', '> 1. 調べる\n  2. 直す']) assert.equal(choices(body).cursor, false, body);
});
test('確認の比較は、離れた上の本文の違いも拾い、点滅や件数の表示は無視する', () => {
  const screen = (head, mark = '●', n = 3) => [`${mark} Bash(${head})`, ...Array.from({ length: 20 }, (_, i) => `  line ${i}`), `  ${n} tool uses · ${n}.2k tokens`, 'Do you want to proceed?', '❯ 1. Yes', '  2. No'].join('\n');
  assert.notEqual(confirmText(screen('rm a')), confirmText(screen('rm b')));
  assert.equal(confirmText(screen('rm a')), confirmText(screen('rm a', ' ', 9)));
  assert.equal(confirmText(screen('rm a')), confirmText(screen('rm a').replace('❯ 1. Yes\n  2.', '  1. Yes\n❯ 2.')));
});
test('会話ログから、答えを待っている呼び出しを取り出す', () => {
  const L = (o) => JSON.stringify(o);
  const use = (id, name, input) => L({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
  const res = (id) => L({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
  const plan = [use('a', 'Bash', { command: 'ls' }), res('a'), use('b', 'ExitPlanMode', { plan: '# 計画\n1. やる' })].join('\n');
  assert.deepEqual(pendingFromTranscript('{"partial line\n' + plan), { kind: 'plan', tool: 'ExitPlanMode', plan: '# 計画\n1. やる' });
  assert.equal(pendingFromTranscript(plan + '\n' + res('b')), null);
  const q = pendingFromTranscript(use('c', 'AskUserQuestion', { questions: [{ question: 'どれ？', header: '方式', multiSelect: false, options: [{ label: 'A', description: '速い' }, { label: 'B' }] }] }));
  assert.equal(q.kind, 'question'); assert.deepEqual(q.questions[0].options, [{ label: 'A', description: '速い' }, { label: 'B', description: '' }]);
  assert.deepEqual(pendingFromTranscript(use('d', 'Bash', { command: 'rm -rf dist', description: 'x' })), { kind: 'tool', tool: 'Bash', detail: 'rm -rf dist' });
  assert.equal(pendingFromTranscript('not json\n'), null);
  // 未回答が2件以上あると、端末がどれを確認しているか分からないので内容を返さない
  const two = [use('e', 'Bash', { command: 'ls' }), use('f', 'Bash', { command: 'rm -rf dist' })].join('\n');
  assert.deepEqual(pendingFromTranscript(two), { kind: 'multiple', waits: false });
  assert.deepEqual(pendingFromTranscript(two + '\n' + res('e')), { kind: 'tool', tool: 'Bash', detail: 'rm -rf dist' });
  assert.deepEqual(pendingFromTranscript(two + '\n' + use('g', 'ExitPlanMode', { plan: 'x' })), { kind: 'multiple', waits: true });
  assert.throws(() => transcriptScript({ sessionId: '../../etc/passwd' }));
});

test('IssueDeck のセッションを見分ける', () => {
  assert.deepEqual(issueOf('aide-issue-245', 'https://github.com/guchi-apps/aide.git'), { repo: 'guchi-apps/aide', number: 245 });
  assert.deepEqual(issueOf('aide-issue-7', 'git@github.com:guchi-apps/aide.git'), { repo: 'guchi-apps/aide', number: 7 });
  assert.equal(issueOf('toban-claude-1a2b3c', 'https://github.com/a/b.git'), null);
  assert.equal(issueOf('aide-issue-245', ''), null);
  assert.equal(issueOf('aide-issue-245', 'https://gitlab.com/a/b.git'), null);
  const list = parseSessions('@@S|aide-issue-3|10|/w/aide-worktrees/issue-3\n@@O|https://github.com/g/aide\nline\n@@S|x|11|/z\n@@O|\n@@END\n');
  assert.deepEqual(list.map((s) => [s.name, s.issue, s.tail]), [['aide-issue-3', { repo: 'g/aide', number: 3 }, ['line']], ['x', undefined, []]]);
  assert.deepEqual(list.map((s) => s.repo), ['g/aide', undefined]);
  // IssueDeck 以外のセッションも、GitHub の origin があればリポジトリが分かる
  assert.equal(parseSessions('@@S|x|1|/z\n@@O|git@github.com:a/b.git\n@@END\n')[0].repo, 'a/b');
});
test('どこで始めたセッションかを見分ける', () => {
  assert.equal(originOf({ place: 'local' }), 'toban');
  assert.equal(originOf({ place: 'ssh', tmux: 'toban-claude-1a2b3c' }), 'toban');
  assert.equal(originOf({ name: 'toban-deepseek-7a8b9c' }), 'toban');
  for (const name of ['aide-issue-245', 'aide-remote-ab12cd34', 'aide-plan-review-3', 'aide-release-review-90-0eb1b08ebe92']) {
    assert.equal(originOf({ name }), 'deck', name);
    assert.equal(originOf({ place: 'ssh', tmux: name, attach: true }), 'deck', name);
  }
  assert.equal(originOf({ name: 'scratch' }), 'other');
  assert.equal(originOf({ place: 'ssh', tmux: 'toban-memo' }), 'other');
});
test('接続先の一覧と会話ログのスクリプトは sh として動く', () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'toban-'));
  try {
    const wt = path.join(h, 'w', 'aide-worktrees', 'issue-3');
    fs.mkdirSync(wt, { recursive: true });
    execFileSync('git', ['init', '-q', wt]); execFileSync('git', ['-C', wt, 'remote', 'add', 'origin', 'https://github.com/g/aide.git']);
    const tmux = `tmux() { case "$2" in list-sessions) printf '%s\\n' ${JSON.stringify(`aide-issue-3|10|${wt}`)};; capture-pane) echo screen;; esac; }`;
    const out = execFileSync('sh', ['-c', `${tmux}\n${LIST_SCRIPT}`], { env: { PATH: process.env.PATH, HOME: h } }).toString();
    assert.deepEqual(parseSessions(out)[0].issue, { repo: 'g/aide', number: 3 });
    // 作業フォルダから会話ログの置き場を引く（英数字以外は "-"）
    const proj = path.join(h, '.claude', 'projects', wt.replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(proj, { recursive: true }); fs.writeFileSync(path.join(proj, 'a.jsonl'), 'LOG\n');
    assert.equal(execFileSync('sh', ['-c', transcriptScript({ dir: wt })], { env: { PATH: process.env.PATH, HOME: h } }).toString(), 'LOG\n');
    assert.equal(execFileSync('sh', ['-c', transcriptScript({ dir: path.join(h, 'none') })], { env: { PATH: process.env.PATH, HOME: h } }).toString(), '');
  } finally { fs.rmSync(h, { recursive: true, force: true }); }
});

test('貼り付けたファイルの名前は、そのままパスに使える形にする', () => {
  const { pasteName, remoteSaveCommand, quotePath } = require('../src/spec');
  assert.equal(pasteName('image.PNG', '1-ab'), 'toban-paste-1-ab-image.png');
  assert.equal(pasteName("画面 $(rm -rf ~)';.png", '1-ab'), 'toban-paste-1-ab-rm--rf.png');
  assert.equal(pasteName('', '1-ab'), 'toban-paste-1-ab');
  assert.equal(pasteName('../../.ssh/authorized_keys', '1-ab'), 'toban-paste-1-ab-ssh-authorized_keys');
  assert.equal(quotePath('C:\\Users\\a b\\x.png'), '"C:\\Users\\a b\\x.png"');
  assert.throws(() => remoteSaveCommand('toban-paste-1;reboot'));
  assert.throws(() => remoteSaveCommand('../x'));
});

test('接続先の保存コマンドは、中身を保存して絶対パスを出し、古い添付だけを消す', { skip: process.platform === 'win32' }, () => {
  const { execFileSync } = require('node:child_process');
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { remoteSaveCommand } = require('../src/spec');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'toban home-'));
  const dir = path.join(home, '.cache', 'agent-toban');
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ['toban-paste-old.png', 'keep.txt']) { fs.writeFileSync(path.join(dir, f), 'x'); fs.utimesSync(path.join(dir, f), 0, 0); }
  const data = Buffer.from([0, 255, 10, 13, 39]);
  const out = execFileSync('sh', ['-c', remoteSaveCommand('toban-paste-1-ab.png')], { input: data, env: { ...process.env, HOME: home } }).toString();
  assert.equal(out, path.join(dir, 'toban-paste-1-ab.png'));
  assert.deepEqual(fs.readFileSync(out), data);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['keep.txt', 'toban-paste-1-ab.png']);
  fs.rmSync(home, { recursive: true, force: true });
});
test('リポジトリの一覧の解析は、想定外の行を捨てる', () => {
  assert.deepEqual(parseRepos('a/b\ttrue\t2026-01-01T00:00:00Z\r\nwarning: x\n../c\tfalse\t\nd/e\tfalse\t\n@@END\n'), [
    { name: 'a/b', private: true, pushedAt: '2026-01-01T00:00:00Z' }, { name: 'd/e', private: false, pushedAt: '' }]);
  assert.deepEqual(parseRepos(''), []);
});
test('接続先の一覧取得: gh に引数がそのまま渡り、成功したときだけ終わりの印が出る', () => {
  const run = (gh) => execFileSync('sh', ['-c', `${gh}\n${REPO_LIST_SCRIPT}`], { env: { HOME: '/nonexistent', PATH: process.env.PATH } }).toString();
  const out = run(`gh() { printf '%s\\n' "$@"; }`).split('\n');
  assert.deepEqual(out.slice(0, 3), ['api', '--paginate', 'user/repos?per_page=100&sort=pushed']);
  assert.ok(out.includes('@@END'));
  assert.throws(() => run('gh() { return 4; }'), (e) => e.status === 4);
});

// [origin の URL, a/b を選んだときに通すか]
const ORIGINS = [
  ['https://github.com/a/b.git', true], ['https://github.com/A/B', true], ['https://github.com/a/b/', true], ['https://user:secret@github.com/a/b.git', true],
  ['git@github.com:a/b.git', true], ['ssh://git@github.com/a/b', true], ['ssh://git@ssh.github.com:443/a/b.git', true],
  ['git@github-work:a/b.git', true], ['git@github.com-work:a/b.git', true],
  ['https://github.com/other/b.git', false], ['git@github.com:other/b.git', false], ['https://github.com/a/bb', false],
  ['https://user:secret@gitlab.com/a/b.git', false], ['git@gitlab.com:a/b.git', false], ['ssh://git@example.com/a/b', false],
  ['http://github.com/a/b', false], ['/srv/a/b', false], ['C:\\repos\\a\\b', false], ['', false],
];
test('本体の origin が選んだリポジトリと違えば止める', () => {
  for (const [url, ok] of ORIGINS) assert.equal(originRepo(url)?.toLowerCase() === 'a/b', ok, url);
  assert.doesNotThrow(() => checkOrigin('https://github.com/a/b.git\n', 'A/b', '/w/b'));
  assert.throws(() => checkOrigin('https://user:secret@github.com/other/b.git', 'a/b', '/w/b'), (e) => e.message.includes('/w/b') && e.message.includes('other/b') && !e.message.includes('secret'));
});
test('SSH先でも本体の origin を同じ基準で確かめ、違えば worktree を作らない', () => {
  const cmd = remotePrep({ prep: 'worktree', repo: 'a/b', dir: '~/apps/b-worktrees/toban-1' });
  for (const [url, ok] of ORIGINS) {
    const git = `git() { case "$3" in config) printf '%s\\n' "$ORIGIN";; *) echo "git $3";; esac; }`;
    let status = 0, out;
    try { out = execFileSync('sh', ['-c', `cd /tmp; ${git}; ${cmd}`], { env: { HOME: '/nonexistent-home', PATH: process.env.PATH, ORIGIN: url } }).toString(); }
    catch (e) { status = e.status; out = e.stdout.toString(); }
    assert.equal(status === 0, ok, url);
    assert.equal(/git worktree/.test(out), ok, url);
    if (!ok) assert.ok(out.includes('違うリポジトリ') && !out.includes('secret'), out);
  }
});

test('接続先のセッションを終了するコマンドは、名前を引用して完全一致で指定する', () => {
  const script = endSessionScript('toban-claude-1a2b3c');
  execFileSync('sh', ['-n'], { input: script });
  assert.match(script, /tmux -u kill-session -t '=toban-claude-1a2b3c'/);
  for (const bad of ['', "a'; rm -rf ~", 'a:b', 'a.b']) assert.throws(() => endSessionScript(bad));
});

test('接続先の履歴は、名前を検査し、読むだけのコマンドで取る', { skip: process.platform === 'win32' }, () => {
  for (const bad of ['', "a'; rm -rf ~", 'a:b', 'a.b']) assert.throws(() => historyScript(bad));
  const run = (body) => withFakeTmux(body, (PATH) => execFileSync('sh', ['-s'], { input: historyScript('sample 1'), env: { PATH }, stdio: 'pipe' }).toString());
  const out = run(`case "$2" in display-message) echo 0;; *) printf '%s\\n' "$*" '' '';; esac`);
  assert.deepEqual(parseHistory(out), { full: false, lines: ['-u capture-pane -p -e -S -8000 -t =sample 1:'] });
  assert.throws(() => run('exit 1'));
  assert.deepEqual(parseHistory('1\na\n\n\x1b[31mb\x1b[0m\n\x1b[39m  \n\n'), { full: true, lines: ['a', '', '\x1b[31mb\x1b[0m'] });
});

test('アプリ全体のショートカットを見分ける', () => {
  const { appKey } = require('../src/reader');
  const k = (code, more) => appKey({ code, ctrl: true, ...more }), shift = { shift: true };
  assert.deepEqual(['KeyN', 'KeyB', 'KeyD', 'KeyH', 'Slash', 'Tab'].map((c) => k(c, shift)), ['new', 'cast', 'deck', 'read', 'keys', 'prev']);
  assert.deepEqual(['Tab', 'Digit1', 'Digit9'].map((c) => k(c)), ['next', 1, 9]);
  // エージェントや IssueDeck に届けるもの
  for (const [c, more] of [['KeyD'], ['KeyB'], ['KeyC'], ['Digit0'], ['KeyC', shift], ['KeyV', shift], ['Digit1', shift], ['KeyD', { ...shift, alt: true }], ['KeyD', { ctrl: false, ...shift }]]) assert.equal(k(c, more), null);
});

test('履歴を読むモードのキーを動きにする', () => {
  const { readKey, readLines } = require('../src/reader');
  const k = (key, more, prev) => readKey({ key, ...more }, prev);
  const ctrl = { ctrlKey: true }, shift = { shiftKey: true };
  assert.deepEqual(['j', 'k', 'ArrowDown', 'ArrowUp', 'PageUp', 'Home', 'End', 'q', 'i', 'Escape'].map((x) => k(x)), ['down', 'up', 'down', 'up', 'pageUp', 'top', 'bottom', 'exit', 'exit', 'exit']);
  assert.deepEqual(['d', 'u', 'f', 'b'].map((x) => k(x, ctrl)), ['halfDown', 'halfUp', 'pageDown', 'pageUp']);
  assert.equal(k('g'), 'g'); assert.equal(k('g', {}, 'g'), 'top'); assert.equal(k('g', {}, 'top'), 'g');
  assert.equal(k('G', shift), 'bottom'); assert.equal(k('J'), 'down', 'CapsLock でも動く');
  assert.equal(k('?', shift), 'help'); assert.equal(k('C', { ...ctrl, ...shift }), 'copy');
  for (const [key, more] of [['x'], ['Enter'], ['j', ctrl], ['j', { altKey: true }], ['D', { ...ctrl, ...shift }]]) assert.equal(k(key, more), null);
  assert.deepEqual(['down', 'halfUp', 'pageDown', 'top', 'exit'].map((a) => readLines(a, 40)), [1, -20, 38, null, null]);
});

test('端末のタイトルから会話の要約だけを取り出す', () => {
  assert.equal(agentTitle('✳ 予約の並び順を直す', 'toban-claude-1'), '予約の並び順を直す');
  assert.equal(agentTitle('⠂ 予約の並び順を直す', 'toban-claude-1'), '予約の並び順を直す');
  for (const t of ['✳ Claude Code', '✳ blog-remote-ab12cd34', '✳ blog #56', 'my-host', 'C:\\Windows\\system32\\cmd.exe', '']) assert.equal(agentTitle(t, 'blog-remote-ab12cd34'), '');
});

test('一覧の取得からタイトルを読む（リモートセッションは最初の指示）', () => {
  const user = (content, more) => `@@P|${JSON.stringify({ type: 'user', message: { role: 'user', content }, ...more })}`;
  const out = ['@@S|toban-claude-1|1|/a', '@@T|✳ 公開の手順を確認', '画面',
    '@@S|blog-remote-ab12cd34|2|/b', '@@T|✳ blog-remote-ab12cd34', user('記録', { isMeta: true }), user('<command-name>/clear</command-name>'), '@@P|{壊れた行', user([{ type: 'text', text: '## 下書きの保存を直して\n詳しくは次のとおり' }]), user('次の指示'), '画面',
    '@@END'].join('\n');
  assert.deepEqual(parseSessions(out).map((s) => [s.topic, s.tail]), [['公開の手順を確認', ['画面']], ['下書きの保存を直して', ['画面']]]);
});

test('接続先の一覧のスクリプトが、タイトルと最初の指示を出す', { skip: process.platform === 'win32' }, () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'toban-'));
  const dir = path.join(h, 'w'), log = path.join(h, '.claude', 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(log, { recursive: true });
  fs.writeFileSync(path.join(log, 'a.jsonl'), `${JSON.stringify({ type: 'user', message: { content: '下書きの保存を直して' } })}\n`);
  const tmux = `tmux() { case $2 in list-sessions) echo 'blog-remote-ab12cd34|1|${dir}' ;; display-message) echo '✳ blog-remote-ab12cd34' ;; capture-pane) echo '> ' ;; esac; }`;
  const out = execFileSync('sh', ['-c', `${tmux}\n${LIST_SCRIPT}`], { env: { PATH: process.env.PATH, HOME: h } }).toString();
  assert.equal(parseSessions(out)[0].topic, '下書きの保存を直して');
  fs.rmSync(h, { recursive: true, force: true });
});

test('Issue の見出しを読むコマンドは、指定を検査してから組み立てる', () => {
  assert.match(issueTitleScript({ repo: 'example/blog', number: 56 }), /gh api 'repos\/example\/blog\/issues\/56' --jq \.title/);
  for (const i of [{ repo: "a/b'; rm", number: 1 }, { repo: 'a/b', number: '1' }, { repo: 'a/b', number: 0 }]) assert.throws(() => issueTitleScript(i));
});

test('同時に動かす数を抑え、失敗しても次が動く', async () => {
  const slot = limiter(2);
  let active = 0, peak = 0;
  const job = (fail) => slot(async () => {
    peak = Math.max(peak, ++active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    if (fail) throw new Error('ng');
    return 'ok';
  });
  const res = await Promise.allSettled([job(true), job(), job(true), job(), job()]);
  assert.equal(peak, 2);
  assert.deepEqual(res.map((r) => r.status), ['rejected', 'fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
});
test('端末のリンクとパスは、絶対パスか ~/ にそろえ、開けない形は捨てる', () => {
  assert.equal(fileTarget('file://somehost/home/me/a%20b.png'), '/home/me/a b.png');
  assert.equal(fileTarget('file:///C:/work/a.png'), 'C:/work/a.png');
  assert.equal(fileTarget('./design/a.png', '~/apps/x/'), '~/apps/x/design/a.png');
  assert.equal(fileTarget('a.png', 'D:\\work'), 'D:\\work/a.png');
  assert.equal(fileTarget('a.png', ''), '~/a.png');
  assert.equal(fileTarget('a.png', '/'), '/a.png');
  for (const bad of ['https://x/a.png', 'vscode://file/a', '\\\\server\\share\\a.png', '//server/a.png', 'file:////server/a.png', 'a\nb', 'file:///%00', '']) assert.equal(fileTarget(bad, '/w'), null, bad);
});
test('画面の文字から画像のパスを拾う（URL の一部と画像以外は除く）', () => {
  const found = (s) => findPaths(s).map((m) => m.text);
  assert.deepEqual(found('保存先: design/sample/A.png、と /tmp/b.JPG です。'), ['design/sample/A.png', '/tmp/b.JPG']);
  assert.deepEqual(found('(~/x/c.webp) "D:\\work\\d.gif" `./e.svg`'), ['~/x/c.webp', 'D:\\work\\d.gif', './e.svg']);
  assert.deepEqual(found('https://example.com/a.png file:///tmp/a.png a.pngx b.png.bak readme.md'), []);
  assert.equal(imageType('A.PNG'), 'image/png');
  assert.equal(imageType('a.zip'), '');
});
test('中ボタンの自動スクロール: 印の近くは止まり、離すほど速く、上限がある', () => {
  const { scrollSpeed } = require('../src/autoscroll');
  assert.equal(scrollSpeed(0), 0);
  assert.equal(scrollSpeed(-12), 0);
  assert.ok(scrollSpeed(40) > 0 && scrollSpeed(-40) === -scrollSpeed(40));
  assert.ok(scrollSpeed(200) > scrollSpeed(100) * 2);
  assert.equal(scrollSpeed(5000), 4000);
});

test('接続先のファイルは、絶対パスと中身を出し、無い・大きすぎるは終了コードで分ける', { skip: process.platform === 'win32' }, () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'toban-'));
  const run = (p) => execFileSync('sh', ['-s'], { input: remoteReadCommand(p), env: { HOME: h, PATH: process.env.PATH }, stdio: 'pipe' }).toString();
  try {
    fs.writeFileSync(path.join(h, "it's $x.txt"), 'body\n');
    assert.equal(run("~/it's $x.txt"), `${h}/it's $x.txt\nbody\n`);
    const tricky = "a\\'; touch pwned; \\'b\\\\.txt";
    fs.writeFileSync(path.join(h, tricky), 'tricky\n');
    assert.equal(run(`~/${tricky}`), `${h}/${tricky}\ntricky\n`);
    assert.throws(() => run('~/nothing'), (e) => e.status === 2);
    fs.writeFileSync(path.join(h, 'big'), ''); fs.truncateSync(path.join(h, 'big'), 50 * 1024 * 1024 + 1);
    assert.throws(() => run(`${h}/big`), (e) => e.status === 3);
    // 相対パスは tmux のペインが今いるフォルダから。分からなければ起動したフォルダから
    fs.mkdirSync(path.join(h, 'sub')); fs.writeFileSync(path.join(h, 'sub/r.txt'), 'sub\n');
    const rel = (tmux, cur) => execFileSync('sh', ['-s'], { input: `tmux() { ${cur}; }\n${remoteReadCommand('./r.txt', { tmux, dir: '~/sub' })}`, env: { HOME: h, PATH: process.env.PATH } }).toString();
    assert.equal(rel(undefined, 'false'), `${h}/sub/r.txt\nsub\n`);
    assert.match(remoteReadCommand('./r.txt', { tmux: 'a', dir: '~' }), /pane_current_path/);
    assert.throws(() => remoteReadCommand('relative'));
  } finally { fs.rmSync(h, { recursive: true, force: true }); }
});

test('モデル名を画面に出す形にする', () => {
  for (const [id, label] of [['claude-opus-5-5', 'Claude Opus 5.5'], ['claude-haiku-4-5-20251001', 'Claude Haiku 4.5'], ['claude-3-5-sonnet-20241022', 'Claude Sonnet 3.5'], ['claude-opus-4-20250514', 'Claude Opus 4'],
    ['opus[1m]', 'Claude Opus'], ['claude-opus-5-5[1m]', 'Claude Opus 5.5'], ['gpt-6.3-astra', 'gpt-6.3-astra'], [undefined, '']]) assert.equal(modelLabel(id), label);
});

const reply = (model, more) => JSON.stringify({ type: 'assistant', ...more, message: { model, role: 'assistant', content: [] } });
test('会話ログから、本体が最後に応答したモデルを取り出す', () => {
  const log = ['切れた行', reply('claude-sonnet-5-6'), reply('claude-opus-5-6'), reply('claude-haiku-5-5', { isSidechain: true }), reply('<synthetic>')].join('\n');
  assert.equal(transcriptModel(log), 'claude-opus-5-6');
  assert.equal(transcriptModel(''), '');
});

test('接続先の一覧で、セッションごとのモデルを読む', { skip: process.platform === 'win32' }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'toban-model-'));
  const id = '11111111-2222-3333-4444-555555555555';
  fs.mkdirSync(path.join(home, 'sessions'));
  fs.mkdirSync(path.join(home, 'projects', 'p'), { recursive: true });
  fs.writeFileSync(path.join(home, 'sessions', '1.json'), JSON.stringify({ pid: 1, sessionId: id, bridgeSessionId: 'x', tmux: 'work:@1.%1' }));
  // 端末に書かれた形に合わせ、message は model が先頭
  fs.writeFileSync(path.join(home, 'projects', 'p', `${id}.jsonl`), Buffer.concat([Buffer.from([0x81, 0x82, 0x0a]), Buffer.from([reply('claude-opus-5-5'), reply('claude-haiku-5-5', { isSidechain: true }), reply('<synthetic>')].join('\n'))])); // 先頭は文字の途中で切れた行
  const stub = 'tmux() { case "$*" in *list-sessions*) printf "work|1|/w\\nother|2|/o\\n" ;; *capture-pane*) echo screen ;; esac; }';
  const list = parseSessions(execFileSync('sh', ['-c', `${stub}\n${LIST_SCRIPT}`], { env: { ...process.env, CLAUDE_CONFIG_DIR: home } }).toString());
  fs.rmSync(home, { recursive: true, force: true });
  assert.deepEqual(list.map((s) => [s.name, s.model, s.tail]), [['work', 'claude-opus-5-5', ['screen']], ['other', undefined, ['screen']]]);
});

test('IssueDeck のセッション名から、まとめ先のリポジトリを決める', () => {
  const known = ['example/blog', 'example/issue-board', 'example/my.site'];
  for (const name of ['blog-issue-40', 'blog-remote-k3m9', 'blog-code-review-5', 'blog-plan-review-5', 'blog-review-fix-5',
    'blog-release-review-54-0eb1b08ebe92', 'blog-release-verify-54-0eb1b08ebe92', 'blog-codex-pr-review-54-0eb1b08ebe92', 'blog-release-fix-54-1a2b3c4d']) {
    assert.equal(sessionRepo(name, known).repo, 'example/blog', name);
  }
  assert.deepEqual(sessionRepo('issue-board-issue-7', known).issue, { repo: 'example/issue-board', number: 7 });
  assert.equal(sessionRepo('my-site-issue-1', known).repo, 'example/my.site');
  assert.equal(sessionRepo('blog-release-review-54-0eb1b08ebe92', known).issue, null);
  // 持ち主が分からない・複数あるときは、名前だけのまとめ先にして Issue は出さない
  assert.deepEqual(sessionRepo('shop-issue-4', known), { repo: 'shop', issue: null });
  assert.deepEqual(sessionRepo('blog-issue-4', [...known, 'other/blog']), { repo: 'blog', issue: null });
  assert.equal(sessionRepo('blog-issue-4', ['example/blog', 'Example/Blog']).issue.number, 4);
  for (const name of ['scratch', 'toban-claude-1a2b3c', 'blog-issue-x', '', undefined]) assert.equal(sessionRepo(name, known), null, String(name));
});
test('手が止まっているときの状態は、エージェントかどうかとPRで決まる', () => {
  for (const s of ['idle', 'done']) {
    assert.equal(turnState(s, { agent: true, pr: null }), 'ask');
    assert.equal(turnState(s, { agent: true, pr: { number: 1, state: 'open' } }), 'review');
    assert.equal(turnState(s, { agent: true, pr: { number: 1, state: 'merged' } }), 'merged');
    assert.equal(turnState(s, { agent: true }), 'idle'); // まだ調べていない
    assert.equal(turnState(s, { agent: false, pr: null }), 'idle');
  }
  for (const s of ['busy', 'waiting', 'stopped', 'starting']) assert.equal(turnState(s, { agent: true, pr: { number: 1, state: 'merged' } }), s);
});
test('PRは、開いているものを優先し、マージのあとに進んだものは使わない', () => {
  const merged = { number: 5, state: 'closed', merged: true }, closed = { number: 6, state: 'closed', merged: false }, open = { number: 4, state: 'open', merged: false };
  assert.deepEqual(choosePr([merged, open]), { number: 4, state: 'open' });
  assert.deepEqual(choosePr([closed, merged]), { number: 5, state: 'merged' });
  assert.equal(choosePr([{ ...merged, ahead: true }, closed]), null);
  assert.equal(choosePr([]), null);
});
test('接続先の作業フォルダから、ブランチのPRを調べる', { skip: process.platform === 'win32' }, () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'toban-pr-'));
  const env = { PATH: process.env.PATH, HOME: h, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const git = (...a) => execFileSync('git', a, { env, stdio: 'pipe' }).toString().trim();
  const make = (name, branch) => { git('init', '-q', '-b', branch, path.join(h, name)); git('-C', path.join(h, name), 'commit', '-q', '--allow-empty', '-m', 'a'); return git('-C', path.join(h, name), 'rev-parse', 'HEAD'); };
  try {
    const sha = make("it's", 'issue-1'); make('ahead', 'issue-2'); make('base', 'develop'); make('broken', 'issue-3'); make('none', 'issue-4');
    const old = git('-C', path.join(h, 'ahead'), 'rev-parse', 'HEAD');
    git('-C', path.join(h, 'ahead'), 'commit', '-q', '--allow-empty', '-m', 'b');
    // 手元に無いコミット（PR側だけが進んだ）は、マージ済みとして扱う
    const gh = `gh() { case "$*" in *'head=o:issue-1 '*) printf '9\\tclosed\\ttrue\\t${sha}\\n' ;; *issue-2*) printf '8\\tclosed\\ttrue\\t${old}\\n' ;; *issue-3*) return 1 ;; *issue-4*) ;; *issue-5*) printf '7\\tclosed\\ttrue\\t${'a'.repeat(40)}\\n' ;; *) printf '1\\topen\\tfalse\\t${sha}\\n' ;; esac; }`;
    make('behind', 'issue-5');
    const items = ["it's", 'ahead', 'base', 'broken', 'none', 'behind', 'missing'].map((d) => ({ dir: `~/${d}`, repo: 'o/r' }));
    const out = execFileSync('sh', ['-s'], { input: `${gh}\n${prScript(items)}`, env }).toString();
    const no = { ok: true, pr: null };
    assert.deepEqual(parsePrs(out, items.length), [{ ok: true, pr: { number: 9, state: 'merged' } }, no, no, { ok: false }, no, { ok: true, pr: { number: 7, state: 'merged' } }, no]);
    for (const bad of [{ dir: 'a\nb', repo: 'o/r' }, { dir: '~/a', repo: 'o/r;ls' }, { dir: '', repo: 'o/r' }]) assert.throws(() => prScript([bad]));
  } finally { fs.rmSync(h, { recursive: true, force: true }); }
});
test('IssueDeck のセッションは、開いていなくても計画・質問の返事待ちが分かる', { skip: process.platform === 'win32' }, () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'toban-wait-'));
  const log = path.join(h, 'projects', '-w-r-issue-1', 's.jsonl');
  const stub = 'git() { echo https://github.com/o/r.git; }; tmux() { case "$*" in *list-sessions*) printf "r-issue-1|1|/w/r-issue-1\\nr-issue-2|1|/w/r-issue-2\\n" ;; *capture-pane*) echo "esc to interrupt" ;; esac; }';
  const waits = () => parseSessions(execFileSync('sh', ['-c', `${stub}\n${LIST_SCRIPT}`], { env: { PATH: process.env.PATH, HOME: h, CLAUDE_CONFIG_DIR: h } }).toString()).map((s) => !!s.waits);
  const call = (id, name) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: {} }] } }) + '\n';
  const result = (id) => JSON.stringify({ type: 'user', message: { content: [{ tool_use_id: id, type: 'tool_result', content: 'ok' }] } }) + '\n';
  try {
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.writeFileSync(log, call('b1', 'Bash')); assert.deepEqual(waits(), [false, false]);
    fs.appendFileSync(log, call('p1', 'ExitPlanMode')); assert.deepEqual(waits(), [true, false]);
    fs.appendFileSync(log, result('p1')); assert.deepEqual(waits(), [false, false]);
    fs.appendFileSync(log, call('q1', 'AskUserQuestion')); assert.deepEqual(waits(), [true, false]);
  } finally { fs.rmSync(h, { recursive: true, force: true }); }
});

/* ---------- iPhone 版の手順（ios/App/mobile.js） ---------- */
const mobile = require('../ios/App/mobile');
const screenOut = (visible, log = '') => `${visible}\n\n@@NH\n${visible}\n\n@@NL\n${log}`;
const phoneSession = (more) => ({ name: 's', path: '~', status: 'idle', agent: true, waits: false, issue: null, ...more });
const askUser = (multiSelect) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: { questions: [{ question: 'どれにしますか', multiSelect, options: [{ label: 'A' }, { label: 'B' }] }] } }] } });

test('iPhone版は require の無い環境でも src/ と一緒に読み込める', () => {
  const vm = require('node:vm');
  const context = vm.createContext({});
  vm.runInContext("var __mods = {}; function require(name) { return __mods[name.split('/').pop()]; }", context);
  for (const [name, file] of [['classify', 'src/classify.js'], ['agents', 'src/agents.js'], ['spec', 'src/spec.js'], ['chat', 'ios/App/chat.js'], ['mobile', 'ios/App/mobile.js']]) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    vm.runInContext(`(function () { var module = { exports: {} }, exports = module.exports;\n${source}\n;__mods['${name}'] = module.exports; })();`, context);
  }
  assert.equal(vm.runInContext("__mods.mobile.parseList('@@S|a|0|~\\n> \\n@@END\\n')[0].status", context), 'idle');
});
test('iPhone版の一覧は、返事待ちの IssueDeck を確認待ちにして「あなたの番」に出す', () => {
  const [s] = mobile.parseList('@@S|blog-issue-5|0|~/a\n@@O|https://github.com/example/blog.git\n@@W|\n✻ Pondering… (3s)\n@@END\n');
  assert.equal(s.status, 'waiting');
  assert.equal(s.todo, true);
  assert.equal(s.title, '#5 blog');
});
test('iPhone版は、返事待ちの本文の番号と、複数選ぶ質問をボタンにしない', () => {
  const list = '計画:\n1. 直す\n2. 試す';
  const waiting = mobile.parseScreen(screenOut(list), 'N', phoneSession({ waits: true, issue: { repo: 'example/blog', number: 5 } }));
  assert.equal(waiting.status, 'waiting');
  assert.deepEqual(waiting.options, []);
  const prompt = 'Do you want to proceed?\n❯ 1. Yes\n  2. No';
  assert.equal(mobile.parseScreen(screenOut(prompt), 'N', phoneSession()).options.length, 2);
  assert.equal(mobile.parseScreen(screenOut(prompt, askUser(false)), 'N', phoneSession()).options.length, 2);
  assert.deepEqual(mobile.parseScreen(screenOut(prompt, askUser(true)), 'N', phoneSession()).options, []);
});
test('iPhone版の入力は、名前とキーを検査して、文章の制御文字を落とす', () => {
  assert.throws(() => mobile.keyScript("a'b", '1'), /使えない文字/);
  assert.throws(() => mobile.keyScript('a', 'C-c'), /送れないキー/);
  assert.throws(() => mobile.textScript('a', ' \n'), /文章がありません/);
  assert.doesNotMatch(mobile.textScript('a', "it's\x1b[201~x"), /\x1b/);
});
test('iPhone版の操作ボタンは、決まった名前のキーだけを送る', () => {
  for (const key of ['Up', 'Down', 'Left', 'Right', 'Enter', 'Space', 'Tab']) {
    assert.ok(mobile.keyScript('a', key).includes(`send-keys -t '=a:' ${key} || exit 1\n`), key);
  }
  for (const key of ['up', 'C-m', 'Enter; ls', 'constructor']) assert.throws(() => mobile.keyScript('a', key), /送れないキー/, key);
});
test('iPhone版の終了は Windows 版と同じ手順を使い、始めた場所で確認の文章を変える', () => {
  const { endSessionScript } = require('../src/spec');
  assert.equal(mobile.endScript('blog-issue-5'), endSessionScript('blog-issue-5'));
  assert.throws(() => mobile.endScript('a:b'), /使えない文字/);
  assert.match(mobile.endMessage({ name: 'toban-claude-1a2b3c' }, 'サブPC'), /^サブPCで動いている/);
  assert.match(mobile.endMessage({ name: 'blog-issue-5' }, 'サブPC'), /IssueDeck/);
  assert.match(mobile.endMessage({ name: 'work' }, 'サブPC'), /Pit の外/);
});
test('iPhone版は、IssueDeck で答えたあとに一覧の古い印で確認待ちにし続けない', () => {
  const session = phoneSession({ waits: true, issue: { repo: 'example/blog', number: 5 } });
  const done = `${askUser(false)}\n${JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1' }] } })}`;
  assert.equal(mobile.parseScreen(screenOut('> ', askUser(false)), 'N', session).status, 'waiting');
  assert.equal(mobile.parseScreen(screenOut('> ', done), 'N', session).status, 'ask');
});

const startForm = (more) => ({ id: '1a2b3c4d-0000-4000-8000-000000000000', sessionId: '9f8e7d6c-0000-4000-8000-000000000000', agent: 'claude', mode: 'new', ...more });

test('iPhone 版: 追加画面の入力から、Windows 版と同じ名前と場所で始める', () => {
  assert.deepEqual(mobile.agentList().map((a) => a.id), ['claude', 'codex', 'gemini', 'deepseek']);
  const { script, session } = mobile.startPlan(startForm({ mode: 'repo', repo: 'https://github.com/example/blog' }));
  assert.equal(session.name, 'toban-claude-1a2b3c');
  assert.equal(session.path, '~/apps/blog-worktrees/toban-1a2b3c4d');
  assert.equal(session.group, 'blog');
  assert.match(script, /has-session -t '=toban-claude-1a2b3c'/);
  assert.equal(mobile.startPlan(startForm({ name: 'memo' })).session.path, '~/agent-work/memo');
  assert.equal(mobile.startPlan(startForm({ mode: 'dir' })).session.path, '~');
});

test('iPhone 版: 始められない入力は断る', () => {
  for (const bad of [{ name: '../x' }, { mode: 'repo', repo: 'blog' }, { mode: 'dir', dir: 'apps' }, { agent: 'shell' }, { agent: 'deepseek', mode: 'dir', dir: '~/' }, { model: 'a;b' }]) {
    assert.throws(() => mobile.startPlan(startForm(bad)), Error, JSON.stringify(bad));
  }
});

const chat = require('../ios/App/chat');
const jsonl = (...list) => list.map((o) => JSON.stringify(o)).join('\n');
const shape = (items) => items.map((i) => [i.kind, i.state, i.title || i.blocks[0].text]);

test('iPhone版の会話表示: Claude の記録から、指示・返答・コマンドを組み立てる', () => {
  const say = (type, content, more) => ({ type, message: { content }, ...more });
  const use = (id, command) => say('assistant', [{ type: 'thinking', thinking: '考え中' }, { type: 'tool_use', id, name: 'Bash', input: { command } }]);
  const done = (id, content, is_error) => say('user', [{ type: 'tool_result', tool_use_id: id, content, is_error }]);
  const log = `壊れた行\n${jsonl(say('user', '直して'), say('user', '<command-name>/clear</command-name>'), say('assistant', [{ type: 'text', text: '直します' }], { isSidechain: true }),
    say('assistant', [{ type: 'text', text: '確かめます' }]), use('a', 'npm test\nnpm run build'), done('a', [{ type: 'text', text: 'だめ' }], true),
    use('b', 'sleep 9'), say('user', [{ type: 'text', text: '[Request interrupted by user]' }]), use('c', 'ls'), done('c', 'a.js'), use('d', 'make'))}`;
  const items = chat.build('claude', log, '').items;
  assert.deepEqual(shape(items), [['user', '', '直して'], ['text', '', '確かめます'], ['tool', 'failed', 'npm test ⏎ npm run build'], ['tool', 'failed', 'sleep 9'], ['tool', 'done', 'ls'], ['tool', 'running', 'make']]);
  assert.equal(items[4].output, 'a.js');
});

test('iPhone版の会話表示: Codex と Gemini の記録を組み立てる', () => {
  const done = (item) => ({ type: 'event_msg', payload: { type: 'item_completed', item } });
  const codex = jsonl(done({ type: 'UserMessage', id: 'u', content: [{ type: 'text', text: '直して' }] }), done({ type: 'Reasoning', id: 'r' }),
    done({ type: 'AgentMessage', id: 'm', content: [{ type: 'Text', text: '直します' }] }),
    done({ type: 'CommandExecution', id: 'e', command: ['/bin/bash', '-lc', 'npm test'], status: 'completed', exit_code: 1, aggregated_output: 'だめ' }),
    { type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'c1', name: 'exec', input: 'await tools.exec_command({cmd:"npm run build"})' } });
  assert.deepEqual(shape(chat.build(`codex\n${codex}`, '', '').items), [['user', '', '直して'], ['text', '', '直します'], ['tool', 'failed', 'npm test'], ['tool', 'running', 'npm run build']]);

  const run = (command) => ({ name: 'run_command', args: { CommandLine: JSON.stringify(command) } });
  const gemini = jsonl({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\n直して\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>' },
    { step_index: 1, type: 'PLANNER_RESPONSE', content: '直します', thinking: '考え中', tool_calls: [run('npm test'), run('sleep 9')] },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', content: 'Created At: x\nCompleted At: y\nok' },
    { step_index: 3, source: 'MODEL', type: 'GENERIC', status: 'RUNNING', content: '' });
  const items = chat.build(`gemini\n${gemini}`, '', '').items;
  assert.deepEqual(shape(items), [['user', '', '直して'], ['text', '', '直します'], ['tool', 'done', 'npm test'], ['tool', 'running', 'sleep 9']]);
  assert.equal(items[2].output, 'ok');
});

test('iPhone版の会話表示: 返答は、段落・見出し・箇条書き・コードに分ける', () => {
  assert.deepEqual(chat.blocks('## まとめ\n本文\n続き\n\n- 一つ目\n2. 二つ目\n```\n- そのまま\n```\n| a | b |\n|---|---|').map((b) => [b.type, b.marker, b.text]),
    [['h', '', 'まとめ'], ['p', '', '本文\n続き'], ['li', '•', '一つ目'], ['li', '2.', '二つ目'], ['code', '', '- そのまま'], ['code', '', '| a | b |']]);
});

test('iPhone版の会話表示: 記録が無ければ、区切り線と案内を除いて折り返しをつないだ端末の文字を出す', () => {
  const screen = `● これは端末の幅で折り返された長い返答の一行目で、このまま次の行へ\n  続きます。\n✻ Worked for 12s\n${'─'.repeat(60)}\n> \n${'─'.repeat(40)} blog #5 ─\n  ? for shortcuts`;
  const { items, plain } = chat.build('', '', screen);
  assert.deepEqual(items, []);
  assert.equal(plain, '● これは端末の幅で折り返された長い返答の一行目で、このまま次の行へ続きます。');
  // 記録はあっても中身が読めなければ、同じように端末の文字を出す
  assert.equal(chat.build('codex\n{', '', 'ok').plain, 'ok');
});

test('iPhone版の会話表示: 手順は sh として正しく、端末表示では記録の種類を調べない', () => {
  const session = { name: 'toban-codex-1a2b3c', path: '~/a', issue: { repo: 'example/blog', number: 5 } };
  const plain = mobile.screenScript(session, 'N');
  const talk = mobile.screenScript(session, 'N', { chat: true });
  assert.doesNotMatch(plain, /toban_agent|@@NC/);
  assert.match(talk, /@@NC/);
  if (process.platform !== 'win32') for (const script of [plain, talk]) execFileSync('sh', ['-n'], { input: script });
  const out = mobile.parseScreen(`${screenOut('> ')}\n@@NC\ngemini\n${JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '直して' })}`, 'N', phoneSession());
  assert.equal(out.chat.items.length, 1);
  assert.equal(mobile.parseScreen(screenOut('> '), 'N', phoneSession()).chat, null);
});

test('iPhone版の会話表示: 長い英数字の並びは印を残して省き、記録の行を壊さない', { skip: process.platform === 'win32' }, () => {
  const slim = mobile.screenScript({ name: 's', path: '~' }, 'N', { chat: true }).match(/LC_ALL=C sed (?:-e '[^']*' ?)+/)[0];
  const run = (input) => execFileSync('sh', ['-c', slim], { input, encoding: 'utf8' });
  const long = 'A'.repeat(300), mark = '（長いデータを省略）';
  const commands = [`echo ${long}== > a`, `cat <<E\n${long}\nE`, `a\t${'B'.repeat(254)}`, `\u001b${'C'.repeat(251)}`, `C:\\n${long}`, `${long}"q"`];
  const expected = [`echo ${mark} > a`, `cat <<E\n${mark}\nE`, `a\t${mark}`, `\u001b${mark}`, `C:\\n${mark}`, `${mark}"q"`];
  commands.forEach((command, i) => assert.equal(JSON.parse(run(JSON.stringify({ command }))).command, expected[i]));
  assert.equal(run('A'.repeat(254)), 'A'.repeat(254));
});

// Windows 用の node-pty を、本体（WindowsPtyAgent）だけ偽物にして動かす
// 自動修正のランナー（.github/workflows/claude-*.yml）は依存を入れないので、node-pty が無ければ飛ばす
let noPty = false;
try { require.resolve('node-pty/package.json'); } catch { noPty = 'node-pty が入っていない'; }
function fakeWindowsPty(t) {
  const { EventEmitter } = require('node:events');
  const agentModule = require('node-pty/lib/windowsPtyAgent'), real = agentModule.WindowsPtyAgent;
  const agent = { outSocket: new EventEmitter(), sizes: [], exited: false, resize(c, r) { if (this.exited) throw new Error('Cannot resize a pty that has already exited'); this.sizes.push([c, r]); } };
  agentModule.WindowsPtyAgent = function () { return agent; };
  t.after(() => { agentModule.WindowsPtyAgent = real; });
  const { WindowsTerminal } = require('node-pty/lib/windowsTerminal');
  const proc = new WindowsTerminal('cmd.exe', [], { cols: 80, rows: 24, cwd: '.' });
  agent.outSocket.emit('ready_datapipe');
  return { proc, agent, output: () => agent.outSocket.emit('data', 'x') };
}
const tick = () => new Promise((r) => setImmediate(r));
test('Windowsで最初の出力より先にプロセスが終わっても、サイズ変更で例外を出さない', { skip: noPty }, async (t) => {
  const raw = fakeWindowsPty(t);
  raw.proc.resize(100, 30); raw.agent.exited = true;
  assert.throws(raw.output, /already exited/); // node-pty をそのまま使うと、出力の通知の中で投げる

  const { proc, agent, output } = fakeWindowsPty(t);
  const resize = createResizer(proc, 'win32');
  resize(100, 30); agent.exited = true;
  assert.doesNotThrow(output);
  await tick();
  resize(90, 20);
  assert.deepEqual(agent.sizes, []);
});
test('Windowsで最初の出力までに変わったサイズは、最後のものを反映する', { skip: noPty }, async (t) => {
  const { proc, agent, output } = fakeWindowsPty(t);
  const resize = createResizer(proc, 'win32');
  resize(100, 30); resize(120, 40);
  output(); await tick();
  assert.deepEqual(agent.sizes, [[120, 40]]);
  resize(90, 20); output(); await tick();
  assert.deepEqual(agent.sizes, [[120, 40], [90, 20]]);
});
