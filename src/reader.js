'use strict';
// アプリ全体のショートカットと、履歴を読むモードのキー操作（vim 風）。押したキーを動きの名前にする（副作用なし・単体テスト対象）
(function (root) {
  // アプリ全体のショートカット。IssueDeck の枠で押されたものは main.js が、それ以外は renderer.js が読む。数字は一覧の何番目か
  const APP = { KeyN: 'new', KeyB: 'cast', KeyD: 'deck', KeyH: 'read', Slash: 'keys' };
  function appKey({ code, ctrl, shift, alt }) {
    if (!ctrl || alt) return null;
    if (code === 'Tab') return shift ? 'prev' : 'next';
    if (shift) return APP[code] || null;
    return /^Digit[1-9]$/.test(code) ? Number(code[5]) : null;
  }
  const PLAIN = { j: 'down', k: 'up', q: 'exit', i: 'exit', arrowdown: 'down', arrowup: 'up', pagedown: 'pageDown', pageup: 'pageUp', home: 'top', end: 'bottom', escape: 'exit', '?': 'help' };
  const CTRL = { d: 'halfDown', u: 'halfUp', f: 'pageDown', b: 'pageUp', c: 'copy', '[': 'exit' };
  // g は2回続けて押すと先頭へ。1回目は 'g' を返すので、次に押したときに prev として渡す。
  // CapsLock が入っていても動くよう、大文字かどうかは Shift で見る
  function readKey(e, prev) {
    const key = e.key.toLowerCase();
    if (e.altKey || e.metaKey) return null;
    if (e.ctrlKey) return (!e.shiftKey || key === 'c') && CTRL[key] || null;
    if (key === 'g') return e.shiftKey ? 'bottom' : prev === 'g' ? 'top' : 'g';
    if (e.shiftKey && key !== '?') return null;
    return PLAIN[key] || null;
  }
  // 動き → 流す行数（下が正）。先頭・末尾・流さない動きは null
  function readLines(act, rows) {
    const half = Math.max(1, Math.floor(rows / 2)), page = Math.max(1, rows - 2);
    return { down: 1, up: -1, halfDown: half, halfUp: -half, pageDown: page, pageUp: -page }[act] ?? null;
  }
  const api = { appKey, readKey, readLines };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
