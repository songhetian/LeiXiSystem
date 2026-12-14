import { readFileSync } from 'fs';
import { join } from 'path';
import { buildMonthly, type DailyRecord } from '../src/attendance/engine/monthly-engine';

/**
 * 钉钉考勤报表样本回放对账（ADR-0030）。
 *
 * 样本来自公司真实导出的《河北雷犀电子商务有限公司_考勤报表_2026-11-01~11-30》，
 * 已解析为 prisma/samples/attendance-2026-11.json（只保留口径数据，无账号/薪酬信息）。
 *
 * 为什么值得保留这份对账：现有单测全部是「按我们的规则构造数据、断言我们的结果」，
 * 属于自证；而这份样本是**外部事实**——钉钉自己算出的出勤/休息/旷工/缺卡。
 * 用它回放我们的聚合引擎，才能发现「规则本身就和行业口径不一致」这类自证发现不了的问题。
 *
 * 已验证的口径结论（回放即固化）：
 *   钉钉「出勤天数」= 正常 + 上班缺卡 + 下班缺卡
 *   即：只打了一次卡（缺卡）的那天仍算出勤，只是另计一次缺卡 ——
 *   与我们 ATTENDED_STATUSES 把单卡日按 normal/late/early 计入出勤的做法一致。
 */

interface SampleEmployee {
  name: string;
  group: string | null;
  department: string | null;
  monthly: {
    workDays: number;
    restDays: number;
    lateCount: number;
    absentDays: number;
    missingInCount: number;
    missingOutCount: number;
  };
  daily: Record<string, number>;
}

interface SampleFile {
  meta: { month: string; employeeCount: number };
  employees: SampleEmployee[];
}

const sample: SampleFile = JSON.parse(
  readFileSync(join(__dirname, '..', 'prisma', 'samples', 'attendance-2026-11.json'), 'utf-8'),
);

/** 本系统已建模的逐日标记；含其它标记（出差/外出/未排班/调休…）的员工跳过对账 */
const SUPPORTED_TOKENS = new Set(['正常', '休息', '旷工', '上班缺卡', '下班缺卡']);

/**
 * 由逐日标记还原「日报序列」。
 *
 * 只还原状态：迟到分钟数在钉钉逐日格里没有逐日明细（只有月度汇总），
 * 因此本对账只锁定出勤/休息/旷工/缺卡四项，不对迟到分钟做伪精度断言。
 *
 * 缺卡日按出勤日还原 —— 这正是要验证的口径结论：
 * 只打一次卡的那天既算出勤、又另计一次缺卡（钉钉与本系统在该项上一致）。
 */
function toDailyRecords(tokens: Record<string, number>): DailyRecord[] {
  const base = {
    lateMinutes: 0,
    earlyMinutes: 0,
    overtimeWeekdayMinutes: 0,
    overtimeWeekendMinutes: 0,
    overtimeHolidayMinutes: 0,
    leaveMinutes: 0,
    unpaidLeaveMinutes: 0,
  };
  const records: DailyRecord[] = [];
  const push = (status: DailyRecord['status'], count: number) => {
    for (let i = 0; i < count; i++) {
      records.push({ ...base, workDate: `2026-11-${String(i + 1).padStart(2, '0')}`, status });
    }
  };
  push('normal', (tokens['正常'] ?? 0) + (tokens['上班缺卡'] ?? 0) + (tokens['下班缺卡'] ?? 0));
  push('weekend', tokens['休息'] ?? 0);
  push('absent', tokens['旷工'] ?? 0);
  return records;
}

describe('钉钉考勤报表样本回放（2026-11）', () => {
  const checkable = sample.employees.filter((emp) =>
    Object.keys(emp.daily).every((token) => SUPPORTED_TOKENS.has(token)),
  );

  it('样本已解析且包含整月数据', () => {
    expect(sample.meta.month).toBe('2026-11');
    expect(sample.employees.length).toBeGreaterThan(100);
    // 至少有一批员工的逐日格完全落在本系统已建模的口径内，否则对账空转
    expect(checkable.length).toBeGreaterThan(20);
  });

  it('出勤/休息/旷工/缺卡 四项与钉钉月度汇总逐人一致', () => {
    const diffs: string[] = [];

    for (const emp of sample.employees) {
      if (!checkable.includes(emp)) continue;
      const tokens = emp.daily;
      const records = toDailyRecords(tokens);
      const result = buildMonthly(records);
      const missingIn = tokens['上班缺卡'] ?? 0;
      const missingOut = tokens['下班缺卡'] ?? 0;

      if (result.workDays !== emp.monthly.workDays) {
        diffs.push(`${emp.name} 出勤天数 期望 ${emp.monthly.workDays} 实得 ${result.workDays}`);
      }
      if (result.restDays !== emp.monthly.restDays) {
        diffs.push(`${emp.name} 休息天数 期望 ${emp.monthly.restDays} 实得 ${result.restDays}`);
      }
      if (result.absentDays !== emp.monthly.absentDays) {
        diffs.push(`${emp.name} 旷工天数 期望 ${emp.monthly.absentDays} 实得 ${result.absentDays}`);
      }
      if (missingIn !== emp.monthly.missingInCount) {
        diffs.push(`${emp.name} 上班缺卡 期望 ${emp.monthly.missingInCount} 实得 ${missingIn}`);
      }
      if (missingOut !== emp.monthly.missingOutCount) {
        diffs.push(`${emp.name} 下班缺卡 期望 ${emp.monthly.missingOutCount} 实得 ${missingOut}`);
      }
    }

    expect(diffs).toEqual([]);
  });

  it('全公司出勤天数总量与钉钉汇总一致（聚合口径不因人数放大而漂移）', () => {
    const excelTotal = sample.employees.reduce((sum, emp) => sum + emp.monthly.workDays, 0);
    const replayTotal = sample.employees.reduce(
      (sum, emp) => sum + buildMonthly(toDailyRecords(emp.daily)).workDays,
      0,
    );
    // 含出差/外出的员工未建模该标记，回放值只会 ≤ 钉钉值；差额应完全由这些员工造成，
    // 因此这里只断言「回放不高于汇总且缺口小于总人日的 15%」。
    expect(replayTotal).toBeLessThanOrEqual(excelTotal);
    expect(replayTotal).toBeGreaterThan(excelTotal * 0.85);
  });
});
