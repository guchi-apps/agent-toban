'use strict';
// 画面の末尾の文字から「確認待ち / 作業中 / それ以外」を推定する。各CLIの表示が変わったらここを直す
(function (root) {
  const WAITING = [
    /Do you want to /i, /Would you like to /i, /Do you trust /i,
    /\benter to (select|confirm|continue)\b/i, /\(y\/n\)|\[y\/n\]/i,
    /^\s*[│|]?\s*[❯›>●]\s*1[.)]\s/m,
  ];
  const BUSY = [
    /\besc to (interrupt|cancel)\b/i,
    /^\s*[✻✽✶✳✢·*]\s.+…/m,
    /…\s*\(\d+[hms]/,
    /^\s*[•◦]\s.+\(\d+[hms][^)]*[•·]/m,
  ];
  function classify(text) {
    if (WAITING.some((r) => r.test(text))) return 'waiting';
    if (BUSY.some((r) => r.test(text))) return 'busy';
    return 'idle';
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { classify };
  else root.classify = classify;
})(typeof window !== 'undefined' ? window : globalThis);
