import { ApprovalReconcilerService } from './approval-reconciler.service';

const mockPrisma: any = {
  approvalInstance: {
    findMany: jest.fn(),
  },
};

const mockEventEmitter: any = {
  emit: jest.fn(),
};

describe('ApprovalReconcilerService', () => {
  let service: ApprovalReconcilerService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ApprovalReconcilerService(mockPrisma, mockEventEmitter);
  });

  describe('reconcileRecent', () => {
    it('应扫描最近 N 小时内的终态审批单并重发事件', async () => {
      mockPrisma.approvalInstance.findMany.mockResolvedValue([
        { id: 1, status: 'approved', workflowId: 10, workflowCode: 'reimbursement', workflow: { module: 'reimbursement' }, applicantId: 1, title: '报销申请' },
        { id: 2, status: 'rejected', workflowId: 11, workflowCode: 'onboarding', workflow: { module: 'employees' }, applicantId: 2, title: '入职申请' },
        { id: 3, status: 'cancelled', workflowId: 12, workflowCode: 'leave', workflow: { module: 'leave' }, applicantId: 3, title: '请假申请' },
      ]);

      await service.reconcileRecent(1);

      expect(mockPrisma.approvalInstance.findMany).toHaveBeenCalledTimes(1);
      expect(mockEventEmitter.emit).toHaveBeenCalledTimes(3);

      const calls = mockEventEmitter.emit.mock.calls;
      expect(calls[0][0]).toBe('approval.approved');
      expect(calls[0][1].instanceId).toBe(1);
      expect(calls[0][1].workflowCode).toBe('reimbursement');
      expect(calls[0][1]._reconciled).toBe(true);

      expect(calls[1][0]).toBe('approval.rejected');
      expect(calls[1][1].instanceId).toBe(2);

      expect(calls[2][0]).toBe('approval.withdrawn');
      expect(calls[2][1].instanceId).toBe(3);
    });

    it('空结果时不发事件', async () => {
      mockPrisma.approvalInstance.findMany.mockResolvedValue([]);

      await service.reconcileRecent(1);

      expect(mockEventEmitter.emit).not.toHaveBeenCalled();
    });

    it('pending 状态的不处理', async () => {
      mockPrisma.approvalInstance.findMany.mockResolvedValue([
        { id: 1, status: 'pending', workflowId: 10, workflowCode: 'reimbursement', workflow: { module: 'reimbursement' }, applicantId: 1, title: '报销申请' },
      ]);

      await service.reconcileRecent(1);

      expect(mockEventEmitter.emit).not.toHaveBeenCalled();
    });

    it('发件箱已有对应 instanceId 时跳过补偿，避免事件风暴（含字符串 id / 脏 payload 容错）', async () => {
      mockPrisma.eventOutbox = {
        findMany: jest.fn().mockResolvedValue([
          { payload: { instanceId: 1 } },
          { payload: { instanceId: '2' } },
          { payload: null },
          { payload: { instanceId: 'not-a-number' } },
        ]),
      };
      try {
        mockPrisma.approvalInstance.findMany.mockResolvedValue([
          { id: 1, status: 'approved', workflowId: 10, workflowCode: 'reimbursement', workflow: { module: 'reimbursement' }, applicantId: 1, title: 'A' },
          { id: 2, status: 'rejected', workflowId: 11, workflowCode: 'leave', workflow: { module: 'leave' }, applicantId: 2, title: 'B' },
          { id: 3, status: 'approved', workflowId: 12, workflowCode: 'onboarding', workflow: { module: 'employees' }, applicantId: 3, title: 'C' },
        ]);

        const count = await service.reconcileRecent(2);

        expect(count).toBe(1);
        expect(mockEventEmitter.emit).toHaveBeenCalledTimes(1);
        expect(mockEventEmitter.emit.mock.calls[0][0]).toBe('approval.approved');
        expect(mockEventEmitter.emit.mock.calls[0][1].instanceId).toBe(3);

        const outboxWhere = mockPrisma.eventOutbox.findMany.mock.calls[0][0].where;
        expect(outboxWhere.eventName).toEqual({
          in: ['approval.approved', 'approval.rejected', 'approval.withdrawn'],
        });
        expect(outboxWhere.createdAt.gte).toBeInstanceOf(Date);
      } finally {
        delete mockPrisma.eventOutbox;
      }
    });

    it('审批单缺少 workflow 关联时 module 为 undefined，仍正常重发', async () => {
      mockPrisma.approvalInstance.findMany.mockResolvedValue([
        { id: 9, status: 'approved', workflowId: 1, workflowCode: 'legacy', workflow: null, applicantId: 1, title: '历史单' },
      ]);

      const count = await service.reconcileRecent(1);

      expect(count).toBe(1);
      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        'approval.approved',
        expect.objectContaining({ instanceId: 9, module: undefined, _reconciled: true }),
      );
    });

    it('未知终态之外的返回状态被忽略；扫描窗口按小时精确回溯', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-12-18T00:00:00.000Z'));
      try {
        mockPrisma.approvalInstance.findMany.mockResolvedValue([
          { id: 1, status: 'archived', workflowId: 1, workflowCode: 'x', workflow: { module: 'x' }, applicantId: 1, title: 'x' },
        ]);

        const count = await service.reconcileRecent(2);

        expect(count).toBe(0);
        expect(mockEventEmitter.emit).not.toHaveBeenCalled();
        expect(
          mockPrisma.approvalInstance.findMany.mock.calls[0][0].where.updatedAt.gte.toISOString(),
        ).toBe('2026-12-17T22:00:00.000Z');
      } finally {
        jest.useRealTimers();
      }
    });

    it('handleCron 吞掉查询异常（定时任务不得把未处理拒绝抛给调度器）', async () => {
      mockPrisma.approvalInstance.findMany.mockRejectedValue(new Error('db down'));
      await expect(service.handleCron()).resolves.toBeUndefined();
      expect(mockEventEmitter.emit).not.toHaveBeenCalled();
    });

    it('handleCron 成功时按最近 1 小时重发并返回', async () => {
      mockPrisma.approvalInstance.findMany.mockResolvedValue([
        { id: 1, status: 'approved', workflowId: 10, workflowCode: 'reimbursement', workflow: { module: 'reimbursement' }, applicantId: 1, title: 'A' },
      ]);
      await expect(service.handleCron()).resolves.toBeUndefined();
      expect(mockEventEmitter.emit).toHaveBeenCalledTimes(1);
    });
  });
});
