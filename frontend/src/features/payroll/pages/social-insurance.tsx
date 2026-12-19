'use client';

import { notifyError } from '@/lib/request';
import { useState } from 'react';
import { Message, Table, Card, Tag, Space, Button, Typography } from '@arco-design/web-react';
import PageContainer from '@/components/PageContainer';
import ModalForm, { FormFieldConfig } from '@/components/ModalForm';
import StatusTag from '@/components/StatusTag';
import { payrollApi, SocialInsurancePlan, SocialInsuranceEnrollment, InsurancePreview, INSURANCE_ITEM_LABELS } from '@/services/payroll';
import { useCachedData } from '@/hooks/use-cached-data';
import { usePermission } from '@/hooks/use-permission';
import { formatMoney } from '@/lib/format';

const { Text } = Typography;

const enrollmentStatusMap: Record<string, { label: string; color: string }> = {
  pending: { label: '待投保', color: 'orange' },
  insured: { label: '在保', color: 'green' },
  stopping: { label: '待停保', color: 'purple' },
  stopped: { label: '已停保', color: 'gray' },
};

/** 各险种比例展示：养老 16% / 8%（单位 / 个人） */
function RatesSummary({ plan }: { plan: SocialInsurancePlan }) {
  const entries = Object.entries(plan.rates ?? {});
  return (
    <Space size={4} wrap>
      {entries.map(([code, r]) => (
        <Tag key={code} size="small" style={{ margin: 0 }}>
          {INSURANCE_ITEM_LABELS[code] ?? code} {Number(r.company ?? 0)}% / {Number(r.personal ?? 0)}%
        </Tag>
      ))}
    </Space>
  );
}

function currentMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export default function SocialInsurancePage() {
  const { can } = usePermission();
  const canManage = can('payroll:manage');
  const [month, setMonth] = useState<string>(currentMonth);

  const plansCache = useCachedData<{ code: number; data?: { list: SocialInsurancePlan[] } }>(
    'social-insurance:plans',
    () => payrollApi.getInsurancePlans() as any,
  );
  const enrollCacheKey = `social-insurance:enrollments:${month}`;
  const enrollCache = useCachedData<{ code: number; data?: { list: SocialInsuranceEnrollment[] } }>(
    enrollCacheKey,
    () => payrollApi.getInsuranceEnrollments({ month }) as any,
  );

  const plans = plansCache.data?.data?.list ?? [];
  const enrollments = enrollCache.data?.data?.list ?? [];

  const [planModalVisible, setPlanModalVisible] = useState(false);
  const [enrollModalVisible, setEnrollModalVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<InsurancePreview | null>(null);

  // 参保登记表单：员工 / 方案 / 基数 / 起缴月 / 申报月（默认当前月）
  const enrollFields: FormFieldConfig[] = [
    { key: 'employeeId', label: '员工', type: 'employee', required: true, placeholder: '选择员工' },
    { key: 'planId', label: '参保方案', type: 'select', required: true, placeholder: '选择方案',
      options: plans.filter((p) => p.status === 'active').map((p) => ({ value: p.id, label: `${p.name}（${p.city}）` })) },
    { key: 'baseAmount', label: '缴费基数', type: 'inputNumber', required: true, placeholder: '月缴费基数（元）' },
    { key: 'startMonth', label: '起缴月份', type: 'month', required: true, placeholder: '选择起缴月份' },
    { key: 'month', label: '申报月份', type: 'month', required: true, placeholder: '金额归属月份' },
    { key: 'remark', label: '备注', type: 'textarea', placeholder: '选填' },
  ];

  const planFields: FormFieldConfig[] = [
    { key: 'code', label: '编码', type: 'input', required: true, placeholder: '唯一编码，如 BJ-2026' },
    { key: 'name', label: '名称', type: 'input', required: true, placeholder: '方案名称' },
    { key: 'city', label: '城市', type: 'input', required: true, placeholder: '参保城市' },
    { key: 'baseMin', label: '基数下限', type: 'inputNumber', required: true, placeholder: '元' },
    { key: 'baseMax', label: '基数上限', type: 'inputNumber', required: true, placeholder: '元' },
    { key: 'description', label: '说明', type: 'textarea', placeholder: '选填' },
  ];

  const savePlan = async (values: Record<string, any>) => {
    setSaving(true);
    try {
      // 新方案预置标准五险一金比例；个别城市差异通过说明/后续编辑覆盖
      const res = await payrollApi.createInsurancePlan({
        code: values.code?.trim(),
        name: values.name?.trim(),
        city: values.city?.trim(),
        rates: {
          pension: { company: 16, personal: 8 },
          medical: { company: 8, personal: 2 },
          unemployment: { company: 0.5, personal: 0.5 },
          injury: { company: 0.4, personal: 0 },
          maternity: { company: 0.8, personal: 0 },
          housing_fund: { company: 12, personal: 12 },
        },
        baseMin: Number(values.baseMin),
        baseMax: Number(values.baseMax),
        description: values.description,
      });
      if (res.code !== 0) {
        notifyError(res, '创建方案失败');
        return;
      }
      Message.success('参保方案已创建（标准五险一金比例）');
      setPlanModalVisible(false);
      plansCache.revalidate();
    } finally {
      setSaving(false);
    }
  };

  const saveEnrollment = async (values: Record<string, any>) => {
    setSaving(true);
    try {
      const res = await payrollApi.createInsuranceEnrollment({
        employeeId: Number(values.employeeId),
        planId: Number(values.planId),
        baseAmount: Number(values.baseAmount),
        startMonth: values.startMonth,
        month: values.month,
        remark: values.remark,
      });
      if (res.code !== 0) {
        notifyError(res, '参保登记失败');
        return;
      }
      const personal = res.data?.amounts?.personalTotal;
      Message.success(`参保登记成功，个人承担 ${formatMoney(personal ?? 0)} 元/月（算薪批次自动扣款）`);
      setEnrollModalVisible(false);
      setPreview(null);
      enrollCache.revalidate();
    } finally {
      setSaving(false);
    }
  };

  const doPreview = async (planId: number, baseAmount: number) => {
    if (!planId || !baseAmount || baseAmount <= 0) {
      setPreview(null);
      return;
    }
    const res = await payrollApi.previewInsuranceAmounts(planId, baseAmount);
    setPreview(res.code === 0 ? (res.data ?? null) : null);
  };

  return (
    <PageContainer>
      <Card
        title="参保方案"
        extra={canManage && <Button type="primary" onClick={() => setPlanModalVisible(true)}>新增方案</Button>}
        className="mb-4"
      >
        <Table
          size="small"
          rowKey="id"
          data={plans}
          pagination={false}
          loading={plansCache.loading}
          columns={[
            { title: '编码', dataIndex: 'code', width: 130 },
            { title: '名称', dataIndex: 'name', width: 180 },
            { title: '城市', dataIndex: 'city', width: 100 },
            { title: '险种比例（单位 / 个人）', render: (_: any, plan: SocialInsurancePlan) => <RatesSummary plan={plan} /> },
            {
              title: '基数上下限',
              width: 160,
              render: (_: any, plan: SocialInsurancePlan) =>
                `${formatMoney(Number(plan.baseMin))} ~ ${formatMoney(Number(plan.baseMax))}`,
            },
            {
              title: '状态',
              dataIndex: 'status',
              width: 90,
              render: (v: string) => (
                <StatusTag
                  status={v}
                  statusMap={
                    v === 'active'
                      ? { active: { label: '启用', color: 'green' } }
                      : { disabled: { label: '停用', color: 'gray' } }
                  }
                />
              ),
            },
          ]}
        />
      </Card>

      <Card
        title="参保员工"
        extra={
          <Space size={8}>
            <input
              type="month"
              value={month}
              onChange={(e) => e.target.value && setMonth(e.target.value)}
              aria-label="筛选申报月份"
              className="px-2 py-1 rounded-md border border-border-2 bg-bg-card text-sm"
            />
            {canManage && <Button type="primary" onClick={() => setEnrollModalVisible(true)}>参保登记</Button>}
          </Space>
        }
      >
        <Table
          size="small"
          rowKey="id"
          data={enrollments}
          pagination={false}
          loading={enrollCache.loading}
          noDataElement={`${month} 尚无参保登记（未登记的员工算薪不扣社保）`}
          columns={[
            {
              title: '员工',
              render: (_: any, e: SocialInsuranceEnrollment) =>
                e.employee ? `${e.employee.name}（${e.employee.employeeNo}）` : `员工 ${e.employeeId}`,
            },
            { title: '方案', render: (_: any, e: SocialInsuranceEnrollment) => e.plan?.name ?? '-', width: 190 },
            { title: '缴费基数', dataIndex: 'baseAmount', width: 110, render: (v: any) => formatMoney(Number(v)) },
            {
              title: '个人承担合计',
              width: 140,
              render: (_: any, e: SocialInsuranceEnrollment) => {
                const total = e.amounts?.personalTotal;
                return <Text bold>{total != null ? `${formatMoney(total)} 元/月` : '-'}</Text>;
              },
            },
            { title: '起缴月', dataIndex: 'startMonth', width: 100 },
            {
              title: '状态',
              dataIndex: 'status',
              width: 90,
              render: (v: string) => <StatusTag status={v} statusMap={enrollmentStatusMap} />,
            },
            { title: '备注', dataIndex: 'remark', ellipsis: true },
          ]}
        />
      </Card>

      <ModalForm
        visible={planModalVisible}
        title="新增参保方案"
        fields={planFields}
        onOk={savePlan}
        onCancel={() => setPlanModalVisible(false)}
        confirmLoading={saving}
      />

      <ModalForm
        visible={enrollModalVisible}
        title="参保登记"
        fields={enrollFields}
        onOk={saveEnrollment}
        onCancel={() => {
          setEnrollModalVisible(false);
          setPreview(null);
        }}
        confirmLoading={saving}
        onValuesChange={(_key: string, _value: any, all: Record<string, any>) => {
          if (all.planId && all.baseAmount) doPreview(Number(all.planId), Number(all.baseAmount));
        }}
        extra={
          preview ? (
            <div className="mt-2 p-2.5 px-3 bg-bg-page rounded-md text-xs">
              <Text className="text-text-2">
                计费基数 {formatMoney(preview.effectiveBase)} 元，个人承担合计 {formatMoney(preview.personalTotal)} 元/月：
              </Text>
              <Space size={4} wrap className="mt-1">
                {Object.entries(preview.amounts).map(([code, v]) => (
                  <Tag key={code} size="small" style={{ margin: 0 }}>
                    {INSURANCE_ITEM_LABELS[code] ?? code}：个人 {formatMoney(v.personal ?? 0)}
                  </Tag>
                ))}
              </Space>
            </div>
          ) : null
        }
      />
    </PageContainer>
  );
}
