'use strict';
// 端末に出たリンクや文字から、開けるファイルの場所を取り出す。端末の文字は信用できないので、ここで形を絞る
(function (root) {
  const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon', avif: 'image/avif' };
  const imageType = (p) => IMAGE_TYPES[String(p).match(/\.([A-Za-z0-9]+)$/)?.[1].toLowerCase()] || '';

  // file: のリンクかパスを、絶対パスか "~/…" にする。相対パスは作業フォルダ（dir）からの位置。開けない形は null。
  // file://<ホスト名>/… のホスト名は使わない（読むのは常に、そのペインのエージェントが動いている側）
  function fileTarget(raw, dir) {
    let p = String(raw || '');
    try {
      if (/^file:/i.test(p)) p = decodeURIComponent(new URL(p).pathname).replace(/^\/(?=[A-Za-z]:)/, '');
      else if (/^[A-Za-z][A-Za-z0-9+.-]+:/.test(p)) return null; // 1文字はドライブ名
    } catch { return null; }
    // \\サーバー\… は、読むだけで認証情報が相手に送られるので開かない
    if (!p || /[\x00-\x1f\x7f]/.test(p) || /^[\\/]{2}/.test(p)) return null;
    if (/^(~(\/|$)|\/|[A-Za-z]:[\\/])/.test(p)) return p;
    const base = String(dir || '~').replace(/(?<=.)[\\/]+$/, '');
    return `${base === '/' ? '' : base}/${p.replace(/^(\.[\\/])+/, '')}`;
  }

  // リンクになっていない画像のパス。[{ start, text }]。空白を含むパスは区切りが分からないので拾わない
  const CHAR = String.raw`[^\s"'\x60()\[\]{}<>|*?:=,;、。，「」『』（）【】：│\\/]`;
  const PATH_RE = new RegExp(String.raw`(?:[A-Za-z]:[\\/]|~/|\.{1,2}/|/)?(?:${CHAR}+[\\/])*${CHAR}+\.(?:${Object.keys(IMAGE_TYPES).join('|')})(?![A-Za-z0-9_.\\/-]*[A-Za-z0-9_\\/])`, 'gi');
  function findPaths(line) {
    return [...String(line).matchAll(PATH_RE)]
      .filter((m) => !/[A-Za-z][A-Za-z0-9+.-]+:\/[^\s]*$/.test(line.slice(0, m.index))) // URL の一部は除く
      .map((m) => ({ start: m.index, text: m[0] }));
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { fileTarget, findPaths, imageType };
  else Object.assign(root, { fileTarget, findPaths, imageType });
})(typeof window !== 'undefined' ? window : globalThis);
