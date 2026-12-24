// scripts/start-all.cjs — 一键同时启动 Serendip Lab 前端 (Next.js) 与后端 (Bun agent-service)
// 供 Web Dashboard 一键启动/停止，自动透传 PORT 与 AGENT_PORT，兼容 Windows 路径与重启场景
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const AGENT_DIR = path.join(ROOT, 'mini-services', 'agent-service');

const WEB_PORT = String(process.env.PORT || 3003);
const AGENT_PORT = String(process.env.AGENT_PORT || 3002);
const IS_PROD = process.argv.includes('--prod') || process.env.NODE_ENV === 'production';

const children = [];
let shuttingDown = false;

function resolveBunExecutable() {
  if (process.env.BUN_PATH && fs.existsSync(process.env.BUN_PATH)) {
    return { cmd: process.env.BUN_PATH, shell: false };
  }
  if (process.platform === 'win32') {
    const candidates = [
      path.join(os.homedir(), '.bun', 'bin', 'bun.exe'),
      path.join(process.env.USERPROFILE || '', '.bun', 'bin', 'bun.exe'),
    ].filter(Boolean);
    for (const c of candidates) {
      if (fs.existsSync(c)) return { cmd: c, shell: false };
    }
    return { cmd: 'bun', shell: true };
  }
  return { cmd: 'bun', shell: false };
}

function isPortListening(port) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: '127.0.0.1', port: Number(port) });
    const done = (open) => {
      sock.removeAllListeners();
      sock.destroy();
      resolve(open);
    };
    sock.setTimeout(600);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

function killTree(child) {
  if (!child || !child.pid || child.killed) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    // ignore
  }
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const c of children) killTree(c);
  setTimeout(() => process.exit(code), 300);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('exit', () => {
  for (const c of children) killTree(c);
});

function launch(label, cmd, args, opts, fatalOnExit = true) {
  console.log(`[start-all] launching ${label}: ${cmd} ${args.join(' ')}`);
  const child = spawn(cmd, args, {
    stdio: 'inherit',
    windowsHide: true,
    ...opts,
  });
  children.push(child);
  child.on('error', (err) => {
    console.error(`[start-all] ${label} failed to start:`, err.message);
    if (fatalOnExit) shutdown(1);
  });
  child.on('exit', (code, signal) => {
    if (!shuttingDown) {
      console.error(`[start-all] ${label} exited unexpectedly (code=${code}, signal=${signal})`);
      if (fatalOnExit) shutdown(code ?? 1);
    }
  });
  return child;
}

(async () => {
  // 1. 启动 Bun agent-service（若该端口已有存活实例则直接复用，避免 EADDRINUSE 拖垮前端）
  const agentAlreadyUp = await isPortListening(AGENT_PORT);
  if (agentAlreadyUp) {
    console.log(`[start-all] agent-service already listening on port ${AGENT_PORT}, reusing existing instance`);
  } else {
    const bun = resolveBunExecutable();
    const agentArgs = IS_PROD ? ['index.ts'] : ['--hot', 'index.ts'];
    launch(
      'agent-service',
      bun.cmd,
      agentArgs,
      {
        cwd: AGENT_DIR,
        shell: bun.shell,
        env: {
          ...process.env,
          AGENT_PORT,
        },
      },
      false // agent-service 启动异常时仅打日志，不强杀前端，便于在 Dashboard 查看日志定位
    );
  }

  // 2. 启动 Next.js 前端（清理跨盘迁移遗留的 .next/dev/lock）
  if (!IS_PROD) {
    const devLock = path.join(ROOT, '.next', 'dev', 'lock');
    if (fs.existsSync(devLock)) {
      try {
        fs.rmSync(devLock, { force: true });
        console.log('[start-all] removed stale .next/dev/lock');
      } catch {
        // ignore
      }
    }
  }

  const standaloneServer = path.join(ROOT, '.next', 'standalone', 'server.js');
  const nextBin = path.join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next');
  const nextArgs =
    IS_PROD && fs.existsSync(standaloneServer)
      ? [standaloneServer]
      : IS_PROD
        ? [nextBin, 'start', '-p', WEB_PORT, '-H', '0.0.0.0']
        : [nextBin, 'dev', '-p', WEB_PORT, '-H', '0.0.0.0'];

  launch(
    'nextjs-web',
    process.execPath,
    nextArgs,
    {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: WEB_PORT,
        HOSTNAME: '0.0.0.0',
        AGENT_PORT,
      },
    },
    true
  );

  console.log(`[start-all] Serendip Lab booting -> Web port ${WEB_PORT} | Agent port ${AGENT_PORT}`);
})();
