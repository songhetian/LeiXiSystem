from openpyxl import load_workbook
from collections import OrderedDict
from datetime import datetime, timedelta
import re, json, math, sys
from pathlib import Path

# 用法：python3 extract-company-excel.py <公司考勤报表.xlsx> [输出.json]
# 输出 JSON 供 import-company-data.js 导入系统。
if len(sys.argv) < 2:
    raise SystemExit('用法: python3 extract-company-excel.py <考勤报表.xlsx> [输出.json]')
PATH = sys.argv[1]
OUT_PATH = sys.argv[2] if len(sys.argv) >= 3 else 'company_attendance_data.json'
wb = load_workbook(PATH, data_only=True)

def s(v):
    if v is None: return ''
    return str(v).strip()

def num(v):
    if v in (None, ''): return 0.0
    try: return float(str(v).replace(',', ''))
    except: return 0.0

def parse_date_cn(v):
    # '26-12-01 星期二' -> '2026-12-01'
    t = s(v)
    m = re.search(r'(\d{2})-(\d{2})-(\d{2})', t)
    if not m: return ''
    return f'20{m.group(1)}-{m.group(2)}-{m.group(3)}'

def parse_dt(v):
    # '2026-12-01 08:11' -> '2026-12-01T08:11:00+08:00'
    t = s(v)
    m = re.search(r'(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})', t)
    if not m: return None
    return f'{m.group(1)}-{m.group(2)}-{m.group(3)}T{int(m.group(4)):02d}:{m.group(5)}:00+08:00'

def hhmm_to_min(v):
    t = s(v)
    if not t: return None
    t = t.replace('次日', '').strip()
    m = re.search(r'(\d{1,2}):(\d{2})', t)
    if not m: return None
    return int(m.group(1)) * 60 + int(m.group(2))

def min_to_hhmm(m):
    m = int(m) % (24 * 60)
    return f'{m // 60:02d}:{m % 60:02d}'

def add_day(date_str):
    d = datetime.strptime(date_str, '%Y-%m-%d') + timedelta(days=1)
    return d.strftime('%Y-%m-%d')

def next_day_if_needed(date_str, time_str, start_time):
    if not time_str: return date_str
    t = hhmm_to_min(time_str); st = hhmm_to_min(start_time)
    if t is not None and st is not None and t < st and st - t > 12 * 60:
        return add_day(date_str)
    if s(time_str).startswith('次日'):
        return add_day(date_str)
    return date_str

# ---------- roster from 月度汇总 ----------
wm = wb['月度汇总']
roster = OrderedDict()
for r in range(5, wm.max_row + 1):
    name = s(wm.cell(r, 1).value)
    if not name: continue
    key = name
    if key in roster:
        key = f'{name}#{r}'
    roster[key] = {
        'name': name,
        'groupName': s(wm.cell(r, 2).value) or '未加入考勤组',
        'departmentName': s(wm.cell(r, 3).value) or '未分配部门',
        'employeeNo': s(wm.cell(r, 4).value),
        'positionName': s(wm.cell(r, 5).value),
        'externalUserId': s(wm.cell(r, 6).value),
        'monthly': {
            'workDays': num(wm.cell(r, 7).value),
            'restDays': num(wm.cell(r, 8).value),
            'workMinutes': int(round(num(wm.cell(r, 9).value))),
            'lateCount': int(round(num(wm.cell(r, 10).value))),
            'totalLateMinutes': int(round(num(wm.cell(r, 11).value))),
            'seriousLateCount': int(round(num(wm.cell(r, 12).value))),
            'seriousLateMinutes': int(round(num(wm.cell(r, 13).value))),
            'absentLateCount': int(round(num(wm.cell(r, 14).value))),
            'earlyCount': int(round(num(wm.cell(r, 15).value))),
            'totalEarlyMinutes': int(round(num(wm.cell(r, 16).value))),
            'missingInCount': int(round(num(wm.cell(r, 17).value))),
            'missingOutCount': int(round(num(wm.cell(r, 18).value))),
            'absentDays': num(wm.cell(r, 19).value),
            'tripHours': num(wm.cell(r, 20).value),
            'outingHours': num(wm.cell(r, 21).value),
            'leave': {
                '事假': num(wm.cell(r, 22).value),
                '调休': num(wm.cell(r, 23).value),
                '病假': num(wm.cell(r, 24).value),
                '年假': num(wm.cell(r, 25).value),
                '产假': num(wm.cell(r, 26).value),
                '陪产假': num(wm.cell(r, 27).value),
                '婚假': num(wm.cell(r, 28).value),
                '例假': num(wm.cell(r, 29).value),
                '丧假': num(wm.cell(r, 30).value),
                '哺乳假': num(wm.cell(r, 31).value),
            },
            'overtimeTotal': num(wm.cell(r, 32).value),
            'compTimeWeekday': num(wm.cell(r, 33).value),
            'compTimeWeekend': num(wm.cell(r, 34).value),
            'compTimeHoliday': num(wm.cell(r, 35).value),
            'overtimePayWeekday': num(wm.cell(r, 36).value),
            'overtimePayWeekend': num(wm.cell(r, 37).value),
            'overtimePayHoliday': num(wm.cell(r, 38).value),
        }
    }

# generate employeeNo for missing; keep original order
seq = 0
used_nos = set()
for i, (k, emp) in enumerate(roster.items()):
    seq += 1
    no = emp['employeeNo']
    if not no or no in used_nos:
        no = f'LX{seq:04d}'
    used_nos.add(no)
    emp['employeeNo'] = no
    emp['key'] = k

name_to_key = {}
ext_to_key = {}
for k, emp in roster.items():
    name_to_key.setdefault(emp['name'], k)
    if emp['externalUserId']:
        ext_to_key[emp['externalUserId']] = k
# also map duplicate names to first? We'll match by name; if duplicates exist handle by first
print('roster', len(roster), 'unique names', len(name_to_key))

# ---------- daily stats ----------
wd = wb['每日统计']
daily_rows = []
for r in range(5, wd.max_row + 1):
    name = s(wd.cell(r, 1).value)
    if not name: continue
    date_str = parse_date_cn(wd.cell(r, 7).value)
    if not date_str: continue
    shift_name = s(wd.cell(r, 9).value)
    # punch slots: columns 10..21 pairs
    punch_times = []
    for c in [10, 12, 14, 16, 18, 20]:
        t = s(wd.cell(r, c).value)
        if t:
            punch_times.append({'time': t, 'result': s(wd.cell(r, c + 1).value)})
    leave = {}
    leave_cols = {38:'事假',39:'调休',40:'病假',41:'年假',42:'产假',43:'陪产假',44:'婚假',45:'例假',46:'丧假',47:'哺乳假'}
    for c, label in leave_cols.items():
        v = num(wd.cell(r, c).value)
        if v: leave[label] = v
    row = {
        'employeeName': name,
        'externalUserId': s(wd.cell(r, 6).value),
        'employeeKey': ext_to_key.get(s(wd.cell(r, 6).value), name_to_key.get(name, '')),
        'date': date_str,
        'shiftName': shift_name,
        'punchTimes': punch_times,
        'approvalText': s(wd.cell(r, 22).value),
        'workDays': num(wd.cell(r, 23).value),
        'restDays': num(wd.cell(r, 24).value),
        'workMinutes': int(round(num(wd.cell(r, 25).value))),
        'lateCount': int(round(num(wd.cell(r, 26).value))),
        'lateMinutes': int(round(num(wd.cell(r, 27).value))),
        'seriousLateCount': int(round(num(wd.cell(r, 28).value))),
        'seriousLateMinutes': int(round(num(wd.cell(r, 29).value))),
        'absentLateDays': num(wd.cell(r, 30).value),
        'earlyCount': int(round(num(wd.cell(r, 31).value))),
        'earlyMinutes': int(round(num(wd.cell(r, 32).value))),
        'missingInCount': int(round(num(wd.cell(r, 33).value))),
        'missingOutCount': int(round(num(wd.cell(r, 34).value))),
        'absentDays': num(wd.cell(r, 35).value),
        'tripHours': num(wd.cell(r, 36).value),
        'outingHours': num(wd.cell(r, 37).value),
        'leave': leave,
        'overtimeTotal': num(wd.cell(r, 48).value),
        'compTimeWeekday': num(wd.cell(r, 49).value),
        'compTimeWeekend': num(wd.cell(r, 50).value),
        'compTimeHoliday': num(wd.cell(r, 51).value),
        'overtimePayWeekday': num(wd.cell(r, 52).value),
        'overtimePayWeekend': num(wd.cell(r, 53).value),
        'overtimePayHoliday': num(wd.cell(r, 54).value),
    }
    daily_rows.append(row)

print('daily rows', len(daily_rows))

# ---------- shift templates & auto-inferred shifts ----------
def parse_shift_times(name):
    times = re.findall(r'(\d{1,2}):(\d{2})', name)
    if len(times) >= 2:
        st = int(times[0][0]) * 60 + int(times[0][1])
        en = int(times[1][0]) * 60 + int(times[1][1])
        next_day = ('次日' in name) or en <= st
        if next_day and en <= st: en += 24 * 60
        span = en - st
        return min_to_hhmm(st), min_to_hhmm(en % 1440), next_day, span
    return None

shift_map = OrderedDict()
for row in daily_rows:
    sn = row['shiftName']
    if not sn or sn in ('休息', '未排班'):
        continue
    if sn in shift_map: continue
    parsed = parse_shift_times(sn)
    if not parsed:
        print('WARN unparsed shift', sn)
        continue
    st, en, nd, span = parsed
    rest = max(0, span - 480)
    shift_map[sn] = {'name': sn, 'startTime': st, 'endTime': en, 'isNextDay': nd, 'restDuration': rest, 'isRest': False}

# rest shift
shift_map['休息'] = {'name': '休息', 'startTime': '00:00', 'endTime': '00:00', 'isNextDay': False, 'restDuration': 0, 'isRest': True}

# auto-infer for 未排班 with punches
for row in daily_rows:
    if row['shiftName'] not in ('', '未排班'):
        continue
    times = []
    for p in row['punchTimes']:
        m = hhmm_to_min(p['time'])
        if m is not None:
            if s(p['time']).startswith('次日'): m += 1440
            times.append(m)
    if not times:
        row['resolvedShift'] = ''
        continue
    first = min(times); last = max(times)
    # 规则：上班打卡向上取整到下一个半点/整点；下班打卡就近取整到半点
    start_m = math.ceil(first / 30.0) * 30
    if first % 30 == 0: start_m = first
    end_m = int(round(last / 30.0)) * 30
    if end_m <= start_m: end_m += 1440
    span = end_m - start_m
    if span > 16 * 60: end_m = start_m + 8 * 60; span = 480
    if span < 60: end_m = start_m + 8 * 60; span = 480
    st = min_to_hhmm(start_m); en = min_to_hhmm(end_m)
    nd = end_m >= 1440 or end_m <= start_m
    name = f'自动排班 {st}-{"次日" if nd else ""}{en}'
    if name not in shift_map:
        shift_map[name] = {'name': name, 'startTime': st, 'endTime': en, 'isNextDay': nd, 'restDuration': max(0, span - 480), 'isRest': False, 'auto': True}
    row['resolvedShift'] = name

for row in daily_rows:
    if row.get('resolvedShift') is None:
        row['resolvedShift'] = row['shiftName'] if row['shiftName'] in shift_map else ''
print('shifts', len(shift_map), list(shift_map.keys()))

# ---------- raw records ----------
wr = wb['原始记录']
raw_rows = []
for r in range(4, wr.max_row + 1):
    name = s(wr.cell(r, 1).value)
    if not name: continue
    date_str = parse_date_cn(wr.cell(r, 7).value)
    punch_time = parse_dt(wr.cell(r, 9).value)
    if not date_str or not punch_time: continue
    raw_rows.append({
        'employeeName': name,
        'externalUserId': s(wr.cell(r, 6).value),
        'employeeKey': ext_to_key.get(s(wr.cell(r, 6).value), name_to_key.get(name, '')),
        'date': date_str,
        'scheduledTime': parse_dt(wr.cell(r, 8).value),
        'punchTime': punch_time,
        'result': s(wr.cell(r, 10).value),
        'address': s(wr.cell(r, 11).value),
        'note': s(wr.cell(r, 12).value),
        'abnormalReason': s(wr.cell(r, 13).value),
        'image1': s(wr.cell(r, 14).value),
        'image2': s(wr.cell(r, 15).value),
        'device': s(wr.cell(r, 16).value),
        'adminNote': s(wr.cell(r, 17).value),
        'adminImage1': s(wr.cell(r, 18).value),
        'adminImage2': s(wr.cell(r, 19).value),
        'adminImage3': s(wr.cell(r, 20).value),
    })
print('raw rows', len(raw_rows))

# map daily by emp key + date for punchType & shift info
daily_by_emp_date = {}
for row in daily_rows:
    daily_by_emp_date[(row['employeeKey'], row['date'])] = row

def infer_punch_type(emp_key, date_str, scheduled_dt, punch_dt):
    row = daily_by_emp_date.get((emp_key, date_str))
    sched_min = None
    if scheduled_dt:
        m = re.search(r'T(\d{2}):(\d{2})', scheduled_dt)
        if m: sched_min = int(m.group(1))*60 + int(m.group(2))
    shift = shift_map.get(row['resolvedShift']) if row else None
    if sched_min is not None and shift:
        st = hhmm_to_min(shift['startTime']); en = hhmm_to_min(shift['endTime'])
        if shift['isNextDay']: en += 1440
        # scheduled time maybe next day
        if sched_min < st and shift['isNextDay']: sched_min += 1440
        if sched_min == st: return 'in'
        if sched_min == en % 1440 or sched_min == en: return 'out'
        mid = (st + en) / 2
        return 'in' if sched_min < mid else 'out'
    if scheduled_dt:
        m = re.search(r'T(\d{2}):(\d{2})', scheduled_dt)
        if m:
            mm = int(m.group(1))*60 + int(m.group(2))
            return 'in' if mm < 12*60 else 'out'
    m = re.search(r'T(\d{2}):(\d{2})', punch_dt)
    mm = int(m.group(1))*60 + int(m.group(2)) if m else 0
    return 'in' if mm < 12*60 else 'out'

for r in raw_rows:
    r['punchType'] = infer_punch_type(r['employeeKey'], r['date'], r['scheduledTime'], r['punchTime'])

# ---------- field works / leaves / overtime from approval texts ----------
field_works = OrderedDict()
leave_records = OrderedDict()
overtime_records = OrderedDict()

fw_re = re.compile(r'(外出|出差)(\d{2})-(\d{2}) (\d{2}):(\d{2})到(?:(\d{2})-(\d{2}) )?(\d{2}):(\d{2})(?: (\d+(?:\.\d+)?)天)?')
lv_re = re.compile(r'(调休|年假|事假|病假|产假|陪产假|婚假|例假|丧假|哺乳假)(\d{2})-(\d{2}) (\d{2}):(\d{2})到(?:(\d{2})-(\d{2}) )?(\d{2}):(\d{2})(?: (\d+(?:\.\d+)?)(天|小时))?')
ot_re = re.compile(r'加班(\d{2})-(\d{2}) (\d{2}):(\d{2})到(?:(\d{2})-(\d{2}) )?(\d{2}):(\d{2})(?: (\d+(?:\.\d+)?)(小时|天))?')

for row in daily_rows:
    emp_key = row['employeeKey']
    if not emp_key: continue
    text = row['approvalText']
    if not text: continue
    for m in fw_re.finditer(text):
        typ = 'trip' if m.group(1) == '出差' else 'outing'
        sm, sd = int(m.group(2)), int(m.group(3))
        sh, smin = int(m.group(4)), int(m.group(5))
        em = int(m.group(6)) if m.group(6) else sm
        ed = int(m.group(7)) if m.group(7) else sd
        eh, emin = int(m.group(8)), int(m.group(9))
        days = float(m.group(10)) if m.group(10) else 1.0
        start = f'2026-{sm:02d}-{sd:02d}T{sh:02d}:{smin:02d}:00+08:00'
        end = f'2026-{em:02d}-{ed:02d}T{eh:02d}:{emin:02d}:00+08:00'
        if end <= start:
            end_d = add_day(end[:10])
            end = end_d + end[10:]
        key = (emp_key, typ, start, end)
        if key not in field_works:
            field_works[key] = {'employeeKey': emp_key, 'type': typ, 'startTime': start, 'endTime': end, 'days': days, 'reason': '历史考勤数据导入'}
    for m in lv_re.finditer(text):
        ltype = m.group(1)
        sm, sd = int(m.group(2)), int(m.group(3))
        sh, smin = int(m.group(4)), int(m.group(5))
        em = int(m.group(6)) if m.group(6) else sm
        ed = int(m.group(7)) if m.group(7) else sd
        eh, emin = int(m.group(8)), int(m.group(9))
        val = float(m.group(10)) if m.group(10) else None
        unit = m.group(11) or '天'
        start = f'2026-{sm:02d}-{sd:02d}T{sh:02d}:{smin:02d}:00+08:00'
        end = f'2026-{em:02d}-{ed:02d}T{eh:02d}:{emin:02d}:00+08:00'
        if end <= start:
            end = add_day(end[:10]) + end[10:]
        if val is None:
            val = 1.0 if unit == '天' else max(0.5, (int((end[11:13]))*60+int(end[14:16]) - int(start[11:13])*60-int(start[14:16]))/60)
        days_val = val if unit == '天' else val / 8.0
        start_date = start[:10]; end_date = end[:10]
        key = (emp_key, ltype, start_date, end_date, days_val)
        if key not in leave_records:
            leave_records[key] = {'employeeKey': emp_key, 'typeName': ltype, 'startDate': start_date, 'endDate': end_date, 'days': days_val, 'reason': '历史考勤数据导入'}
    for m in ot_re.finditer(text):
        sm, sd = int(m.group(1)), int(m.group(2))
        sh, smin = int(m.group(3)), int(m.group(4))
        em = int(m.group(5)) if m.group(5) else sm
        ed = int(m.group(6)) if m.group(6) else sd
        eh, emin = int(m.group(7)), int(m.group(8))
        val = float(m.group(9)) if m.group(9) else 1.0
        unit = m.group(10) or '小时'
        hours = val if unit == '小时' else val * 8
        start = f'2026-{sm:02d}-{sd:02d}T{sh:02d}:{smin:02d}:00+08:00'
        end = f'2026-{em:02d}-{ed:02d}T{eh:02d}:{emin:02d}:00+08:00'
        if end <= start:
            end = add_day(end[:10]) + end[10:]
        comp = 'overtime_pay' if (row['overtimePayWeekday'] + row['overtimePayWeekend'] + row['overtimePayHoliday']) > 0 else 'comp_time'
        key = (emp_key, start, end)
        if key not in overtime_records:
            overtime_records[key] = {'employeeKey': emp_key, 'overtimeDate': start[:10], 'startTime': start, 'endTime': end, 'hours': hours, 'compensation': comp, 'reason': '历史考勤数据导入'}

print('field works', len(field_works), 'leaves', len(leave_records), 'overtime', len(overtime_records))

# ---------- admin modifications from raw ----------
admin_mods = []
for r in raw_rows:
    res = r['result']
    if res.startswith('管理员'):
        m = re.match(r'^管理员(.+?)改为(.+)$', res)
        op = m.group(1) if m else '管理员'
        to = m.group(2) if m else '正常'
        result_key = 'normal' if to == '正常' else 'outing' if to == '外出' else 'trip' if to == '出差' else 'normal'
        admin_mods.append({
            'employeeKey': r['employeeKey'],
            'date': r['date'],
            'punchType': r['punchType'],
            'newPunchTime': r['punchTime'],
            'result': result_key,
            'operatorName': op,
            'reason': '历史考勤数据导入',
            'note': r['adminNote'] or '管理员改卡记录导入',
        })
print('admin mods', len(admin_mods))

# ---------- makeups ----------
makeups = []
seen_mk = set()
for r in raw_rows:
    if r['result'] == '补卡审批通过':
        key = (r['employeeKey'], r['date'], r['punchType'], r['punchTime'])
        if key in seen_mk: continue
        seen_mk.add(key)
        makeups.append({'employeeKey': r['employeeKey'], 'punchDate': r['date'], 'punchType': r['punchType'], 'makeupTime': r['punchTime'], 'reason': r['note'] or '历史补卡数据导入'})
print('makeups', len(makeups))

# ---------- resolve employeeKey for raw/daily rows by name if missing ----------
for row in daily_rows:
    if not row['employeeKey']:
        row['employeeKey'] = ext_to_key.get(row.get('externalUserId', ''), name_to_key.get(row['employeeName'], ''))
for r in raw_rows:
    if not r['employeeKey']:
        r['employeeKey'] = ext_to_key.get(r.get('externalUserId', ''), name_to_key.get(r['employeeName'], ''))

out = {
    'roster': list(roster.values()),
    'shifts': list(shift_map.values()),
    'daily': daily_rows,
    'raw': raw_rows,
    'fieldWorks': list(field_works.values()),
    'leaves': list(leave_records.values()),
    'overtimes': list(overtime_records.values()),
    'adminMods': admin_mods,
    'makeups': makeups,
}
with open(OUT_PATH, 'w', encoding='utf-8') as f:
    json.dump(out, f, ensure_ascii=False, indent=1)
print('written', OUT_PATH)
