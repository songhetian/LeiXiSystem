import { sanitizeHtml } from '@/lib/sanitize';

describe('sanitize', () => {
  describe('sanitizeHtml', () => {
    it('空输入返回空字符串', () => {
      expect(sanitizeHtml(null)).toBe('');
      expect(sanitizeHtml(undefined)).toBe('');
      expect(sanitizeHtml('')).toBe('');
    });

    it('移除 script 标签', () => {
      const dirty = '<p>hello</p><script>alert("xss")</script>';
      const clean = sanitizeHtml(dirty);
      expect(clean).not.toContain('<script>');
      expect(clean).toContain('hello');
    });

    it('移除 on* 事件属性', () => {
      const dirty = '<img src="x" onerror="alert(1)">';
      const clean = sanitizeHtml(dirty);
      expect(clean).not.toContain('onerror');
    });

    it('保留安全标签', () => {
      const dirty = '<p><strong>hello</strong></p>';
      const clean = sanitizeHtml(dirty);
      expect(clean).toContain('<strong>');
      expect(clean).toContain('hello');
    });

    it('移除 iframe 标签', () => {
      const dirty = '<p>text</p><iframe src="https://evil.com"></iframe>';
      const clean = sanitizeHtml(dirty);
      expect(clean).not.toContain('<iframe>');
      expect(clean).toContain('text');
    });

    it('移除 javascript: 协议的链接', () => {
      const dirty = '<a href="javascript:alert(1)">click</a>';
      const clean = sanitizeHtml(dirty);
      expect(clean).not.toContain('javascript:');
    });

    it('大小写/空白混淆的 javascript: 协议同样被移除', () => {
      const dirty = '<a href="  JaVaScRiPt:alert(1)">click</a>';
      const clean = sanitizeHtml(dirty);
      expect(clean.toLowerCase()).not.toContain('javascript:');
    });

    it('移除 svg onload 与 style 中的表达式注入', () => {
      const dirty = '<svg onload="alert(1)"></svg><div style="background:expression(alert(1))">x</div>';
      const clean = sanitizeHtml(dirty);
      expect(clean).not.toContain('onload');
      expect(clean).not.toContain('expression(');
      expect(clean).toContain('x');
    });

    it('移除 data:text/html 危险链接', () => {
      const dirty = '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a>';
      const clean = sanitizeHtml(dirty);
      expect(clean).not.toContain('data:text/html');
    });

    it('允许白名单内的安全属性（title/class/colspan）', () => {
      const clean = sanitizeHtml('<table><tr><td colspan="2" class="c" title="t">值</td></tr></table>');
      expect(clean).toContain('colspan="2"');
      expect(clean).toContain('class="c"');
      expect(clean).toContain('title="t"');
    });

    it('超长内容与特殊字符不抛错且保留文本', () => {
      const text = '中文&<>"'.repeat(2000);
      const clean = sanitizeHtml(`<p>${text}</p>`);
      expect(clean).toContain('中文');
      expect(clean.startsWith('<p>')).toBe(true);
    });
  });
});
