import { notificationTypeMeta, notificationTargetPath } from '@/lib/notification-meta';

describe('notificationTypeMeta · 中文标签', () => {
  it('审批超时（approval_overdue）有中文标签，界面不再露出原始 type 码', () => {
    expect(notificationTypeMeta('approval_overdue')).toEqual({
      label: '审批超时',
      color: 'red',
    });
  });

  it('已登记类型按登记表返回', () => {
    expect(notificationTypeMeta('approval').label).toBe('审批');
    expect(notificationTypeMeta('payslip').label).toBe('薪资');
    expect(notificationTypeMeta('broadcast').label).toBe('公告');
  });

  it('未登记类型回落成「通知」，绝不把英文 type 回显给用户', () => {
    expect(notificationTypeMeta('some_new_backend_type')).toEqual({
      label: '通知',
      color: 'gray',
    });
    expect(notificationTypeMeta(undefined).label).toBe('通知');
    expect(notificationTypeMeta(null).label).toBe('通知');
  });
});

describe('notificationTargetPath · 点击通知跳转业务对象', () => {
  it('审批实例通知跳实例详情', () => {
    expect(
      notificationTargetPath({ type: 'approval', relatedType: 'approval_instance', relatedId: 12 }),
    ).toBe('/approval/instances/12');
  });

  it('审批超时提醒是汇总通知，回待办审批列表', () => {
    expect(notificationTargetPath({ type: 'approval_overdue', relatedType: 'approval_overdue' })).toBe(
      '/approval/mine?tab=todo',
    );
  });

  it('工资条发布通知跳「我的工资条」', () => {
    expect(
      notificationTargetPath({ type: 'payslip', relatedType: 'payroll_run', relatedId: 3 }),
    ).toBe('/payroll/my-payslips');
  });

  it('公告与请假分别跳公告列表、请假记录', () => {
    expect(notificationTargetPath({ type: 'broadcast', relatedType: 'broadcast', relatedId: 9 })).toBe(
      '/broadcasts',
    );
    expect(notificationTargetPath({ type: 'attendance', relatedType: 'leave_record', relatedId: 5 })).toBe(
      '/attendance/vacation?tab=leave',
    );
  });

  it('relatedType 缺失时按 type 退到该业务列表页', () => {
    expect(notificationTargetPath({ type: 'approval' })).toBe('/approval/mine?tab=todo');
    expect(notificationTargetPath({ type: 'attendance' })).toBe('/attendance/vacation?tab=leave');
  });

  it('审批实例缺 relatedId 时退回待办列表，不拼出 /undefined 路由', () => {
    expect(notificationTargetPath({ type: 'approval', relatedType: 'approval_instance' })).toBe(
      '/approval/mine?tab=todo',
    );
  });

  it('无对应业务页面的通知返回 undefined（点击只标已读）', () => {
    expect(notificationTargetPath({ type: 'notice' })).toBeUndefined();
    expect(notificationTargetPath({ type: 'system' })).toBeUndefined();
  });
});
