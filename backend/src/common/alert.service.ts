import { Injectable, Logger } from '@nestjs/common';
import { beijingDateTimeStr } from './date.util';
import { sendSmtpMail } from './smtp-send.util';

export type AlertWebhookType = 'wecom' | 'dingtalk' | 'generic';

export interface ServerErrorAlertInput {
  message: string;
  stack?: string;
  method?: string;
  path?: string;
  status?: number;
}

/**
 * 运维告警：通过企业微信/钉钉群机器人或通用 Webhook 发送告警。
 * 通过环境变量配置：
 * - ALERT_WEBHOOK_URL：机器人 webhook 地址（未配置则静默跳过）
 * - ALERT_WEBHOOK_TYPE：wecom / dingtalk / generic（缺省按 URL 自动识别）
 * - ALERT_COOLDOWN_SECONDS：同类告警冷却秒数，默认 60，避免异常风暴刷屏
 */
@Injectable()
export class AlertService {
  private static readonly logger = new Logger(AlertService.name);
  private readonly lastSentAt = new Map<string, number>();

  private webhookUrl(): string {
    return (process.env.ALERT_WEBHOOK_URL || '').trim();
  }

  private webhookType(): AlertWebhookType {
    const raw = (process.env.ALERT_WEBHOOK_TYPE || '').trim().toLowerCase();
    if (raw === 'wecom' || raw === 'dingtalk' || raw === 'generic') return raw;
    const url = this.webhookUrl();
    if (url.includes('qyapi.weixin.qq.com')) return 'wecom';
    if (url.includes('oapi.dingtalk.com')) return 'dingtalk';
    return 'generic';
  }

  private cooldownMs(): number {
    const seconds = Number(process.env.ALERT_COOLDOWN_SECONDS ?? 60);
    if (!Number.isFinite(seconds) || seconds < 0) return 60_000;
    return seconds * 1000;
  }

  buildPayload(title: string, content: string): Record<string, unknown> {
    const type = this.webhookType();
    if (type === 'wecom') {
      return {
        msgtype: 'markdown',
        markdown: { content: `**${title}**\n> ${content.replace(/\n/g, '\n> ')}` },
      };
    }
    if (type === 'dingtalk') {
      return {
        msgtype: 'markdown',
        markdown: { title, text: `### ${title}\n\n${content}` },
      };
    }
    return {
      title,
      content,
      service: 'leixi-backend',
      timestamp: new Date().toISOString(),
    };
  }

  private emailConfig(): {
    to: string[];
    host: string;
    port: number;
    secure: boolean;
    user?: string;
    pass?: string;
    from: string;
  } | null {
    const host = (process.env.SMTP_HOST || '').trim();
    const toRaw = (process.env.ALERT_EMAIL_TO || '').trim();
    if (!host || !toRaw) return null;
    const to = toRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!to.length) return null;
    const port = Number(process.env.SMTP_PORT || 587) || 587;
    const user = (process.env.SMTP_USER || '').trim() || undefined;
    const pass = process.env.SMTP_PASS || undefined;
    const from = (process.env.SMTP_FROM || user || 'noreply@leixi.local').trim();
    const secure =
      process.env.SMTP_SECURE !== undefined
        ? process.env.SMTP_SECURE === 'true'
        : port === 465;
    return { to, host, port, secure, user, pass, from };
  }

  private async sendEmail(title: string, content: string): Promise<boolean> {
    const cfg = this.emailConfig();
    if (!cfg) return false;
    try {
      await sendSmtpMail({ ...cfg, subject: title, text: content });
      return true;
    } catch (e) {
      AlertService.logger.warn(
        `告警邮件发送失败: ${e instanceof Error ? e.message : String(e)}`,
      );
      return false;
    }
  }

  /**
   * 发送告警：优先 Webhook（企业微信/钉钉），失败或未配置时回退 SMTP 邮件。
   * 未配置任何渠道、处于冷却期或发送失败时返回 false，绝不抛异常影响主流程。
   */
  async notify(title: string, content: string, key: string = title): Promise<boolean> {
    const url = this.webhookUrl();
    const hasEmail = this.emailConfig() !== null;
    if (!url && !hasEmail) return false;

    const now = Date.now();
    const last = this.lastSentAt.get(key) ?? 0;
    if (now - last < this.cooldownMs()) return false;
    this.lastSentAt.set(key, now);

    let sent = false;
    if (url) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      if (typeof timer.unref === 'function') timer.unref();
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(this.buildPayload(title, content)),
          signal: controller.signal,
        });
        if (res.ok) {
          sent = true;
        } else {
          AlertService.logger.warn(`告警发送失败: HTTP ${res.status}`);
        }
      } catch (e) {
        AlertService.logger.warn(
          `告警发送失败: ${e instanceof Error ? e.message : String(e)}`,
        );
      } finally {
        clearTimeout(timer);
      }
    }
    if (!sent) {
      sent = await this.sendEmail(title, content);
    }
    return sent;
  }

  /** 服务端 5xx / 未捕获异常告警（同类告警按冷却时间抑制） */
  async notifyServerError(input: ServerErrorAlertInput): Promise<boolean> {
    const lines = [
      `- 时间：${beijingDateTimeStr(new Date())}`,
      `- 接口：${input.method || '-'} ${input.path || '-'}`,
      `- 状态：${input.status ?? 500}`,
      `- 错误：${input.message}`,
    ];
    if (input.stack) {
      const brief = input.stack.split('\n').slice(0, 5).join(' | ');
      lines.push(`- 堆栈：${brief}`);
    }
    return this.notify('[雷犀系统] 服务端异常告警', lines.join('\n'), 'server-error');
  }
}
