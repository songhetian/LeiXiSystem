import * as ExcelJS from 'exceljs';
import { beijingDateTimeStr } from './date.util';

/** 打印背景水印底图（600x430 透明 PNG，「内部资料 严禁外传」斜排，静态生成后内嵌避免运行时依赖文件系统） */
const WATERMARK_PNG_BASE64 = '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';

export interface ExportWatermarkInfo {
  exporterName?: string | null;
  exporterEmployeeNo?: string | null;
  exportedAt?: Date;
}

/** 导出水印统一文案：内部资料 + 导出人姓名/工号 + 导出时间 */
export function buildExportWatermarkText(info: ExportWatermarkInfo = {}): string {
  const name = (info.exporterName || '').trim() || '未知用户';
  const no = (info.exporterEmployeeNo || '').trim();
  const who = no ? `${name}（${no}）` : name;
  const time = beijingDateTimeStr(info.exportedAt ?? new Date());
  return `内部资料｜导出人：${who}｜导出时间：${time}`;
}

/**
 * 给整个工作簿应用敏感导出水印：
 * - 页眉/页脚：每页打印都带导出人、导出时间与「内部资料 严禁外传」
 * - 顶部说明行：插到每个 sheet 最上方，屏幕查看即可见
 * - 打印背景水印：每个 sheet 铺一层「内部资料 严禁外传」斜排底图
 */
export function applyExcelWatermark(
  workbook: ExcelJS.Workbook,
  info: ExportWatermarkInfo = {},
): string {
  const text = buildExportWatermarkText(info);
  // 页眉里的 & 是格式转义符，需写成 &&
  const headerText = text.replace(/&/g, '&&');
  const imageId = workbook.addImage({
    base64: `data:image/png;base64,${WATERMARK_PNG_BASE64}`,
    extension: 'png',
  });

  for (const sheet of workbook.worksheets) {
    sheet.headerFooter = {
      ...(sheet.headerFooter ?? {}),
      oddHeader: `&C&"Microsoft YaHei,Bold"&9${headerText}`,
      oddFooter: '&L内部资料 严禁外传&R第 &P 页 / 共 &N 页',
    };
    sheet.addBackgroundImage(imageId);

    // 顶部说明行：插入后同步下移冻结窗格，避免冻结行错位
    const views = sheet.views ?? [];
    for (const view of views) {
      if (view.state === 'frozen' && typeof view.ySplit === 'number' && view.ySplit > 0) {
        view.ySplit += 1;
      }
    }
    sheet.views = views;
    sheet.spliceRows(1, 0, [text]);
    const noteRow = sheet.getRow(1);
    noteRow.font = { size: 9, color: { argb: 'FF8A8A8A' }, italic: true };
    noteRow.alignment = { horizontal: 'left', vertical: 'middle' };
  }

  return text;
}
