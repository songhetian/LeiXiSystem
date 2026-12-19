/**
 * e2e 安全守卫：禁止在业务库/生产库上运行 e2e。
 * 测试会创建/清理夹具，历史上部分 e2e 还会清库；必须连接库名含 test 的独立测试库。
 */
module.exports = async () => {
  const url = process.env.DATABASE_URL || '';
  let dbName = '';
  try {
    dbName = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  } catch {
    dbName = '';
  }
  if (!/test/i.test(dbName)) {
    throw new Error(
      `[e2e] 拒绝在非测试数据库 "${dbName || '(未配置 DATABASE_URL)'}" 上运行 e2e。` +
        '请使用 `npm run test:e2e`（自动创建并连接 *_test 库），避免误清业务/生产数据。',
    );
  }
};
