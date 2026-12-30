#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const mode = process.argv[2] || 'all';
const rootDir = resolve(import.meta.dirname, '..');
const isWin = process.platform === 'win32';

function findBinary(name) {
  const exe = isWin ? `${name}.exe` : name;
  const checkCmd = isWin ? 'where.exe' : 'which';
  const res = spawnSync(checkCmd, [name], { encoding: 'utf8', stdio: 'pipe' });
  if (res.status === 0 && res.stdout.trim()) {
    return res.stdout.trim().split(/\r?\n/)[0];
  }

  const candidates = [
    join(homedir(), '.local', 'bin', exe),
    join(homedir(), 'AppData', 'Local', 'Microsoft', 'WinGet', 'Links', exe),
  ];

  if (isWin) {
    const wingetPkgDir = join(homedir(), 'AppData', 'Local', 'Microsoft', 'WinGet', 'Packages');
    if (existsSync(wingetPkgDir)) {
      for (const entry of readdirSync(wingetPkgDir)) {
        if (entry.toLowerCase().includes(name.toLowerCase())) {
          candidates.push(join(wingetPkgDir, entry, exe));
        }
      }
    }
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function runStep(label, binName, args, { optionalOnWin = false } = {}) {
  const bin = findBinary(binName);
  if (!bin) {
    if (optionalOnWin && isWin) {
      console.log(`⏭️  [${label}] '${binName}' not installed natively on Windows (runs in GitHub Actions CI).`);
      return 0;
    }
    console.warn(`⚠️  [${label}] '${binName}' binary not found. Skipping local check.`);
    return 0;
  }

  console.log(`\n🔒 [${label}] Running ${binName} ...`);
  const trivyCache = resolve(rootDir, '..', '.cache', 'trivy');
  const tmpDir = resolve(rootDir, '..', '.cache', 'tmp');
  mkdirSync(trivyCache, { recursive: true });
  mkdirSync(tmpDir, { recursive: true });
  const result = spawnSync(bin, args, {
    cwd: rootDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      PYTHONUTF8: '1',
      TRIVY_CACHE_DIR: trivyCache,
      TMP: tmpDir,
      TEMP: tmpDir,
    },
  });
  const code = result.status ?? 1;
  if (code === 0) {
    console.log(`✅ [${label}] Passed.`);
  } else {
    console.error(`❌ [${label}] Exited with status ${code}.`);
  }
  return code;
}

let exitCode = 0;

if (mode === 'staged') {
  const staged = spawnSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], {
    cwd: rootDir,
    encoding: 'utf8',
  });
  const files = (staged.stdout || '')
    .split(/\r?\n/)
    .map((f) => f.trim())
    .filter(Boolean);

  if (files.length === 0) {
    process.exit(0);
  }

  // Block accidental commits of raw .env secret files
  const forbiddenEnv = files.filter(
    (f) => /(^|\/)\.env(\..+)?$/i.test(f) && !f.endsWith('.env.example')
  );
  if (forbiddenEnv.length > 0) {
    console.error(`❌ [Secrets Guard] Refusing to commit env secret file(s): ${forbiddenEnv.join(', ')}`);
    process.exit(1);
  }

  const code = runStep('TruffleHog Staged Secrets', 'trufflehog', [
    'filesystem',
    '--only-verified',
    '--fail',
    '--no-update',
    ...files,
  ]);
  process.exit(code);
}

if (mode === 'secrets' || mode === 'all') {
  const code = runStep('TruffleHog Verified Secrets', 'trufflehog', [
    'git',
    'file://.',
    '--max-depth=50',
    '--only-verified',
    '--fail',
    '--no-update',
  ]);
  if (code !== 0) exitCode = code;
}

if (mode === 'deps' || mode === 'all') {
  const code = runStep('Trivy Dependency & Config Scan', 'trivy', [
    'fs',
    '--scanners',
    'vuln,misconfig',
    '--severity',
    'HIGH,CRITICAL',
    '--skip-dirs',
    'node_modules,.next,.vinext,dist,coverage,.git',
    '.',
  ]);
  if (code !== 0) exitCode = code;
}

if (mode === 'skills' || mode === 'all') {
  const skillsDir = join(rootDir, '.agents', 'skills');
  if (existsSync(skillsDir)) {
    const bin = findBinary('skillspector');
    if (!bin) {
      console.warn(`⚠️  [SkillSpector] 'skillspector' binary not found. Skipping.`);
    } else {
      console.log(`\n🔒 [SkillSpector] Scanning installed AI skills in .agents/skills ...`);
      for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const target = join(skillsDir, entry.name);
        const res = spawnSync(bin, ['scan', target, '--no-llm', '--format', 'json'], {
          cwd: rootDir,
          encoding: 'utf8',
          env: { ...process.env, PYTHONUTF8: '1' },
        });
        try {
          const parsed = JSON.parse(res.stdout || '{}');
          const ra = parsed.risk_assessment || {};
          const score = ra.score ?? parsed.risk_score ?? 'n/a';
          const sev = ra.severity ?? parsed.severity ?? 'INFO';
          const rec = ra.recommendation ? ` (${ra.recommendation})` : '';
          console.log(`   • ${entry.name}: score=${score}/100 severity=${sev}${rec}`);
        } catch {
          console.log(`   • ${entry.name}: exit=${res.status ?? 0}`);
        }
      }
      console.log(`✅ [SkillSpector] Skill audit completed.`);
    }
  }
}

if (mode === 'sast' || mode === 'all') {
  const code = runStep(
    'Semgrep SAST',
    'semgrep',
    [
      'scan',
      '--config',
      'p/nextjs',
      '--config',
      'p/typescript',
      '--config',
      'p/secrets',
      '--error',
      '--exclude',
      'node_modules',
      '--exclude',
      '.next',
      '--exclude',
      '.vinext',
      '--exclude',
      'dist',
    ],
    { optionalOnWin: true }
  );
  if (code !== 0) exitCode = code;
}

process.exit(exitCode);
