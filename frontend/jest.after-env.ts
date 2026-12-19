// 每个用例前把地址栏还原为干净路径：useUrlFilters 会把筛选条件写进 URL，
// 避免同一文件内上一个用例遗留的 query 影响下一个用例的初始状态。
beforeEach(() => {
  if (typeof window !== 'undefined' && window.history?.replaceState) {
    window.history.replaceState({}, '', '/');
  }
});
