'use client';

import { notifyError } from '@/lib/request';
import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import {
  Message,
  Descriptions,
  Button,
  Space,
  Card,
  Modal,
  Form,
  Input,
  Select,
  InputNumber,
  DatePicker,
  Divider,
} from '@arco-design/web-react';
import PageContainer from '@/components/PageContainer';
import StatusTag from '@/components/StatusTag';
import DataState from '@/components/DataState';
import { PermissionGate } from '@/components/PermissionGate';
import { employeeApi, Employee } from '@/services/employee';
import {
  attendanceApi,
  BalanceChangeRow,
  CompTimeBalance,
  ResignSettlement,
} from '@/services/attendance';
import { usePermission } from '@/hooks/use-permission';
import { useDepartments, usePositions } from '@/hooks/use-departments';
import { useCachedData } from '@/hooks/use-cached-data';
import { formatMoney } from '@/lib/format';
import EmployeeDetailTabs from '@/features/employee/components/EmployeeDetailTabs';

// 员工状态统一走公共 StatusTag
const STATUS_MAP: Record<string, { label: string; color: string }> = {
  active: { label: '在职', color: 'success' },
  inactive: { label: '待入职', color: 'warning' },
  resigned: { label: '已离职', color: 'danger' },
};

const COMP_TIME_SOURCE_LABELS: Record<string, string> = {
  overtime: '加班转调休',
  conversion: '假期折算',
  reward: '奖励/补偿',
  manual: '手工发放',
  other: '其他',
};

const MANUAL_GRANT_SOURCE_OPTIONS = [
  { label: '手工发放（manual）', value: 'manual' },
  { label: '假期折算（conversion）', value: 'conversion' },
  { label: '奖励/补偿（reward）', value: 'reward' },
  { label: '其他（other）', value: 'other' },
];

export default function EmployeeDetailPage() {
  const params = useParams();
  const router = useRouter();
  const { can } = usePermission();
  const [editVisible, setEditVisible] = useState(false);
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const { departments } = useDepartments();
  const { positions } = usePositions();
  const { data: groupsRes } = useCachedData<{
    code: number;
    data?: { list: { id: number; name: string }[] };
  }>('attendance-groups:all', () => attendanceApi.getAttendanceGroups(), { staleTime: 300_000 });
  const attendanceGroups = groupsRes?.code === 0 && groupsRes.data?.list ? groupsRes.data.list : [];

  const [resignVisible, setResignVisible] = useState(false);
  const [resignForm] = Form.useForm();
  const [resigning, setResigning] = useState(false);
  const [settling, setSettling] = useState(false);
  const [grantVisible, setGrantVisible] = useState(false);
  const [grantForm] = Form.useForm();
  const [granting, setGranting] = useState(false);

  const id = Number(params?.id);
  const canViewAttendance = can('attendance:view');
  const canManageAttendance = can('attendance:manage');

  // SWR 缓存：详情按 id 共享缓存，路由 id 变化自动重拉；编辑/离职后 revalidate() 强刷
  const { data: employee, loading, error, revalidate } = useCachedData<Employee>(
    `employee:detail:${id || 'none'}`,
    async () => {
      // 无有效 id（异常路由）不发起请求，保持 isEmpty 兜底语义
      if (!id) return null as unknown as Employee;
      const res = await employeeApi.getById(id);
      if (res.code === 0 && res.data) {
        return res.data;
      }
      throw new Error(res.message || '获取员工信息失败');
    },
  );

  // 离职结算（ADR-0044）：仅离职员工展示卡片
  const isResigned = employee?.status === 'resigned' || !!employee?.resignDate;
  const {
    data: settlementRes,
    revalidate: revalidateSettlement,
  } = useCachedData<{ code: number; message?: string; data?: { settlement: ResignSettlement | null } }>(
    `employee:resign-settlement:${id || 'none'}:${isResigned ? 'resigned' : 'active'}`,
    async () => {
      if (!id || !isResigned) return { code: 0, data: { settlement: null } };
      const res = await attendanceApi.getResignSettlement(id);
      if (res.code !== 0) throw new Error(res.message || '读取离职结算失败');
      return res;
    },
  );
  const settlement = settlementRes?.data?.settlement ?? null;

  // 调休余额与流水台账（ADR-0044）：无 attendance:view 权限时不发起请求
  const { data: compTimeRes, revalidate: revalidateCompTime } = useCachedData<{
    code: number;
    data?: CompTimeBalance;
  }>(
    `employee:comp-time:${id || 'none'}:${canViewAttendance ? 'view' : 'none'}`,
    async () => {
      if (!id || !canViewAttendance) return { code: 0 };
      const res = await attendanceApi.getCompTimeBalance(id);
      if (res.code !== 0) throw new Error(res.message || '读取调休余额失败');
      return res;
    },
  );
  const { data: changesRes, revalidate: revalidateChanges } = useCachedData<{
    code: number;
    data?: { list: BalanceChangeRow[]; total: number };
  }>(
    `employee:balance-changes:${id || 'none'}:${canViewAttendance ? 'view' : 'none'}`,
    async () => {
      if (!id || !canViewAttendance) return { code: 0, data: { list: [], total: 0 } };
      const res = await attendanceApi.getBalanceChanges({ employeeId: id, page: 1, pageSize: 10 });
      if (res.code !== 0) throw new Error(res.message || '读取调休流水失败');
      return res;
    },
  );
  const compTime = compTimeRes?.data;
  const balanceChanges = changesRes?.data?.list ?? [];

  const handleGrantCompTime = async () => {
    const values = await grantForm.validate();
    setGranting(true);
    try {
      const res = await attendanceApi.grantCompTime({
        employeeId: id,
        days: Number(values.days),
        source: values.source,
        reason: values.reason,
        effectiveDate: values.effectiveDate || undefined,
      });
      if (res.code === 0) {
        Message.success('调休调整成功');
        setGrantVisible(false);
        grantForm.resetFields();
        await Promise.all([revalidateCompTime(), revalidateChanges()]);
      } else {
        notifyError(res, '调整失败');
      }
    } catch {
      Message.error('调整失败');
    } finally {
      setGranting(false);
    }
  };

  const handleSettle = async () => {
    setSettling(true);
    try {
      const res = await attendanceApi.settleResignation(id);
      if (res.code === 0) {
        Message.success('离职结算已完成');
        await revalidateSettlement();
      } else {
        notifyError(res, '结算失败');
      }
    } catch {
      Message.error('结算失败');
    } finally {
      setSettling(false);
    }
  };

  const openEdit = () => {
    if (!employee) return;
    form.setFieldsValue({
      name: employee.name,
      departmentId: employee.departmentId,
      positionId: employee.positionId,
      attendanceGroupId: employee.attendanceGroupId,
      hireDate: employee.hireDate,
      phone: employee.phone,
      salary: Number(employee.salary),
    });
    setEditVisible(true);
  };

  const handleSave = async () => {
    const values = await form.validate();
    setSaving(true);
    try {
      const res = await employeeApi.update(id, {
        ...values,
        attendanceGroupId: values.attendanceGroupId ? Number(values.attendanceGroupId) : null,
        salary: values.salary?.toString(),
      });
      if (res.code === 0) {
        Message.success('保存成功');
        setEditVisible(false);
        await revalidate();
      } else {
        notifyError(res, '保存失败');
      }
    } catch (e) {
      Message.error('保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleResign = async () => {
    const values = await resignForm.validate();
    setResigning(true);
    try {
      const res = await employeeApi.resign(id, values);
      if (res.code === 0) {
        Message.success('已办理离职');
        setResignVisible(false);
        await revalidate();
      } else {
        notifyError(res, '操作失败');
      }
    } catch (e) {
      Message.error('操作失败');
    } finally {
      setResigning(false);
    }
  };

  return (
    <PageContainer >
      <Card className="rounded-md">
        <DataState loading={loading} error={error} onRetry={() => { void revalidate(); }} isEmpty={!employee}>
          {employee && (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 16 }}>
              <Space size="medium">
                <h2 style={{ margin: 0 }}>{employee.name}</h2>
                <StatusTag status={employee.status} statusMap={STATUS_MAP} />
              </Space>
              <Space>
                <PermissionGate code="attendance:view">
                  <Button onClick={() => router.push(`/attendance/settings?scope=employee&targetId=${id}`)}>
                    加班规则配置
                  </Button>
                </PermissionGate>
                {/* 编辑/离职为管理动作 → employee:manage，无权限不渲染（员工查看自己详情不受影响） */}
                <PermissionGate code="employee:manage">
                  <Button onClick={openEdit}>编辑</Button>
                </PermissionGate>
                {employee.status === 'active' && (
                  <PermissionGate code="employee:manage">
                    <Button status="warning" onClick={() => setResignVisible(true)}>
                      办理离职
                    </Button>
                  </PermissionGate>
                )}
              </Space>
            </div>

            <Divider />

            <Descriptions
              column={2}
              title="基本信息"
              data={[
                { label: '工号', value: employee.employeeNo },
                { label: '手机号', value: employee.phone || '-' },
                { label: '部门', value: employee.departmentName || employee.department?.name || '-' },
                { label: '岗位', value: employee.positionName || employee.position?.name || '-' },
                { label: '考勤组', value: employee.attendanceGroupName || employee.attendanceGroup?.name || '-' },
                { label: '入职日期', value: employee.hireDate },
                { label: '离职日期', value: employee.resignDate || '-' },
                { label: '薪资', value: employee.salary ? `¥ ${formatMoney(employee.salary, '-')}` : '-' },
                { label: '创建时间', value: employee.createdAt || '-' },
              ]}
            />
          </>
        )}
        </DataState>
      </Card>

      {employee && isResigned && (
        <Card
          className="rounded-md"
          style={{ marginTop: 16 }}
          title="剩余加班/调休结算"
          extra={
            !settlement && (
              <PermissionGate code="employee:manage">
                <Button type="primary" loading={settling} onClick={handleSettle}>
                  办理离职结算
                </Button>
              </PermissionGate>
            )
          }
        >
          {settlement ? (
            <Space direction="vertical" size={12} style={{ width: '100%' }}>
              <Descriptions
                column={2}
                data={[
                  { label: '离职日期', value: settlement.resignDate?.slice(0, 10) || '-' },
                  { label: '结算时间', value: settlement.settledAt?.slice(0, 19).replace('T', ' ') || '-' },
                  { label: '保留待选转加班费（小时）', value: String(settlement.overtimePayHours) },
                  { label: '调休折现天数', value: String(settlement.cashoutDays) },
                  { label: '调休折现金额', value: `¥ ${formatMoney(settlement.cashoutAmount, '0.00')}` },
                  { label: '不可折现清零天数', value: String(settlement.clearedDays) },
                ]}
              />
              {(settlement.detail?.sources ?? []).map((s) => (
                <div key={s.source}>
                  {`${s.source}：剩余 ${s.balanceDays} 天，${
                    s.cashable
                      ? `折现 ${s.cashoutDays} 天（¥ ${formatMoney(s.cashoutAmount, '0.00')}）`
                      : `清零 ${s.clearedDays} 天`
                  }`}
                </div>
              ))}
            </Space>
          ) : (
            <div>尚未办理离职结算，点击右上角「办理离职结算」按来源结算剩余加班与调休。</div>
          )}
        </Card>
      )}

      {employee && canViewAttendance && (
        <Card
          className="rounded-md"
          style={{ marginTop: 16 }}
          title="调休余额与流水"
          extra={
            canManageAttendance && (
              <Button type="primary" onClick={() => setGrantVisible(true)}>
                发放/调整调休
              </Button>
            )
          }
        >
          <Space direction="vertical" size={12} style={{ width: '100%' }}>
            {compTime ? (
              <Space wrap size={16}>
                <span>
                  累计 {compTime.accruedHours} 小时 / 已用 {compTime.usedHours} 小时 / 剩余{' '}
                  <strong>{compTime.balanceHours}</strong> 小时
                </span>
                {(compTime.bySource ?? []).map((item) => (
                  <span key={item.source}>
                    {COMP_TIME_SOURCE_LABELS[item.source] ?? item.source}：{item.balanceDays} 天
                  </span>
                ))}
              </Space>
            ) : (
              <div className="lx-settings-card-desc">暂无调休余额</div>
            )}
            {balanceChanges.length === 0 ? (
              <div className="lx-settings-card-desc">暂无调休流水</div>
            ) : (
              <div>
                {balanceChanges.map((change) => {
                  const amount = Number(change.amount);
                  return (
                    <div
                      key={change.id}
                      style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '2px 0' }}
                    >
                      <span>
                        {change.createdAt?.slice(0, 10) || '-'} {change.reason || '-'}
                        {change.source ? ` · ${COMP_TIME_SOURCE_LABELS[change.source] ?? change.source}` : ''}
                      </span>
                      <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                        {amount > 0 ? '+' : ''}
                        {amount} 天
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </Space>
        </Card>
      )}

      {employee && (
        <Card className="rounded-md" style={{ marginTop: 16 }}>
          <EmployeeDetailTabs employeeId={employee.id} />
        </Card>
      )}

      <Modal
        title="编辑员工"
        visible={editVisible}
        onOk={handleSave}
        onCancel={() => setEditVisible(false)}
        confirmLoading={saving}
        okText="保存"
        cancelText="取消"
      >
        <Form form={form} layout="vertical">
          <Form.Item label="姓名" field="name" rules={[{ required: true }]}>
            <Input placeholder="请输入姓名" />
          </Form.Item>
          <Form.Item label="部门" field="departmentId" rules={[{ required: true }]}>
            <Select
              placeholder="请选择部门"
              options={departments.map((d) => ({ label: d.name, value: d.id }))}
            />
          </Form.Item>
          <Form.Item label="岗位" field="positionId">
            <Select
              placeholder="请选择岗位"
              allowClear
              options={positions.map((p) => ({ label: p.name, value: p.id }))}
            />
          </Form.Item>
          <Form.Item label="考勤组" field="attendanceGroupId">
            <Select
              placeholder="请选择考勤组"
              allowClear
              options={attendanceGroups.map((g) => ({ label: g.name, value: g.id }))}
            />
          </Form.Item>
          <Form.Item label="入职日期" field="hireDate" rules={[{ required: true }]}>
            <DatePicker style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item label="手机号" field="phone">
            <Input placeholder="请输入手机号" />
          </Form.Item>
          <Form.Item label="薪资" field="salary">
            <InputNumber style={{ width: '100%' }} min={0} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="发放/调整调休"
        visible={grantVisible}
        onOk={handleGrantCompTime}
        onCancel={() => setGrantVisible(false)}
        confirmLoading={granting}
        okText="确定"
        cancelText="取消"
      >
        <Form form={grantForm} layout="vertical">
          <Form.Item
            label="天数（正数发放，负数扣减）"
            field="days"
            rules={[{ required: true, message: '请输入调休天数' }]}
          >
            <InputNumber style={{ width: '100%' }} step={0.5} />
          </Form.Item>
          <Form.Item label="来源" field="source" initialValue="manual" rules={[{ required: true }]}>
            <Select options={MANUAL_GRANT_SOURCE_OPTIONS} />
          </Form.Item>
          <Form.Item
            label="原因"
            field="reason"
            rules={[{ required: true, message: '请输入调整原因' }]}
          >
            <Input.TextArea rows={2} placeholder="请输入调整原因" />
          </Form.Item>
          <Form.Item label="生效日期" field="effectiveDate" extra="留空默认当天（YYYY-MM-DD）">
            <Input placeholder="YYYY-MM-DD" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="办理离职"
        visible={resignVisible}
        onOk={handleResign}
        onCancel={() => setResignVisible(false)}
        confirmLoading={resigning}
        okText="确认"
        cancelText="取消"
      >
        <Form form={resignForm} layout="vertical">
          <Form.Item label="离职日期" field="resignDate">
            <DatePicker style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item label="离职原因" field="reason">
            <Input.TextArea rows={3} placeholder="请输入离职原因" />
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  );
}
