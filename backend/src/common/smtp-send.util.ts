import * as net from 'node:net';
import * as tls from 'node:tls';

export interface SmtpMailOptions {
  host: string;
  port: number;
  secure?: boolean;
  user?: string;
  pass?: string;
  from: string;
  to: string[];
  subject: string;
  text: string;
  timeoutMs?: number;
}

interface SmtpResponse {
  code: number;
  text: string;
}

/**
 * 轻量 SMTP 发信（无第三方依赖）：支持 465 直连 TLS、587 STARTTLS、AUTH LOGIN。
 * 仅用于运维告警邮件等低频场景，不做连接池/附件。
 */
class SmtpSession {
  private socket: net.Socket | tls.TLSSocket;
  private pendingLines: string[] = [];
  private queue: SmtpResponse[] = [];
  private waiter?: (resp: SmtpResponse) => void;
  private failure?: Error;
  private readonly timeoutMs: number;

  constructor(socket: net.Socket | tls.TLSSocket, timeoutMs = 5000) {
    this.socket = socket;
    this.timeoutMs = timeoutMs;
    this.attach(socket);
  }

  attach(socket: net.Socket | tls.TLSSocket) {
    this.socket = socket;
    let buf = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      buf += chunk;
      let idx: number;
      while ((idx = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        this.handleLine(line);
      }
    });
    socket.on('error', (err: Error) => {
      this.failure = err;
      this.waiter?.({ code: 0, text: err.message });
    });
    socket.on('close', () => {
      this.waiter?.({ code: 0, text: 'SMTP 连接已关闭' });
    });
  }

  private handleLine(line: string) {
    this.pendingLines.push(line);
    // 多行响应以 "250-" 续行，最后一行是 "250 "
    if (/^\d{3} /.test(line)) {
      const resp: SmtpResponse = {
        code: parseInt(line.slice(0, 3), 10),
        text: this.pendingLines.join('\n'),
      };
      this.pendingLines = [];
      if (this.waiter) {
        const w = this.waiter;
        this.waiter = undefined;
        w(resp);
      } else {
        this.queue.push(resp);
      }
    }
  }

  read(): Promise<SmtpResponse> {
    if (this.queue.length) return Promise.resolve(this.queue.shift()!);
    if (this.failure) return Promise.reject(this.failure);
    return new Promise<SmtpResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = undefined;
        reject(new Error('SMTP 响应超时'));
      }, this.timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      this.waiter = (resp) => {
        clearTimeout(timer);
        if (resp.code === 0) reject(new Error(resp.text));
        else resolve(resp);
      };
    });
  }

  write(line: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.socket.write(`${line}\r\n`, (err?: Error | null) => (err ? reject(err) : resolve()));
    });
  }

  async cmd(line: string): Promise<SmtpResponse> {
    await this.write(line);
    return this.read();
  }

  destroy() {
    this.socket.destroy();
  }
}

function connectSocket(
  host: string,
  port: number,
  secure: boolean,
  timeoutMs = 5000,
): Promise<net.Socket | tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tls.connect({ host, port, servername: host })
      : net.connect({ host, port });
    const readyEvent = secure ? 'secureConnect' : 'connect';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('SMTP 连接超时'));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    const onReady = () => {
      clearTimeout(timer);
      socket.off('error', onError);
      resolve(socket);
    };
    const onError = (err: Error) => {
      clearTimeout(timer);
      socket.off(readyEvent, onReady);
      reject(err);
    };
    socket.once(readyEvent, onReady);
    socket.once('error', onError);
  });
}

export async function sendSmtpMail(opts: SmtpMailOptions): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 5000;
  const secure = opts.secure ?? opts.port === 465;
  let socket = await connectSocket(opts.host, opts.port, secure, timeoutMs);
  const session = new SmtpSession(socket, timeoutMs);
  try {
    const greeting = await session.read();
    if (greeting.code !== 220) throw new Error(`SMTP 连接失败: ${greeting.text}`);

    await session.cmd('EHLO leixi-alert');

    // 非直连 TLS 时尝试 STARTTLS 升级
    if (!secure) {
      await session.write('STARTTLS');
      const startTls = await session.read();
      if (startTls.code === 220) {
        socket.removeAllListeners();
        const tlsSocket = await new Promise<tls.TLSSocket>((resolve, reject) => {
          const s = tls.connect({ socket: socket as net.Socket, servername: opts.host });
          s.once('secureConnect', () => resolve(s));
          s.once('error', reject);
        });
        socket = tlsSocket;
        session.attach(tlsSocket);
        await session.cmd('EHLO leixi-alert');
      }
    }

    if (opts.user && opts.pass) {
      const auth = await session.cmd('AUTH LOGIN');
      if (auth.code !== 334) throw new Error(`SMTP AUTH 不支持: ${auth.text}`);
      const userResp = await session.cmd(Buffer.from(opts.user, 'utf8').toString('base64'));
      if (userResp.code !== 334) throw new Error(`SMTP AUTH 用户名被拒绝: ${userResp.text}`);
      const passResp = await session.cmd(Buffer.from(opts.pass, 'utf8').toString('base64'));
      if (passResp.code !== 235) throw new Error(`SMTP 认证失败: ${passResp.text}`);
    }

    const mailFrom = await session.cmd(`MAIL FROM:<${opts.from}>`);
    if (mailFrom.code !== 250) throw new Error(`SMTP MAIL FROM 失败: ${mailFrom.text}`);
    for (const to of opts.to) {
      const rcpt = await session.cmd(`RCPT TO:<${to}>`);
      if (rcpt.code !== 250 && rcpt.code !== 251) {
        throw new Error(`SMTP RCPT TO 失败: ${rcpt.text}`);
      }
    }
    const dataResp = await session.cmd('DATA');
    if (dataResp.code !== 354) throw new Error(`SMTP DATA 失败: ${dataResp.text}`);

    const body = opts.text
      .replace(/\r?\n/g, '\r\n')
      .split('\r\n')
      .map((line) => (line.startsWith('.') ? `.${line}` : line))
      .join('\r\n');
    const message = [
      `From: <${opts.from}>`,
      `To: ${opts.to.map((t) => `<${t}>`).join(', ')}`,
      `Subject: =?UTF-8?B?${Buffer.from(opts.subject, 'utf8').toString('base64')}?=`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      body,
    ].join('\r\n');
    await session.write(message);
    await session.write('.');
    const done = await session.read();
    if (done.code !== 250) throw new Error(`SMTP 邮件发送失败: ${done.text}`);
    await session.write('QUIT').catch(() => undefined);
  } finally {
    session.destroy();
  }
}
