'use client';

import { notifyError } from '@/lib/request';
import { useState, useEffect, useRef } from 'react';
import {
  Message,
  Card,
  Button,
  Space,
  Form,
  Input,
  InputNumber,
  Select,
  Grid,
  Empty,
} from '@arco-design/web-react';
import PageContainer from '@/components/PageContainer';
import DataState from '@/components/DataState';
import {
  attendanceApi,
  AttendanceSettings,
  OvertimeRuleRow,
  OvertimeRuleUpsertDto,
  OvertimeRulesResult,
} from '@/services/attendance';
import { usePermission } from '@/hooks/use-permission';
import { useCachedData } from '@/hooks/use-cached-data';

const FormItem = Form.Item;
const { Row, Col } = Grid;

interface SettingsEnvelope {
  code: number;
  message?: string;
  data?: AttendanceSettings;
}

interface RulesEnvelope {
  code: number;
  message?: string;
  data?: OvertimeRulesResult;
}

// 默认值：在接口返回前作为占位，避免 InputNumber 出现 undefined
const DEFAULT_SETTINGS: AttendanceSettings = {
  lateThreshold: 30,
  earlyThreshold: 30,
  earlyClockInMinutes: 60,
  seriousLateMinutes: 30,
  absentLateMinutes: 60,
  lateToAbsentCount: 0,
  makeupDaysLimit: 30,
  makeupMonthlyLimit: 3,
  overtimeRate: 1.5,
  overtimeWeekdayRate: null,
  overtimeWeekendRate: null,
  overtimeHolidayRate: null,
  overtimeCompensationMode: 'keep',
  overtimeKeepExpireAction: 'comp_time',
  resignPendingAction: 'overtime_pay',
  compTimeCashoutRate: 1,
  compTimeCashableSources: 'overtime',
};

const COMPENSATION_MODE_OPTIONS = [
  { label: '保留待选（月报生成前再决定，超期自动处理）', value: 'keep' },
  { label: '自动转调休', value: 'auto_comp_time' },
  { label: '自动转加班费', value: 'auto_overtime_pay' },
];

const KEEP_EXPIRE_OPTIONS = [
  { label: '自动转调休', value: 'comp_time' },
  { label: '自动转加班费', value: 'overtime_pay' },
];

const COMP_TIME_SOURCE_OPTIONS = [
  { label: '加班转调休（overtime）', value: 'overtime' },
  { label: '假期折算（conversion）', value: 'conversion' },
  { label: '奖励/补偿（reward）', value: 'reward' },
  { label: '手工发放（manual）', value: 'manual' },
  { label: '其他（other）', value: 'other' },
];

interface NumberFieldOptions {
  min?: number;
  max?: number;
  step?: number;
  precision?: number;
}

interface RuleFormState {
  scope: 'department' | 'employee';
  targetId?: number;
  compensationMode?: 'keep' | 'auto_comp_time' | 'auto_overtime_pay';
  overtimeRate?: number | null;
  weekdayRate?: number | null;
  weekendRate?: number | null;
  holidayRate?: number | null;
  remark?: string;
}

const EMPTY_RULE_FORM: RuleFormState = { scope: 'department' };

function parseNullableRate(raw: string | undefined): number | null {
  if (raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 5 ? n : null;
}

function ruleSummary(row: OvertimeRuleRow): string {
  const parts: string[] = [];
  if (row.compensationMode) {
    const label = COMPENSATION_MODE_OPTIONS.find((o) => o.value === row.compensationMode)?.label ?? row.compensationMode;
    parts.push(`补偿：${label}`);
  }
  if (row.overtimeRate !== null) parts.push(`统一倍率：${row.overtimeRate}`);
  if (row.weekdayRate !== null) parts.push(`平日：${row.weekdayRate}`);
  if (row.weekendRate !== null) parts.push(`休息日：${row.weekendRate}`);
  if (row.holidayRate !== null) parts.push(`节假日：${row.holidayRate}`);
  return parts.length ? parts.join('；') : '全部跟随上级';
}

export default function AttendanceSettingsPage() {
  const { can } = usePermission();
  const canManage = can('attendance:manage');

  const [saving, setSaving] = useState(false);
  const [values, setValues] = useState<AttendanceSettings>(DEFAULT_SETTINGS);
  // 支持从员工档案/部门页快捷跳转：?scope=employee&targetId=1 预填覆盖表单
  const [ruleForm, setRuleForm] = useState<RuleFormState>(() => {
    if (typeof window === 'undefined') return EMPTY_RULE_FORM;
    const sp = new URLSearchParams(window.location.search);
    const scope = sp.get('scope');
    const targetId = Number(sp.get('targetId'));
    if ((scope === 'employee' || scope === 'department') && Number.isInteger(targetId) && targetId > 0) {
      return { scope, targetId };
    }
    return EMPTY_RULE_FORM;
  });
  const [savingRule, setSavingRule] = useState(false);
  const [employeeOptions, setEmployeeOptions] = useState<
    { id: number; name: string; employeeNo: string; departmentId: number }[]
  >([]);

  // SWR 共享缓存。关闭聚焦重取：本页是可编辑表单，重取会覆盖用户未保存的改动。
  const { data: res, loading, error, revalidate } = useCachedData<SettingsEnvelope>(
    'attendance:settings',
    async () => {
      const envelope = await attendanceApi.getSettings();
      // 业务错误直接抛错：绝不能落到 DEFAULT_SETTINGS 表单上，
      // 否则用户一保存就把默认值写回真实配置。
      if (envelope.code !== 0) throw new Error(envelope.message || '加载考勤设置失败');
      return envelope;
    },
    { staleTime: 30_000, revalidateOnFocus: false },
  );

  // 部门/员工覆盖规则（ADR-0044）
  const {
    data: rulesRes,
    loading: rulesLoading,
    error: rulesError,
    revalidate: revalidateRules,
  } = useCachedData<RulesEnvelope>(
    'attendance:overtime-rules',
    async () => {
      const envelope = await attendanceApi.getOvertimeRules();
      if (envelope.code !== 0) throw new Error(envelope.message || '加载加班规则失败');
      return envelope;
    },
    { staleTime: 30_000, revalidateOnFocus: false },
  );

  // 拉取成功后同步进可编辑副本：渲染期同步（替代 useEffect 二次渲染）
  const [syncedSettings, setSyncedSettings] = useState<typeof res>(undefined);
  if (res?.code === 0 && res.data && res !== syncedSettings) {
    setSyncedSettings(res);
    setValues(res.data);
  }

  // 员工覆盖目标首屏选项来自 listRules（受限条数）；搜索时按关键字走共享缓存分页请求
  const [syncedRules, setSyncedRules] = useState<typeof rulesRes>(undefined);
  if (rulesRes?.code === 0 && rulesRes.data?.options?.employees && rulesRes !== syncedRules) {
    setSyncedRules(rulesRes);
    setEmployeeOptions(rulesRes.data.options.employees);
  }

  const [employeeKeyword, setEmployeeKeyword] = useState('');
  const employeeSearchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (employeeSearchTimerRef.current) clearTimeout(employeeSearchTimerRef.current);
    };
  }, []);

  const handleEmployeeSearch = (keyword: string) => {
    if (employeeSearchTimerRef.current) clearTimeout(employeeSearchTimerRef.current);
    employeeSearchTimerRef.current = setTimeout(() => {
      setEmployeeKeyword(keyword.trim());
    }, 300);
  };

  const { data: employeeSearchList, isValidating: employeeSearching } = useCachedData<
    { id: number; name: string; employeeNo: string; departmentId: number }[]
  >(
    `attendance:overtime-rule-employee-options:${employeeKeyword || 'none'}`,
    async () => {
      const result = await attendanceApi.getOvertimeRuleEmployeeOptions({
        keyword: employeeKeyword || undefined,
        page: 1,
        pageSize: 20,
      });
      if (result.code !== 0 || !result.data) throw new Error(result.message || '员工选项加载失败');
      return result.data.list;
    },
    { enabled: employeeKeyword !== '', staleTime: 30_000, revalidateOnFocus: false },
  );

  // 搜索结果到达时在渲染期写入（搜索中保留上一次选项，失败不覆盖当前选项）
  const [searchEmployeeOptions, setSearchEmployeeOptions] = useState<typeof employeeOptions | null>(null);
  const [lastSearchList, setLastSearchList] = useState<typeof employeeSearchList>(undefined);
  if (employeeSearchList && employeeSearchList !== lastSearchList) {
    setLastSearchList(employeeSearchList);
    setSearchEmployeeOptions(employeeSearchList);
  }
  const displayedEmployeeOptions =
    employeeKeyword !== '' && searchEmployeeOptions
      ? searchEmployeeOptions
      : employeeOptions;

  const setNumber = (key: keyof AttendanceSettings, value: number | undefined) => {
    setValues((prev) => ({ ...prev, [key]: value ?? 0 }) as AttendanceSettings);
  };

  const setNullableNumber = (key: keyof AttendanceSettings, value: number | undefined) => {
    setValues((prev) => ({ ...prev, [key]: value === undefined ? null : value }) as AttendanceSettings);
  };

  const setText = (key: keyof AttendanceSettings, value: string) => {
    setValues((prev) => ({ ...prev, [key]: value }) as AttendanceSettings);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await attendanceApi.updateSettings(values);
      if (res.code === 0) {
        Message.success('保存成功');
        // 重新拉取以刷新共享缓存，避免其他页面/切页后读到旧配置
        await revalidate();
      } else {
        notifyError(res, '保存失败');
      }
    } catch {
      Message.error('保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveRule = async () => {
    if (!ruleForm.targetId) {
      Message.error('请选择部门或员工');
      return;
    }
    setSavingRule(true);
    try {
      const payload: OvertimeRuleUpsertDto = {
        compensationMode: ruleForm.compensationMode ?? null,
        overtimeRate: ruleForm.overtimeRate ?? null,
        weekdayRate: ruleForm.weekdayRate ?? null,
        weekendRate: ruleForm.weekendRate ?? null,
        holidayRate: ruleForm.holidayRate ?? null,
        remark: ruleForm.remark || null,
      };
      const res =
        ruleForm.scope === 'department'
          ? await attendanceApi.upsertDepartmentOvertimeRule(ruleForm.targetId, payload)
          : await attendanceApi.upsertEmployeeOvertimeRule(ruleForm.targetId, payload);
      if (res.code === 0) {
        Message.success('覆盖规则已保存');
        setRuleForm(EMPTY_RULE_FORM);
        await revalidateRules();
      } else {
        notifyError(res, '保存失败');
      }
    } catch {
      Message.error('保存失败');
    } finally {
      setSavingRule(false);
    }
  };

  const handleDeleteRule = async (scope: 'department' | 'employee', targetId: number) => {
    try {
      const res = await attendanceApi.deleteOvertimeRule(scope, targetId);
      if (res.code === 0) {
        Message.success('已恢复跟随上级');
        await revalidateRules();
      } else {
        notifyError(res, '操作失败');
      }
    } catch {
      Message.error('操作失败');
    }
  };

  const disabled = !canManage || saving;

  // 数值字段渲染（横向网格，避免竖向堆叠）
  const numberField = (
    key: keyof AttendanceSettings,
    label: string,
    extra: string,
    options: NumberFieldOptions = {},
  ) => (
    <FormItem label={label} extra={extra}>
      <InputNumber
        value={values[key] as number}
        min={options.min ?? 0}
        max={options.max}
        step={options.step ?? 1}
        precision={options.precision}
        disabled={disabled}
        onChange={(v) => setNumber(key, v)}
        style={{ width: '100%' }}
      />
    </FormItem>
  );

  // 可选覆盖字段：留空表示跟随统一倍率
  const overrideField = (
    key: keyof AttendanceSettings,
    label: string,
    extra: string,
    options: NumberFieldOptions = {},
  ) => (
    <FormItem label={label} extra={extra}>
      <Input
        value={(values[key] as number | null) != null ? String(values[key]) : ''}
        allowClear
        disabled={disabled}
        onChange={(v) => {
          if (v === '' || v === undefined) {
            setNullableNumber(key, undefined);
            return;
          }
          const n = Number(v);
          if (Number.isFinite(n)) setNullableNumber(key, n);
        }}
      />
    </FormItem>
  );

  const rulesData = rulesRes?.data;
  const cashableSources = (values.compTimeCashableSources || 'overtime')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const targetOptions =
    ruleForm.scope === 'department'
      ? (rulesData?.options?.departments ?? []).map((d) => ({ label: d.name, value: d.id }))
      : displayedEmployeeOptions.map((e) => ({
          label: `${e.name}（${e.employeeNo}）`,
          value: e.id,
        }));

  const renderRuleList = (title: string, rows: OvertimeRuleRow[], scope: 'department' | 'employee') => (
    <div>
      <p className="lx-settings-card-desc">{title}</p>
      {rows.length === 0 ? (
        <Empty description="暂无覆盖规则" />
      ) : (
        <Space direction="vertical" size={8} style={{ width: '100%' }}>
          {rows.map((row) => (
            <Space key={`${row.scope}-${row.targetId}`} wrap>
              <span>{row.targetName}</span>
              <span className="lx-settings-card-desc">{ruleSummary(row)}</span>
              {row.remark ? <span className="lx-settings-card-desc">备注：{row.remark}</span> : null}
              <Button
                size="mini"
                disabled={!canManage}
                onClick={() =>
                  setRuleForm({
                    scope,
                    targetId: row.targetId,
                    compensationMode: row.compensationMode ?? undefined,
                    overtimeRate: row.overtimeRate,
                    weekdayRate: row.weekdayRate,
                    weekendRate: row.weekendRate,
                    holidayRate: row.holidayRate,
                    remark: row.remark ?? undefined,
                  })
                }
              >
                编辑
              </Button>
              <Button
                size="mini"
                status="danger"
                disabled={!canManage}
                onClick={() => handleDeleteRule(scope, row.targetId)}
              >
                恢复跟随
              </Button>
            </Space>
          ))}
        </Space>
      )}
    </div>
  );

  return (
    <PageContainer
      extra={
        <Button type="primary" loading={saving} disabled={!canManage || loading || !!error} onClick={handleSave}>
          保存设置
        </Button>
      }
    >
      <DataState loading={loading} loadingVariant="skeleton" skeletonRows={4} error={error} onRetry={revalidate}>
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          {/* 打卡规则 */}
          <Card title="打卡规则">
            <p className="lx-settings-card-desc">
              迟到 / 早退判定与提前打卡窗口，作用于每日打卡与签退。
            </p>
            <Form layout="vertical">
              <Row gutter={24}>
                <Col span={8}>
                  {numberField('lateThreshold', '迟到阈值（分钟）', '超过该分钟数视为迟到', {
                    min: 0,
                    max: 120,
                    step: 1,
                    precision: 0,
                  })}
                </Col>
                <Col span={8}>
                  {numberField('earlyThreshold', '早退阈值（分钟）', '提前下班超过该分钟数视为早退', {
                    min: 0,
                    max: 120,
                    step: 1,
                    precision: 0,
                  })}
                </Col>
                <Col span={8}>
                  {numberField('earlyClockInMinutes', '提前打卡分钟数（分钟）', '允许在上班时间前多少分钟打卡', {
                    min: 0,
                    max: 240,
                    step: 5,
                    precision: 0,
                  })}
                </Col>
              </Row>
            </Form>
          </Card>

          {/* 加班规则（ADR-0044） */}
          <Card title="加班规则">
            <p className="lx-settings-card-desc">
              统一加班费倍率默认 1.5（1 = 正常工资，0 = 不计加班费）；日类型倍率留空即跟随统一倍率。
              补偿默认策略决定审批通过后自动转调休 / 自动转加班费，还是保留待选。
            </p>
            <Form layout="vertical">
              <Row gutter={24}>
                <Col span={6}>
                  {numberField('overtimeRate', '统一加班费倍率', '默认 1.5，支持小数', {
                    min: 0,
                    max: 5,
                    step: 0.1,
                    precision: 2,
                  })}
                </Col>
                <Col span={6}>
                  {overrideField('overtimeWeekdayRate', '平日覆盖（可选）', '留空跟随统一倍率', {
                    min: 0,
                    max: 5,
                    step: 0.1,
                    precision: 2,
                  })}
                </Col>
                <Col span={6}>
                  {overrideField('overtimeWeekendRate', '休息日覆盖（可选）', '留空跟随统一倍率', {
                    min: 0,
                    max: 5,
                    step: 0.1,
                    precision: 2,
                  })}
                </Col>
                <Col span={6}>
                  {overrideField('overtimeHolidayRate', '法定节假日覆盖（可选）', '留空跟随统一倍率', {
                    min: 0,
                    max: 5,
                    step: 0.1,
                    precision: 2,
                  })}
                </Col>
              </Row>
              <Row gutter={24}>
                <Col span={12}>
                  <FormItem label="加班补偿默认策略" extra="申请未选择补偿方式时按此策略兜底">
                    <Select
                      value={values.overtimeCompensationMode}
                      disabled={disabled}
                      options={COMPENSATION_MODE_OPTIONS}
                      onChange={(v) => setText('overtimeCompensationMode', v)}
                    />
                  </FormItem>
                </Col>
                <Col span={12}>
                  <FormItem label="保留待选超期处理" extra="到该月月报生成（确认前）仍未选择时自动处理">
                    <Select
                      value={values.overtimeKeepExpireAction}
                      disabled={disabled}
                      options={KEEP_EXPIRE_OPTIONS}
                      onChange={(v) => setText('overtimeKeepExpireAction', v)}
                    />
                  </FormItem>
                </Col>
              </Row>
              <Row gutter={24}>
                <Col span={8}>
                  <FormItem label="离职保留待选处理" extra="离职结算时仍为保留待选的加班默认处理（ADR-0044）">
                    <Select
                      value={values.resignPendingAction}
                      disabled={disabled}
                      options={KEEP_EXPIRE_OPTIONS}
                      onChange={(v) => setText('resignPendingAction', v)}
                    />
                  </FormItem>
                </Col>
                <Col span={8}>
                  {numberField('compTimeCashoutRate', '调休离职折现系数', '折现金额 = 天数 × (月基本工资 ÷ 21.75) × 系数', {
                    min: 0,
                    max: 5,
                    step: 0.1,
                    precision: 2,
                  })}
                </Col>
                <Col span={8}>
                  <FormItem label="离职可折现调休来源" extra="未选中的来源离职时清零">
                    <Select
                      mode="multiple"
                      value={cashableSources}
                      disabled={disabled}
                      options={COMP_TIME_SOURCE_OPTIONS}
                      onChange={(vals) => setText('compTimeCashableSources', (vals as string[]).join(','))}
                    />
                  </FormItem>
                </Col>
              </Row>
            </Form>
          </Card>

          {/* 部门/员工覆盖（ADR-0044） */}
          <Card title="部门/员工覆盖">
            <p className="lx-settings-card-desc">
              按「员工 → 部门（沿上级部门）→ 全局」字段级继承；未填写的字段跟随上级，留空即可。
            </p>
            <DataState loading={rulesLoading} loadingVariant="skeleton" skeletonRows={2} error={rulesError} onRetry={revalidateRules}>
              <Form layout="vertical">
                <Row gutter={24}>
                  <Col span={6}>
                    <FormItem label="覆盖范围">
                      <Select
                        value={ruleForm.scope}
                        disabled={!canManage}
                        options={[
                          { label: '部门', value: 'department' },
                          { label: '员工', value: 'employee' },
                        ]}
                        onChange={(v) => setRuleForm({ ...EMPTY_RULE_FORM, scope: v })}
                      />
                    </FormItem>
                  </Col>
                  <Col span={6}>
                    <FormItem label="目标">
                      <Select
                        showSearch
                        filterOption={false}
                        loading={ruleForm.scope === 'employee' && employeeSearching}
                        value={ruleForm.targetId}
                        disabled={!canManage}
                        options={targetOptions}
                        onSearch={(v) => {
                          if (ruleForm.scope === 'employee') void handleEmployeeSearch(v);
                        }}
                        onChange={(v) => setRuleForm((prev) => ({ ...prev, targetId: v }))}
                      />
                    </FormItem>
                  </Col>
                  <Col span={6}>
                    <FormItem label="补偿方式">
                      <Select
                        allowClear
                        value={ruleForm.compensationMode}
                        disabled={!canManage}
                        options={COMPENSATION_MODE_OPTIONS}
                        onChange={(v) => setRuleForm((prev) => ({ ...prev, compensationMode: v }))}
                      />
                    </FormItem>
                  </Col>
                  <Col span={6}>
                    <FormItem label="统一倍率">
                      <Input
                        allowClear
                        value={ruleForm.overtimeRate != null ? String(ruleForm.overtimeRate) : ''}
                        disabled={!canManage}
                        onChange={(v) => setRuleForm((prev) => ({ ...prev, overtimeRate: parseNullableRate(v) }))}
                      />
                    </FormItem>
                  </Col>
                </Row>
                <Row gutter={24}>
                  <Col span={6}>
                    <FormItem label="平日覆盖">
                      <Input
                        allowClear
                        value={ruleForm.weekdayRate != null ? String(ruleForm.weekdayRate) : ''}
                        disabled={!canManage}
                        onChange={(v) => setRuleForm((prev) => ({ ...prev, weekdayRate: parseNullableRate(v) }))}
                      />
                    </FormItem>
                  </Col>
                  <Col span={6}>
                    <FormItem label="休息日覆盖">
                      <Input
                        allowClear
                        value={ruleForm.weekendRate != null ? String(ruleForm.weekendRate) : ''}
                        disabled={!canManage}
                        onChange={(v) => setRuleForm((prev) => ({ ...prev, weekendRate: parseNullableRate(v) }))}
                      />
                    </FormItem>
                  </Col>
                  <Col span={6}>
                    <FormItem label="法定节假日覆盖">
                      <Input
                        allowClear
                        value={ruleForm.holidayRate != null ? String(ruleForm.holidayRate) : ''}
                        disabled={!canManage}
                        onChange={(v) => setRuleForm((prev) => ({ ...prev, holidayRate: parseNullableRate(v) }))}
                      />
                    </FormItem>
                  </Col>
                  <Col span={6}>
                    <FormItem label="备注">
                      <Input
                        value={ruleForm.remark}
                        disabled={!canManage}
                        onChange={(v) => setRuleForm((prev) => ({ ...prev, remark: v }))}
                      />
                    </FormItem>
                  </Col>
                </Row>
                <Space>
                  <Button type="primary" loading={savingRule} disabled={!canManage} onClick={handleSaveRule}>
                    保存覆盖规则
                  </Button>
                  <Button disabled={!canManage || savingRule} onClick={() => setRuleForm(EMPTY_RULE_FORM)}>
                    重置
                  </Button>
                </Space>
              </Form>
              <Space direction="vertical" size={16} style={{ width: '100%', marginTop: 16 }}>
                {renderRuleList('部门覆盖', rulesData?.departments ?? [], 'department')}
                {renderRuleList('员工覆盖', rulesData?.employees ?? [], 'employee')}
              </Space>
            </DataState>
          </Card>

          {/* 补卡规则 */}
          <Card title="补卡规则">
            <p className="lx-settings-card-desc">
              员工补漏打卡的日期范围与每月次数上限。
            </p>
            <Form layout="vertical">
              <Row gutter={24}>
                <Col span={8}>
                  {numberField('makeupDaysLimit', '补卡截止天数（天）', '允许补卡自打卡日起的天数上限', {
                    min: 1,
                    max: 90,
                    step: 1,
                    precision: 0,
                  })}
                </Col>
                <Col span={8}>
                  {numberField('makeupMonthlyLimit', '每月补卡次数上限（次）', '单月可发起的补卡次数上限', {
                    min: 1,
                    max: 30,
                    step: 1,
                    precision: 0,
                  })}
                </Col>
              </Row>
            </Form>
          </Card>
        </Space>
      </DataState>
    </PageContainer>
  );
}
