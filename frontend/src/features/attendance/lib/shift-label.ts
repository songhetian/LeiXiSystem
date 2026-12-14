/**
 * 班次短名：日历格子（宽 52px、字号 12px）里能显示的名，最多 4 个中文字。
 *
 * 旧实现是 `name.slice(0, 2)`，在共享前缀的班次命名下会全体撞车：
 * 线上种子数据的 10 个班次里有 8 个叫「演示-标准班 / 演示-夜班 / 演示-休息 …」，
 * 截前两字后整张日历每格都是「演示」—— 只能靠底色分辨，而底色又可能重复
 * （早班与演示-早班同为 #3B82F6）。这不是"显示得短一点"，是信息丢失。
 *
 * 取名规则（从短到长找第一个不撞车的）：
 *   1. 分隔符（- — _ · / 空格）后的最后一段：「演示-夜班」→「夜班」
 *   2. 冲突时补前缀首字：「演示-早班」→「演早班」（与独立的「早班」区分）
 *   3. 仍冲突则退回原名截 4 字
 *   4. 极端兜底（连原名都重名）：原名 + 班次 ID
 */

/** 日历格里能放下的最大字数（52px 宽 - 左右留白，12px 字号） */
export const MAX_SHIFT_LABEL = 4;

/** 名里的层级分隔符：中英文破折号/下划线/间隔号/斜杠/空格 */
const SEPARATOR_RE = /[-—_·/\\\s]+/;

export interface ShiftLike {
  id: number;
  name: string;
}

function splitSegments(name: string): string[] {
  return name.split(SEPARATOR_RE).filter((s) => s.length > 0);
}

function clampLabel(text: string): string {
  return text.length > MAX_SHIFT_LABEL ? text.slice(0, MAX_SHIFT_LABEL) : text;
}

/**
 * 为一批班次算短名。
 *
 * 必须整批算（而不是单个算）：是否撞车取决于同批其它班次的名字，
 * 单独 `shortShiftName(name)` 永远不知道「早班」已经被占用。
 */
export function buildShiftLabels(shifts: ShiftLike[]): Map<number, string> {
  const rows = shifts.map((s) => {
    const name = (s.name ?? '').trim();
    const segs = splitSegments(name);
    const candidates: string[] = [];
    if (segs.length > 1) {
      const last = segs[segs.length - 1];
      // 候选 1：层级名最后一段（「演示-夜班」→「夜班」）
      candidates.push(clampLabel(last));
      // 候选 2：前缀首字 + 最后一段（「演示-早班」→「演早班」，与「早班」区分）
      const prefixed = clampLabel(`${segs[0][0]}${last}`);
      if (!candidates.includes(prefixed)) candidates.push(prefixed);
      // 候选 3：原名截断
      const raw = clampLabel(name);
      if (!candidates.includes(raw)) candidates.push(raw);
    } else if (name) {
      candidates.push(clampLabel(name));
    }
    return { id: s.id, name, candidates };
  });

  // 先统计每个候选在「全批」里出现的次数，用于判定是否唯一
  const usage = new Map<string, number>();
  for (const row of rows) {
    for (const c of row.candidates) usage.set(c, (usage.get(c) ?? 0) + 1);
  }

  const labels = new Map<number, string>();
  const taken = new Set<string>();
  for (const row of rows) {
    // 空名：给占位符，避免格子里出现空白（看着像渲染失败）
    if (row.candidates.length === 0) {
      labels.set(row.id, '-');
      continue;
    }
    // 从短到长挑第一个「全批唯一且未被本批更早的班次占用」的候选
    const picked =
      row.candidates.find((c) => usage.get(c) === 1 && !taken.has(c)) ??
      // 全都不唯一：取最长候选；仍已被占用则加 ID 保证可区分
      (() => {
        const longest = row.candidates[row.candidates.length - 1];
        return taken.has(longest) ? `${longest}#${row.id}` : longest;
      })();
    taken.add(picked);
    labels.set(row.id, picked);
  }
  return labels;
}

/** 单个班次的短名（无同批上下文时的兜底，如导出/下拉里临时展示） */
export function shortShiftName(name: string): string {
  const trimmed = (name ?? '').trim();
  if (!trimmed) return '-';
  const segs = splitSegments(trimmed);
  const base = segs.length > 1 ? segs[segs.length - 1] : trimmed;
  return clampLabel(base);
}
