import { getTzParts } from '@/lib/format';

/** 过渡期导入的默认设备号（与后端 PunchLogsService.DEFAULT_IMPORT_DEVICE 对齐） */
export const DEFAULT_IMPORT_DEVICE = 'IMPORT';

/** 工号规则与 @lei/shared employeeNoSchema 保持一致：2-20 位字母/数字/连字符 */
const EMPLOYEE_NO_RE = /^[A-Za-z0-9-]{2,20}$/;

export interface PunchImportRow {
  employeeNo: string;
  /** 北京时间 'YYYY-MM-DD HH:mm:ss'（后端按北京时间解析） */
  punchTime: string;
  deviceNo: string;
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * 是否为「只有日期、没有时分」的打卡时间单元格。
 *
 * 过渡期 Excel 里常出现只填日期（如 2026-12-16）的脏数据；此前缺省补成 00:00:00 入库，
 * 会被当成当天凌晨打卡参与日报计算，迟到/早退/缺卡全部失真（例如 09:00 班次被算出
 * 540 分钟迟到）。现在导入时直接报错拒绝该行，不再静默补零点。
 *
 * 注意：Excel 日期单元格经 cellDates 读出来是「当天 00:00:00」的 Date，
 * 与真正的零点打卡无法区分；考虑到零点打卡极少且补 00:00 的破坏性更大，统一按只有日期拒绝。
 */
export function isDateOnlyPunchTime(value: unknown): boolean {
  if (typeof value === 'string') {
    return /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(value.trim());
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const { HH, mm, ss } = getTzParts(value);
    return HH === '00' && mm === '00' && ss === '00';
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Excel 1900 日期序列号（未开启 cellDates 时的兜底）
    const utcMs = Math.round((value - 25569) * 86400 * 1000);
    return isDateOnlyPunchTime(new Date(utcMs));
  }
  return false;
}

/**
 * 把 Excel 单元格（Date / Excel 序列号 / 文本）统一成北京时间 'YYYY-MM-DD HH:mm:ss'。
 * 无法识别、只有日期没有时分、或日历溢出（如 2026-02-30）返回 null。
 */
export function normalizePunchTime(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    if (isDateOnlyPunchTime(value)) return null;
    const { Y, M, D, HH, mm, ss } = getTzParts(value);
    return `${Y}-${M}-${D} ${HH}:${mm}:${ss}`;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Excel 1900 日期序列号（未开启 cellDates 时的兜底）
    const utcMs = Math.round((value - 25569) * 86400 * 1000);
    return normalizePunchTime(new Date(utcMs));
  }
  if (typeof value === 'string') {
    const s = value.trim().replace(/\//g, '-');
    if (!s) return null;
    // 必须带时分（HH:mm）：只有日期的字符串直接判非法，不再补 00:00:00
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const hour = Number(m[4]);
    const minute = Number(m[5]);
    const second = Number(m[6] ?? 0);
    if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return null;
    // 拒绝日历溢出（2026-02-30 之类）
    if (new Date(Date.UTC(year, month - 1, day)).getUTCDate() !== day) return null;
    return `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}:${pad(second)}`;
  }
  return null;
}

/**
 * 解析打卡导入 Excel 行。
 * 逐行校验工号/打卡时间，错误行单独报告（带行号），不影响其它有效行。
 */
export function parsePunchImportRows(rawRows: Record<string, unknown>[]): {
  items: PunchImportRow[];
  errors: string[];
} {
  const items: PunchImportRow[] = [];
  const errors: string[] = [];

  rawRows.forEach((raw, idx) => {
    const rowNo = idx + 2; // 表头占第 1 行
    const pick = (...keys: string[]) => {
      for (const k of keys) {
        const v = raw[k];
        if (v !== undefined && v !== null && v !== '') return v;
      }
      return undefined;
    };
    const noRaw = pick('工号', 'employeeNo', 'employee_no');
    const timeRaw = pick('打卡时间', 'punchTime', 'punch_time');
    const devRaw = pick('设备号', 'deviceNo', 'device_no');

    const employeeNo = String(noRaw ?? '').trim();
    if (!employeeNo && (timeRaw === undefined || timeRaw === '')) return; // 空行跳过
    if (!EMPLOYEE_NO_RE.test(employeeNo)) {
      errors.push(`第 ${rowNo} 行工号格式错误：${employeeNo || '（空）'}`);
      return;
    }
    if (isDateOnlyPunchTime(timeRaw)) {
      errors.push(
        `第 ${rowNo} 行打卡时间只有日期缺少时分：${String(timeRaw)}（请补全为 YYYY-MM-DD HH:mm:ss）`,
      );
      return;
    }
    const punchTime = normalizePunchTime(timeRaw);
    if (!punchTime) {
      errors.push(`第 ${rowNo} 行打卡时间格式错误：${String(timeRaw ?? '（空）')}`);
      return;
    }
    const deviceNo = String(devRaw ?? '').trim().replace(/[,\r\n]/g, '') || DEFAULT_IMPORT_DEVICE;
    items.push({ employeeNo, punchTime, deviceNo });
  });

  return { items, errors };
}

/** 组装后端 POST /attendance/punch/import 约定的 CSV 文本 */
export function buildPunchImportCsv(items: PunchImportRow[]): string {
  const lines = [
    '工号,打卡时间,设备号',
    ...items.map((r) => `${r.employeeNo},${r.punchTime},${r.deviceNo.replace(/[,\r\n]/g, '')}`),
  ];
  return lines.join('\n');
}
