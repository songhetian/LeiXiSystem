'use client';

import { useCachedData, invalidateDataCache } from '@/hooks/use-cached-data';

const CACHE_TTL = 5 * 60 * 1000;
const DICT_PREFIX = 'dict:';

interface UseDictOptions<T> {
  key: string;
  fetcher: () => Promise<T>;
  ttl?: number;
}

/**
 * 字典/参考数据 hook：复用 useCachedData 的共享缓存、并发去重、LRU 与过期清理，
 * 不再单独维护第二套 memoryCache。key 加 `dict:` 前缀便于按前缀失效。
 */
export function useDict<T>({ key, fetcher, ttl = CACHE_TTL }: UseDictOptions<T>) {
  const { data, loading, revalidate } = useCachedData<T>(`${DICT_PREFIX}${key}`, fetcher, {
    staleTime: ttl,
    // 参考数据保持原有语义：不随窗口聚焦自动刷新
    revalidateOnFocus: false,
  });

  return { data: data ?? null, loading, refresh: revalidate };
}

export function clearDictCache(key?: string) {
  invalidateDataCache(key ? `${DICT_PREFIX}${key}` : DICT_PREFIX);
}

export default useDict;
