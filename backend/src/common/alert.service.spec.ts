jest.mock('./smtp-send.util', () => ({ sendSmtpMail: jest.fn() }));

import { AlertService } from './alert.service';
import { sendSmtpMail } from './smtp-send.util';

describe('AlertService 告警通知（企业微信/钉钉机器人/邮件）', () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;
  const smtpMock = sendSmtpMail as jest.Mock;

  beforeEach(() => {
    fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200 });
    (global as any).fetch = fetchMock;
    smtpMock.mockReset().mockResolvedValue(undefined);
    process.env = { ...originalEnv };
    delete process.env.ALERT_WEBHOOK_URL;
    delete process.env.ALERT_WEBHOOK_TYPE;
    delete process.env.ALERT_COOLDOWN_SECONDS;
    delete process.env.ALERT_EMAIL_TO;
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PORT;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    delete process.env.SMTP_FROM;
    delete process.env.SMTP_SECURE;
  });

  afterAll(() => {
    process.env = originalEnv;
    (global as any).fetch = originalFetch;
  });

  it('未配置 ALERT_WEBHOOK_URL 时静默跳过，不发请求', async () => {
    const service = new AlertService();
    await expect(service.notify('标题', '内容')).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('企业微信群机器人：发送 markdown 消息', async () => {
    process.env.ALERT_WEBHOOK_URL = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test';
    const service = new AlertService();

    await expect(service.notify('服务异常', '数据库连接失败')).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('qyapi.weixin.qq.com');
    expect(init.method).toBe('POST');
    const body = JSON.parse(init.body);
    expect(body.msgtype).toBe('markdown');
    expect(body.markdown.content).toContain('服务异常');
    expect(body.markdown.content).toContain('数据库连接失败');
  });

  it('钉钉群机器人：发送 markdown 消息并带标题', async () => {
    process.env.ALERT_WEBHOOK_URL = 'https://oapi.dingtalk.com/robot/send?access_token=test';
    const service = new AlertService();

    await service.notify('服务异常', '磁盘将满');

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.msgtype).toBe('markdown');
    expect(body.markdown.title).toBe('服务异常');
    expect(body.markdown.text).toContain('磁盘将满');
  });

  it('同 key 冷却期内重复告警会被抑制，不同 key 不受影响', async () => {
    process.env.ALERT_WEBHOOK_URL = 'https://example.com/hook';
    process.env.ALERT_COOLDOWN_SECONDS = '60';
    const service = new AlertService();

    await expect(service.notify('异常', '第一次', 'server-error')).resolves.toBe(true);
    await expect(service.notify('异常', '第二次', 'server-error')).resolves.toBe(false);
    await expect(service.notify('备份', '失败', 'backup')).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('webhook 请求失败时不抛异常，返回 false', async () => {
    process.env.ALERT_WEBHOOK_URL = 'https://example.com/hook';
    fetchMock.mockRejectedValue(new Error('network down'));
    const service = new AlertService();

    await expect(service.notify('异常', '内容')).resolves.toBe(false);
  });

  it('未配置 Webhook 但配置了 SMTP 时，通过邮件发送告警', async () => {
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'noreply@example.com';
    process.env.SMTP_PASS = 'secret';
    process.env.ALERT_EMAIL_TO = 'ops@example.com, boss@example.com';
    const service = new AlertService();

    await expect(service.notify('服务异常', '数据库连接失败')).resolves.toBe(true);
    expect(smtpMock).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'smtp.example.com',
        port: 587,
        from: 'noreply@example.com',
        to: ['ops@example.com', 'boss@example.com'],
        subject: '服务异常',
        text: '数据库连接失败',
      }),
    );
  });

  it('Webhook 发送失败时回退邮件通道', async () => {
    process.env.ALERT_WEBHOOK_URL = 'https://example.com/hook';
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.ALERT_EMAIL_TO = 'ops@example.com';
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    const service = new AlertService();

    await expect(service.notify('服务异常', '内容')).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(smtpMock).toHaveBeenCalledTimes(1);
  });

  it('notifyServerError 组装接口、状态、错误与堆栈摘要', async () => {
    process.env.ALERT_WEBHOOK_URL = 'https://example.com/hook';
    const service = new AlertService();

    await service.notifyServerError({
      message: 'boom',
      stack: 'Error: boom\n    at handler (/app/x.ts:1:1)',
      method: 'POST',
      path: '/api/v1/attendance/punch',
      status: 500,
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.title).toContain('服务端异常');
    expect(body.content).toContain('POST /api/v1/attendance/punch');
    expect(body.content).toContain('500');
    expect(body.content).toContain('boom');
  });
});
