'use client';

import { useCallback, useRef, useState } from 'react';
import { Button, Message, Modal } from '@arco-design/web-react';
import { isUsableSignatureImage, toCanvasPoint } from '../lib/signature';

/** 画布高度（CSS px）：签字区要够写一个连笔名字，又不至于把弹窗撑出屏幕 */
const CANVAS_HEIGHT = 220;
/** 笔迹线宽（CSS px），按 DPR 放大后画，保证高分屏不糊 */
const STROKE_WIDTH = 2.2;

/**
 * 铺「纸面」：导出的 PNG 必须自带白底。
 *
 * `clearRect` 只把像素擦成**透明**——在亮色主题的弹窗里看不出问题，但
 * ① 打印稿是白纸、② 暗色主题下笔迹曾是近白色（取 --lx-text-1）→ 白笔白纸，
 * 签名连同「已签」的事实一起消失。所以纸色与墨色都取固定 token
 * （--lx-signature-paper / --lx-signature-ink，两套主题同值），不跟主题反转。
 */
function paintPaper(ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement) {
  const styles = getComputedStyle(document.documentElement);
  ctx.fillStyle = styles.getPropertyValue('--lx-signature-paper').trim() || 'white';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
}

export interface SignaturePadProps {
  visible: boolean;
  /** 提交中：按钮 loading 且禁止重复提交（防重复签发） */
  submitting?: boolean;
  /** 弹窗副标题，通常是「姓名 · 月份」 */
  description?: string;
  onCancel: () => void;
  /** 回传导出的 PNG dataURL（体积已在组件内先拦一次） */
  onSubmit: (dataUrl: string) => void;
}

/**
 * 手写签名画布。
 *
 * 为什么不引 signature_pad 之类的插件：canvas 只在签字这一处用到，插件带来的
 * 贝塞尔平滑不足以抵消「前端 npm/pnpm 双锁同步 + jsdom 无 canvas 导致测试只能全量
 * mock」的代价；这里用 pointer events + 分段连线，坐标换算与体积校验都是可单测的纯函数。
 *
 * 关键细节：
 * - 画布内部分辨率按 devicePixelRatio 放大（CSS 尺寸不变），否则高分屏笔迹发虚；
 * - 用 Pointer Events 而不是 mouse/touch 两套事件，触屏与手写笔同一路径；
 * - 触摸时要 `touch-action: none`（样式里），否则手指拖动会滚动页面而不是画线；
 * - 拿不到 2d 上下文（老浏览器 / 测试环境）必须显式降级，不能让用户对着空白画布点提交。
 */
export default function SignaturePad({
  visible,
  submitting = false,
  description,
  onCancel,
  onSubmit,
}: SignaturePadProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const [strokeCount, setStrokeCount] = useState(0);
  const [unsupported, setUnsupported] = useState(false);

  /**
   * 取上下文并按 DPR 初始化画布尺寸。
   *
   * 用 callback ref 而不是 useEffect：Arco Modal 的内容经 portal 延迟挂载，
   * effect 首次执行时 `<canvas>` 还不存在（ref 为 null），会出现「画布已渲染但
   * 上下文没初始化」——拿不到 2d 上下文的降级提示也永远不会出现。
   */
  const setupCanvas = useCallback((canvas: HTMLCanvasElement | null) => {
    canvasRef.current = canvas;
    drawingRef.current = false;
    lastPointRef.current = null;
    setStrokeCount(0);
    if (!canvas) return;

    const width = canvas.clientWidth || canvas.parentElement?.clientWidth || 560;
    const dpr = Math.min(3, Math.max(1, Number(window.devicePixelRatio) || 1));
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(CANVAS_HEIGHT * dpr));

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setUnsupported(true);
      return;
    }
    // 纸色 + 墨色都取签字专用 token（跨主题固定），理由见 paintPaper 注释
    const styles = getComputedStyle(document.documentElement);
    ctx.lineWidth = STROKE_WIDTH * dpr;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = styles.getPropertyValue('--lx-signature-ink').trim() || 'black';
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    paintPaper(ctx, canvas);

    setUnsupported(false);
  }, []);

  const pointOf = useCallback((event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget;
    const rect = canvas.getBoundingClientRect();
    return toCanvasPoint(rect, event.clientX, event.clientY, canvas.width, canvas.height);
  }, []);

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    // 捕获指针：手指滑出画布仍能继续收点，不会断笔
    canvas.setPointerCapture?.(event.pointerId);
    drawingRef.current = true;
    const point = pointOf(event);
    ctx.beginPath();
    ctx.moveTo(point.x, point.y);
    lastPointRef.current = point;
    setStrokeCount((count) => count + 1);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    const ctx = event.currentTarget.getContext('2d');
    const last = lastPointRef.current;
    if (!ctx || !last) return;
    const point = pointOf(event);
    ctx.beginPath();
    ctx.moveTo(last.x, last.y);
    ctx.lineTo(point.x, point.y);
    ctx.stroke();
    lastPointRef.current = point;
  };

  const handlePointerUp = () => {
    drawingRef.current = false;
    lastPointRef.current = null;
  };

  const handleClear = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    // 清空要补回纸面：否则重签的笔迹是透明底，又退回「打印看不见」的老问题
    paintPaper(ctx, canvas);
    lastPointRef.current = null;
    drawingRef.current = false;
    setStrokeCount(0);
  };

  const handleSubmit = () => {
    if (submitting) return;
    const canvas = canvasRef.current;
    if (!canvas || strokeCount === 0) return;

    let dataUrl = '';
    try {
      dataUrl = canvas.toDataURL('image/png');
    } catch {
      Message.error('签名导出失败，请清空后重新签写');
      return;
    }
    // 前端先按体积拦一次：白跑一次往返再收 3020，用户只会看到「签完又报错」
    if (!isUsableSignatureImage(dataUrl)) {
      Message.warning('签名内容超过 512KB，请点「清空」后重新签写');
      return;
    }
    onSubmit(dataUrl);
  };

  const canSubmit = !unsupported && strokeCount > 0 && !submitting;

  return (
    <Modal
      title="手写签名"
      visible={visible}
      onCancel={onCancel}
      footer={
        <div className="lx-signature-footer">
          <Button data-testid="signature-cancel" onClick={onCancel}>
            取消
          </Button>
          <Button data-testid="signature-clear" disabled={strokeCount === 0} onClick={handleClear}>
            清空
          </Button>
          <Button
            data-testid="signature-submit"
            type="primary"
            loading={submitting}
            disabled={!canSubmit}
            onClick={handleSubmit}
          >
            确认签字
          </Button>
        </div>
      }
      style={{ width: 640, maxWidth: '94vw' }}
      maskClosable={false}
      unmountOnExit
    >
      <p className="lx-signature-tip">
        {description ? `${description} · ` : ''}
        请在下方区域内手写签名，笔迹图片将作为签收凭证留存。
      </p>
      <div className="lx-signature-pad">
        <canvas
          ref={setupCanvas}
          data-testid="signature-canvas"
          className="lx-signature-canvas"
          style={{ height: CANVAS_HEIGHT }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={handlePointerUp}
          onPointerCancel={handlePointerUp}
        />
        {strokeCount === 0 && !unsupported && (
          <span data-testid="signature-placeholder" className="lx-signature-placeholder">
            请在此处签名
          </span>
        )}
      </div>
      {unsupported && (
        <p data-testid="signature-unsupported" className="lx-signature-unsupported">
          当前浏览器不支持手写签名，请改用「点击确认」。
        </p>
      )}
    </Modal>
  );
}
