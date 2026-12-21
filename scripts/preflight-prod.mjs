#!/usr/bin/env node
/**
 * 生产上线预检：只做本地静态检查，不连接生产库、不输出任何密钥明文。
 * 用法：node scripts/preflight-prod.mjs [envFile]
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const envFile = process.argv[2] || '.env.production';
const envPath = path.resolve(root, envFile);

const errors = [];
const warnings = [];
const ok = [];

function parseEnv(file) {
  const map = {};
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    map[key] = val;
  }
  return map;
}

const PLACEHOLDER_RE = /(change[-_ ]?me|replace[-_ ]?me|your[-_ ]|<[^>]+>|placeholder|example\.com|todo|待填|请替换|请填写)/i;

function isPlaceholder(v) {
  return !v || PLACEHOLDER_RE.test(v) || /^\*+$/.test(v);
}

if (!fs.existsSync(envPath)) {
  errors.push(`缺少生产环境文件 ${envFile}（可从 .env.production.example 复制后填写真实值）`);
} else {
  const env = parseEnv(envPath);
  const requireReal = (key) => {
    if (isPlaceholder(env[key])) errors.push(`${key} 未填写或仍为占位值`);
  };

  if (env.NODE_ENV !== 'production') errors.push('NODE_ENV 必须为 production');
  else ok.push('NODE_ENV=production');

  requireReal('JWT_SECRET');
  if (env.JWT_SECRET && env.JWT_SECRET.length < 32) errors.push('JWT_SECRET 长度至少 32 位');
  requireReal('PREVIEW_SECRET');
  if (env.PREVIEW_SECRET && env.PREVIEW_SECRET.length < 32) errors.push('PREVIEW_SECRET 长度至少 32 位');
  requireReal('REDIS_PASSWORD');
  requireReal('DATABASE_URL');
  if (env.DATABASE_URL && !/^mysql:\/\//.test(env.DATABASE_URL)) {
    errors.push('DATABASE_URL 必须是 mysql:// 连接串');
  }
  if (env.DATABASE_URL && /@(localhost|127\.0\.0\.1)[:/]/.test(env.DATABASE_URL)) {
    errors.push('DATABASE_URL 指向 localhost，生产应使用 RDS 地址');
  }

  if (env.SEED_DEMO === 'true') errors.push('SEED_DEMO 必须为 false，禁止生产注入演示数据');
  if (env.SEED_ON_BOOT === 'true') {
    warnings.push('SEED_ON_BOOT=true：仅首次空库初始化可临时开启，初始化管理员/权限后请改回 false');
  }
  if (env.FILE_STORAGE !== 'oss') {
    warnings.push(`FILE_STORAGE=${env.FILE_STORAGE || '(空)'}，生产建议使用 oss`);
  } else {
    for (const key of ['OSS_REGION', 'OSS_BUCKET', 'OSS_ACCESS_KEY', 'OSS_ACCESS_SECRET', 'OSS_ENDPOINT']) {
      requireReal(key);
    }
  }
  if (!env.CORS_ORIGIN || /localhost|127\.0\.0\.1/.test(env.CORS_ORIGIN)) {
    errors.push('CORS_ORIGIN 未配置为正式域名');
  }
  if (!env.REDIS_PASSWORD || env.REDIS_PASSWORD.length < 8) {
    errors.push('REDIS_PASSWORD 至少 8 位');
  }
}

if (!fs.existsSync(path.resolve(root, 'docker-compose.prod.yml'))) {
  errors.push('缺少 docker-compose.prod.yml（需人工上传，不入库）');
} else {
  ok.push('docker-compose.prod.yml 存在');
}
if (!fs.existsSync(path.resolve(root, '.env.production.example'))) {
  warnings.push('缺少 .env.production.example 模板');
}

console.log(`生产上线预检：${envFile}`);
for (const item of ok) console.log(`  ✓ ${item}`);
for (const item of warnings) console.log(`  ! ${item}`);
for (const item of errors) console.log(`  ✗ ${item}`);
console.log(`结果：${errors.length ? `存在 ${errors.length} 项阻塞` : '通过'}${warnings.length ? `，${warnings.length} 项提醒` : ''}`);
process.exit(errors.length ? 1 : 0);
