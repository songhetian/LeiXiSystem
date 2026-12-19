/** @type {import('jest').Config} */
// 历史 e2e 归档配置：仍通过 `npm run test:e2e:legacy` 在独立 *_test 库中运行，
// 其中部分用例依赖旧演示数据，需先向测试库导入对应夹具后再执行。
const base = require('./jest.config');

module.exports = {
  ...base,
  testRegex: '.*\\.e2e\\.test\\.ts$',
  globalSetup: '<rootDir>/tests/e2e-global-setup.js',
  testPathIgnorePatterns: ['/node_modules/'],
};
