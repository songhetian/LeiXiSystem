import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import SignaturePad from '@/features/payroll/components/SignaturePad';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function createFakeContext() {
  return {
    beginPath: jest.fn(),
    moveTo: jest.fn(),
    lineTo: jest.fn(),
    stroke: jest.fn(),
    clearRect: jest.fn(),
    fillRect: jest.fn(),
    lineWidth: 0,
    lineCap: '',
    lineJoin: '',
    fillStyle: '',
    strokeStyle: '',
  } as unknown as CanvasRenderingContext2D;
}

describe('SignaturePad — 手写签名画布', () => {
  let getContextSpy: jest.SpyInstance;
  let toDataURLSpy: jest.SpyInstance;

  afterEach(() => {
    getContextSpy?.mockRestore();
    toDataURLSpy?.mockRestore();
  });

  it('浏览器拿不到 2d 上下文时明确降级：给出改用「点击确认」的提示，且禁止提交', () => {
    getContextSpy = jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

    render(<SignaturePad visible onCancel={jest.fn()} onSubmit={jest.fn()} />);

    expect(screen.getByTestId('signature-unsupported')).toBeInTheDocument();
    expect(screen.getByTestId('signature-submit')).toBeDisabled();
  });

  it('未落笔时「清空」与「确认签字」都不可用（防空签名）', () => {
    getContextSpy = jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(createFakeContext());

    render(<SignaturePad visible onCancel={jest.fn()} onSubmit={jest.fn()} />);

    expect(screen.getByTestId('signature-submit')).toBeDisabled();
    expect(screen.getByTestId('signature-clear')).toBeDisabled();
  });

  it('落笔后可提交，回调拿到导出的 PNG dataURL', () => {
    const ctx = createFakeContext();
    getContextSpy = jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
    toDataURLSpy = jest.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(PNG_DATA_URL);
    const onSubmit = jest.fn();

    render(<SignaturePad visible onCancel={jest.fn()} onSubmit={onSubmit} />);
    const canvas = screen.getByTestId('signature-canvas');

    fireEvent.pointerDown(canvas, { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 60, clientY: 40, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 60, clientY: 40, pointerId: 1 });

    // 笔画真的画到了画布上，而不是只记了状态
    expect(ctx.stroke).toHaveBeenCalled();
    const submit = screen.getByTestId('signature-submit');
    expect(submit).not.toBeDisabled();

    fireEvent.click(submit);
    expect(onSubmit).toHaveBeenCalledWith(PNG_DATA_URL);
  });

  it('「清空」后回到不可提交状态，避免把上一版笔迹当新签名提交', () => {
    getContextSpy = jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(createFakeContext());
    toDataURLSpy = jest.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(PNG_DATA_URL);

    render(<SignaturePad visible onCancel={jest.fn()} onSubmit={jest.fn()} />);
    const canvas = screen.getByTestId('signature-canvas');

    fireEvent.pointerDown(canvas, { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 10, clientY: 10, pointerId: 1 });
    expect(screen.getByTestId('signature-submit')).not.toBeDisabled();

    fireEvent.click(screen.getByTestId('signature-clear'));
    expect(screen.getByTestId('signature-submit')).toBeDisabled();
  });

  it('提交中按钮 loading 且重复点击不再触发（防重复签发）', () => {
    getContextSpy = jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(createFakeContext());
    toDataURLSpy = jest.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(PNG_DATA_URL);
    const onSubmit = jest.fn();

    render(<SignaturePad visible submitting onCancel={jest.fn()} onSubmit={onSubmit} />);
    const canvas = screen.getByTestId('signature-canvas');
    fireEvent.pointerDown(canvas, { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 10, clientY: 10, pointerId: 1 });

    fireEvent.click(screen.getByTestId('signature-submit'));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  /**
   * 笔迹是**打印/归档凭证**，颜色不能随主题走：
   * 暗色主题下 `--lx-text-1` 是近白色（#f1f5f9），配上透明底 PNG，
   * 打印到白纸上等于白笔白纸 —— 签名连同「已签」事实一起消失。
   * 因此画布必须自带白底 + 固定深墨，且清空后白底要补回来（clearRect 只擦成透明）。
   */
  it('画布自带白底：导出的是「白纸 + 深墨」，不受暗色主题影响', () => {
    const ctx = createFakeContext();
    getContextSpy = jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);

    render(<SignaturePad visible onCancel={jest.fn()} onSubmit={jest.fn()} />);

    // 初始化即铺纸面：fillStyle 是纸色、fillRect 覆盖整块画布
    expect(ctx.fillStyle).toBe('white');
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, expect.any(Number), expect.any(Number));
    // 墨色不取主题文字色（暗色下那会是浅色）
    expect(ctx.strokeStyle).toBe('black');
  });

  it('「清空」后重新铺纸面，不留透明底（否则重签的笔迹又变回透明背景）', () => {
    const ctx = createFakeContext();
    getContextSpy = jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
    toDataURLSpy = jest.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(PNG_DATA_URL);

    render(<SignaturePad visible onCancel={jest.fn()} onSubmit={jest.fn()} />);
    fireEvent.pointerDown(screen.getByTestId('signature-canvas'), { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(screen.getByTestId('signature-canvas'), { clientX: 10, clientY: 10, pointerId: 1 });

    (ctx.fillRect as jest.Mock).mockClear();
    fireEvent.click(screen.getByTestId('signature-clear'));

    expect(ctx.fillRect).toHaveBeenCalled();
    expect(ctx.fillStyle).toBe('white');
  });

  it('取消回调透传给弹窗关闭', () => {
    getContextSpy = jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const onCancel = jest.fn();

    render(<SignaturePad visible onCancel={onCancel} onSubmit={jest.fn()} />);
    fireEvent.click(screen.getByTestId('signature-cancel'));

    expect(onCancel).toHaveBeenCalled();
  });
});
