'use client';

import { memo, useRef } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Modal, Button, Tag, DatePicker } from '@arco-design/web-react';
import { IconExclamationCircleFill } from '@arco-design/web-react/icon';
import EmployeeSelect from '@/components/EmployeeSelect';
import type { Shift } from '@/services/attendance';
import { getContrastColor } from '@/lib/contrast';
import { shortShiftName } from '@/features/attendance/lib/shift-label';

/** 默认班次底色（当 shift.color 缺失时使用） */
export const DEFAULT_SHIFT_COLOR = 'var(--lx-primary-weak)';

/** 弹窗来源 */
type ModalSource = 'cell' | 'header' | 'create';

export interface CellModalState {
  visible: boolean;
  source: ModalSource;
  /** 'cell' 来源下固定的员工 */
  employeeId?: number;
  employeeName?: string;
  workDate: string;
  shiftId?: number;
  /** 是否已存在排班（用于显示“删除”按钮） */
  existingId?: number | null;
}

// ============ 弹窗子组件 ============

interface ScheduleEditModalProps {
  modal: CellModalState;
  shifts: Shift[];
  /** 当前查看月份区间：新增排班的日期不能选到看不见的月份 */
  monthStart: string;
  monthEnd: string;
  modalLoading: boolean;
  /** 批量排班的影响范围（当前筛选的员工数），横幅里直接展示 */
  affectedCount: number;
  onShiftChange: (v: number | undefined) => void;
  onEmployeeChange: (id: number | undefined, name?: string) => void;
  onDateChange: (date: string) => void;
  onOk: () => void;
  onCancel: () => void;
  onDelete: () => void;
  onBatchClear: () => void;
}

export function ScheduleEditModal({
  modal,
  shifts,
  monthStart,
  monthEnd,
  modalLoading,
  affectedCount,
  onShiftChange,
  onEmployeeChange,
  onDateChange,
  onOk,
  onCancel,
  onDelete,
  onBatchClear,
}: ScheduleEditModalProps) {
  const isCell = modal.source === 'cell';
  const isHeader = modal.source === 'header';
  const isCreate = modal.source === 'create';

  const title = isHeader
    ? `批量排班 · ${modal.workDate}`
    : isCreate
      ? '新增排班'
      : `编辑排班 · ${modal.workDate}`;

  return (
    <Modal
      visible={modal.visible}
      title={title}
      onOk={onOk}
      onCancel={onCancel}
      confirmLoading={modalLoading}
      okText={isHeader ? '批量排班' : '保存'}
      cancelText="取消"
      maskClosable={false}
      style={{ width: 520 }}
    >
      <div className="flex flex-col gap-4 pt-1">
        {/* 影响范围横幅：批量写操作的语义色提示，替代原来的灰色说明墙 */}
        {isHeader && (
          <div className="cal-modal-banner">
            <IconExclamationCircleFill />
            <span>
              将在 <b>{modal.workDate}</b> 对当前筛选的 <b>{affectedCount}</b> 名员工批量排班
              {affectedCount === 0 && '（当前没有可排班员工）'}，已有排班会被覆盖。
            </span>
          </div>
        )}

        {/* 单人排班上下文：姓名 + 日期，替代原来的两个禁用输入框 */}
        {isCell && (
          <div className="cal-modal-context">
            <span className="cal-modal-context-name">{modal.employeeName || '员工'}</span>
            <span className="cal-modal-context-date">{modal.workDate}</span>
          </div>
        )}

        {isCreate && (
          <>
            <FieldRow label="员工">
              <EmployeeSelect
                value={modal.employeeId}
                onChange={(v) => onEmployeeChange(v, undefined)}
                placeholder="搜索并选择员工"
              />
            </FieldRow>
            <FieldRow label="日期">
              <DatePicker
                style={{ width: '100%' }}
                value={modal.workDate}
                format="YYYY-MM-DD"
                disabledDate={(current) => {
                  const d = current.format('YYYY-MM-DD');
                  return d < monthStart || d > monthEnd;
                }}
                onChange={(dateString: string) => onDateChange(dateString)}
              />
            </FieldRow>
          </>
        )}

        {/* 班次：色块卡片网格替代下拉 —— 颜色 / 名称 / 时段直接可见，点选即定 */}
        <div className="flex flex-col gap-2">
          <span className="cal-shift-label">
            班次<span className="text-danger ml-0.5">*</span>
          </span>
          <div className="cal-shift-grid" aria-label="选择班次">
            {shifts.map((s) => {
              const active = modal.shiftId === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  className={`cal-shift-chip${active ? ' cal-shift-chip--active' : ''}`}
                  aria-pressed={active}
                  onClick={() => onShiftChange(s.id)}
                >
                  <span
                    className="cal-shift-dot"
                    style={{ background: s.color || DEFAULT_SHIFT_COLOR }}
                  />
                  <span className="cal-shift-name">{s.name}</span>
                  <span className="cal-shift-time">
                    {s.startTime}-{s.endTime}
                    {s.isNextDay ? ' 次日' : ''}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 危险操作与主流程隔离：分隔线 + 左下角，右下角留给 取消/保存 */}
        {((isCell && modal.existingId) || isHeader) && (
          <div className="cal-modal-danger">
            {isCell && modal.existingId && (
              <Button type="text" status="danger" loading={modalLoading} onClick={onDelete}>
                删除该排班
              </Button>
            )}
            {isHeader && (
              <Button type="text" status="danger" loading={modalLoading} onClick={onBatchClear}>
                清除当日排班
              </Button>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

function FieldRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3">
      <label className="w-14 flex-shrink-0 text-right text-sm text-text-2">
        {label}
      </label>
      <div className="flex-1">{children}</div>
    </div>
  );
}

// ============ 固定底部横向滚动条 ============

interface HSyncBarProps {
  visible: boolean;
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
  onSeek: (ratio: number) => void;
}

/** 固定在视口底部的横向滚动条，镜像排班大表的横向位置 */
export function HSyncBar({ visible, scrollLeft, scrollWidth, clientWidth, onSeek }: HSyncBarProps) {
  const draggingRef = useRef(false);
  const barRef = useRef<HTMLDivElement | null>(null);
  if (!visible || clientWidth <= 0 || scrollWidth <= clientWidth) return null;

  const max = scrollWidth - clientWidth;
  const ratio = max > 0 ? scrollLeft / max : 0;
  const barWidth = Math.max(48, (clientWidth / scrollWidth) * 420);
  const offset = clamp(422 - barWidth) * ratio;

  const seekFromEvent = (clientX: number, rectLeft: number) => {
    const track = 422;
    const x = Math.max(0, Math.min(track, clientX - rectLeft));
    onSeek(x / track);
  };

  return (
    <div
      ref={barRef}
      className="fixed bottom-3 left-1/2 -translate-x-1/2"
      // z-index 必须低于 Arco 遮罩(1001)，否则弹窗打开时这条浮在遮罩之上
      style={{ zIndex: 'var(--lx-z-dropdown)' } as React.CSSProperties}
      aria-hidden="true"
      onPointerDown={(e) => {
        // setPointerCapture：快速拖动时指针移出长条不再中断拖拽，
        // 把后续 pointermove 事件持续锁在本元素上直到 pointerup
        e.currentTarget.setPointerCapture?.(e.pointerId);
        draggingRef.current = true;
        const rect = barRef.current?.getBoundingClientRect();
        if (rect) seekFromEvent(e.clientX, rect.left);
      }}
      onPointerMove={(e) => {
        if (draggingRef.current) {
          const rect = barRef.current?.getBoundingClientRect();
          if (rect) seekFromEvent(e.clientX, rect.left);
        }
      }}
      onPointerUp={() => {
        draggingRef.current = false;
      }}
      onPointerCancel={() => {
        draggingRef.current = false;
      }}
    >
      <div
        className="h-2 rounded-full bg-overlay-strong border border-border-1 shadow-md flex items-center"
        style={{ width: 422, cursor: 'pointer' }}
      >
        <div
          className="h-2 rounded-full bg-brand"
          style={{
            width: barWidth,
            transform: `translateX(${offset}px)`,
            pointerEvents: 'none',
          }}
        />
      </div>
    </div>
  );
}

function clamp(n: number): number {
  return Math.max(0, n);
}

// ============ 单元格 ============

interface ScheduleCellProps {
  employeeId: number;
  employeeName: string;
  dateStr: string;
  row: number;
  col: number;
  /** 是否 roving tabindex 的当前停靠格（同一时刻只有一格为 true） */
  focusable: boolean;
  shiftName?: string;
  shiftColor?: string;
  /** 已算好的短名（见 lib/shift-label.ts），避免格子里再算一次 */
  shiftLabel?: string;
  /** 请假类型名；null 表示未请假（半天假也在此，仅作标记） */
  leaveLabel: string | null;
  /** 当天是否为**整天假**：只有这种情况才把格子画成"请假"、不允许排班 */
  leaveBlocksDay?: boolean;
  onActivate: (employeeId: number, dateStr: string) => void;
  onFocusCell: (row: number, col: number) => void;
  onNavigate: (
    e: ReactKeyboardEvent<HTMLButtonElement>,
    row: number,
    col: number,
  ) => void;
}

/**
 * 排班日历的一格。
 *
 * 抽成 memo 子组件是为了让「与某格无关的变更」不再重渲染它：整表 84 人 × 31 天
 * = 2604 格，之前打开编辑弹窗（只改 modal 状态）也要把全部格子重新 reconcile，
 * 实测一次点击到下一帧 115ms。props 全是原始值，memo 的浅比较才有效。
 */
export const ScheduleCell = memo(function ScheduleCell({
  employeeId,
  employeeName,
  dateStr,
  row,
  col,
  focusable,
  shiftName,
  shiftColor,
  shiftLabel,
  leaveLabel,
  leaveBlocksDay,
  onActivate,
  onFocusCell,
  onNavigate,
}: ScheduleCellProps) {
  // 半天假不算"整天被占"：那天可能已排班，画成请假会把排班盖掉
  const showLeave = !!leaveLabel && (leaveBlocksDay || !shiftName);
  const label = leaveBlocksDay
    ? `${employeeName} ${dateStr} 整天请假`
    : shiftName
      ? `${employeeName} ${dateStr} ${shiftName}`
      : leaveLabel
        ? `${employeeName} ${dateStr} ${leaveLabel}（半天）`
        : `${employeeName} ${dateStr} 未排班`;

  let content: JSX.Element;
  if (showLeave) {
    // 请假优先：请假日用浅橙底，避免与班次底色冲突
    content = (
      <div
        className="w-full h-full flex items-center justify-center"
        style={{ background: 'var(--lx-warning-light)' }}
      >
        <Tag color="orange" size="small" style={{ margin: 0, fontSize: 12 }}>
          请假
        </Tag>
      </div>
    );
  } else if (shiftName) {
    content = (
      <div
        className="cal-sched w-full h-full flex items-center justify-center"
        style={{ background: shiftColor || DEFAULT_SHIFT_COLOR, borderRadius: 4 }}
      >
        <span style={{ fontSize: 12, fontWeight: 500, color: getContrastColor(shiftColor) }}>
          {shiftLabel ?? (shiftName ? shortShiftName(shiftName) : '-')}
        </span>
      </div>
    );
  } else {
    content = <span className="cal-empty text-xs">-</span>;
  }

  // 整格是一个原生 button：可用 Tab 聚焦、方向键在格间移动、Enter/空格等同点击
  return (
    <button
      type="button"
      data-cal-row={row}
      data-cal-col={col}
      aria-label={label}
      className="cal-cell"
      tabIndex={focusable ? 0 : -1}
      onFocus={() => onFocusCell(row, col)}
      onClick={(e) => {
        // td 上还挂着 onClick，这里阻止冒泡避免一次点击触发两次操作
        e.stopPropagation();
        onActivate(employeeId, dateStr);
      }}
      onKeyDown={(e) => onNavigate(e, row, col)}
    >
      {content}
    </button>
  );
});
