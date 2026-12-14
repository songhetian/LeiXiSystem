# ADR-0033 工资条签字：点击确认与手写签名两档并存

- 状态：已采纳（2026-12-14）
- 关联：ADR-0016（附件存储）、ADR-0017（迁移基线化）、`CONTEXT.md`「薪资」节
- 影响面：`backend/src/payroll/*`、`frontend/src/features/payroll/*`、`frontend/src/lib/payslip-print.ts`

## 背景

`payslip_signatures` 表在演示数据那一轮就建好了（`method=click|handwriting`、`signatureImage`、`signedAt`、`clientIp`、`unique(payslipId)`），种子也写入了「手写 19 / 点击 18 / 待签 18」。但全仓搜索的结果是：**后端没有任何 sign 相关路由与 service 方法，前端没有任何签名界面**。也就是说库里那一行状态没有任何采集入口 —— 报表上的「签字环图」反映的是种子数据，不是真实凭证。

工资条属于**签收凭证**类数据：员工主张「没发/没给我看」时，需要能证明「本人确认过」。因此不能只做一个「已读」标记。

参考钉钉工资条的实现，签字分两档：

- 基础版：**点击确认**，留状态 + 时间 + IP；
- 专业版：**手写签名**，额外留笔迹图片。

## 决策

### 1. 两档并存，由员工自己选

不做「按企业配置强制某一种」，同一张工资条上两个入口并列：`click` 与 `handwriting`。理由：手写笔迹需要触屏或鼠标精细操作，PC 端部分用户（尤其远程/低配终端）画不出可辨认的签名，强制手写会把「签不了」变成「工资条收不到」的流程阻塞。

### 2. 口径集中在纯函数，服务端是唯一裁决方

`backend/src/payroll/payslip-signature.ts`（零框架依赖）负责：

| 口径 | 内容 |
|---|---|
| 方式值域 | `click` / `handwriting`，越界按 3018 |
| 状态值域 | `pending` / `signed`，**脏值一律回落待签**（不能凭空显示成已签） |
| 笔迹格式 | 只接受 `data:image/png` / `image/jpeg` + base64，且**按文件头（89 50 4E 47 / FF D8 FF）复核** |
| 笔迹体积 | 解码后 ≤ 512KB（正常 800×300 PNG 约 20~60KB） |

**为什么必须按文件头复核而不是信 dataURL 前缀**：前缀是前端可任意拼的字符串。只校验前缀等于允许把任意文件（例如 `<svg onload>` 或 HTML）写进凭证目录并当成图片下发。测试里覆盖了「声明 png 实为 hello world」与 svg dataURL 两种攻击面。

前端 `features/payroll/lib/signature.ts` 是同一套口径的镜像（体积、状态文案、画布坐标换算），只用于「提交前拦明显错误 + 文案统一」，**不作为安全边界**。

### 3. 门禁复用二级密码通行证

签字与「看明细」是同一敏感级别的操作，`signMyPayslip` 复用 `assertPrivacyPassed`（Redis + 进程内兜底，TTL 300s），未通过回 3013。这样用户「打开明细 → 顺手签字」不会二次要密码，而未验证状态下任何写接口也拿不到签字权。

管理端**没有**签发接口，只有 `GET /payslips/:id/signature`（`payroll:view` + 数据范围），用于 HR 核对「谁签了/谁没签」。代签在合规上是伪证，不提供。

### 4. 笔迹走 files 存储，读回时转 dataURL

- 写：`FilesService.save(buffer, 'payslip-{id}.png', 'payslip-signature')` → `signature_image` 只存相对 URL（`/uploads/payslip-signature/...`），生产走 OSS 同口径。
- 读：`getMySignature` / `getPayslipSignature` 把 URL 回读成 **dataURL**（`imageDataUrl`）返回。

**为什么读的时候要转 dataURL**：打印稿用 `window.open` + Blob 打开独立文档，**不继承登录态**；`/files/serve?path=...` 需要 JWT cookie 与 `file:view` 权限，员工多半没有。直链打出来是破图。内嵌 dataURL 才能让「打印 / 另存 PDF」带上签字。

代价是详情接口返回体积变大（一次约 30~80KB 字符串），Acceptable：只在打开某一期工资条时发生。

### 5. 文件丢失降级，不阻断主流程

`readSignatureDataUrl` 捕获异常返回 `null`：笔迹丢了不能让工资条打不开。此时打印稿退化为「已签字 · 手写签名（无笔迹图）」，状态仍在。

### 6. 前端自研 canvas，不引 signature_pad

评估过 `signature_pad`（约 5KB、贝塞尔平滑）与 `react-signature-canvas`（2021 年后基本停更）。结论：**自研**，理由：

1. 本项目 canvas 只在这一处用到，插件换来的平滑收益不足以抵消依赖成本；
2. 前端同时存在 `package-lock.json` 与根 `pnpm-lock.yaml`，加依赖要同步两套锁；
3. jsdom 没有 canvas 实现，用了插件后组件测试只能整体 mock，反而测不到「拿不到 2d 上下文时的降级」。

自研实现的关键点都写成了可测的纯函数或明确断言：DPR 缩放（`toCanvasPoint`）、`touch-action: none`（触屏不滚页）、pointer capture（手指滑出画布不断笔）、`isEmpty`/`strokeCount` 防空签名、导出体积前端先拦一次。

### 7. 笔迹是「白纸 + 深墨」，不跟主题反转（2026-12-14 修订）

初版把笔迹颜色取 `--lx-text-1`、导出透明底 PNG。**这是个会毁掉凭证的缺陷**：暗色主题下 `--lx-text-1` 是 `#f1f5f9`（近白），打印稿底色是白纸、`.sign-body img` 也没有垫底色 —— 白笔白纸，签名连同「已签」的事实一起消失，而数据库里状态仍是 `signed`。

现口径：

- 新增 token `--lx-signature-paper` / `--lx-signature-ink`（`#ffffff` / `#1e293b`），**亮暗两套主题同值**，是刻意的，不是漏改；
- 画布初始化与「清空」都 `fillRect` 铺白底（`clearRect` 只擦成透明，不补纸面等于回到原缺陷）；
- 因此 `toDataURL` 出来的就是「白纸 + 深墨」，HR 查看、暗色主题、打印、归档四处看到的是同一张图；
- 暗色界面里这块白底是**纸质凭证的隐喻**，不做半透明或反色处理。

## 后果

- 新增错误码 3018（方式非法）/3019（笔迹无效）/3020（笔迹过大），文案进 `error-messages.ts`。
- **不需要新迁移**：表与字段在 `20261214110000_social_insurance_and_payslip_signature` 已建。
- 打印稿多一个签字区：已签显示笔迹/方式/时间，未签留虚线签名线（纸质补签后归档仍成立）。
- 笔迹图**跨主题固定为白纸深墨**（见 §7），打印与归档可用；样式对照页见仓库根 `工资条签字样式说明.html`。
- 管理端工资条详情多一块只读「签字确认」，HR 可据此催办（与「催办未查看人员」互补：查看了但没签字的人仍能被识别）。
- 未做：批量签字、拒签/异议流程、笔迹图片的水印与防篡改（哈希留证）。这些等有真实业务诉求再加，避免过度设计。

## 备选方案（未采纳）

| 方案 | 不采纳原因 |
|---|---|
| 笔迹 base64 直接存库 | `signature_image` 是 VarChar(255)，且 blob 进库后 OSS/备份链路都用不上，涨库不可控 |
| 只做「点击确认」 | 无笔迹凭证，「本人确认」在争议场景仍是单方记录 |
| 只做「手写签名」 | 部分终端画不出字，会把流程卡死 |
| 前端直接把图片上传到 `/files/upload` 再回填 URL | 两次往返且中途失败会留孤儿文件；服务端一次事务内落盘 + upsert 更简单 |
| 引 `signature_pad` | 见上「决策 6」 |
