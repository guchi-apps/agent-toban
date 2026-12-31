'use strict';
// 端末のサイズ変更。Windows の node-pty は、最初の出力が届くまで resize を溜めておき、届いたときにまとめて実行する。
// その時点で中のプロセスが終わっていると、呼び出し側の try では受けられない例外になり、アプリのエラー画面が出る。
// そこで最初の出力まではこちらで最新のサイズだけを持ち、node-pty の準備が済んでから渡す
function createResizer(proc, platform = process.platform) {
  let ready = platform !== 'win32', pending = null;
  const apply = (cols, rows) => { try { proc.resize(cols, rows); } catch { /* 終了直後の競合 */ } };
  if (!ready) {
    const first = proc.onData(() => {
      first.dispose();
      // node-pty が準備済みになるのは、同じ出力の通知の中でこの処理より後
      setImmediate(() => { ready = true; if (pending) apply(...pending); pending = null; });
    });
  }
  return (cols, rows) => { if (ready) apply(cols, rows); else pending = [cols, rows]; };
}
module.exports = { createResizer };
