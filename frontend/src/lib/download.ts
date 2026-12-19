/**
 * 触发浏览器下载 Blob。
 * 统一收口「创建 objectURL → 临时 a 标签 → 点击 → 释放」这段重复逻辑。
 */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
