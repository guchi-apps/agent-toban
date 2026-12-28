'use strict';
const test = require('node:test'), assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const { buildLaunch, sshError, parseSessions } = require('../src/spec');
const { classify } = require('../src/classify');
const id = '11111111-2222-3333-4444-555555555555';

test('Windowsでは cmd.exe 経由で起動し、再開時は同じ会話を開く', () => {
  const p = { agent: 'claude', place: 'local', sessionId: id };
  assert.deepEqual(buildLaunch(p, { platform: 'win32' }), { file: 'cmd.exe', args: `/d /s /c "claude --session-id ${id}"` });
  assert.match(buildLaunch(p, { platform: 'win32', resume: true }).args, /--resume 1111/);
});
test('SSH先のコマンドは引用符が入れ子でも sh として正しい', () => {
  const p = { agent: 'custom', command: `echo 'a b' "$X"`, place: 'ssh', host: 'u@h', tmux: `x y`, dir: `~/it's here` };
  const cmd = buildLaunch(p, { platform: 'win32' }).args.at(-1);
  const out = execFileSync('sh', ['-c', `tmux() { printf '%s\\n' "$@"; }\n${cmd.replace(/^PATH=\S+ /, '')}`], { env: { HOME: '/H', PATH: process.env.PATH } }).toString().split('\n');
  assert.deepEqual(out.slice(0, 7), ['-u', 'new-session', '-A', '-s', 'x y', '-c', `/H/it's here`]);
  assert.equal(out[7], `exec $SHELL -lic 'echo '\\''a b'\\'' "$X"'`);
});
test('ssh のオプションに化ける接続先や不正な名前は拒否する', () => {
  for (const host of ['-oProxyCommand=x', 'a b', '', 'u@h;ls']) assert.throws(() => buildLaunch({ agent: 'shell', place: 'ssh', host, tmux: 'a' }));
  assert.throws(() => buildLaunch({ agent: 'shell', place: 'ssh', host: 'h', tmux: "a'b" }));
});
test('一覧の解析', () => {
  assert.deepEqual(parseSessions('@@S|a|10|/p|q\nx\n@@S|b|11|/z\n@@END\n').map((s) => [s.name, s.path, s.tail.length]), [['a', '/p|q', 1], ['b', '/z', 0]]);
  assert.throws(() => parseSessions('@@S|a|1|/p\n'));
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
