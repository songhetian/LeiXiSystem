'use client';

import { notifyError } from '@/lib/request';
import { useState } from 'react';
import { Alert, Button, Input, Message, Modal, Space } from '@arco-design/web-react';
import PageContainer from '@/components/PageContainer';
import ProTable, { ProTableColumn } from '@/components/ProTable';
import StatusTag from '@/components/StatusTag';
import { PermissionGate } from '@/components/PermissionGate';
import { SearchFieldConfig } from '@/components/SearchForm';
import { useCachedData } from '@/hooks/use-cached-data';
import { useUrlFilters } from '@/hooks/use-url-filters';
import { formatDate } from '@/lib/format';
import {
  attendanceApi,
  type LocationReviewListParams,
  type LocationReviewListResult,
  type LocationReviewRow,
} from '@/services/attendance';

// 位置结论：只有 suspicious / outside / unavailable 会进入待审队列
const LOCATION_STATUS_MAP: Record<string, { label: string; color: string }> = {
  suspicious: { label: '围栏边缘', color: 'warning' },
  outside: { label: '明显超出围栏', color: 'danger' },
  unavailable: { label: '定位不可用', color: 'warning' },
  network: { label: '公司网络兜底', color: 'info' },
  normal: { label: '围栏内', color: 'success' },
  home: { label: '居家/外勤免检', color: 'default' },
};

const REVIEW_STATUS_MAP: Record<string, { label: string; color: string }> = {
  pending: { label: '待审核', color: 'warning' },
  approved: { label: '已认可', color: 'success' },
  voided: { label: '已作废', color: 'danger' },
};

const PUNCH_TYPE_LABEL: Record<string, string> = { in: '上班', out: '下班' };

const searchFields: SearchFieldConfig[] = [
  // 首行常驻：位置结论 / 审核状态 / 日期区间；精确工号折进「展开」
  {
    key: 'locationStatus',
    label: '位置结论',
    type: 'select',
    placeholder: '全部异常类型',
    options: Object.entries(LOCATION_STATUS_MAP)
      .filter(([value]) => value !== 'normal')
      .map(([value, { label }]) => ({ value, label })),
  },
  {
    key: 'reviewStatus',
    label: '审核状态',
    type: 'select',
    placeholder: '待审核',
    options: [
      { value: 'pending', label: '待审核' },
      { value: 'approved', label: '已认可' },
      { value: 'voided', label: '已作废' },
      { value: 'all', label: '全部' },
    ],
  },
  { key: 'startDate', label: '开始日期', type: 'date', placeholder: '请选择日期' },
  { key: 'endDate', label: '结束日期', type: 'date', placeholder: '请选择日期' },
  { key: 'employeeNo', label: '工号', type: 'input', placeholder: '精确工号' },
];

type ReviewAction = 'approve' | 'void';

/**
 * 定位异常审核（ADR-0027 批次四）。
 *
 * 页面只做两件事：认可（留痕，不动考勤数据）与作废（撤销该次打卡并重算当日日报）。
 * 位置结论本身不参与迟到/早退/扣款口径 —— 这一点必须在页面上写明，
 * 否则人事会以为「不处理就会影响工资」。
 */
export default function LocationReviewPage() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [searchParams, setSearchParams] = useUrlFilters<Omit<LocationReviewListParams, 'page' | 'pageSize'>>({});
  const [target, setTarget] = useState<{ row: LocationReviewRow; action: ReviewAction } | null>(null);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const cacheKey = `attendance:location-review:${JSON.stringify({ page, pageSize, search: searchParams })}`;
  const { data: result, loading, error, revalidate } = useCachedData<LocationReviewListResult>(
    cacheKey,
    async () => {
      const res = await attendanceApi.getLocationReviewList({ page, pageSize, ...searchParams });
      if (res.code !== 0) throw new Error(res.message || '定位异常列表读取失败');
      return res;
    },
    { staleTime: 30_000 },
  );

  const data = result?.data?.list ?? [];
  const pagination = { current: page, pageSize, total: result?.data?.total ?? 0 };

  const handleSearch = (values: Record<string, any>) => {
    setSearchParams(values);
    setPage(1);
  };

  const handleReset = () => {
    setSearchParams({});
    setPage(1);
  };

  const openReview = (row: LocationReviewRow, action: ReviewAction) => {
    setTarget({ row, action });
    setNote('');
  };

  const closeReview = () => {
    setTarget(null);
    setNote('');
  };

  const submitReview = async () => {
    if (!target) return;
    const trimmed = note.trim();
    // 作废会抹掉一次真实打卡，必须留下依据，后端也会拦
    if (target.action === 'void' && !trimmed) {
      Message.warning('作废打卡必须填写审核意见');
      return;
    }
    setSubmitting(true);
    try {
      const res = target.action === 'void'
        ? await attendanceApi.voidLocationReview(target.row.id, trimmed)
        : await attendanceApi.approveLocationReview(target.row.id, trimmed || undefined);
      if (res.code === 0) {
        Message.success(target.action === 'void' ? '已作废该次打卡，当日日报已重算' : '已认可该次打卡');
        closeReview();
        await revalidate();
      } else {
        notifyError(res, '操作失败');
      }
    } catch (e) {
      notifyError(e, '操作失败');
    } finally {
      setSubmitting(false);
    }
  };

  const columns: ProTableColumn[] = [
    { title: '工号', dataIndex: 'employeeNo', width: 100 },
    { title: '姓名', dataIndex: 'employeeName', width: 100, render: (v: string | null) => v || '--' },
    { title: '部门', dataIndex: 'departmentName', width: 120, render: (v: string | null) => v || '--' },
    {
      title: '打卡时间',
      dataIndex: 'punchTime',
      width: 160,
      render: (v: string) => formatDate(v, 'YYYY-MM-DD HH:mm', '--'),
    },
    {
      title: '类型',
      dataIndex: 'punchType',
      width: 80,
      render: (v: string | null) => (v ? PUNCH_TYPE_LABEL[v] ?? v : '--'),
    },
    {
      title: '位置结论',
      dataIndex: 'locationStatus',
      width: 130,
      render: (v: string) => <StatusTag status={v} statusMap={LOCATION_STATUS_MAP} />,
    },
    {
      title: '距打卡点',
      dataIndex: 'distanceMeters',
      width: 110,
      align: 'center',
      render: (v: number | null) => (v === null || v === undefined ? '--' : `${v} 米`),
    },
    {
      title: '定位精度',
      dataIndex: 'accuracy',
      width: 100,
      align: 'center',
      render: (v: number | null) => (v === null || v === undefined ? '--' : `±${v} 米`),
    },
    { title: '员工说明', dataIndex: 'locationNote', width: 180, ellipsis: true, render: (v: string | null) => v || '--' },
    { title: '来源 IP', dataIndex: 'clientIp', width: 130, render: (v: string | null) => v || '--' },
    {
      title: '审核状态',
      dataIndex: 'locationReviewStatus',
      width: 110,
      render: (v: string | null) => <StatusTag status={v || 'pending'} statusMap={REVIEW_STATUS_MAP} />,
    },
    { title: '审核意见', dataIndex: 'locationReviewNote', width: 180, ellipsis: true, render: (v: string | null) => v || '--' },
    {
      title: '操作',
      dataIndex: 'actions',
      width: 150,
      fixed: 'right',
      render: (_: any, record: LocationReviewRow) => {
        // 已处理的记录不再给动作入口：重复审核会被后端拒绝，前端不该让人点
        if ((record.locationReviewStatus || 'pending') !== 'pending') return <span className="text-text-3">--</span>;
        return (
          <Space>
            <PermissionGate code="attendance:manage">
              <Button size="small" type="text" onClick={() => openReview(record, 'approve')}>认可</Button>
              <Button size="small" type="text" status="danger" onClick={() => openReview(record, 'void')}>作废</Button>
            </PermissionGate>
          </Space>
        );
      },
    },
  ];

  return (
    <PageContainer>
      <Alert
        type="info"
        showIcon={false}
        style={{ marginBottom: 12 }}
        content="定位异常只做取证复核：认可与作废都不会改变迟到/早退/扣款口径；作废会撤销该次打卡并按剩余打卡重算当日日报。"
      />
      <ProTable
        columns={columns}
        data={data}
        rowKey="id"
        loading={loading}
        error={error}
        onRetry={revalidate}
        searchFields={searchFields}
        searchInitialValues={searchParams}
        searchColumn={4}
        onSearch={handleSearch}
        onReset={handleReset}
        pagination={pagination}
        onPageChange={(nextPage, nextSize) => {
          setPage(nextPage);
          setPageSize(nextSize);
        }}
      />
      <Modal
        title={target?.action === 'void' ? '作废该次打卡' : '认可该次打卡'}
        visible={!!target}
        onCancel={closeReview}
        onOk={submitReview}
        confirmLoading={submitting}
        okText={target?.action === 'void' ? '确认作废' : '确认认可'}
        cancelText="取消"
      >
        <div className="text-text-2 text-sm mb-2">
          {target?.action === 'void'
            ? '作废后该次打卡不再计入当日出勤，日报会按剩余打卡重算。请填写依据，便于事后追溯。'
            : '认可仅留痕，不修改打卡与日报数据。审核意见可选。'}
        </div>
        {target && (
          <div className="text-text-3 text-xs mb-2">
            工号 {target.row.employeeNo} · {formatDate(target.row.punchTime, 'YYYY-MM-DD HH:mm', '--')} ·
            {' '}{LOCATION_STATUS_MAP[target.row.locationStatus]?.label ?? target.row.locationStatus}
          </div>
        )}
        <Input.TextArea
          value={note}
          onChange={setNote}
          placeholder={target?.action === 'void' ? '请填写作废依据（必填）' : '审核意见（可选）'}
          maxLength={200}
          showWordLimit
          autoSize={{ minRows: 3, maxRows: 5 }}
        />
      </Modal>
    </PageContainer>
  );
}
