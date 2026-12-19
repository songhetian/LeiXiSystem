'use client';

import { notifyError } from '@/lib/request';
import { useState, useEffect, useMemo } from 'react';
import { Message, Card, Input, Button, Space, Upload, InputNumber, Select, Switch, TimePicker } from '@arco-design/web-react';
import PageContainer from '@/components/PageContainer';
import DataState from '@/components/DataState';
import { PermissionGate } from '@/components/PermissionGate';
import { settingsApi, SystemSetting } from '@/services/settings';
import { useCachedData } from '@/hooks/use-cached-data';
import { useSystemInfo } from '@/hooks/use-system-info';
import { useAccent, useTheme } from '@/hooks/use-app-state';
import { ACCENT_PRESETS, resolveAccentId } from '@/lib/theme-accent';
import {
  formatDurationValue,
  formatNumberValue,
  isLegacySettingKey,
  parseBooleanValue,
  parseDurationValue,
  parseNumberValue,
  resolveSettingControl,
  supersededBy,
} from '../settings-field';

const GROUP_LABELS: Record<string, string> = {
  general: '基础信息',
  attendance: '考勤设置',
  security: '安全策略',
};

/**
 * 相对 /uploads 路径 → 可访问预览地址，供 Logo 预览用。
 * 与报销附件保持一致的口径；此处刻意走带鉴权的 /files/serve，
 * 因为预览的是「刚上传但尚未保存」的 Logo，公开端点此时还读不到。
 */
function resolveFileUrl(url?: string): string {
  if (!url) return '';
  if (url.startsWith('http://') || url.startsWith('https://')) return url;
  return `/api/v1/files/serve?path=${encodeURIComponent(url)}`;
}

const DEFAULT_SYSTEM_NAME = '雷犀管理系统';

/**
 * 单个设置项的控件。
 *
 * 判定口径在 `settings-field.ts`（按 key 的语义后缀，而不是拿当前值猜类型）：
 * 数字走 `InputNumber`、布尔走 `Switch`、枚举走 `Select`、时间点走 `TimePicker`、
 * 时长（2h/30m/7d）拆成「数字 + 单位」、主题色走带色块的可搜索下拉。
 *
 * 控件产出的始终是**字符串**（库内一律字符串），转换只在这里发生一次，
 * 保证 `settingsApi.bulkUpdate` 收到的形态与改造前一致。
 */
function SettingField({
  setting,
  value,
  onChange,
}: {
  setting: SystemSetting;
  value: string;
  onChange: (next: string) => void;
}) {
  const control = resolveSettingControl(setting.key);
  const placeholder = setting.label || setting.key;
  // 色块取当前主题档（暗色用 preset.dark，否则色块暗到看不出色相）
  const { resolved: resolvedTheme } = useTheme();

  if (control.kind === 'switch') {
    return (
      <div className="lx-settings-switch">
        <Switch
          checked={parseBooleanValue(value)}
          onChange={(checked) => onChange(checked ? 'true' : 'false')}
        />
        <span className="lx-settings-switch-text">
          {parseBooleanValue(value) ? '已开启' : '已关闭'}
        </span>
      </div>
    );
  }

  if (control.kind === 'number') {
    return (
      <div className="lx-settings-number">
        <InputNumber
          value={parseNumberValue(value) ?? undefined}
          min={control.min}
          max={control.max}
          step={control.step ?? 1}
          onChange={(next) => onChange(formatNumberValue(typeof next === 'number' ? next : null))}
          placeholder={placeholder}
          style={{ width: '100%' }}
        />
        {control.suffix && <span className="lx-settings-unit">{control.suffix}</span>}
      </div>
    );
  }

  if (control.kind === 'select') {
    return (
      <Select
        value={value || undefined}
        options={control.options.map((option) => ({ label: option.label, value: option.value }))}
        onChange={(next) => onChange(String(next))}
        placeholder={`请选择${placeholder}`}
        style={{ width: '100%' }}
      />
    );
  }

  if (control.kind === 'time') {
    return (
      <TimePicker
        // 时间点统一 HH:mm：库里就是 `09:00` 这种形态，带秒会让旧值解析失败
        format="HH:mm"
        value={value || undefined}
        onChange={(next) => onChange(next || '')}
        placeholder={placeholder}
        style={{ width: '100%' }}
      />
    );
  }

  if (control.kind === 'duration') {
    const parsed = parseDurationValue(value) ?? { amount: 1, unit: 'h' as const };
    return (
      <div className="lx-settings-duration">
        <InputNumber
          value={parsed.amount}
          min={1}
          max={9999}
          onChange={(next) =>
            onChange(formatDurationValue(typeof next === 'number' ? next : null, parsed.unit))
          }
          style={{ flex: 1, minWidth: 0 }}
        />
        <Select
          value={parsed.unit}
          onChange={(next) => onChange(formatDurationValue(parsed.amount, String(next) as 'm' | 'h' | 'd'))}
          options={[
            { label: '分钟', value: 'm' },
            { label: '小时', value: 'h' },
            { label: '天', value: 'd' },
          ]}
          style={{ width: 92, flex: 'none' }}
        />
      </div>
    );
  }

  if (control.kind === 'color') {
    // 值的真值是色板 id（库里历史值 blue 也能映射回现行色板）；
    // 搜索串必须放进 extra：Select 的自定义字段会被 extendChildren 丢掉，
    // filterOption 收到的 option 是 React 元素，只能从 props.extra 取。
    const selected = resolveAccentId(value);
    return (
      <Select
        showSearch
        value={selected}
        filterOption={(input, option) => {
          const extra = (option as unknown as { props?: { extra?: unknown } })?.props?.extra;
          return String(extra ?? '').toLowerCase().includes(String(input).toLowerCase());
        }}
        options={ACCENT_PRESETS.map((preset) => ({
          value: preset.id,
          extra: preset.name,
          label: (
            <span className="lx-accent-option">
              {/* 色块要用**当前主题**的那一档：暗色下拿亮色值会暗到看不出色相 */}
              <i
                className="lx-accent-option-dot"
                style={{ background: resolvedTheme === 'dark' ? preset.dark : preset.light }}
              />
              {preset.name}
            </span>
          ),
        }))}
        onChange={(next) => onChange(String(next))}
        style={{ width: '100%', maxWidth: 240 }}
      />
    );
  }

  return (
    <Input
      value={value}
      onChange={onChange}
      placeholder={placeholder}
    />
  );
}

/**
 * 考勤组中真正被后端业务消费的配置项（打卡/签退判定）。
 * 其余 `attendance.*` 仅为预留注册，UI 层面不展示，避免堆叠无效项。
 */
const ACTIVE_ATTENDANCE_KEYS = new Set([
  'attendance.late_threshold', // 迟到阈值(分钟)
  'attendance.early_threshold', // 早退阈值(分钟)
  'attendance.early_clock_in_minutes', // 提前打卡窗口(分钟)
]);

export default function SettingsPage() {
  const { setAccent } = useAccent();
  const [saving, setSaving] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  // 品牌信息独立状态（系统名称 / Logo），不依赖数据库已有记录，保存时 upsert 创建
  const [brandName, setBrandName] = useState(DEFAULT_SYSTEM_NAME);
  const [brandLogo, setBrandLogo] = useState('');

  // SWR 缓存：禁用聚焦自动刷新，避免打断用户正在编辑的表单值
  const cacheKey = `system:settings`;
  const { data: res, loading, error, revalidate } = useCachedData<{
    code: number;
    message?: string;
    data?: SystemSetting[];
  }>(cacheKey, async () => {
    const envelope = await settingsApi.list();
    // 业务码非 0 视为失败：否则页面会退化成「暂无系统设置项」，
    // 用户根本看不出是后端拒绝/出错
    if (envelope.code !== 0) throw new Error(envelope.message || '系统设置读取失败');
    return envelope;
  }, { staleTime: 30_000, revalidateOnFocus: false });
  const settings = res?.code === 0 && res.data ? res.data : [];

  // 系统品牌配置公开信息（名称/Logo），供本页展示（与登录页/侧边栏一致）
  const { info: systemInfo, revalidate: revalidateSystemInfo } = useSystemInfo();

  const grouped = useMemo(() => {
    const map: Record<string, SystemSetting[]> = {};
    for (const s of settings) {
      (map[s.group] ||= []).push(s);
    }
    return map;
  }, [settings]);

  const legacySettings = useMemo(
    () => settings.filter((s) => isLegacySettingKey(s.key)),
    [settings],
  );

  // 服务端数据就绪（首载或保存后 revalidate）时初始化表单值；
  // 依赖服务端 res 引用（缓存内稳定），避免空数组字面量每次渲染生成新引用而触发死循环
  useEffect(() => {
    if (!res || res.code !== 0 || !res.data) return;
    setValues(Object.fromEntries(res.data.map((s) => [s.key, s.value])));
  }, [res]);

  // 品牌名称/Logo 初始化：优先系统设置库，回退公开信息与默认值
  useEffect(() => {
    setBrandName(values['system.name'] ?? systemInfo.name ?? DEFAULT_SYSTEM_NAME);
  }, [values['system.name'], systemInfo.name]);
  useEffect(() => {
    setBrandLogo(values['system.logo'] ?? '');
  }, [values['system.logo']]);

  const handleChange = (key: string, value: string) => {
    setValues((prev) => ({ ...prev, [key]: value }));
  };

  const handleUploadLogo = async (file: File) => {
    try {
      const res = await settingsApi.uploadLogo(file);
      if (res.code === 0 && res.data?.url) {
        setBrandLogo(res.data.url);
        Message.success('Logo 上传成功');
      } else {
        Message.error('Logo 上传失败');
      }
    } catch {
      Message.error('Logo 上传失败');
    }
    return false; // 阻止默认立即上传，由本函数统一处理
  };

  const handleSave = async () => {
    const changed = settings
      .filter((s) => values[s.key] !== s.value)
      .map((s) => ({ key: s.key, value: values[s.key] }));

    // 品牌配置即使不在 settings 列表中也提交（bulkUpdate 自带 upsert 创建）
    const brandNameValue = brandName.trim() || DEFAULT_SYSTEM_NAME;
    const brandLogoValue = brandLogo.trim();
    const brandItems = [
      { key: 'system.name', value: brandNameValue },
      { key: 'system.logo', value: brandLogoValue },
    ];

    // 普通项无变化且品牌项与库中值一致 → 无实际改动可提交
    if (
      changed.length === 0 &&
      (values['system.name'] ?? DEFAULT_SYSTEM_NAME) === brandNameValue &&
      (values['system.logo'] ?? '') === brandLogoValue
    ) {
      Message.info('没有需要保存的更改');
      return;
    }

    const merged = [...changed, ...brandItems];

    setSaving(true);
    try {
      const res = await settingsApi.bulkUpdate(merged);
      if (res.code === 0) {
        // 主题色是「所见即所得」的配置：存库成功后立刻应用到本机，
        // 否则管理员改完要刷新页面才看得到效果，会以为没生效。
        if (merged.some((item) => item.key === 'themeColor')) {
          setAccent(values['themeColor']);
        }
        Message.success('保存成功');
        revalidate();
        // 强制刷新 system:public:info 共享缓存，让标签页标题 / 侧边栏随后读到新值
        await revalidateSystemInfo();
      } else {
        notifyError(res, '保存失败');
      }
    } catch {
      Message.error('保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageContainer extra={
        // 按钮级权限：无 system:setting:update 时「保存更改」不渲染
        <PermissionGate code="system:setting:update">
          <Button
            type="primary"
            loading={saving}
            onClick={handleSave}
          >
            保存更改
          </Button>
        </PermissionGate>
      }
    >
      {/* 品牌卡片不依赖设置列表数据：加载中/失败时同样可编辑（bulkUpdate 自带 upsert） */}
      <Space direction="vertical" size={16} style={{ width: '100%' }}>
          {/* 品牌信息：系统名称 + Logo（登录页与侧边栏展示） */}
          <Card title="系统品牌" className="lx-settings-brand">
            <div className="lx-brand-row">
              {/* Logo 图标（当前效果） */}
              <div className="lx-brand-logo">
                {brandLogo ? (
                  <img src={resolveFileUrl(brandLogo)} alt="Logo" width={40} height={40} className="lx-brand-logo-img" />
                ) : (
                  <span>{(brandName || '雷').charAt(0)}</span>
                )}
              </div>

              {/* 名称：登录页 / 侧边栏标题 */}
              <div className="lx-brand-name">
                <div className="lx-brand-name-tip">登录页 / 侧边栏标题</div>
                <Input
                  value={brandName}
                  onChange={setBrandName}
                  placeholder="请输入系统名称"
                  style={{ maxWidth: 320 }}
                />
              </div>

              {/* Logo 上传 */}
              <div className="lx-brand-upload">
                <div className="lx-brand-name-tip">系统 Logo</div>
                <Space size={12}>
                  {/* 按钮级权限：无 system:setting:update 时 Logo 上传入口不渲染 */}
                  <PermissionGate code="system:setting:update">
                    <Upload
                      accept="image/*"
                      showUploadList={false}
                      beforeUpload={handleUploadLogo}
                    >
                      <Button>上传 Logo</Button>
                    </Upload>
                  </PermissionGate>
                  {brandLogo && (
                    <Button type="text" onClick={() => setBrandLogo('')}>
                      移除
                    </Button>
                  )}
                </Space>
              </div>
            </div>
          </Card>

          {/* 分组设置项：库中无任何设置项时，品牌卡片仍可编辑（bulkUpdate 自带 upsert 创建） */}
          <DataState loading={loading} error={error} onRetry={revalidate}>
            <>
              {settings.length === 0 && (
                <Card>
                  <div className="lx-settings-empty">暂无系统设置项</div>
                </Card>
              )}

              {Object.entries(grouped).map(([group, items]) => {
                if (items.length === 0) return null;
                // 遗留键（被新键取代的驼峰旧键、测试数据）不进主区：
                // 改它们没有任何后端消费方，等于给管理员一个假开关
                let visible = items.filter((s) => !isLegacySettingKey(s.key));
                if (group === 'attendance') {
                  visible = visible.filter((s) => ACTIVE_ATTENDANCE_KEYS.has(s.key));
                  if (visible.length === 0) return null;
                }
                if (visible.length === 0) return null;
                return (
                  <Card key={group} title={GROUP_LABELS[group] || group}>
                    <div className="lx-settings-grid">
                      {visible
                        .filter((s) => s.key !== 'system.name' && s.key !== 'system.logo')
                        .map((s) => (
                          <div key={s.key} className="lx-settings-grid-item">
                            <div className="lx-settings-grid-label">
                              <span>{s.label || s.key}</span>
                              {s.description && (
                                <div className="lx-settings-grid-desc">{s.description}</div>
                              )}
                            </div>
                            <div className="lx-settings-grid-control">
                              <SettingField
                                setting={s}
                                value={values[s.key] ?? ''}
                                onChange={(next) => handleChange(s.key, next)}
                              />
                            </div>
                          </div>
                        ))}
                    </div>
                  </Card>
                );
              })}

              {/* 历史遗留项：只读展示，说明它被谁取代，避免「改了不生效」的困惑。
                  这里刻意不用主区的 label/控件两列布局：遗留项没有可编辑控件，
                  两列会留下一大片空 control 区，反而更像「功能坏了」。 */}
              {legacySettings.length > 0 && (
                <Card title="历史遗留配置（不生效）">
                  <p className="lx-settings-legacy-tip">
                    以下设置项是早期命名的残留，后端已不再读取。保留只读展示以便核对历史值，
                    需要调整请改对应的现行项。
                  </p>
                  <ul className="lx-settings-legacy-list">
                    {legacySettings.map((s) => {
                      const replaced = supersededBy(s.key);
                      return (
                        <li key={s.key} className="lx-settings-legacy-row">
                          <span className="lx-settings-legacy-label">{s.label || s.key}</span>
                          <code className="lx-settings-legacy-key">{s.key}</code>
                          <span className="lx-settings-legacy-value">{s.value || '（空）'}</span>
                          <span className="lx-settings-legacy-replaced">
                            {replaced ? `→ ${replaced}` : '无对应现行项'}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </Card>
              )}
            </>
          </DataState>
      </Space>
    </PageContainer>
  );
}
