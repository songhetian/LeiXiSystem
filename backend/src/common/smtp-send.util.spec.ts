import * as net from 'node:net';
import { sendSmtpMail } from './smtp-send.util';

/** 最小假 SMTP 服务器：校验客户端命令序列、认证信息与 DATA 内容 */
function startFakeSmtp(options: { authOk?: boolean } = {}) {
  const received = {
    commands: [] as string[],
    authUser: '',
    authPass: '',
    data: '',
  };
  const server = net.createServer((socket) => {
    let buf = '';
    let inData = false;
    let dataLines: string[] = [];
    let authStep = 0;
    socket.write('220 fake-smtp ESMTP\r\n');
    socket.on('error', () => undefined);
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx: number;
      while ((idx = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            received.data = dataLines.join('\r\n');
            dataLines = [];
            socket.write('250 OK queued\r\n');
          } else {
            dataLines.push(line);
          }
          continue;
        }
        received.commands.push(line);
        if (authStep === 1) {
          received.authUser = Buffer.from(line, 'base64').toString('utf8');
          authStep = 2;
          socket.write('334 UGFzc3dvcmQ6\r\n');
          continue;
        }
        if (authStep === 2) {
          received.authPass = Buffer.from(line, 'base64').toString('utf8');
          authStep = 0;
          if (options.authOk === false) {
            socket.write('535 Authentication failed\r\n');
          } else {
            socket.write('235 Authentication successful\r\n');
          }
          continue;
        }
        const upper = line.toUpperCase();
        if (upper.startsWith('EHLO')) {
          socket.write('250-fake-smtp\r\n250 AUTH LOGIN\r\n');
        } else if (upper === 'STARTTLS') {
          socket.write('454 TLS not available\r\n');
        } else if (upper === 'AUTH LOGIN') {
          authStep = 1;
          socket.write('334 VXNlcm5hbWU6\r\n');
        } else if (upper.startsWith('MAIL FROM')) {
          socket.write('250 OK\r\n');
        } else if (upper.startsWith('RCPT TO')) {
          socket.write('250 OK\r\n');
        } else if (upper === 'DATA') {
          inData = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (upper === 'QUIT') {
          socket.write('221 Bye\r\n');
          socket.end();
        } else {
          socket.write('250 OK\r\n');
        }
      }
    });
  });

  return new Promise<{
    port: number;
    received: typeof received;
    close: () => Promise<void>;
  }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as net.AddressInfo;
      resolve({
        port: address.port,
        received,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

describe('sendSmtpMail 轻量 SMTP 发信', () => {
  it('完成 AUTH LOGIN + MAIL/RCPT/DATA 流程并发送 UTF-8 主题与正文', async () => {
    const fake = await startFakeSmtp();
    try {
      await sendSmtpMail({
        host: '127.0.0.1',
        port: fake.port,
        secure: false,
        user: 'noreply@example.com',
        pass: 'smtp-pass',
        from: 'noreply@example.com',
        to: ['ops@example.com', 'boss@example.com'],
        subject: '服务端异常告警',
        text: '第一行\n.以点开头的行',
      });

      expect(fake.received.authUser).toBe('noreply@example.com');
      expect(fake.received.authPass).toBe('smtp-pass');
      expect(fake.received.commands).toEqual(
        expect.arrayContaining([
          expect.stringContaining('MAIL FROM:<noreply@example.com>'),
          expect.stringContaining('RCPT TO:<ops@example.com>'),
          expect.stringContaining('RCPT TO:<boss@example.com>'),
        ]),
      );
      // 主题按 RFC2047 编码，正文保留换行且对以点开头的行做了点填充
      expect(fake.received.data).toContain(
        `Subject: =?UTF-8?B?${Buffer.from('服务端异常告警').toString('base64')}?=`,
      );
      expect(fake.received.data).toContain('第一行\r\n..以点开头的行');
    } finally {
      await fake.close();
    }
  });

  it('认证失败时抛出明确错误', async () => {
    const fake = await startFakeSmtp({ authOk: false });
    try {
      await expect(
        sendSmtpMail({
          host: '127.0.0.1',
          port: fake.port,
          secure: false,
          user: 'u',
          pass: 'bad',
          from: 'a@example.com',
          to: ['b@example.com'],
          subject: 's',
          text: 't',
        }),
      ).rejects.toThrow('SMTP 认证失败');
    } finally {
      await fake.close();
    }
  });
});
