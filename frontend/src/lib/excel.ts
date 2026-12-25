import { formatDateTime } from '@/lib/format';
import { useAuthStore } from '@/store/auth';

/** Excel/CSV 注入：以这些字符开头的字符串可能被电子表格当作公式执行 */
const DANGEROUS_CELL_PREFIX = /^[=+\-@\t\r]/;

/** 导出水印说明：内部资料 + 导出人姓名/账号 + 导出时间 */
export function buildExportWatermark(): string {
  const user = useAuthStore.getState().user;
  const exporter = user?.name
    ? `${user.name}${user.username && user.username !== user.name ? `（${user.username}）` : ''}`
    : '未知用户';
  return `内部资料｜导出人：${exporter}｜导出时间：${formatDateTime(new Date().toISOString())}`;
}

/**
 * 对单元格值进行公式注入防护。
 * 数值原样返回；文本以 = + - @ (Tab/CR) 开头时前置单引号，使其被当作纯文本读取。
 */
export function sanitizeCell(v: string | number): string | number {
  if (typeof v === 'number') return v;
  if (DANGEROUS_CELL_PREFIX.test(v)) {
    return `'${v}`;
  }
  return v;
}

export interface ExportColumn<T = any> {
  /** 表头（中文） */
  title: string;
  /** 行中对应字段，或由 value 提供取值逻辑 */
  dataIndex?: keyof T | string;
  /** 自定义取值（用于嵌套字段 / 格式化 / 状态码转中文） */
  value?: (row: T) => string | number | null | undefined;
}

/** 按 dataIndex 读字段：dataIndex 允许是「不在 keyof T 里」的路径串，故此处收窄一次再取值 */
function readField(row: unknown, key: string): unknown {
  if (typeof row !== 'object' || row === null) return undefined;
  return (row as Record<string, unknown>)[key];
}

function cellValue<T>(col: ExportColumn<T>, row: T): string | number {
  const v: unknown = col.value ? col.value(row) : col.dataIndex ? readField(row, String(col.dataIndex)) : undefined;
  if (v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v))) return '';
  // 数值保持数字单元格（负数不能被当成公式文本加单引号，金额列才能直接求和）
  if (typeof v === 'number') return v;
  return sanitizeCell(String(v));
}

/**
 * 将行数据导出为 Excel(.xlsx) 文件。
 * 返回 true 表示已导出；rows 为空时返回 false。
 */
export async function exportToExcel<T = any>(
  filename: string,
  sheetName: string,
  columns: ExportColumn<T>[],
  rows: T[],
): Promise<boolean> {
  if (!rows || rows.length === 0) return false;
  // xlsx 体积较大且仅在用户点击导出时使用：动态导入避免进入首屏包
  const XLSX = await import('xlsx');

  // 顶部说明行（导出水印）+ 中文表头 + 数据行，保证导出列顺序与表头一致
  const aoa: (string | number)[][] = [[buildExportWatermark()], columns.map((c) => c.title)];
  rows.forEach((row) => {
    aoa.push(columns.map((c) => cellValue(c, row)));
  });

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = columns.map((c) => ({ wch: 18 }));

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  XLSX.writeFile(wb, filename);
  return true;
}