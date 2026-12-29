'use strict';
// 見た目の確認ページ: アプリと同じ画面を、見本データでブラウザに出す（PORT=4173 npm run dev）
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const root = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon', '.ttf': 'font/ttf' };
const ALLOWED = [/^\/src\/[\w.-]+$/, /^\/preview\/[\w.-]+$/, /^\/assets\/[\w.-]+$/, /^\/assets\/fonts\/[\w-]+\.ttf$/, /^\/node_modules\/@xterm\/[\w-]+\/(lib|css)\/[\w.-]+$/];

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x'), { search } = url;
  const pathname = url.pathname === '/favicon.ico' ? '/assets/icon.ico' : url.pathname;
  if (pathname === '/') { res.writeHead(302, { location: `src/index.html${search}` }); return res.end(); }
  if (!ALLOWED.some((r) => r.test(pathname))) { res.writeHead(404); return res.end(); }
  fs.readFile(path.join(root, pathname), (err, body) => {
    if (err) { res.writeHead(404); return res.end(); }
    if (pathname === '/src/index.html') {
      body = body.toString().replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta name="viewport" content="width=1280">')
        .replace('<script src="classify.js">', '<script src="../preview/mock-bridge.js"></script>\n<script src="classify.js">');
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(pathname)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(body);
  });
});
const start = (port) => new Promise((ok, ng) => { server.once('error', ng); server.listen(port, '127.0.0.1', () => ok(server.address().port)); });
module.exports = { start, stop: () => server.close() };
if (require.main === module) start(Number(process.env.PORT) || 4173).then((p) => console.log(`確認ページ: http://localhost:${p}/　（何も開いていない画面: /?empty）`), (e) => { console.error(e.message); process.exit(1); });
