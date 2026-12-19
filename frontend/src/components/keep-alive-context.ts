'use client';

import { createContext, useContext } from 'react';

/**
 * 当前子树是否处于 KeepAlive 的激活页签。
 * 默认 true（未使用 KeepAlive 的独立页面）；KeepAliveHost 会为每个缓存页签提供对应布尔值，
 * 供 useCachedData 等 hook 在隐藏页签中暂停聚焦刷新。
 */
export const KeepAliveActiveContext = createContext(true);

export function useIsPageActive(): boolean {
  return useContext(KeepAliveActiveContext);
}
