#!/usr/bin/env node
/**
 * 安全运行 e2e：
 * 1. 从 ../.env 读取 DATABASE_URL（开发库），自动派生独立测试库 <db>_test；
 * 2. 自动创建测试库并执行 prisma migrate deploy；
 * 3. 将 DATABASE_URL 指向测试库后运行 jest.e2e.config.js。
 * 也支持 E2E_DATABASE_URL 显式指定测试库（库名必须含 test）。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const backendDir = path.resolve(__dirname, '..');
const rootDir = path.resolve(backendDir, '..');

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const rawLine of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function fail(msg) {
  console.error(`[e2e] ${msg}`);
  process.exit(1);
}

const env = { ...loadEnvFile(path.join(rootDir, '.env')), ...process.env };
const baseUrl = env.DATABASE_URL;
if (!baseUrl) fail('缺少 DATABASE_URL（请检查项目根目录 .env）');

let base;
try {
  base = new URL(baseUrl);
} catch {
  fail('DATABASE_URL 不是合法的 MySQL URL');
}
const sourceDb = decodeURIComponent(base.pathname.replace(/^\//, ''));
const testDbName = env.E2E_DATABASE_NAME || `${sourceDb}_test`;
if (!/test/i.test(testDbName)) fail(`测试库名 "${testDbName}" 必须包含 test`);

let e2eUrl;
if (env.E2E_DATABASE_URL) {
  e2eUrl = env.E2E_DATABASE_URL;
} else {
  const u = new URL(baseUrl);
  u.pathname = `/${testDbName}`;
  e2eUrl = u.toString();
}
let e2eDbName = '';
try {
  e2eDbName = decodeURIComponent(new URL(e2eUrl).pathname.replace(/^\//, ''));
} catch {
  fail('E2E_DATABASE_URL 不是合法的 MySQL URL');
}
if (!/test/i.test(e2eDbName)) {
  fail(`e2e 测试库名 "${e2eDbName}" 必须包含 test，拒绝连接业务库`);
}

async function ensureBaseFixtures() {
  const { PrismaClient, Prisma } = require('@prisma/client');
  const prisma = new PrismaClient({ datasources: { db: { url: e2eUrl } } });
  try {
    const exists = await prisma.vacationType.findUnique({ where: { code: 'compensatory' } });
    if (!exists) {
      await prisma.vacationType.create({
        data: {
          code: 'compensatory',
          name: '调休',
          unit: 'hour',
          isPaid: true,
          enabled: true,
          sortOrder: 2,
          baseDays: new Prisma.Decimal(0),
          countsAsCompTime: true,
        },
      });
    }
  } finally {
    await prisma.$disconnect();
  }
}

async function ensureDatabase() {
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient({ datasources: { db: { url: baseUrl } } });
  try {
    await prisma.$executeRawUnsafe(
      `CREATE DATABASE IF NOT EXISTS \`${e2eDbName.replace(/`/g, '')}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

async function main() {
  await ensureDatabase();
  const childEnv = { ...env, DATABASE_URL: e2eUrl, E2E_DATABASE_URL: e2eUrl };
  const migrate = spawnSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: backendDir,
    env: childEnv,
    stdio: 'inherit',
  });
  if (migrate.status !== 0) fail('测试库迁移失败');
  await ensureBaseFixtures();
  const config = env.E2E_JEST_CONFIG || 'jest.e2e.config.js';
  const args = [
    'jest',
    '--config',
    config,
    '--runInBand',
    '--forceExit',
    ...process.argv.slice(2),
  ];
  const jest = spawnSync('npx', args, {
    cwd: backendDir,
    env: childEnv,
    stdio: 'inherit',
  });
  process.exit(jest.status ?? 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
