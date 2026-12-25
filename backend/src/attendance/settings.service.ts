import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

// ---------------------------------------------------------------------------
// Setting type definitions
// ---------------------------------------------------------------------------

type SettingType = 'number' | 'boolean' | 'string';

interface SettingDef {
  /** Full key stored in SystemSetting.key (e.g. 'attendance.late_threshold') */
  key: string;
  /** Camel-case key used in the API response / request body (e.g. 'lateThreshold') */
  camelCase: string;
  defaultValue: number | boolean | string | null;
  type: SettingType;
  /** 允许为空：空串/未配置读作 null（用于「可选覆盖」项，ADR-0044） */
  nullable?: boolean;
  /** Whether this setting is safe to expose on a public (non-admin) endpoint */
  isPublic: boolean;
}

/**
 * 考勤设置注册表（存于 SystemSetting 表 group='attendance'）。
 *
 * 仅保留【真正被业务代码消费】的项：
 *   - lateThreshold / earlyThreshold / earlyClockInMinutes → punch.service 打卡/签退判定
 *   - seriousLateMinutes / absentLateMinutes / lateToAbsentCount → attendance-daily/monthly 迟到分级与折算
 *   - makeupDaysLimit / makeupMonthlyLimit                  → punch-makeup.service 补卡限制
 *
 * 其余 13 个预留项（年假/病假/加班规则/补卡开关/通知开关等）在系统中无任何业务
 * 消费，已从注册表移除（见清理记录）。
 */
const SETTING_DEFS: readonly SettingDef[] = [
  { key: 'attendance.late_threshold', camelCase: 'lateThreshold', defaultValue: 30, type: 'number', isPublic: false },
  { key: 'attendance.early_threshold', camelCase: 'earlyThreshold', defaultValue: 30, type: 'number', isPublic: false },
  { key: 'attendance.early_clock_in_minutes', camelCase: 'earlyClockInMinutes', defaultValue: 60, type: 'number', isPublic: false },
  // 迟到分级阈值（ADR-0030）：只影响「严重迟到 / 旷工迟到」的归类与分项统计，
  // 不参与迟到本身的判定（迟到判定只看 lateThreshold 宽限），改这两个值不会改变迟到次数。
  { key: 'attendance.serious_late_minutes', camelCase: 'seriousLateMinutes', defaultValue: 30, type: 'number', isPublic: false },
  { key: 'attendance.absent_late_minutes', camelCase: 'absentLateMinutes', defaultValue: 60, type: 'number', isPublic: false },
  // 累计迟到折算旷工（钉钉「累计迟到」）：每 N 次迟到折 1 天旷工，0 = 关闭。
  // 只写进月报 lateToAbsentDays，不改 absentDays 与迟到次数本身。
  { key: 'attendance.late_to_absent_count', camelCase: 'lateToAbsentCount', defaultValue: 0, type: 'number', isPublic: false },
  { key: 'attendance.makeup_days_limit', camelCase: 'makeupDaysLimit', defaultValue: 30, type: 'number', isPublic: true },
  { key: 'attendance.makeup_monthly_limit', camelCase: 'makeupMonthlyLimit', defaultValue: 3, type: 'number', isPublic: true },
  // 统一加班费倍率（ADR-0044）：默认 1.5，允许小数（1 = 正常工资，0 = 不给加班费）
  { key: 'attendance.overtime_rate', camelCase: 'overtimeRate', defaultValue: 1.5, type: 'number', isPublic: false },
  // 日类型覆盖倍率（ADR-0043 → ADR-0044 改为可选覆盖）：为空跟随统一倍率
  { key: 'attendance.overtime_weekday_rate', camelCase: 'overtimeWeekdayRate', defaultValue: null, type: 'number', nullable: true, isPublic: false },
  { key: 'attendance.overtime_weekend_rate', camelCase: 'overtimeWeekendRate', defaultValue: null, type: 'number', nullable: true, isPublic: false },
  { key: 'attendance.overtime_holiday_rate', camelCase: 'overtimeHolidayRate', defaultValue: null, type: 'number', nullable: true, isPublic: false },
  // 加班补偿默认策略（ADR-0043）：keep=保留待选（默认）/ auto_comp_time=自动转调休 / auto_overtime_pay=自动转加班费
  { key: 'attendance.overtime_compensation_mode', camelCase: 'overtimeCompensationMode', defaultValue: 'keep', type: 'string', isPublic: false },
  // 保留待选超期（月报生成时）自动处理动作：comp_time=自动转调休（默认）/ overtime_pay=自动转加班费
  { key: 'attendance.overtime_keep_expire_action', camelCase: 'overtimeKeepExpireAction', defaultValue: 'comp_time', type: 'string', isPublic: false },
  // 离职时仍为「保留待选」的加班默认处理（ADR-0044）：overtime_pay 默认 / comp_time
  { key: 'attendance.resign_pending_action', camelCase: 'resignPendingAction', defaultValue: 'overtime_pay', type: 'string', isPublic: false },
  // 调休离职折现系数（ADR-0044）：折现金额 = 天数 × (月基本工资 ÷ 21.75) × 系数
  { key: 'attendance.comp_time_cashout_rate', camelCase: 'compTimeCashoutRate', defaultValue: 1.0, type: 'number', isPublic: false },
  // 离职可折现的调休来源（逗号分隔，ADR-0044）：默认 overtime
  { key: 'attendance.comp_time_cashable_sources', camelCase: 'compTimeCashableSources', defaultValue: 'overtime', type: 'string', isPublic: false },
];

/** Quick lookup from camelCase → SettingDef */
const SETTING_MAP: ReadonlyMap<string, SettingDef> = new Map(
  SETTING_DEFS.map((def) => [def.camelCase, def]),
);

/** Shape of the settings object returned to the API */
export type AttendanceSettings = Record<string, number | boolean | string | null>;

@Injectable()
export class AttendanceSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  // -------------------------------------------------------------------------
  // GET – read settings
  // -------------------------------------------------------------------------

  /**
   * Retrieve attendance settings merged with defaults.
   *
   * @param options.publicOnly  When `true`, only return settings whose
   *                            `isPublic` flag is `true` (for a future
   *                            public-facing endpoint).  Defaults to `false`
   *                            which returns **all** settings (admin view).
   */
  async getSettings(options?: { publicOnly?: boolean }): Promise<AttendanceSettings> {
    const publicOnly = options?.publicOnly ?? false;

    // Build query – admin sees everything, public endpoint filters by isPublic
    const where: { group: string; isPublic?: boolean } = { group: 'attendance' };
    if (publicOnly) {
      where.isPublic = true;
    }

    const stored = await this.prisma.systemSetting.findMany({ where });

    // Build a lookup of stored values keyed by the full setting key
    const storedMap = new Map<string, string>();
    for (const row of stored) {
      storedMap.set(row.key, row.value);
    }

    // Merge defaults with stored values
    const result: AttendanceSettings = {};
    for (const def of SETTING_DEFS) {
      // Skip private settings when only public are requested
      if (publicOnly && !def.isPublic) continue;

      const raw = storedMap.get(def.key);
      if (raw !== undefined && !(def.nullable && raw === '')) {
        result[def.camelCase] =
          def.type === 'number' ? Number(raw) : def.type === 'boolean' ? raw === 'true' : raw;
      } else if (def.nullable && raw === '') {
        // 显式清空覆盖：读作 null（跟随上级）
        result[def.camelCase] = null;
      } else {
        result[def.camelCase] = def.defaultValue;
      }
    }

    return result;
  }

  // -------------------------------------------------------------------------
  // PUT – update settings
  // -------------------------------------------------------------------------

  /**
   * Upsert each provided setting key into the `SystemSetting` table.
   *
   * Only keys that exist in {@link SETTING_DEFS} are processed – unknown
   * keys are silently ignored.
   *
   * @param data       Partial settings object (camelCase keys).
   * @param updatedBy  User ID from the JWT, recorded for audit.
   * @returns The full updated settings object (same shape as `getSettings`).
   */
  async updateSettings(
    data: Record<string, number | boolean | string | null>,
    updatedBy?: number,
  ): Promise<AttendanceSettings> {
    // 并发送入各配置项，避免 17 个设置项串行 17 次 upsert
    const upserts: Array<Promise<unknown>> = [];
    for (const [camelCase, value] of Object.entries(data)) {
      const def = SETTING_MAP.get(camelCase);
      if (!def) continue; // ignore unknown keys

      // null / 空串写入空串，读取时按 null（跟随上级）处理
      const stringValue = value === null || value === undefined ? '' : String(value);

      upserts.push(
        this.prisma.systemSetting.upsert({
          where: { key: def.key },
          update: {
            value: stringValue,
            updatedBy,
          },
          create: {
            group: 'attendance',
            key: def.key,
            value: stringValue,
            isPublic: def.isPublic,
            updatedBy,
          },
        }),
      );
    }
    await Promise.all(upserts);

    // Return the full, freshly-read settings object
    return this.getSettings();
  }
}
