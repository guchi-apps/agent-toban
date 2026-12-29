'use strict';
// 中ボタンの自動スクロール（ブラウザと同じ操作）。押した場所に印を出し、そこからの向きと距離に応じて流し続ける。
// ブラウザ標準の自動スクロールは端末（xterm.js）に効かないので、画面全体を自前でそろえる。
// 右クリックなどより先にイベントを受けるため、renderer.js より前に読み込む
(function (root) {
  const DEAD = 12; // 印のまわりの、流れない幅（px）
  const MAX = 4000; // 速さの上限（px/秒）
  // 印からの縦の距離（px）→ 流す速さ（px/秒）。近くはゆっくり、離すほど急に速くなる
  const scrollSpeed = (dy) => {
    const d = Math.abs(dy) - DEAD;
    return d > 0 ? Math.sign(dy) * Math.min(MAX, 3 * d ** 1.3) : 0;
  };
  if (typeof module !== 'undefined' && module.exports) { module.exports = { scrollSpeed }; return; }

  const mark = document.createElement('div');
  mark.id = 'autoscroll';
  mark.popover = 'manual'; // ダイアログより手前に出す
  mark.setAttribute('aria-hidden', 'true');
  mark.innerHTML = '<svg width="30" height="30" viewBox="0 0 30 30"><circle cx="15" cy="15" r="14"/><path class="up" d="M15 5 20 11H10Z"/><path class="down" d="M15 25 10 19H20Z"/><circle class="dot" cx="15" cy="15" r="2"/></svg>';
  document.body.append(mark);

  let on = null; // { el, ax, ay, y, moved, rest, at, frame }
  let eating = false; // 開始・終了に使ったクリックは、ほかの操作にしない

  const tracking = (term) => !['none', 'x10'].includes(term.modes.mouseTrackingMode);
  // 端末を流せるのは、端末自身に履歴がある画面か、ホイールを受け付けるプログラムの画面だけ。
  // どちらでもない画面（tmux の mouse が off の接続先など）でホイールを送ると矢印キーになり、入力欄や選択肢が動いてしまう
  const canScroll = (term) => !!term && (tracking(term) || term.buffer.active.type === 'normal');

  // 端末、それ以外は縦にはみ出している一番内側の部分
  function targetOf(node) {
    const term = node.closest?.('.term');
    if (term) return canScroll(term.terminal) ? term : null;
    for (let el = node; el instanceof Element && el !== document.body; el = el.parentElement) {
      if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
    }
    return null;
  }

  // マウスを受け付けるプログラムにはホイールの操作として渡し、それ以外は端末の履歴を流す
  function scrollTerm(px) {
    const { el, ax, ay } = on, term = el.terminal;
    const screen = el.querySelector('.xterm-screen');
    if (!screen || !canScroll(term)) return; // 流している間に画面が切り替わることがある
    const line = screen.clientHeight / term.rows || 16;
    const wheel = tracking(term);
    const step = wheel ? line * 3 : line; // ホイール1回で数行進むプログラムに合わせる
    on.rest += px;
    let n = Math.trunc(on.rest / step);
    if (!n) return;
    on.rest -= n * step;
    if (!wheel) return term.scrollLines(n);
    for (const dir = Math.sign(n); n; n -= dir) {
      screen.dispatchEvent(new WheelEvent('wheel', { deltaY: dir, deltaMode: WheelEvent.DOM_DELTA_LINE, clientX: ax, clientY: ay, bubbles: true, cancelable: true }));
    }
  }

  function frame(now) {
    if (!on) return;
    // 対象が閉じられた・裏に回ったときは終わる
    if (!on.el.isConnected || !on.el.checkVisibility({ visibilityProperty: true })) return stop();
    const speed = scrollSpeed(on.y - on.ay), px = speed * Math.min(50, Math.max(0, now - on.at)) / 1000;
    on.at = now;
    mark.dataset.dir = speed < 0 ? 'up' : speed > 0 ? 'down' : '';
    if (!px) on.rest = 0;
    else if (on.el.classList.contains('term')) scrollTerm(px);
    else {
      on.rest += px;
      const n = Math.trunc(on.rest);
      on.rest -= n;
      on.el.scrollTop += n;
    }
    on.frame = requestAnimationFrame(frame);
  }

  function start(el, x, y) {
    on = { el, ax: x, ay: y, y, moved: false, rest: 0, at: performance.now() };
    mark.style.left = `${x}px`; mark.style.top = `${y}px`; mark.dataset.dir = '';
    mark.showPopover();
    document.documentElement.classList.add('autoscrolling');
    on.frame = requestAnimationFrame(frame);
  }
  function stop() {
    if (!on) return;
    cancelAnimationFrame(on.frame);
    on = null;
    mark.hidePopover();
    document.documentElement.classList.remove('autoscrolling');
  }

  const swallow = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
  const listen = (type, f) => window.addEventListener(type, f, { capture: true, passive: false });
  // preventDefault すると mousedown が来なくなるので、ここでは他へ渡さないだけ
  listen('pointerdown', (e) => { if (on) e.stopImmediatePropagation(); });
  listen('mousedown', (e) => {
    eating = false;
    if (on) { stop(); eating = true; return swallow(e); }
    if (e.button !== 1) return;
    const el = targetOf(e.target);
    if (!el && !e.target.closest?.('.term')) return;
    eating = true;
    swallow(e); // 端末の中のプログラムへは中ボタンを渡さない
    if (el) start(el, e.clientX, e.clientY);
  });
  listen('mouseup', (e) => {
    // 押したまま動かして離したら終わる。その場で離したら続ける
    if (on && e.button === 1 && on.moved) stop();
    if (!eating) return;
    swallow(e);
    setTimeout(() => { eating = false; }); // このクリックに続く click などを捨ててから戻す
  });
  for (const type of ['click', 'auxclick', 'contextmenu']) listen(type, (e) => { if (eating) swallow(e); });
  listen('mousemove', (e) => {
    if (!on) return;
    e.stopImmediatePropagation(); // 流している間のマウスの動きは、端末の中へ送らない
    on.y = e.clientY;
    if ((e.buttons & 4) && Math.hypot(e.clientX - on.ax, e.clientY - on.ay) > DEAD) on.moved = true;
  });
  listen('wheel', (e) => { if (e.isTrusted) stop(); });
  listen('keydown', (e) => {
    if (!on) return;
    stop();
    if (e.key === 'Escape') swallow(e); // エージェントの取り消しやダイアログを閉じる操作にしない
  });
  window.addEventListener('blur', stop);
})(typeof window !== 'undefined' ? window : globalThis);
