// scripts/post-build.cjs — 跨平台复制 Next.js standalone 静态资源（替代 Linux-only 的 cp -r）
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const STANDALONE = path.join(ROOT, '.next', 'standalone');

if (!fs.existsSync(STANDALONE)) {
  process.exit(0);
}

const staticSrc = path.join(ROOT, '.next', 'static');
const staticDst = path.join(STANDALONE, '.next', 'static');
if (fs.existsSync(staticSrc)) {
  fs.mkdirSync(path.dirname(staticDst), { recursive: true });
  fs.cpSync(staticSrc, staticDst, { recursive: true, force: true });
}

const publicSrc = path.join(ROOT, 'public');
const publicDst = path.join(STANDALONE, 'public');
if (fs.existsSync(publicSrc)) {
  fs.cpSync(publicSrc, publicDst, { recursive: true, force: true });
}

console.log('[post-build] standalone assets synced');
