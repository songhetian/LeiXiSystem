'use client';

import { useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';

/** 不属于筛选条件的 query 参数：页内 Tab 等，筛选回写时原样保留、不接管 */
const EXCLUDED_KEYS = new Set(['tab']);

export interface UrlFiltersOptions {
  /** 需要按数字还原的字段（默认按初始值类型推断） */
  numberKeys?: string[];
}

function parseUrlValue(raw: string, fallback: unknown, forceNumber: boolean): unknown {
  if (forceNumber || typeof fallback === 'number') {
    const n = Number(raw);
    return raw !== '' && Number.isFinite(n) ? n : fallback;
  }
  if (typeof fallback === 'boolean') return raw === 'true' || raw === '1';
  return raw;
}

/**
 * 列表页筛选状态与 URL query 双向同步。
 *
 * - 首次挂载：从地址栏读取已保存的筛选值作为初始 state，刷新/分享/从消息跳回不丢条件；
 * - 状态变化：用 history.replaceState 回写（不产生历史记录、不打断前进后退栈），
 *   空值与重置后的字段从 URL 移除，无关参数（如合并页的 ?tab=）原样保留。
 *
 * 依赖 window.location / history 而非 next/navigation：
 * 列表页组件在单测与嵌套路由下都能安全挂载，不额外要求路由上下文。
 */
export function useUrlFilters<T extends Record<string, any>>(
  initial: T,
  options: UrlFiltersOptions = {},
): [T, Dispatch<SetStateAction<T>>] {
  const numberKeysRef = useRef(new Set(options.numberKeys ?? []));

  const [state, setState] = useState<T>(() => {
    if (typeof window === 'undefined') return initial;
    const sp = new URLSearchParams(window.location.search);
    const next: Record<string, any> = { ...initial };
    let restored = false;
    sp.forEach((raw, key) => {
      if (EXCLUDED_KEYS.has(key) || raw === '') return;
      next[key] = parseUrlValue(raw, (initial as Record<string, any>)[key], numberKeysRef.current.has(key));
      restored = true;
    });
    return restored ? (next as T) : initial;
  });

  // 记录出现过的字段：状态被整体替换（如重置成 {}）时，也要把旧字段从 URL 上摘掉
  const knownKeysRef = useRef<Set<string>>(
    new Set([...Object.keys(initial), ...(options.numberKeys ?? [])]),
  );

  useEffect(() => {
    Object.keys(state).forEach((key) => knownKeysRef.current.add(key));
  }, [state]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    let changed = false;
    knownKeysRef.current.forEach((key) => {
      if (EXCLUDED_KEYS.has(key)) return;
      const value = (state as Record<string, any>)[key];
      const isEmpty = value === undefined || value === null || value === '';
      if (isEmpty) {
        if (url.searchParams.has(key)) {
          url.searchParams.delete(key);
          changed = true;
        }
      } else if (url.searchParams.get(key) !== String(value)) {
        url.searchParams.set(key, String(value));
        changed = true;
      }
    });
    if (!changed) return;
    const next = `${url.pathname}${url.search}${url.hash}`;
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (next !== current) {
      window.history.replaceState(window.history.state, '', next);
    }
  }, [state]);

  return [state, setState];
}
