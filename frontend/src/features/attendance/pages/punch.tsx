'use client';

import { notifyError } from '@/lib/request';
import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Button, Message, Modal, Empty, Input,
} from '@arco-design/web-react';
import {
  IconCalendar,
  IconFile,
  IconThunderbolt,
  IconDashboard,
  IconExclamationCircle,
  IconMoon,
  IconCheckCircleFill,
  IconExclamation,
  IconLocation,
} from '@arco-design/web-react/icon';
import PageContainer from '@/components/PageContainer';
import StatusTag from '@/components/StatusTag';
import DataState from '@/components/DataState';
import { attendanceApi, type Shift, type PunchLocationResult } from '@/services/attendance';
import { useCachedData } from '@/hooks/use-cached-data';
import { getApiErrorMessage } from '@/lib/api-error';
import { usePermission } from '@/hooks/use-permission';
import { todayStr } from '@/lib/format';
import { getCurrentPosition, type GeoResult } from '@/lib/geolocation';

// 状态 → 中文徽标（对齐旧项目 getStatusBadge 语义）
// 用语义色 token：-text 保证 WCAG AA 对比度、-bg 随明暗主题切换，
// 避免硬编码浅底（#ecfdf5 等）在暗色下失真、文字对比不足。
const STATUS_META: Record<string, { label: string; color: string; bg: string; border: string }> = {
  normal: { label: '正常', color: 'var(--lx-success-text)', bg: 'var(--lx-success-bg)', border: 'var(--lx-success)' },
  late: { label: '迟到', color: 'var(--lx-danger-text)', bg: 'var(--lx-danger-bg)', border: 'var(--lx-danger)' },
  early: { label: '早退', color: 'var(--lx-warning-text)', bg: 'var(--lx-warning-bg)', border: 'var(--lx-warning)' },
  late_early: { label: '迟到且早退', color: 'var(--lx-danger-text)', bg: 'var(--lx-danger-bg)', border: 'var(--lx-danger)' },
};

// 今日打卡状态徽标统一用公共 StatusTag（Arco Design Pro 标准）
const NORMAL_TAG_MAP: Record<string, { label: string; color: string }> = {
  normal: { label: '正常', color: 'success' },
};

// 仅时分（HH:mm），用于打卡时间展示
function formatHM(iso?: string | null): string {
  if (!iso) return '--:--';
  try {
    const d = new Date(iso);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch {
    return '--:--';
  }
}

// 计薪工时（小时）：有上下班卡时据实计算，否则占位
function workHoursOf(first?: string | null, last?: string | null): string {
  if (!first || !last) return '--';
  const diff = new Date(last).getTime() - new Date(first).getTime();
  if (diff <= 0) return '--';
  return `${(diff / 3600000).toFixed(1)}h`;
}

function formatDate(d: Date): string {
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

function getWeekday(d: Date): string {
  const names = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  return names[d.getDay()];
}

interface TodayPunchData {
  id?: number;
  /** 账号未绑定员工档案时后端返回的状态标记（超级管理员等纯系统账号） */
  noEmployeeProfile?: boolean;
  firstPunch?: string | null;
  lastPunch?: string | null;
  punchCount?: number;
  lateMinutes?: number;
  earlyMinutes?: number;
  status?: string;
  shift?: { id: number; name: string; startTime: string; endTime: string; isNextDay?: boolean; color?: string; isRest?: boolean } | null;
  hasSchedule?: boolean;
  isRestDay?: boolean;
  /** 位置策略：office 需在公司围栏内 / home 居家免检 / any 外勤免检（ADR-0027） */
  punchPolicy?: 'office' | 'home' | 'any';
  locations?: Array<{ id: number; name: string; latitude: number; longitude: number; radius: number }>;
  /** 当前生效的居家/异地办公授权 */
  remoteWork?: {
    id: number;
    type: 'home' | 'remote';
    typeLabel: string;
    scopeType: 'employee' | 'department';
    startTime: string;
    endTime: string;
    city?: string | null;
    address?: string | null;
  } | null;
  clockIn?: { allowed: boolean; message: string };
  clockOut?: { allowed: boolean; message: string };
}

/** 后端业务码 2020：打卡位置异常且未填原因，需要补说明后重试 */
const LOCATION_NOTE_REQUIRED = 2020;

function isLocationNoteRequired(e: unknown): boolean {
  return (e as { code?: number } | null)?.code === LOCATION_NOTE_REQUIRED;
}

/**
 * 时钟显示：每秒自转的 state 隔离在本组件内。
 * 此前 serverTime 挂在页面顶层 state，一秒一次把整页（含表单/列表）全部重渲，
 * 打卡页越长越卡；现在只有这一小块数字在重渲染。
 */
function PunchClock() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');

  return (
    <div className="punch-hero-clock">
      <div className="punch-hero-time">
        {hh}:{mm}:{ss}
      </div>
      <div className="punch-hero-date">
        {formatDate(now)} {getWeekday(now)}
      </div>
    </div>
  );
}

export default function PunchPage() {
  const [punching, setPunching] = useState(false);
  const { can } = usePermission();
  const router = useRouter();

  const [scheduleModalVisible, setScheduleModalVisible] = useState(false);
  // 直接复用服务层 Shift 类型，避免再抄一份局部形状（抄的那份与真实返回不完全兼容，只能靠 as any 压过去）
  const [availableShifts, setAvailableShifts] = useState<Shift[]>([]);
  const [selectedShiftId, setSelectedShiftId] = useState<number | undefined>();
  const [scheduling, setScheduling] = useState(false);

  // SWR 缓存：cacheKey 编入当天日期防跨天串数据。原页面无轮询/定时刷新，
  // 实时性靠 revalidateOnFocus（默认开）+ 打卡/排班写操作后 revalidate() 强刷。
  const { data: todayData, loading, error, revalidate } = useCachedData<TodayPunchData>(
    `attendance:today-punch:${todayStr()}`,
    async () => {
      const res = await attendanceApi.getTodayPunch();
      if (res.code === 0) return (res.data ?? null) as unknown as TodayPunchData;
      throw new Error(res.message || '获取打卡数据失败');
    },
  );

  // ── 定位（ADR-0027）：位置策略为 office 且配置了打卡点、或处于居家/异地办公授权期间时请求 GPS ──
  const needsLocation =
    todayData?.remoteWork != null ||
    (todayData?.punchPolicy === 'office' && (todayData?.locations?.length ?? 0) > 0);
  const [geo, setGeo] = useState<GeoResult | null>(null);
  const [geoAddress, setGeoAddress] = useState<string | null>(null);
  const [geoLoading, setGeoLoading] = useState(false);
  // 本次打卡的位置结论（距离/是否待审），打卡后在页面上留痕，不靠一闪而过的 Toast
  const [lastVerdict, setLastVerdict] = useState<PunchLocationResult | null>(null);
  // 最近一次打卡记录 ID：位置异常待审时用于事后补充说明
  const [lastLogId, setLastLogId] = useState<number | null>(null);
  const [supplementVisible, setSupplementVisible] = useState(false);
  const [supplementDraft, setSupplementDraft] = useState('');
  const [supplementSaving, setSupplementSaving] = useState(false);
  // 围栏外打卡被外勤审批拦截时，把后端文案留在页面上并引导去提交外勤申请
  const [fieldWorkHint, setFieldWorkHint] = useState<string | null>(null);
  // 位置异常/居家异地无定位时补说明：记录哪一侧打卡、说明是否必填
  const [noteModal, setNoteModal] = useState<{ kind: 'in' | 'out'; required: boolean } | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  const refreshGeo = useCallback(async () => {
    setGeoLoading(true);
    try {
      const result = await getCurrentPosition();
      setGeo(result);
      if (result.ok) {
        // 逆地理编码只做留证，失败不影响打卡
        try {
          const addrRes = await attendanceApi.reverseGeocode(
            result.position.latitude,
            result.position.longitude,
          );
          setGeoAddress(addrRes.code === 0 ? addrRes.data?.address ?? null : null);
        } catch {
          setGeoAddress(null);
        }
      } else {
        setGeoAddress(null);
      }
    } finally {
      setGeoLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!needsLocation || geo || geoLoading) return;
    void refreshGeo();
  }, [needsLocation, geo, geoLoading, refreshGeo]);

  const fetchAvailableShifts = async () => {
    try {
      const res = await attendanceApi.getAvailableShifts();
      if (res.code === 0 && res.data) setAvailableShifts(res.data);
    } catch {
      // ignore
    }
  };

  /**
   * 执行打卡。位置入参：有可信坐标就带上，拿不到就整包省略走内网兜底
   * （缺坐标不是错误，后端会用 IP 判定并在页面上标「网络校验」）。
   */
  const runPunch = async (kind: 'in' | 'out', note?: string) => {
    setPunching(true);
    try {
      const payload = {
        ...(needsLocation && geo?.ok
          ? {
              latitude: geo.position.latitude,
              longitude: geo.position.longitude,
              accuracy: Math.round(geo.position.accuracy),
              ...(geoAddress ? { address: geoAddress } : {}),
            }
          : {}),
        ...(note ? { locationNote: note } : {}),
      };
      const res = kind === 'in'
        ? await attendanceApi.clockIn(payload)
        : await attendanceApi.clockOut(payload);
      if (res.code === 0 && res.data) {
        const verdict = res.data.location ?? null;
        setLastVerdict(verdict);
        setLastLogId(res.data.logId ?? null);
        setSupplementVisible(false);
        setFieldWorkHint(null);
        const suffix = verdict?.needsReview ? '，因打卡位置异常待人事确认' : '';
        if (kind === 'in') {
          Message.success(res.data.status === 'late' ? `打卡成功，但您迟到了${suffix}` : `打卡成功${suffix}`);
        } else {
          const early = res.data.earlyMinutes && res.data.earlyMinutes > 0;
          Message.success(early ? `打卡成功，但您早退了${suffix}` : `打卡成功${suffix}`);
        }
        await revalidate();
      } else {
        notifyError(res, '打卡失败');
      }
    } catch (e) {
      // 位置异常且没填原因：不当作失败吞掉，改为弹出说明输入后重试
      if (isLocationNoteRequired(e)) {
        setNoteDraft('');
        setNoteModal({ kind, required: true });
        return;
      }
      const message = getApiErrorMessage(e, '打卡失败');
      // 围栏外且无已通过的外出/出差审批：保留后端原文并展示外勤申请入口
      if (message.includes('外勤')) {
        setFieldWorkHint(message);
      }
      Message.error(message);
    } finally {
      setPunching(false);
    }
  };

  // 居家/异地授权期间拿不到定位：允许直接打卡，但先弹选填说明框方便员工补充原因
  const startPunch = (kind: 'in' | 'out') => {
    if (todayData?.remoteWork && !(needsLocation && geo?.ok)) {
      setNoteDraft('');
      setNoteModal({ kind, required: false });
      return;
    }
    void runPunch(kind);
  };
  const handleClockIn = () => startPunch('in');
  const handleClockOut = () => startPunch('out');

  const submitNote = async () => {
    const note = noteDraft.trim();
    if (!noteModal) return;
    if (noteModal.required && !note) return;
    const { kind } = noteModal;
    setNoteModal(null);
    await runPunch(kind, note || undefined);
  };

  const submitSupplement = async () => {
    const note = supplementDraft.trim();
    if (!lastLogId || !note) return;
    setSupplementSaving(true);
    try {
      const res = await attendanceApi.supplementPunchNote(lastLogId, note);
      if (res.code === 0) {
        Message.success('补充说明已提交');
        setSupplementVisible(false);
        setSupplementDraft('');
      } else {
        notifyError(res, '提交失败');
      }
    } catch (e) {
      notifyError(e, '提交失败');
    } finally {
      setSupplementSaving(false);
    }
  };

  const openScheduleModal = async () => {
    setScheduleModalVisible(true);
    setSelectedShiftId(todayData?.shift?.id);
    await fetchAvailableShifts();
  };

  const handleSelfSchedule = async () => {
    if (!selectedShiftId) {
      Message.warning('请选择班次');
      return;
    }
    setScheduling(true);
    try {
      const res = await attendanceApi.selfSchedule(selectedShiftId);
      if (res.code === 0) {
        Message.success('排班设置成功');
        setScheduleModalVisible(false);
        await revalidate();
      } else {
        notifyError(res, '设置失败');
      }
    } catch (e) {
      notifyError(e, '设置失败');
    } finally {
      setScheduling(false);
    }
  };

  const hasClockedIn = !!todayData?.firstPunch;
  const hasClockedOut = !!todayData?.lastPunch;
  const shift = todayData?.shift || null;
  const isRestDay = !!todayData?.isRestDay;
  const hasSchedule = !!todayData?.hasSchedule;
  const statusMeta = todayData?.status ? STATUS_META[todayData.status] : null;

  const clockInAllowed = todayData?.clockIn?.allowed;
  const clockInMsg = todayData?.clockIn?.message || '';
  const clockOutAllowed = todayData?.clockOut?.allowed;
  const clockOutMsg = todayData?.clockOut?.message || '';

  // 上班按钮态：可用（主蓝） / 已完成（置灰） / 禁用（置灰 + 原因）
  const clockInBtn: { text: string; disabled: boolean; done: boolean } = hasClockedIn
    ? { text: '已完成上班打卡', disabled: true, done: true }
    : clockInAllowed === false
      ? { text: '上班签到', disabled: true, done: false }
      : { text: punching ? '处理中…' : '上班签到', disabled: false, done: false };

  // 下班按钮态：未上班禁用 / 已完成置灰 / 禁用 + 原因
  const clockOutBtn: { text: string; disabled: boolean; done: boolean } =
    !hasClockedIn
      ? { text: '等待上班签到', disabled: true, done: false }
      : hasClockedOut
        ? { text: '已完成下班打卡', disabled: true, done: true }
        : clockOutAllowed === false
          ? { text: '下班签退', disabled: true, done: false }
          : { text: punching ? '处理中…' : '下班签退', disabled: false, done: false };

  // 按钮下方提示文案：禁用给原因，可用给时段
  const clockInHint = !hasClockedIn
    ? clockInAllowed === false
      ? clockInMsg
      : shift && hasSchedule
        ? `签到时段已开启（${shift.startTime}）`
        : ''
    : '';
  const clockOutHint =
    hasClockedIn && !hasClockedOut
      ? clockOutAllowed === false
        ? clockOutMsg
        : shift && hasSchedule
          ? `签退时段已开启（${shift.endTime}）`
          : ''
      : '';

  // 账号没有员工档案：打卡、排班、假期都基于员工档案，纯系统账号（如超级管理员）
  // 本来就可能没有。此时给「怎么绑定」的引导，而不是抛「员工不存在」的红色报错。
  if (todayData?.noEmployeeProfile) {
    return (
      <PageContainer title="打卡" subTitle="今日签到签退与个人考勤记录">
        <div className="punch-card max-w-3xl mx-auto">
          <Empty description="当前账号还没有绑定员工档案" />
          <div className="mx-auto mt-4 max-w-xl text-sm leading-6 text-text-2">
            <p className="mb-2">
              打卡、排班、假期余额、工资条这些个人功能都挂在员工档案上；系统账号
              （例如超级管理员）默认不关联档案，所以这里没有可打卡的对象。
            </p>
            <p className="mb-2">
              绑定方式：进入「员工列表」找到你本人的档案 → 编辑 → 把「关联账号」选成当前登录账号 →
              保存，然后刷新本页。
            </p>
            <p className="mb-0 text-text-3">
              如果列表里还没有你的档案，请先由人事创建员工档案，再按上面的步骤绑定。
            </p>
          </div>
          {can('employee:view') && (
            <div className="mt-5 text-center">
              <Button type="primary" onClick={() => router.push('/employees')}>
                前往员工列表
              </Button>
            </div>
          )}
        </div>
      </PageContainer>
    );
  }

  return (
    <PageContainer title="打卡" subTitle="今日签到签退与个人考勤记录">
      <DataState loading={loading} error={error} onRetry={() => { void revalidate(); }}>
        <div className="punch-shell max-w-5xl mx-auto">
          {/* ─── 品牌渐变 hero：今日班次 + 时钟（时钟独立子组件，避免整页每秒重渲） ─── */}
          <section className="punch-hero">
            <div className="punch-hero-main">
              <span className="punch-hero-eyebrow">今日打卡</span>
              <h1 className="punch-hero-title">考勤打卡</h1>
              <div className="punch-hero-meta">
                {shift && hasSchedule && !isRestDay ? (
                  <>
                    <span className="punch-hero-shift">
                      <span
                        className="punch-hero-shift-dot"
                        style={{ background: shift.color || 'var(--lx-text-white)' }}
                      />
                      {shift.name}
                    </span>
                    <span>
                      {shift.startTime} – {shift.endTime}
                      {shift.isNextDay ? '（次日）' : ''}
                    </span>
                  </>
                ) : isRestDay ? (
                  <span>今日休息，无需打卡</span>
                ) : (
                  <span>今日暂无排班，请先设置排班</span>
                )}
              </div>
            </div>
            <PunchClock />
          </section>

          <div className="punch-grid">
            {/* ─── 今日考勤状态 ─── */}
            <section className="punch-card">
              <div className="punch-section-head">
                <div className="punch-section-title">
                  <span className="punch-section-bar" />
                  <h2>今日考勤状态</h2>
                </div>
                {!isRestDay && !(shift && hasSchedule) && (
                  <Button size="small" type="primary" onClick={openScheduleModal}>
                    设置排班
                  </Button>
                )}
              </div>

              {/* 四格统计：上班 / 下班 / 计薪工时 / 打卡次数 */}
              <div className="punch-stats">
                <div className="punch-stat">
                  <div className="punch-stat-label">上班打卡</div>
                  <div className={`punch-stat-value ${hasClockedIn ? '' : 'is-empty'}`}>
                    {formatHM(todayData?.firstPunch)}
                  </div>
                  <div className="punch-stat-foot">
                    {hasClockedIn ? (
                      todayData?.lateMinutes ? (
                        <StatusTag
                          status="late"
                          statusMap={{ late: { label: `迟到 ${todayData.lateMinutes} 分钟`, color: 'danger' } }}
                        />
                      ) : (
                        <StatusTag status="normal" statusMap={NORMAL_TAG_MAP} />
                      )
                    ) : (
                      '待签到'
                    )}
                  </div>
                </div>
                <div className="punch-stat">
                  <div className="punch-stat-label">下班打卡</div>
                  <div className={`punch-stat-value ${hasClockedOut ? '' : 'is-empty'}`}>
                    {formatHM(todayData?.lastPunch)}
                  </div>
                  <div className="punch-stat-foot">
                    {hasClockedOut ? (
                      todayData?.earlyMinutes ? (
                        <StatusTag
                          status="early_leave"
                          statusMap={{ early_leave: { label: `早退 ${todayData.earlyMinutes} 分钟`, color: 'warning' } }}
                        />
                      ) : (
                        <StatusTag status="normal" statusMap={NORMAL_TAG_MAP} />
                      )
                    ) : (
                      '待签退'
                    )}
                  </div>
                </div>
                <div className="punch-stat">
                  <div className="punch-stat-label">计薪工时</div>
                  <div className="punch-stat-value">
                    {hasClockedOut ? workHoursOf(todayData?.firstPunch, todayData?.lastPunch) : '--'}
                  </div>
                  <div className="punch-stat-foot">
                    {todayData?.status === 'normal' && hasClockedOut ? (
                      <StatusTag status="normal" statusMap={NORMAL_TAG_MAP} />
                    ) : (
                      '下班后统计'
                    )}
                  </div>
                </div>
                <div className="punch-stat">
                  <div className="punch-stat-label">今日打卡次数</div>
                  <div className="punch-stat-value">
                    {todayData?.punchCount ?? 0}
                  </div>
                  <div className="punch-stat-foot">含重复补打</div>
                </div>
              </div>

              {/* 状态徽标（迟到/早退等） */}
              {statusMeta && statusMeta.label !== '正常' && (
                <div
                  className="punch-alert mb-4"
                  style={{ color: statusMeta.color, background: statusMeta.bg, borderColor: statusMeta.border }}
                >
                  <IconExclamationCircle style={{ flexShrink: 0 }} />
                  <span className="font-medium">系统提醒：您今日考勤状态为「{statusMeta.label}」</span>
                </div>
              )}

              {/* 无排班 / 休息日 提示条 */}
              {!hasSchedule && (
                <div className="punch-alert mb-4 border-warning bg-warning-light">
                  <IconExclamation className="text-warning" style={{ flexShrink: 0 }} />
                  <span className="font-medium">暂无排班，请先排班后再打卡</span>
                </div>
              )}
              {isRestDay && (
                <div className="punch-alert mb-4 border-success bg-success-light">
                  <IconMoon className="text-success" style={{ flexShrink: 0 }} />
                  <span className="font-medium">休息日，无需打卡</span>
                </div>
              )}

              {/* 定位状态：拿不到定位也要说清「接下来会按公司网络校验」，而不是静默不带坐标 */}
              {needsLocation && (
                <div
                  className={`punch-alert mb-4 ${geo?.ok ? 'border-success bg-success-light' : 'border-warning bg-warning-light'}`}
                >
                  <IconLocation
                    className={geo?.ok ? 'text-success' : 'text-warning'}
                    style={{ flexShrink: 0 }}
                  />
                  <span className="font-medium flex-1">
                    {geoLoading || !geo
                      ? '正在获取定位…'
                      : geo.ok
                        ? `定位已就绪（精度约 ±${Math.round(geo.position.accuracy)} 米）${geoAddress ? ` · ${geoAddress}` : ''}`
                        : geo.message}
                  </span>
                  {!geoLoading && geo && !geo.ok && (
                    <Button
                      size="mini"
                      onClick={() => {
                        setGeo(null);
                        void refreshGeo();
                      }}
                    >
                      重新定位
                    </Button>
                  )}
                </div>
              )}

              {/* 居家/异地办公授权：授权期间允许围栏外打卡，正常计入出勤 */}
              {todayData?.remoteWork && (
                <div className="punch-alert mb-4 border-success bg-success-light">
                  <IconLocation className="text-success" style={{ flexShrink: 0 }} />
                  <span className="font-medium flex-1">
                    当前生效：{todayData.remoteWork.typeLabel}
                    {todayData.remoteWork.city ? ` · ${todayData.remoteWork.city}` : ''}
                    {todayData.remoteWork.address ? ` ${todayData.remoteWork.address}` : ''}
                    ，授权期间允许围栏外打卡，正常计入出勤。
                  </span>
                </div>
              )}

              {/* 外勤打卡提示：围栏外打卡需先有已通过的外出/出差审批 */}
              {!todayData?.remoteWork && (
                <div className="punch-alert mb-4 border-border-2 bg-bg-secondary">
                  <IconLocation style={{ flexShrink: 0 }} />
                  <span className="font-medium flex-1">
                    在打卡范围外（围栏外）打卡需先有已通过的外出/出差审批，审批通过后有效打卡记为「外勤」。
                  </span>
                  <Button size="small" onClick={() => router.push('/attendance/field-work')}>
                    外勤申请
                  </Button>
                </div>
              )}

              {/* 外勤审批拦截：保留后端返回的提示文案，并提供前往外勤申请的入口 */}
              {fieldWorkHint && (
                <div className="punch-alert mb-4 border-warning bg-warning-light">
                  <IconExclamation className="text-warning" style={{ flexShrink: 0 }} />
                  <span className="font-medium flex-1">{fieldWorkHint}</span>
                  <Button size="small" type="primary" onClick={() => router.push('/attendance/field-work')}>
                    前往外勤申请
                  </Button>
                </div>
              )}

              {/* 本次打卡的位置结论（距离/待审）：留在页面上，不靠一闪而过的 Toast */}
              {lastVerdict && (
                <div
                  className={`punch-alert mb-4 ${lastVerdict.needsReview ? 'border-warning bg-warning-light' : 'border-success bg-success-light'}`}
                >
                  {lastVerdict.needsReview ? (
                    <IconExclamationCircle className="text-warning" style={{ flexShrink: 0 }} />
                  ) : (
                    <IconCheckCircleFill className="text-success" style={{ flexShrink: 0 }} />
                  )}
                  <span className="font-medium flex-1">{lastVerdict.message}</span>
                  {lastVerdict.needsReview && lastLogId != null && (
                    <Button
                      size="small"
                      onClick={() => {
                        setSupplementDraft('');
                        setSupplementVisible(true);
                      }}
                    >
                      补充说明
                    </Button>
                  )}
                </div>
              )}

              {/* 位置异常待审打卡的事后补充说明 */}
              {supplementVisible && lastLogId != null && (
                <div className="punch-alert mb-4 border-warning bg-warning-light" style={{ alignItems: 'flex-start' }}>
                  <IconExclamationCircle className="text-warning" style={{ flexShrink: 0, marginTop: 2 }} />
                  <div className="flex-1">
                    <div className="mb-2 text-xs text-text-4">
                      本次打卡因定位异常待人事确认，可补充说明原因（例如「手机定位服务异常」「外出拜访客户已报备」）。
                    </div>
                    <Input.TextArea
                      value={supplementDraft}
                      onChange={setSupplementDraft}
                      placeholder="请填写补充说明（最多 200 字）"
                      maxLength={200}
                      showWordLimit
                      autoSize={{ minRows: 2, maxRows: 4 }}
                    />
                    <div className="mt-2 flex justify-end gap-2">
                      <Button size="small" onClick={() => setSupplementVisible(false)}>
                        取消
                      </Button>
                      <Button
                        size="small"
                        type="primary"
                        loading={supplementSaving}
                        disabled={!supplementDraft.trim()}
                        onClick={submitSupplement}
                      >
                        提交补充说明
                      </Button>
                    </div>
                  </div>
                </div>
              )}

              {/* 打卡操作台：每个上下文一枚大按钮，完成/禁用置灰并在下方说明原因 */}
              {!isRestDay && (
                <div className="punch-actions">
                  <div>
                    <Button
                      type="primary"
                      size="large"
                      long
                      loading={punching && !hasClockedOut && !clockInBtn.disabled}
                      disabled={clockInBtn.disabled}
                      className={`punch-btn ${clockInBtn.done ? 'is-done' : ''}`}
                      onClick={hasClockedIn ? undefined : handleClockIn}
                    >
                      {clockInBtn.text}
                    </Button>
                    {clockInHint && (
                      <div className={`punch-hint ${clockInAllowed === false ? 'is-muted' : ''}`}>
                        {clockInHint}
                      </div>
                    )}
                  </div>
                  <div>
                    <Button
                      type="primary"
                      size="large"
                      long
                      loading={punching && hasClockedIn && !hasClockedOut}
                      disabled={clockOutBtn.disabled}
                      className={`punch-btn punch-btn-out ${clockOutBtn.done ? 'is-done' : ''}`}
                      onClick={!hasClockedIn || hasClockedOut ? undefined : handleClockOut}
                    >
                      {clockOutBtn.text}
                    </Button>
                    {clockOutHint && (
                      <div className={`punch-hint ${clockOutAllowed === false ? 'is-muted' : ''}`}>
                        {clockOutHint}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </section>

            {/* ─── 快捷自助（2×2 图标块网格，品牌渐变只落在图标块上） ─── */}
            <aside className="punch-side">
              <section className="punch-card">
                <div className="punch-section-head">
                  <div className="punch-section-title">
                    <span className="punch-section-bar" />
                    <h2>快捷自助</h2>
                  </div>
                </div>
                <div className="punch-quick-grid">
                  {[
                    { icon: <IconCalendar />, label: '打卡月报', desc: '月度考勤汇总', path: '/attendance/monthly' },
                    { icon: <IconFile />, label: '在线请假', desc: '发起请假申请', path: '/attendance/vacation/leave' },
                    { icon: <IconThunderbolt />, label: '加班申请', desc: '填写起止时间', path: '/attendance/vacation/overtime' },
                    { icon: <IconDashboard />, label: '数据统计', desc: '考勤日报与统计', path: '/attendance/daily' },
                  ].map((item) => (
                    <Link
                      key={item.label}
                      href={item.path}
                      prefetch
                      className="punch-quick-item"
                    >
                      <span className="punch-quick-ic">{item.icon}</span>
                      <span className="punch-quick-label">{item.label}</span>
                      <span className="punch-quick-desc">{item.desc}</span>
                    </Link>
                  ))}
                </div>
                <div className="punch-tip">
                  <IconThunderbolt />
                  <span>加班时长以已批加班申请为准，请在「加班申请」中填写开始与结束时间。</span>
                </div>
              </section>
            </aside>
          </div>
        </div>
      </DataState>

      <Modal
        title={noteModal?.required ? '本次打卡位置异常' : '未获取定位，补充说明（选填）'}
        visible={!!noteModal}
        onCancel={() => setNoteModal(null)}
        autoFocus={false}
        footer={null}
      >
        <div className="py-1">
          <div className="mb-3 text-xs leading-5 text-text-4">
            {noteModal?.required
              ? '未能确认你在公司打卡范围内（定位不可用或距离过远）。本次打卡会先记录并交人事确认，请说明原因，例如「外出拜访客户已报备」「手机定位服务异常」。'
              : '当前处于居家/异地办公授权期间，未获取有效定位也可打卡，系统会标记异常待人事确认。可补充说明原因（选填），例如「手机定位服务异常」。'}
          </div>
          <Input.TextArea
            value={noteDraft}
            onChange={setNoteDraft}
            placeholder={noteModal?.required ? '请填写原因（必填，最多 200 字）' : '补充说明（选填，最多 200 字）'}
            maxLength={200}
            showWordLimit
            autoSize={{ minRows: 3, maxRows: 5 }}
          />
          <div className="mt-4 flex justify-end gap-3">
            <Button onClick={() => setNoteModal(null)}>取消</Button>
            <Button
              type="primary"
              loading={punching}
              disabled={!!noteModal?.required && !noteDraft.trim()}
              onClick={submitNote}
            >
              {noteModal?.required ? '提交并打卡' : '确认打卡'}
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        title="设置今日排班"
        visible={scheduleModalVisible}
        onCancel={() => setScheduleModalVisible(false)}
        autoFocus={false}
        footer={null}
      >
        <div className="py-1">
          <div className="mb-4 text-xs text-text-4">
            请选择您今日的排班计划，提交后即可生效签到
          </div>
          {availableShifts.length === 0 ? (
            <div className="py-10 text-center text-sm text-text-4">
              <IconFile style={{ fontSize: 20, marginBottom: 6 }} />
              <div>暂无可用的班次</div>
            </div>
          ) : (
            <div className="flex flex-col gap-2 max-h-[280px] overflow-y-auto pr-1">
              {availableShifts.map((s) => {
                const active = selectedShiftId === s.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setSelectedShiftId(s.id)}
                    className={`w-full text-left px-3 py-3 rounded-md border-l-[3px] transition-colors duration-200 flex items-center gap-3 ${
                      active
                        ? 'border-l-brand border-t border-b border-r border-brand-200 bg-brand-light'
                        : 'border-l-transparent border border-border-1 bg-surface hover:bg-bg-secondary'
                    }`}
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0 mt-1"
                      style={{ background: s.color || 'var(--lx-primary)' }}
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-baseline gap-2">
                        <span className="text-sm font-medium text-text-1">{s.name}</span>
                        {s.isNextDay && (
                          <span className="text-xs px-1.5 py-px rounded-full bg-bg-hover text-text-4 leading-none">
                            跨天
                          </span>
                        )}
                      </div>
                      {s.description && (
                        <div className="text-xs text-text-4 mt-1 truncate">{s.description}</div>
                      )}
                    </div>
                    <span className="shrink-0 text-sm tabular-nums font-medium text-brand">
                      {s.startTime} – {s.endTime}
                    </span>
                    <span
                      className={`w-5 h-5 shrink-0 rounded-full grid place-items-center leading-none ${
                        active ? 'bg-brand text-white' : 'bg-bg-hover text-transparent'
                      }`}
                    >
                      <IconCheckCircleFill style={{ fontSize: 14 }} />
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          <div className="mt-4 flex justify-end gap-3">
            <Button onClick={() => setScheduleModalVisible(false)}>
              取消
            </Button>
            <Button
              type="primary"
              loading={scheduling}
              disabled={!selectedShiftId}
              onClick={handleSelfSchedule}
            >
              确认设置
            </Button>
          </div>
        </div>
      </Modal>
    </PageContainer>
  );
}
