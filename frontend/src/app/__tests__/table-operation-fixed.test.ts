/**
 * 表格操作列固定闸门。
 *
 * 背景：`ProTable` 统一开了 `scroll={{ x: true }}`（列不压缩、不竖排中文），
 * 一旦列数超过视口，最右侧的「操作」列会被横向滚出可视区 —— 用户看到的是
 * 「有一行数据，但不知道能点哪里」。描述里写 `fixed?: 'left' | 'right'` 早就支持，
 * 但 42 处操作列只有 1 处填了，属于「能力已有、约定没落地」。
 *
 * 这里把约定固化成扫描断言：任何标题为「操作」的列定义必须在同一声明内带
 * `fixed: 'right'`。规则简单到不需要维护白名单，新页面漏配会直接失败。
 */
import fs from 'fs';
import path from 'path';

const SRC_ROOT = path.join(__dirname, '..', '..');
const SCAN_DIRS = ['features', 'app', 'components'];

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (fs.statSync(full).isDirectory()) {
      if (entry === '__tests__' || entry === 'node_modules') continue;
      out.push(...collectFiles(full));
      continue;
    }
    if (/\.tsx?$/.test(entry) && !/\.(test|spec)\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

interface OperationColumnHit {
  file: string;
  line: number;
  fixed: boolean;
}

/** 找出所有「操作」列声明，并判断其后若干行内是否声明了 fixed: 'right' */
function findOperationColumns(): OperationColumnHit[] {
  const hits: OperationColumnHit[] = [];
  for (const dir of SCAN_DIRS) {
    for (const file of collectFiles(path.join(SRC_ROOT, dir))) {
      const lines = fs.readFileSync(file, 'utf-8').split(/\r?\n/);
      lines.forEach((line, index) => {
        if (!/title:\s*'操作'/.test(line)) return;
        // 列对象通常紧接 title 之后若干行（width / align / render / fixed 顺序不定）
        const window = lines.slice(index, index + 8).join('\n');
        hits.push({
          file: path.relative(SRC_ROOT, file).split(path.sep).join('/'),
          line: index + 1,
          fixed: /fixed:\s*'right'/.test(window),
        });
      });
    }
  }
  return hits;
}

describe('表格操作列固定闸门', () => {
  it('每个「操作」列都固定在右侧（横向滚动时不会消失）', () => {
    const hits = findOperationColumns();
    // 扫描本身要有效：找不到任何列说明正则与源码形态脱节，闸门成了摆设
    expect(hits.length).toBeGreaterThan(30);

    const missing = hits.filter((hit) => !hit.fixed).map((hit) => `${hit.file}:${hit.line}`);
    expect(missing).toEqual([]);
  });
});
