'use strict';
// 配布用 zip を dist/ に作る。Electron 本体は install.ps1 が公式配布元から取る
const fs = require('node:fs'), path = require('node:path'), { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..'), out = path.join(root, 'dist', 'agent-toban'), app = path.join(out, 'app');
const pkg = require('../package.json');
const cp = (r, filter) => fs.cpSync(path.join(root, r), path.join(app, r), { recursive: true, filter });
(async () => {
  fs.rmSync(path.join(root, 'dist'), { recursive: true, force: true }); fs.mkdirSync(app, { recursive: true });
  const { name, productName, version, main } = pkg;
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name, productName, version, main }));
  cp('src'); cp('assets');
  for (const m of Object.keys(pkg.dependencies)) {
    for (const f of m === 'node-pty' ? ['lib', 'package.json', 'LICENSE', 'prebuilds/win32-x64', 'prebuilds/win32-arm64'] : ['lib', 'package.json', 'LICENSE', ...(m === '@xterm/xterm' ? ['css'] : [])])
      cp(`node_modules/${m}/${f}`, (s) => !/\.(pdb|map)$|\.test\.js$/.test(s));
  }
  const version_ = pkg.devDependencies.electron;
  const sums = execFileSync('curl', ['-fsSL', `https://github.com/electron/electron/releases/download/v${version_}/SHASUMS256.txt`]).toString();
  const sha = (a) => sums.match(new RegExp(`^([0-9a-f]{64}) \\*?electron-v${version_}-win32-${a}\\.zip$`, 'm'))[1];
  fs.writeFileSync(path.join(out, 'electron.json'), JSON.stringify({ version: version_, sha256: { x64: sha('x64'), arm64: sha('arm64') } }));
  fs.copyFileSync(path.join(__dirname, 'install.ps1'), path.join(out, 'install.ps1'));
  execFileSync('zip', ['-qr', '../agent-toban.zip', '.'], { cwd: out });
  console.log('dist/agent-toban.zip', fs.statSync(path.join(root, 'dist/agent-toban.zip')).size);
})();
