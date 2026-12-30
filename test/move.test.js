'use strict';
// 別の端末へ移す手順を、本物の Git と sh で確かめる。接続先は、ホームだけを替えてこのマシンの sh で動かす偽の ssh
const test = require('node:test'), assert = require('node:assert');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { localPlace, sshPlace, check, move, findSession } = require('../src/move');
const { buildLaunch } = require('../src/spec');
const sid = '11111111-2222-3333-4444-555555555555';
const REPO = 'example/blog';
const win = process.platform === 'win32', posix = { skip: win }; // Windows では「このPC」どうしだけを確かめる（接続先は sh で動くため）

function world(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pit-move-')));
  const homes = { local: path.join(tmp, 'pc'), pc2: path.join(tmp, 'pc2'), a: path.join(tmp, 'a'), b: path.join(tmp, 'b') };
  const origin = path.join(tmp, 'origin.git');
  for (const h of Object.values(homes)) {
    fs.mkdirSync(path.join(h, '.claude', 'sessions'), { recursive: true }); fs.mkdirSync(path.join(h, 'bin'));
    // 取得は GitHub の代わりに、このマシンの bare から
    fs.writeFileSync(path.join(h, '.gitconfig'), `[user]\nname = t\nemail = t@example.com\n[init]\ndefaultBranch = main\n[url "${origin.replaceAll('\\', '/')}"]\ninsteadOf = https://github.com/${REPO}.git\n`);
    fs.writeFileSync(path.join(h, 'bin', 'claude'), '#!/bin/sh\ncase "$1" in --version) echo "2.1.0 (Claude Code)";; auth) cat "$HOME/auth" 2>/dev/null || echo "{ \\"loggedIn\\": true }";; esac\n', { mode: 0o755 });
    fs.writeFileSync(path.join(h, 'bin', 'claude.cmd'), '@if "%1"=="--version" (echo 2.1.0 ^(Claude Code^)) else (echo { "loggedIn": true })\r\n');
    fs.writeFileSync(path.join(h, '.bash_profile'), `export PATH="${h}/bin:$PATH"\n`);
  }
  const env = (h) => { const e = { ...process.env, HOME: homes[h], SHELL: '/bin/bash', GIT_CONFIG_NOSYSTEM: '1' };
    if (win) { const k = Object.keys(e).find((x) => x.toUpperCase() === 'PATH'); e[k] = `${path.join(homes[h], 'bin')};${e[k]}`; }
    delete e.CLAUDE_CONFIG_DIR; delete e.XDG_CONFIG_HOME; return e; };
  const git = (h, dir, ...a) => execFileSync('git', ['-C', dir, ...a], { env: env(h) }).toString();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  const ssh = path.join(tmp, 'ssh');
  // 引数の最後が接続先で動かすコマンド、その前が接続先の名前
  fs.writeFileSync(ssh, `#!/bin/bash\nn=$#; host=\${@:n-1:1}; cmd=\${!n}\n[ -e "${tmp}/down" ] && { echo 'Connection timed out' >&2; exit 255; }\nexport HOME="${tmp}/$host" SHELL=/bin/bash GIT_CONFIG_NOSYSTEM=1; unset CLAUDE_CONFIG_DIR XDG_CONFIG_HOME; cd; [ -e path ] && PATH=$(/bin/cat path); exec sh -c "$cmd"\n`, { mode: 0o755 });
  const isPc = (h) => ['local', 'pc2'].includes(h);
  const place = (h) => (isPc(h) ? localPlace({ workRoot: path.join(homes[h], 'agent-work'), home: homes[h], env: env(h) }) : sshPlace(h, { ssh }));
  const kids = [];
  t.after(() => { for (const k of kids) k.kill('SIGKILL'); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

  // 移す元。ブランチに push していないコミット・未コミットの変更・新しいファイル・無視されるファイルがある
  function source(h, { branch = 'issue-5', status = 'idle' } = {}) {
    const dir = path.join(homes[h], 'work', 'blog');
    fs.mkdirSync(dir, { recursive: true }); git(h, dir, 'init', '-q');
    git(h, dir, 'remote', 'add', 'origin', `https://github.com/${REPO}.git`);
    const put = (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
    put('a.txt', 'one\n'); put('gone.txt', 'x\n'); put('.gitignore', '.env\n'); put('sub/b.txt', 'b\n');
    git(h, dir, 'add', '.'); git(h, dir, 'commit', '-qm', 'init'); git(h, dir, 'push', '-q', 'origin', 'main'); git(h, dir, 'remote', 'set-head', 'origin', 'main');
    if (branch !== 'main') git(h, dir, 'checkout', '-q', '-b', branch);
    put('a.txt', 'two\n'); git(h, dir, 'commit', '-qam', '手元のコミット');
    put('a.txt', 'three\n'); put("sub/it's 新規.txt", 'new\n'); put('.env', 'SECRET\n'); put('sub/.env', 'forced\n'); git(h, dir, 'add', '-f', 'sub/.env'); fs.rmSync(path.join(dir, 'gone.txt'));
    const kid = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 6e5)'], { stdio: 'ignore' }); kids.push(kid);
    const pane = isPc(h) ? { agent: 'claude', place: 'local', dir, sessionId: sid } : { agent: 'shell', attach: true, place: 'ssh', host: h, tmux: 'work', dir };
    const record = { pid: kid.pid, sessionId: sid, cwd: path.join(dir, 'sub'), kind: 'interactive', status, tmux: 'work:@1.%1' };
    const file = path.join(homes[h], '.claude', 'sessions', `${kid.pid}.json`);
    fs.writeFileSync(file, JSON.stringify(record));
    const logs = path.join(homes[h], '.claude', 'projects', 'old'); fs.mkdirSync(path.join(logs, sid, 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(logs, `${sid}.jsonl`), '{"n":1}\n'); fs.writeFileSync(path.join(logs, sid, 'subagents', 'x.jsonl'), 'sub\n');
    return { dir, pane, record, file, put, log: path.join(logs, `${sid}.jsonl`), kid, stop: async () => { fs.appendFileSync(path.join(logs, `${sid}.jsonl`), '{"n":2}\n'); kid.kill(); } };
  }
  return { tmp, homes, git, place, source };
}
const full = (w, h, dir) => dir.replace(/^~/, w.homes[h]);
const logAt = (w, h, cwd) => path.join(w.homes[h], '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), `${sid}.jsonl`);

for (const [from, to] of [['local', 'pc2'], ['a', 'local'], ['local', 'a'], ['a', 'b']]) {
  test(`会話と作業フォルダを移す（${from} → ${to}）`, { skip: win && to !== 'pc2' }, async (t) => {
    const w = world(t), s = w.source(from), src = w.place(from), dst = w.place(to);
    const before = w.git(from, s.dir, 'status', '--porcelain');
    const c = await check(src, dst, s.pane);
    assert.equal(c.error, undefined);
    assert.deepEqual(c.moves, ['ここまでの会話', 'ブランチ issue-5', 'まだ push していないコミット 1件', 'コミットしていない変更 4件']);
    assert.match(c.notes.join(), /\.env/);
    assert.ok(!fs.existsSync(path.join(w.homes[to], 'apps')) && !fs.existsSync(path.join(w.homes[to], 'agent-work')), '調べるだけでは何も作らない');

    const r = await move(src, dst, s.pane, { id: 'abcd1234', stop: s.stop });
    assert.equal(r.error, undefined);
    assert.equal(r.repo, REPO); assert.equal(r.sessionId, sid);
    const cwd = full(w, to, r.dir), top = path.dirname(cwd);
    assert.equal(path.basename(cwd), 'sub'); assert.match(top, /blog-worktrees[\\/]toban-abcd1234$/);
    if (!['local', 'pc2'].includes(to)) assert.match(r.dir, /^~\/apps\//);
    assert.equal(fs.readFileSync(path.join(top, 'a.txt'), 'utf8'), 'three\n');
    assert.equal(fs.readFileSync(path.join(cwd, "it's 新規.txt"), 'utf8'), 'new\n');
    assert.ok(!fs.existsSync(path.join(top, '.env')), '無視しているファイルは移さない');
    assert.equal(fs.readFileSync(path.join(cwd, '.env'), 'utf8'), 'forced\n', '強制的に追加したものは移す');
    assert.equal(w.git(to, top, 'status', '--porcelain'), before.replace(/^A .*\n/m, '')); // 未コミットの変更のまま
    assert.equal(w.git(to, top, 'log', '--format=%s'), '手元のコミット\ninit\n');
    assert.equal(w.git(to, top, 'symbolic-ref', '--short', 'HEAD').trim(), 'issue-5');
    // 会話は、止めるまでの分とサブエージェントの記録まで
    assert.equal(fs.readFileSync(logAt(w, to, cwd), 'utf8'), '{"n":1}\n{"n":2}\n');
    assert.ok(fs.existsSync(path.join(path.dirname(logAt(w, to, cwd)), sid, 'subagents', 'x.jsonl')));
    // 元の作業フォルダは変えず、途中の印も残さない
    assert.equal(w.git(from, s.dir, 'status', '--porcelain'), before);
    for (const h of [from, to]) assert.ok(!fs.readdirSync(path.join(w.homes[h], '.claude')).some((f) => f.startsWith('agent-pit')));
    for (const [h, d] of [[from, s.dir], [to, top]]) assert.equal(w.git(h, d, 'for-each-ref', 'refs/agent-pit'), '');
    assert.equal(w.git(from, s.dir, 'ls-remote', 'origin').match(/refs\/heads\//g).length, 1, 'GitHub へは送らない');
  });
}

test('移し先で開かれているブランチは、同じ内容をブランチ名なしで開く', posix, async (t) => {
  const w = world(t), s = w.source('a', { branch: 'main' }), src = w.place('a'), dst = w.place('local');
  assert.match((await check(src, dst, s.pane)).notes.join(), /ブランチ名なし/);
  const r = await move(src, dst, s.pane, { id: 'abcd1234', stop: s.stop });
  assert.equal(r.error, undefined);
  assert.equal(w.git('local', r.dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'HEAD');
  assert.match(w.git('local', r.dir, 'log', '--format=%s'), /手元のコミット/);
});

test('行って戻っても、会話は新しい方だけが残る', posix, async (t) => {
  const w = world(t), s = w.source('a'), src = w.place('a'), dst = w.place('local');
  const r = await move(src, dst, s.pane, { id: 'abcd1234', stop: s.stop });
  const kid = spawn('sleep', ['600'], { stdio: 'ignore' }); t.after(() => kid.kill());
  fs.writeFileSync(path.join(w.homes.local, '.claude', 'sessions', 'x.json'), JSON.stringify({ pid: kid.pid, sessionId: sid, cwd: r.dir, kind: 'interactive', status: 'idle' }));
  const back = await move(dst, src, { agent: 'claude', place: 'local', dir: r.dir, sessionId: sid }, { id: 'ffff0000', stop: async () => kid.kill() });
  assert.equal(back.error, undefined);
  assert.ok(!fs.existsSync(s.log)); assert.ok(fs.readdirSync(path.dirname(s.log)).some((f) => f.includes('.old-')), '前の写しは消さずに名前を変える');
  assert.ok(fs.existsSync(logAt(w, 'a', full(w, 'a', back.dir))));
});

test('移せないものは、実行する前に理由を出す', posix, async (t) => {
  const w = world(t), s = w.source('a'), src = w.place('a'), dst = w.place('local');
  const why = async (pane = s.pane) => (await check(src, dst, pane)).error;
  for (const agent of ['codex', 'gemini', 'deepseek']) assert.match(await why({ ...s.pane, agent }), /まだ別の端末へ移せません/);
  for (const agent of ['shell', 'custom']) assert.match(await why({ agent, place: 'local', dir: s.dir }), /このPCの「ターミナル」「その他」の画面は移せません/);
  assert.match(await why({ ...s.pane, tmux: 'wor' }), /会話を特定できません/);
  const record = (x) => fs.writeFileSync(s.file, JSON.stringify({ ...s.record, ...x }));
  for (const status of ['busy', 'waiting']) { record({ status }); assert.match(await why(), /手が止まってから/); }
  record({ cwd: w.homes.a }); assert.match(await why(), /GitHub のリポジトリではありません/);
  record({});
  fs.writeFileSync(path.join(w.homes.local, 'auth'), '{ "loggedIn": false }'); assert.match(await why(), /ログインしていません/);
  fs.writeFileSync(path.join(w.homes.local, 'auth'), 'error\n'); assert.match(await why(), /ログインしているかを確かめられません/); fs.rmSync(path.join(w.homes.local, 'auth'));
  fs.writeFileSync(path.join(s.dir, '.git', 'MERGE_HEAD'), w.git('a', s.dir, 'rev-parse', 'HEAD')); assert.match(await why(), /途中です/); fs.rmSync(path.join(s.dir, '.git', 'MERGE_HEAD'));
  w.git('a', s.dir, 'init', '-q', path.join(s.dir, 'nested')); fs.writeFileSync(path.join(s.dir, 'nested', 'f'), ''); assert.match(await why(), /別の Git リポジトリ/); fs.rmSync(path.join(s.dir, 'nested'), { recursive: true });
  // 食い違う同じ名前のブランチ
  const base = path.join(w.homes.local, 'agent-work', 'repos', 'blog'); fs.mkdirSync(path.dirname(base), { recursive: true });
  w.git('local', w.homes.local, 'clone', '-q', `https://github.com/${REPO}.git`, base);
  assert.equal(await why(), undefined);
  w.git('local', base, 'checkout', '-q', '-b', 'issue-5'); w.git('local', base, 'commit', '-q', '--allow-empty', '-m', '別の作業'); w.git('local', base, 'checkout', '-q', 'main');
  assert.match(await why(), /内容の違う同じ名前のブランチ/);
  fs.rmSync(path.join(w.homes.local, 'bin', 'claude')); fs.writeFileSync(path.join(w.homes.local, '.bash_profile'), `export PATH=${path.join(w.homes.local, 'bin')}\n`);
  assert.match(await why(), /Claude Code が入っていません/);
  fs.writeFileSync(path.join(w.tmp, 'down'), ''); assert.match(await why(), /timed out/);
});

test('移し先の接続先に tmux が無ければ、実行する前に理由を出す', posix, async (t) => {
  const w = world(t), s = w.source('a'), bin = path.join(w.tmp, 'sh-only');
  // 接続先 b の PATH を sh だけにする
  fs.mkdirSync(bin); fs.symlinkSync('/bin/sh', path.join(bin, 'sh'));
  fs.writeFileSync(path.join(w.homes.b, 'path'), bin);
  assert.equal((await check(w.place('a'), w.place('b'), s.pane)).error, '移し先の接続先に tmux が入っていません。');
});

test('準備の間に元が変わったら、止めずにやめて、移し先に残さない', posix, async (t) => {
  const w = world(t), s = w.source('a');
  let stopped = false;
  const r = await move(w.place('a'), w.place('local'), s.pane, { id: 'abcd1234', stop: async () => { stopped = true; }, step: (m) => { if (/会話を送って/.test(m)) s.put('a.txt', 'changed\n'); } });
  assert.match(r.error, /元の作業が進みました/); assert.equal(r.back, undefined); assert.equal(stopped, false);
  assert.ok(!fs.existsSync(path.join(w.homes.local, 'agent-work', 'repos', 'blog-worktrees', 'toban-abcd1234')));
});
for (const to of ['local', 'b']) {
  test(`失敗したら、移し先に前からある会話の記録を変えない（${to}）`, posix, async (t) => {
    const w = world(t), s = w.source('a'), claude = path.join(w.homes[to], '.claude'), old = path.join(claude, 'projects', 'before');
    fs.mkdirSync(old, { recursive: true }); fs.writeFileSync(path.join(old, `${sid}.jsonl`), '{"n":0}\n');
    const files = () => fs.readdirSync(claude, { recursive: true }).sort(), before = files();
    const run = (o) => move(w.place('a'), w.place(to), s.pane, { id: 'abcd1234', stop: s.stop, ...o });
    assert.match((await run({ step: (m) => { if (/止めています/.test(m)) s.put('a.txt', 'changed\n'); } })).error, /元の作業が進みました/);
    assert.deepEqual(files(), before);
    assert.match((await run({ stop: async () => { await s.stop(); fs.rmSync(s.log); } })).error, /見つかりません/); // 止めた後の失敗
    assert.deepEqual(files(), before); assert.equal(fs.readFileSync(path.join(old, `${sid}.jsonl`), 'utf8'), '{"n":0}\n');
  });
}
for (const existing of [true, false]) {
  test(`失敗したら、移し先のブランチを元に戻す（前から${existing ? 'ある' : '無い'}とき）`, posix, async (t) => {
    const w = world(t), s = w.source('a'), src = w.place('a'), dst = w.place('local');
    const base = path.join(w.homes.local, 'agent-work', 'repos', 'blog'); fs.mkdirSync(path.dirname(base), { recursive: true });
    w.git('local', w.homes.local, 'clone', '-q', `https://github.com/${REPO}.git`, base);
    if (existing) w.git('local', base, 'branch', '-q', 'issue-5');
    const refs = () => w.git('local', base, 'for-each-ref'), before = refs();
    let during;
    const r = await move(src, dst, s.pane, { id: 'abcd1234', stop: s.stop, step: (m) => { if (/会話を送って/.test(m)) { during = refs(); s.put('a.txt', 'changed\n'); } } });
    assert.match(r.error, /元の作業が進みました/);
    assert.notEqual(during, before); assert.equal(refs(), before);
    assert.equal((await move(src, dst, s.pane, { id: 'abcd1235', stop: s.stop })).error, undefined, 'やり直せる');
  });
}
test('元が止まったと確かめられなければ、移し先で開かない', posix, async (t) => {
  const w = world(t), s = w.source('a');
  const r = await move(w.place('a'), w.place('local'), s.pane, { id: 'abcd1234', stop: async () => {}, wait: 500 });
  assert.match(r.error, /二重に動かない/); assert.equal(r.back, undefined);
});
test('止めた後に失敗したら、元で続きから開くための情報を返す', posix, async (t) => {
  const w = world(t), s = w.source('a');
  const r = await move(w.place('a'), w.place('local'), s.pane, { id: 'abcd1234', stop: async () => { await s.stop(); fs.rmSync(s.log); } });
  assert.match(r.error, /会話の記録が見つかりません/);
  assert.deepEqual(r.back, { dir: s.record.cwd, sessionId: sid });
});

test('止めている間に元の作業フォルダが変わったら、移し先で開かず、元で続けられる', posix, async (t) => {
  const w = world(t), s = w.source('a');
  const r = await move(w.place('a'), w.place('local'), s.pane, { id: 'abcd1234', stop: async () => { s.put('a.txt', 'late\n'); await s.stop(); } });
  assert.match(r.error, /止めている間に/); assert.deepEqual(r.back, { dir: s.record.cwd, sessionId: sid });
  assert.ok(!fs.existsSync(path.join(w.homes.local, 'agent-work', 'repos', 'blog-worktrees', 'toban-abcd1234')));
});

test('動いている会話は、1つに決まるときだけ選ぶ', () => {
  const other = sid.replace('1', '2'), rec = (x) => ({ sessionId: sid, cwd: '/w', kind: 'interactive', ...x });
  const local = { place: 'local', sessionId: sid };
  assert.equal(findSession([rec(), rec({ sessionId: other })], local, '/w').sessionId, sid);
  assert.equal(findSession([rec({ sessionId: other })], local, '/w').sessionId, other); // 途中で会話を変えた
  assert.equal(findSession([rec({ sessionId: other }), rec({ sessionId: other })], local, '/w'), null);
  assert.equal(findSession([rec({ tmux: 'ab:@1' })], { place: 'ssh', tmux: 'a' }), null);
});
test('移してきた会話は、初めて開くときも続きから開く', () => {
  const p = { agent: 'claude', sessionId: sid, resumed: true, dir: '~/w', host: 'h', tmux: 't' };
  assert.match(buildLaunch({ ...p, place: 'local' }, { platform: 'win32' }).args, /--resume 1111/);
  assert.match(buildLaunch({ ...p, place: 'ssh' }).args.at(-1), /claude --resume 1111/);
  assert.match(buildLaunch({ ...p, place: 'ssh', seen: true }).args.at(-1), /attach-session/);
});
