/** @type {import('jest').Config} */
// e2e 专用配置：必须通过 `npm run test:e2e` 运行。
// 该命令会自动创建并连接独立的 *_test 测试库，globalSetup 会拒绝非测试库，避免误清业务数据。
const base = require('./jest.config');
const { testRegex: _unusedRegex, ...baseRest } = base;

module.exports = {
  ...baseRest,
  // 默认只跑已维护、基于独立夹具的 e2e；历史遗留 e2e 已归档到 legacy 配置
  testMatch: [
    '<rootDir>/tests/concurrency-data-consistency.e2e.test.ts',
    '<rootDir>/tests/attendance-field-work.e2e.test.ts',
    '<rootDir>/tests/resign-settlement-concurrency.e2e.test.ts',
    '<rootDir>/tests/adr0044-migration.e2e.test.ts',
  ],
  globalSetup: '<rootDir>/tests/e2e-global-setup.js',
  testPathIgnorePatterns: ['/node_modules/'],
};
