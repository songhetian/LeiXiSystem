/**
 * 存量数据迁移脚本（可重复执行，默认 dry-run）：
 * 1) 将旧格式工号（如 LX0001）重新生成为随机工号（4 位大写字母 + 4 位数字，排除 I/O/0/1），
 *    并在同一事务内同步更新 PunchLog.employeeNo，保证历史打卡不断关联；
 * 2) 为未绑定登录账号的在职员工批量创建账号：
 *    登录名=员工姓名（重名加数字后缀，如 于虹玉1/于虹玉2），初始密码随机，首次登录强制改密，绑定 staff 角色；
 * 3) 导出初始账号清单 Excel（带导出水印），供 HR 线下发放。
 *
 * 用法（默认只预览不落库）：
 *   cd backend
 *   npx dotenv -e ../.env -- npx tsx scripts/company-attendance/migrate-employee-accounts.ts
 *   npx dotenv -e ../.env -- npx tsx scripts/company-attendance/migrate-employee-accounts.ts --apply
 *
 * 可选参数：
 *   --apply                真正写入数据库（不加则只打印将要变更的数量）
 *   --force                工号已是新格式也强制重新生成（默认跳过新格式工号，避免重复迁移）
 *   --skip-employee-no     跳过工号重生成
 *   --skip-accounts        跳过账号创建
 *   --export <file.xlsx>   账号清单输出路径（默认 backend/exports/员工账号清单_YYYY-MM-DD.xlsx）
 */
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import * as ExcelJS from 'exceljs';
import { applyExcelWatermark } from '../../src/common/export-watermark.util';

const prisma = new PrismaClient();
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGITS = '23456789';
const PWD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const EMP_NO_RE = /^[A-HJ-NP-Z]{4}[2-9]{4}$/;

const args = process.argv.slice(2);
const hasFlag = (flag: string) => args.includes(flag);
const argValue = (flag: string): string | undefined => {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : undefined;
};
const APPLY = hasFlag('--apply');
const FORCE = hasFlag('--force');
const SKIP_EMPLOYEE_NO = hasFlag('--skip-employee-no');
const SKIP_ACCOUNTS = hasFlag('--skip-accounts');

function randomEmployeeNo(): string {
  let out = '';
  for (let i = 0; i < 4; i++) out += LETTERS[crypto.randomInt(LETTERS.length)];
  for (let i = 0; i < 4; i++) out += DIGITS[crypto.randomInt(DIGITS.length)];
  return out;
}

function randomPassword(len = 10): string {
  let out = '';
  for (let i = 0; i < len; i++) out += PWD_ALPHABET[crypto.randomInt(PWD_ALPHABET.length)];
  return out;
}

async function main() {
  const role = await prisma.role.findUnique({ where: { code: 'staff' } });
  if (!role) throw new Error('未找到 staff 角色，请先初始化系统角色');

  const employees = await prisma.employee.findMany({
    orderBy: { id: 'asc' },
    include: { department: { select: { name: true } } },
  });

  // 1) 工号映射
  const mapping = new Map<string, string>();
  if (!SKIP_EMPLOYEE_NO) {
    const usedNos = new Set(employees.map((e) => e.employeeNo));
    for (const emp of employees) {
      if (!FORCE && EMP_NO_RE.test(emp.employeeNo)) continue;
      let no: string;
      do {
        no = randomEmployeeNo();
      } while (usedNos.has(no));
      usedNos.add(no);
      mapping.set(emp.employeeNo, no);
    }
  }

  // 2) 待创建账号
  const pending = SKIP_ACCOUNTS
    ? []
    : employees.filter((e) => !e.userId && (e.status ?? 'active') === 'active');
  const nameCount = new Map<string, number>();
  for (const e of pending) nameCount.set(e.name, (nameCount.get(e.name) ?? 0) + 1);
  const existingUsers = await prisma.user.findMany({ select: { username: true } });
  const usedUsernames = new Set(existingUsers.map((u) => u.username));
  const nameSeq = new Map<string, number>();
  const accounts: Array<{
    employeeId: number;
    name: string;
    department: string;
    employeeNo: string;
    username: string;
    initialPassword: string;
    passwordHash: string;
    roleName: string;
  }> = [];
  for (const emp of pending) {
    const dup = (nameCount.get(emp.name) ?? 0) > 1;
    let username = emp.name;
    if (dup) {
      const seq = (nameSeq.get(emp.name) ?? 0) + 1;
      nameSeq.set(emp.name, seq);
      username = `${emp.name}${seq}`;
    }
    if (usedUsernames.has(username)) {
      const base = username;
      let n = 1;
      while (usedUsernames.has(`${base}${n}`)) n++;
      username = `${base}${n}`;
    }
    usedUsernames.add(username);
    const initialPassword = randomPassword();
    accounts.push({
      employeeId: emp.id,
      name: emp.name,
      department: emp.department?.name ?? '',
      employeeNo: mapping.get(emp.employeeNo) ?? emp.employeeNo,
      username,
      initialPassword,
      passwordHash: await bcrypt.hash(initialPassword, 10),
      roleName: role.name,
    });
  }

  const summary = {
    mode: APPLY ? 'apply' : 'dry-run',
    employees: employees.length,
    employeeNosToRegenerate: mapping.size,
    accountsToCreate: accounts.length,
    skippedExistingAccounts: employees.filter((e) => !!e.userId).length,
    exportPath: null as string | null,
  };

  if (!APPLY) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  let updatedPunch = 0;
  await prisma.$transaction(
    async (tx) => {
      for (const emp of employees) {
        const newNo = mapping.get(emp.employeeNo);
        if (!newNo) continue;
        await tx.employee.update({ where: { id: emp.id }, data: { employeeNo: newNo } });
        const r = await tx.punchLog.updateMany({
          where: { employeeNo: emp.employeeNo },
          data: { employeeNo: newNo },
        });
        updatedPunch += r.count;
      }
      for (const acc of accounts) {
        const user = await tx.user.create({
          data: {
            username: acc.username,
            passwordHash: acc.passwordHash,
            realName: acc.name,
            status: 'active',
            mustChangePassword: true,
            roles: { create: [{ roleId: role.id }] },
          },
          select: { id: true },
        });
        await tx.employee.update({ where: { id: acc.employeeId }, data: { userId: user.id } });
      }
    },
    { timeout: 180_000, maxWait: 15_000 },
  );

  if (accounts.length > 0) {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('员工账号清单');
    ws.columns = [
      { header: '序号', key: 'seq', width: 8 },
      { header: '姓名', key: 'name', width: 14 },
      { header: '部门', key: 'department', width: 18 },
      { header: '工号', key: 'employeeNo', width: 14 },
      { header: '登录名', key: 'username', width: 16 },
      { header: '初始密码', key: 'initialPassword', width: 18 },
      { header: '角色', key: 'roleName', width: 12 },
      { header: '首次登录需改密', key: 'mustChange', width: 16 },
    ];
    accounts.forEach((a, i) => {
      ws.addRow({
        seq: i + 1,
        name: a.name,
        department: a.department,
        employeeNo: a.employeeNo,
        username: a.username,
        initialPassword: a.initialPassword,
        roleName: a.roleName,
        mustChange: '是',
      });
    });
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: 'frozen', ySplit: 1 }];

    applyExcelWatermark(wb, { exporterName: '系统迁移脚本', exporterEmployeeNo: null });

    const outPath =
      argValue('--export') ||
      path.join(
        __dirname,
        '..',
        '..',
        'exports',
        `员工账号清单_${new Date().toISOString().slice(0, 10)}.xlsx`,
      );
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    await wb.xlsx.writeFile(outPath);
    summary.exportPath = outPath;
  }

  console.log(JSON.stringify({ ...summary, updatedPunchLogs: updatedPunch }, null, 2));
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
