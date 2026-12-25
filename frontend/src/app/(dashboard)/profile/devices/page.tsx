'use client';

import { useState } from 'react';
import { Button, Message, Table, Tag } from '@arco-design/web-react';
import type { TableColumnProps } from '@arco-design/web-react';
import PageContainer from '@/components/PageContainer';
import DataState from '@/components/DataState';
import ConfirmButton from '@/components/ConfirmButton';
import { authApi, LoginDevice } from '@/services/auth';
import { useCachedData } from '@/hooks/use-cached-data';
import { formatDateTime } from '@/lib/format';

const CACHE_KEY = 'auth:devices';

/**
 * 登录设备管理：列出该账号当前在线的设备会话（电脑、手机可同时在线），
 * 让用户能自己发现「不是我登的」并单独下线，而不影响当前设备。
 */
export default function LoginDevicesPage() {
  const [busy, setBusy] = useState(false);
  const { data, loading, error, revalidate } = useCachedData<LoginDevice[]>(
    CACHE_KEY,
    async () => {
      const res = await authApi.listDevices();
      // 空清单是正常结果（仅旧版未记录会话的设备），不能返回 null
      return res.code === 0 ? res.data?.list ?? [] : [];
    },
    // 设备清单是低频变化的敏感数据，切回页签没必要每次重拉
    { staleTime: 30_000 },
  );

  const list = data ?? [];
  const others = list.filter((d) => !d.current).length;

  const revokeOne = async (device: LoginDevice) => {
    setBusy(true);
    try {
      const res = await authApi.revokeDevice(device.id);
      Message.success(res.message || '已下线该设备');
      await revalidate();
    } catch (e: any) {
      // 请求层已弹过 Toast（surfaced），这里只补刷新，避免清单停在旧状态
      await revalidate();
    } finally {
      setBusy(false);
    }
  };

  const revokeOthers = async () => {
    setBusy(true);
    try {
      const res = await authApi.revokeOtherDevices();
      Message.success(res.message || '已退出其他设备');
      await revalidate();
    } catch {
      await revalidate();
    } finally {
      setBusy(false);
    }
  };

  const columns: TableColumnProps<LoginDevice>[] = [
    {
      title: '设备',
      dataIndex: 'device',
      render: (_: unknown, record: LoginDevice) => (
        <span className="flex items-center gap-2">
          {record.device}
          {record.current && <Tag size="small" color="arcoblue">当前设备</Tag>}
        </span>
      ),
    },
    { title: 'IP', dataIndex: 'ip', render: (v: string) => v || '-' },
    {
      title: '登录时间',
      dataIndex: 'createdAt',
      render: (v: number) => formatDateTime(v ? new Date(v) : null),
    },
    {
      title: '最近活跃',
      dataIndex: 'lastSeenAt',
      render: (v: number) => formatDateTime(v ? new Date(v) : null),
    },
    {
      title: '操作',
      fixed: 'right',
      dataIndex: 'op',
      width: 120,
      render: (_: unknown, record: LoginDevice) =>
        record.current ? (
          <span className="text-text-3 text-xs">本机请用「退出登录」</span>
        ) : (
          <ConfirmButton
            type="text"
            status="danger"
            content={`下线后该设备需要重新输入密码登录，确定下线「${record.device}」吗？`}
            okText="下线"
            onConfirm={() => revokeOne(record)}
          >
            下线
          </ConfirmButton>
        ),
    },
  ];

  return (
    <PageContainer
      title="登录设备"
      subTitle="电脑、手机可同时在线；这里显示当前登录设备，可下线不认识的设备或退出其他设备"
      action={
        <Button
          status="danger"
          disabled={busy || others === 0}
          onClick={revokeOthers}
          loading={busy}
        >
          退出其他设备{others > 0 ? `（${others}）` : ''}
        </Button>
      }
    >
      <DataState
        loading={loading}
        error={error}
        onRetry={revalidate}
        isEmpty={!loading && !error && list.length === 0}
        emptyText="暂无已记住登录的设备"
      >
        <Table
          rowKey="id"
          columns={columns}
          data={list}
          pagination={false}
          border={false}
          noDataElement={null}
        />
      </DataState>
    </PageContainer>
  );
}
