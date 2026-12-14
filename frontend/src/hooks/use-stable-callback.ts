'use client';

import { useCallback, useRef } from 'react';

/**
 * 稳定回调：返回一个**引用永不变化**、但内部始终调用最新实现的函数。
 *
 * 用途：把回调传给 `React.memo` 子组件时，如果回调本身每次渲染都重建，
 * memo 的浅比较必然失败，整棵子树都要重新 reconcile。排班日历是
 * 「员工 × 日期」的大网格（实测 84 人 × 31 天 = 2604 个单元格、
 * 约 1.5 万 DOM 节点），一次 props 抖动就是 100ms 级的主线程占用。
 *
 * 注意与 useCallback 的区别：useCallback 在依赖变化时换新引用（memo 失效），
 * 这里引用恒定、值走 ref —— 只适用于「事件回调」，不能用于 render 期间读取的值。
 */
export function useStableCallback<Args extends unknown[], R>(
  fn: (...args: Args) => R,
): (...args: Args) => R {
  const ref = useRef(fn);
  // 每次渲染同步最新实现：调用时机永远晚于渲染，不会读到本次渲染之前的值
  ref.current = fn;
  return useCallback((...args: Args) => ref.current(...args), []);
}
