# 雷犀管理系统 · 1Panel 生产部署手册

> 适用：代码已上传到 Linux 服务器，使用 1Panel 作为运维面板，域名 `www.leixidianshang.com`，  
> 数据层用阿里云 RDS MySQL + OSS，缓存用编排自带的 Redis 容器。  
> 多客户交付（每家公司一套）见第 10 章。
>
> **本文档会进入 Git 仓库，禁止写入任何真实密钥、账号或密码。** 真实值只放服务器上的  
> `.env.production`（该文件已被 `.gitignore` 排除）。
>
> **路径约定**：正文以 `/opt/leixi` 为示例目录，命令里的路径请替换成你的实际 clone 位置  
> （本次部署在 `/root/LeiXiSystem`）。目录名同时是 compose 项目名，改名不影响容器互相解析。

---

## 0.1 开发环境 vs 生产环境速查

| 项目 | 本地开发环境 | 生产环境 |
| --- | --- | --- |
| 环境变量文件 | 根目录 `.env` | 根目录 `.env.production`（人工上传，不入库） |
| 编排文件 | `docker-compose.yml`（可选） | `docker-compose.prod.yml`（人工上传，不入库） |
| 模板文件 | `.env.example` | `.env.production.example` |
| 启动方式 | `npm run dev`（前端 4000 / 后端 4001） | `npm run prod:up` 或文档步骤 5 的 compose 命令 |
| 数据库 | 本地 MySQL | 阿里云 RDS MySQL |
| 文件存储 | `local` | `oss` |
| 种子数据 | 可开启 `SEED_DEMO` | `SEED_DEMO=false`，首次初始化后 `SEED_ON_BOOT=false` |
| 真实公司数据 | 本地一次性导入 | 首次上线用 `npm run prod:import-company` 导入，不入 Git |

> **开发环境常用命令**
>
> ```bash
> cd /path/to/LeiXiSystem
> npm run dev                 # 同时启动后端 4001 与前端 4000
> npm run dev:backend         # 只启动后端
> npm run dev:frontend        # 只启动前端
> ```
>
> ⚠️ 不要在 `next dev` 运行期间执行 `npm run build`（会重建 `.next`，导致正在运行的开发服务 hydration 异常、登录页无法点击）。如误执行，停掉 4000 端口进程、删除 `frontend/.next` 后重新 `npm run dev`。

> **生产环境常用命令**（在服务器项目根目录执行，先确认 `.env.production` 与 `docker-compose.prod.yml` 已上传）
>
> ```bash
> npm run prod:ps             # 查看容器状态
> npm run prod:build          # 串行构建后端、前端镜像
> npm run prod:up             # 启动/更新应用栈（自动 migrate deploy）
> npm run prod:deploy         # pull + 串行构建 + up -d 一条龙
> npm run prod:logs           # 跟踪后端日志
> npm run prod:health         # 健康检查（宿主机 8088 端口）
> npm run prod:import-company # 首次上线导入真实公司考勤数据
> npm run prod:down           # 停止应用栈
> ```
>
> 服务器没有 pnpm/npm 时，直接使用第 6 章的 `docker compose -f docker-compose.prod.yml --env-file .env.production ...` 原始命令。

---

## 0. 从 `git clone` 到上线 · 完整操作步骤

> 按顺序做，每一步都有可复制的命令。细节原理见后续章节。  
> 本章采用 **方式 A：`git clone` + 人工补两个不入库的文件**。

> ⚠️ **不要在服务器上执行 `npm install`（也不需要 `pnpm install`）**。  
> 本项目是 **pnpm 11 workspace**（`pnpm-lock.yaml` + `pnpm-workspace.yaml` + `packageManager: pnpm@11.10.0`），  
> 而两个 Dockerfile 会在**镜像构建阶段**自己执行 `corepack enable` → `pnpm install --frozen-lockfile`。  
> 宿主机只需 Docker / Compose v2 / Git，装不装 Node.js 都无所谓。在宿主机跑 `npm install` 会：  
> ① 生成 `package-lock.json`、与 pnpm 锁文件冲突；② 破坏 workspace 的软链接布局；  
> ③ 触发 pnpm 11 的 `allowBuilds` 构建脚本策略报错；④ **对容器内的依赖毫无作用**，纯属浪费且会污染源码目录。  
> 只有"不用 Docker、直接在宿主机跑 `next dev` 做开发"时才需要装依赖，生产部署不属于这种情况。

### 步骤 1 · 确认服务器软件（一次性）

```bash
docker --version                 # Docker CE
docker compose version           # 必须 v2.x，旧版 Python compose v1 会因 BuildKit 语法失败
docker buildx version            # Dockerfile 用了 RUN --mount=type=cache，必须可用
git --version
free -h                          # 重点看 Mem 与 Swap 两行
df -h /                          # 加 swap 需要磁盘余量
```

1Panel 需已安装且「应用商店 → OpenResty」状态为运行中。服务器**不需要**装 Node.js、npm、pnpm。

#### 步骤 1.1 · 内存不足先加 swap（**4G 及以下必做**）

`next build` 在「Linting and checking validity of types」阶段会同时跑 webpack 与 tsc，  
实测峰值 RSS 约 **2.3～2.5G**；再叠加 1Panel、Docker、nginx 等常驻进程，3.5G 内存的机器  
（4G 规格）会被内核 OOM killer 直接杀掉，表现为：

```
✓ Compiled successfully
  Linting and checking validity of types ...
Killed                                    ← SIGKILL，docker build 报 exit code 137
```

先取证，确认是 OOM 而不是别的原因：

```bash
free -h                                   # Swap 为 0B 时要加
dmesg -T | grep -i 'killed process' | tail -3
# 典型输出：Out of memory: Killed process 826081 (node) anon-rss:2445300kB ...
```

确认后加 4G swap（**一次性，重启后仍生效**）：

```bash
fallocate -l 4G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=4096
chmod 600 /swapfile
mkswap /swapfile
swapon /swapfile
grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
free -h                                   # Swap 行应显示 4.0Gi
```

> swap 是「能构建完」的兜底，不是性能方案：构建会明显变慢，且每次发版都在赌内存。  
> 长期做法见 6.3 末尾「镜像预构建」一段。


### 步骤 2 · 拉取代码

```bash
sudo mkdir -p /opt/leixi && sudo chown -R "$USER" /opt/leixi && cd /opt/leixi
git clone <你的仓库地址> .        # 目标目录必须为空；已有代码则改用 git pull
```

### 步骤 3 · 人工补两个不入库的文件（**漏了必失败**）

`docker-compose.prod.yml` 被 `.gitignore` 排除，`.env.production` 被 `.env*` 排除，  
`git clone` 后**这两个文件都不会存在**。用 1Panel「主机 → 文件」上传，或从本机 `scp`：

```bash
# 本机执行（换成你的服务器地址）
scp docker-compose.prod.yml .env.production root@<服务器IP>:/opt/leixi/

# 服务器上执行
cd /opt/leixi
chmod 600 .env.production        # 含真实密钥，必须收紧权限
chmod 644 docker-compose.prod.yml
```

确认关键文件齐全：

```bash
for f in docker-compose.prod.yml .env.production docker/nginx.local.conf \
         backend/entrypoint.sh backend/Dockerfile frontend/Dockerfile \
         pnpm-workspace.yaml pnpm-lock.yaml \
         backend/prisma/migrations/0_init/migration.sql; do
  test -f "$f" && echo "OK  $f" || echo "★ 缺失  $f"
done
```

> `docker/nginx.local.conf` 已在仓库里（`git clone` 自带），生产编排会把它挂载为 nginx 的  
> `/etc/nginx/conf.d/default.conf`。**不要删**，删了全站 404。详见第 6 章。

### 步骤 4 · 核对 env（本次已填好，只需确认）

```bash
grep -E '^(SEED_ON_BOOT|SEED_DEMO|FILE_STORAGE|OSS_BUCKET|OSS_ENDPOINT|CORS_ORIGIN|WEB_PORT|STACK_NAME)=' .env.production
```

期望：`SEED_ON_BOOT=true`（首次空库）、`SEED_DEMO=false`、`FILE_STORAGE=oss`、  
`OSS_ENDPOINT=oss-cn-beijing.aliyuncs.com`、`CORS_ORIGIN=https://www.leixidianshang.com`、`WEB_PORT=8088`。  
其余 RDS/OSS/密钥项逐项含义见第 4 章；**密码含 `%` 必须写成 `%25`**。

同时确认阿里云侧已就绪：RDS 白名单放行 ECS IP、库 `leixin_v2` 已建（utf8mb4_unicode_ci）、  
OSS RAM 具备 `PutObject` + `GetObject`、域名 A 记录指向 ECS 且已备案。见第 5 章。

### 步骤 5 · 首次启动（构建 + 迁移 + 种子）

> **不要用 `up -d --build` 一条命令起首次构建。** Compose 会**并行**构建 backend 与 frontend，  
> 两个 Node 编译进程同时吃内存，4G 机器上大概率复现 137。按下面顺序分成两条 build 命令串行执行。

```bash
cd /opt/leixi

# ① 先构建后端镜像（含 prisma generate）
docker compose -f docker-compose.prod.yml --env-file .env.production build backend

# ② 再单独构建前端镜像（next build，内存峰值在这一步）
docker compose -f docker-compose.prod.yml --env-file .env.production build frontend

# ③ 镜像都就绪后再启动，不再触发构建
docker compose -f docker-compose.prod.yml --env-file .env.production up -d

# ④ 跟启动链日志
docker compose -f docker-compose.prod.yml --env-file .env.production logs -f backend
```

首次构建要跑 `pnpm install` + `next build` + `prisma generate`，**约 5–15 分钟**（加 swap 后更慢），  
期间 `logs` 可能暂时无输出属正常。等日志出现「数据库迁移完成」+「种子数据」后按 `Ctrl+C`  
退出跟踪（容器不会停）。

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production ps
curl -fsS http://127.0.0.1:8088/api/v1/health
```

`ps` 里 4 个服务都 healthy、`curl` 返回成功，再继续下一步。

> 构建期间另开一个终端 `watch -n 2 'free -h | head -3'` 观察：只要 Swap 的 `used` 在涨、  
> `available` 没有掉到几百 M，就说明撑得住；如果又出现 `Killed`，回到步骤 1.1 检查 swap 是否真的生效。


### 步骤 6 · 关掉种子开关（**必做**）

```bash
cd /opt/leixi
sed -i 's/^SEED_ON_BOOT=true/SEED_ON_BOOT=false/' .env.production
grep '^SEED_ON_BOOT=' .env.production                    # 确认已是 false
docker compose -f docker-compose.prod.yml --env-file .env.production up -d
```

否则以后每次发版/重启都会重跑种子。种子本身幂等，但没必要反复执行。

> `up -d` 检测到 `.env.production` 内容变化会**重建** backend 容器，新值才生效。  
> `docker restart` / 1Panel 里点「重启」只是重启进程，**环境变量仍是旧值**——这是最常踩的坑。  
> 只想改这一个变量时，也可以只重建后端：  
> `docker compose -f docker-compose.prod.yml --env-file .env.production up -d --force-recreate backend`

### 步骤 6.1 · 导入公司真实考勤数据（首次上线，可选）

> 真实数据包含员工姓名、部门、排班、考勤明细，**不要提交 Git**；只通过安全通道上传 JSON 到服务器。
> 该步骤会清空并重建业务表（保留 admin、角色权限、系统设置、审批流程模板），**只适合首次初始化**；
> 已有正式业务数据后不要重复执行。

1. 先完成 RDS 备份/快照，并确认已按步骤 5 完成迁移和基础种子（已有 admin 账号）。
2. 本地从公司 Excel 生成导入 JSON：
   ```bash
   cd /path/to/LeiXiSystem
   python3 backend/scripts/company-attendance/extract-company-excel.py \
     /path/to/考勤报表.xlsx ./company_attendance_data.json
   ```
3. 上传 JSON 到服务器项目根目录（如 `/opt/leixi/company_attendance_data.json`）：
   ```bash
   scp company_attendance_data.json root@<服务器IP>:/opt/leixi/
   ```
4. 服务器执行一次性导入（会自动把 JSON 复制进 backend 容器并运行脚本）：
   ```bash
   cd /opt/leixi
   npm run prod:import-company
   ```
   等价原始命令：
   ```bash
   docker compose -f docker-compose.prod.yml --env-file .env.production \
     cp ./company_attendance_data.json backend:/tmp/company_attendance_data.json
   docker compose -f docker-compose.prod.yml --env-file .env.production \
     exec backend node scripts/company-attendance/import-company-data.js /tmp/company_attendance_data.json
   ```
5. 导入后核对数量（按实际 Excel 统计为准）：员工 150、日报 2700、月报 150、排班 2022、
   打卡约 3029、班次 34、考勤组 14、假期类型 10；随后登录后台检查员工、排班、考勤报表。
6. 删除服务器上的临时 JSON，避免真实员工数据长期留在服务器临时目录。

> 生产镜像必须使用包含 `scripts/company-attendance` 的新版 `backend/Dockerfile` 构建；如果镜像构建于本次改动之前，先执行 `npm run prod:build:backend && npm run prod:up`。
> 若导入脚本因 RDS 账号权限不足无法 TRUNCATE/建表，请给数据库账号补充权限，或改用导出 SQL 的方式人工执行。

### 步骤 7 · 1Panel 建反代站点 + SSL

> **先明确一个边界**：宿主机 `curl 127.0.0.1:8088/api/v1/health` 通、甚至浏览器打开  
> `http://<公网IP>:8088` 能看到登录页，都**只说明内层栈起来了**。此时登录一定失败  
> （回车后回到登录页 / 无反应），因为 `NODE_ENV=production` 的 `access_token` cookie 带  
> `; Secure`，HTTP 明文下浏览器不会回传。这是预期行为，不是 bug，**不要为此去改代码**。  
> 真正的可用性验收必须走 HTTPS 域名，也就是本章。

上线前确认三件事（缺一项后面都会卡住）：

```bash
# ① 域名解析是否已指向本机公网 IP
ping -c 2 www.leixidianshang.com
# ② 80 端口从公网是否可达（Let's Encrypt 走 HTTP 验证，必须通）
curl -I http://www.leixidianshang.com
# ③ 备案：中国大陆 ECS 的 80/443 必须已备案，否则访问会被云厂商拦截、证书也签不下来
```

1. 「网站 → 创建网站 → **反向代理**」，域名填 `www.leixidianshang.com`。
2. 代理目标填 **宿主机内网 IP 或 docker0 网关 `172.17.0.1` 的 8088**，  
   **不要填 `127.0.0.1:8088`** —— OpenResty 自身是容器，会指向它自己导致 502。
3. 从 OpenResty 容器内部验证（宿主机 `curl` 通不算数）：  
   `docker exec -it <openresty容器名> wget -qO- http://172.17.0.1:8088/api/v1/health`
4. 「SSL → 申请 Let's Encrypt 证书」→ 开启**强制 HTTPS**。  
   `NODE_ENV=production` 时登录 cookie 带 `; Secure`，**用 HTTP 明文访问会登录失败**。

### 步骤 8 · 外层三个必做补丁（7.2 节有完整片段）

编辑 `/opt/1panel/www/sites/<域名>/proxy/root.conf` 的 `location ^~ /` 块：

- WebSocket 升级头：`proxy_http_version 1.1` + `Upgrade` / `Connection "upgrade"`（否则 `/socket.io/` 握手失败，实时通知不工作）；
- `client_max_body_size 20m;`（与内层一致，否则大附件 413）；
- 单独加 `location = /metrics { deny all; }` 与 `/iclock/` 收口（否则指标/考勤机端点暴露公网）。

改完在 1Panel 重载 OpenResty。

### 步骤 9 · 验收（第 8 章有 10 项清单）

浏览器打开 `https://www.leixidianshang.com` → 用 `admin / 123456` 登录 → **立刻改密码**。  
再上传一张报销发票：OSS 的 `uploads/reimbursement/` 出现新文件且前端能预览，  
即证明 OSS 读写链路与本次修复的 `/api/v1/files/serve` 都正常。

### 步骤 10 · 上线检查点（按顺序过，每步通过再进下一步）

| 阶段        | 验证方式                                               | 通过标准                                     |
| --------- | -------------------------------------------------- | ---------------------------------------- |
| ① 内层栈     | `curl -fsS http://127.0.0.1:8088/api/v1/health`    | 返回健康 JSON，`ps` 里 4 个容器 healthy           |
| ② 域名解析    | `ping -c 2 www.leixidianshang.com`                 | 解析到 ECS 公网 IP                           |
| ③ 外层反代    | `curl -I http://www.leixidianshang.com`            | 200 / 302，**不是 502**                     |
| ④ HTTPS   | `curl -I https://www.leixidianshang.com`           | 200，证书有效且已强制跳转                           |
| ⑤ 真实登录    | 浏览器登录 `admin / 123456`                             | 进入首页（**立刻改密码**）                          |
| ⑥ 端口收口    | 外网 `curl -m 5 -I http://<公网IP>:8088/`              | **超时**（说明安全组已收回 8088）                    |
| ⑦ 业务链路    | 上传一张发票附件                                           | OSS `uploads/reimbursement/` 有新文件且能预览     |

> ① 通过、②③ 没通过，是 DNS/反代问题；③ 通、⑤ 失败，八成是 `CORS_ORIGIN` 或 HTTPS 没强制。  
> ⑤ 在 `http://IP:8088` 下失败是**设计如此**，不要当成 bug 去改代码。

### 日常发版

> 快捷方式：仓库根 `package.json` 已内置生产指令，在服务器仓库目录里执行即可，
> 与下方手敲命令等价（`deploy:prod` 等旧指令已删除——它们误用了开发编排 `docker-compose.yml`）：
>
> ```bash
> pnpm prod:deploy          # 一条龙：git pull → 串行 build backend/frontend → up -d
> pnpm prod:build           # 只重新构建（backend 在前，串行防 OOM）
> pnpm prod:build:frontend  # 只构建前端镜像
> pnpm prod:build:backend   # 只构建后端镜像
> pnpm prod:up              # 用已构建的镜像启动（迁移随 backend 启动自动执行）
> pnpm prod:nginx:restart   # 重启内层 nginx（只在改了 docker/nginx.local.conf 后需要）
> pnpm prod:logs            # 跟后端启动链日志（-f 跟踪）
> pnpm prod:ps              # 容器状态
> pnpm prod:health          # 内层健康检查（WEB_PORT 改过时把 8088 换成实际值）
> ```

```bash
cd /opt/leixi
git pull
docker compose -f docker-compose.prod.yml --env-file .env.production build backend
docker compose -f docker-compose.prod.yml --env-file .env.production build frontend
docker compose -f docker-compose.prod.yml --env-file .env.production up -d
docker compose -f docker-compose.prod.yml --env-file .env.production logs -f backend
```

> `build` + `up -d` 不会重建配置未变的 redis 容器，在线用户不会被踢下线；  
> 只有服务器/Docker 重启或 `--force-recreate` 才会清空 Redis 缓存（可重建，业务数据在 RDS）。

**架构一句话**：每套应用栈自带 nginx 做内层按路径反代（`/api/v1`→backend、`/`→frontend、`/socket.io`→backend），  
1Panel 的 OpenResty 只做外层"大门"，按域名把 80/443 的流量转到内层 nginx 的 8088，并负责证书、防火墙、备份。

```
浏览器 https://www.leixidianshang.com
        │ 443
        ▼
1Panel OpenResty（外层：SSL 终止 / 域名分流 / 防火墙）
        │ http://<宿主可达地址>:8088
        ▼
leixi-nginx（内层：按路径分发）
   ├─ /api/v1/     → leixi-backend:4001 ──→ 阿里云 RDS + OSS + 本栈 Redis
   ├─ /socket.io/  → leixi-backend:4001   ← 实时通知握手（/ws 只是命名空间）
   └─ /            → leixi-frontend:4000
```

---

## 1. 前置条件清单（逐项打勾再动手）

| #  | 项目       | 要求                                                       | 检查方式                                                                |
| -- | -------- | -------------------------------------------------------- | ------------------------------------------------------------------- |
| 1  | 服务器      | Linux（Ubuntu 22.04 / CentOS 等）、**≥4G 内存**、≥20G 磁盘        | 镜像内会跑 `pnpm install` + `next build` + `prisma generate`，实测峰值 ~2.4G；4G 及以下必须按步骤 1.1 加 swap |
| 2  | Docker   | **Docker CE + Compose v2**（不要用 Python 版 v1）              | `docker compose version`、`docker buildx version`                    |
| 2a | Node.js  | **宿主机不需要安装，也不要跑 `npm install`**                       | 依赖由 Dockerfile 装进镜像；详见第 0 章开头与第 3 章                            |
| 3  | BuildKit | 必须可用，两个 Dockerfile 用了 `RUN --mount=type=cache`           | `DOCKER_BUILDKIT=1 docker build ...` 能跑                             |
| 4  | 1Panel   | 已安装并能登录，OpenResty 应用已启动                                  | 面板「应用商店」里 OpenResty 状态为运行中                                          |
| 5  | 域名       | `www.leixidianshang.com` A 记录指向 ECS **公网 IP**            | `ping www.leixidianshang.com`                                       |
| 6  | 备案       | 中国大陆 ECS 对 80/443 提供服务必须已备案                              | 未备案会被云厂商拦截，SSL 也申请不下来                                               |
| 7  | 阿里云 RDS  | 已建库 `leixin_v2`（**utf8mb4_unicode_ci**），账号有 **DDL 权限**   | 见第 5.1 节                                                            |
| 8  | 阿里云 OSS  | Bucket 已建、RAM 子账号有 `PutObject` + `GetObject`             | 见第 5.2 节                                                            |
| 9  | 安全组      | 云控制台放通 **80 / 443**；8088、6379 **绝不放公网**                  | 见第 7 章                                                              |
| 10 | 密钥       | 每客户独立 `JWT_SECRET` / `PREVIEW_SECRET` / `REDIS_PASSWORD` | 见第 4.2 节                                                            |

> ⚠️ **多客户红线**：给 B 公司部署时若复用 A 公司的 `JWT_SECRET`，A 公司签发的 token  
> 能在 B 公司通过验签，构成直接越权登录。每客户必须重新生成，绝不整份复制 env。

---

## 2. 服务器目录准备

```bash
sudo mkdir -p /opt/leixi
sudo chown -R $USER:$USER /opt/leixi
cd /opt/leixi
```

目录规划（每客户一个独立目录，目录名同时作为 compose 项目名，网络与命名卷自动隔离）：

```
/opt/leixi/                     # 客户 A（www.leixidianshang.com）
  ├─ backend/  frontend/  shared/  docker/  docs/ ...
  ├─ docker-compose.prod.yml     # 生产编排
  ├─ docker-compose.yml          # 开发编排（生产不要用）
  ├─ .env.production             # 真实密钥，chmod 600，绝不入库
  └─ .dockerignore               # 已排除 node_modules / .env / legacy / docs
/opt/leixi-b/                   # 客户 B（另一套，端口 8089）
/opt/projx/                     # 你的另一个项目（端口 8090）
```

---

## 3. 上传代码（两种方式）

### 方式 A：Git（**本次采用**）

```bash
cd /opt/leixi
git clone <你的仓库地址> .
# 或已有代码：git pull
```

> ⚠️ **`git clone` 之后仓库里没有 `docker-compose.prod.yml`，也没有 `.env.production`。**  
> 前者被 `.gitignore` 里新增的 `docker-compose.prod.yml` 规则排除，后者被 `.env*` 排除。  
> 两个文件都必须按第 0 章「步骤 3」人工上传，`.env.production` 还要 `chmod 600`。  
> 这是刻意设计：生产编排引用变量名、描述拓扑，与真实凭据配套使用，不进仓库。  
> 若日后改主意要把它纳入版本管理，删掉 `.gitignore` 中那一行即可（env 仍不入库）。

**服务器上不要执行 `npm install` / `pnpm install`**：依赖由 Dockerfile 在镜像内安装，  
宿主机装依赖只会生成 `package-lock.json`、破坏 pnpm workspace 布局，详见第 0 章开头的说明。  
`git clone` 也不会带任何 `node_modules`，这是正确状态。

### 方式 B：1Panel 文件管理上传（备选）

左侧「主机」→「文件」→ 进入 `/opt/leixi` → 上传项目压缩包 → 右键解压。  
同样要人工补 `docker-compose.prod.yml` 与 `.env.production`。

**必须遵守**：

- **不要上传 `node_modules/`**（约 2G，且是 Windows 版依赖，打进 Linux 镜像必崩）。  
  `.dockerignore` 已经把它排除在构建上下文之外，本地盘上没有也没关系。
- **不要上传 `frontend/.next/`**、`_modal_test.log` 等构建产物。
- **`.env.production` 不要通过公开渠道传输**，建议在服务器上直接用编辑器创建（第 4 章），  
  并设置权限：`chmod 600 /opt/leixi/.env.production`。
- 上传完确认这几个关键文件在：`pnpm-workspace.yaml`、`pnpm-lock.yaml`、  
  `backend/Dockerfile`、`frontend/Dockerfile`、`docker/nginx.local.conf`、  
  `backend/entrypoint.sh`、`backend/prisma/migrations/0_init/migration.sql`，  
  外加**两个人工上传的文件**：`docker-compose.prod.yml`、`.env.production`。

### 方式 C：离线 bundle（GitHub 不可达时的备选）

若到 `github.com` 的网络不通（典型报错 `CONNECT tunnel failed, response 502`、  
`TLS connect error: unexpected eof while reading`；常见于代理只放行 `api.github.com`），  
可以完全绕过 GitHub，先把代码打包成一个文件：

```bash
# 本地执行（在已合并到 main 的仓库里）
git bundle create leixisystem-main.bundle main
git bundle verify leixisystem-main.bundle      # 应显示 "records a complete history"
```

把这个 `.bundle` 文件上传到服务器后**直接克隆**（同样不需要 npm install）：

```bash
git clone /opt/leixisystem-main.bundle /opt/leixi
cd /opt/leixi
# 然后照第 0 章「步骤 3」继续：人工补两个文件、chmod 600、启动
```

> bundle 含完整提交历史，服务器上的仓库是正常 git 仓库。等 GitHub 网络恢复、  
> 远程 `main` 也推送成功后，再 `git remote set-url origin <仓库地址>` 即可正常 pull。  
> ⚠️ bundle 只搬运代码：`.env.production` 与 `docker-compose.prod.yml` **不在任何 git 历史里**，  
> 仍必须人工上传。

---

## 4. 配置 `.env.production`

### 4.1 生成强随机密钥

在服务器「主机 → 终端」执行，把输出填进 env：

```bash
node -e "const c=require('crypto'); console.log('JWT_SECRET='+c.randomBytes(32).toString('hex')); console.log('PREVIEW_SECRET='+c.randomBytes(24).toString('hex')); console.log('REDIS_PASSWORD='+c.randomBytes(16).toString('hex'));"
```

> 若服务器还没装 Node，用 `openssl rand -hex 32` / `openssl rand -hex 24` / `openssl rand -hex 16` 代替。

### 4.2 变量模板（占位符，真实值按你自己的资源填）

```ini
NODE_ENV=production
PORT=4001

# 多客户同机时的唯一标识与端口（必须每套不同）
STACK_NAME=leixi
WEB_PORT=8088

# 首次部署空库改 true，启动成功后立刻改回 false
SEED_ON_BOOT=false
SEED_DEMO=false

JWT_SECRET=<32字节随机hex>
JWT_EXPIRES_IN=8h
PREVIEW_SECRET=<24字节随机hex>
CORS_ORIGIN=https://www.leixidianshang.com

# 阿里云 RDS：密码含 % 时必须写成 %25（例：Abc%100 → Abc%25100）
# <RDS连接地址> 用控制台「数据库连接」页给出的地址；同 VPC 优先用内网地址
DATABASE_URL=mysql://<RDS账号>:<URL编码后的密码>@<RDS连接地址>:3306/leixin_v2
MYSQL_DATABASE=leixin_v2

# 本栈自带 Redis 容器，编排已显式注入 REDIS_URL=redis://:<REDIS_PASSWORD>@redis:6379
# 只需给 REDIS_PASSWORD；--env-file 不注入容器，在这里设 REDIS_URL 无效
REDIS_PASSWORD=<16字节随机hex>
REDIS_KEY_PREFIX=leixi-prod:

FILE_STORAGE=oss
OSS_REGION=oss-cn-beijing
OSS_BUCKET=<你的bucket名>
OSS_ACCESS_KEY=<RAM子账号AK>
OSS_ACCESS_SECRET=<RAM子账号SK>
# 默认用外网 endpoint：不依赖 ECS 地域，已实测 put/get/delete 全通，上传即可用。
# 内网 oss-cn-beijing-internal.aliyuncs.com 仅 ECS 同北京 VPC 可用，可省公网流量费；
# 切换前必须先在 ECS 上验证 nc -zv oss-cn-beijing-internal.aliyuncs.com 443
OSS_ENDPOINT=oss-cn-beijing.aliyuncs.com

API_PROXY_TARGET=http://backend:4001
```

### 4.3 三个最容易填错的地方

1. **密码里的 `%`**：`DATABASE_URL` 是 URL，`%` 必须转义成 `%25`，否则 `%10` 被按转义解析、  
   Prisma 拿到错误密码（表现为 `Access denied`）。`@`、`:`、`/` 等特殊字符同理要 URL 编码。
2. **`CORS_ORIGIN` 必须完整**：`https://www.leixidianshang.com`（含协议、不带端口、不带结尾斜杠）。  
   `NODE_ENV=production` 时登录 cookie 带 `; Secure`，**用 HTTP 明文访问会登录失败**。
3. **Redis 只填 `REDIS_PASSWORD`**：编排用它同时设置 redis 容器的 `--requirepass` 和 backend 的  
   `REDIS_URL=redis://:<REDIS_PASSWORD>@redis:6379`，两端同源必然一致。注意 `--env-file` 只提供  
   `${VAR}` 插值、**不会把 env 的键注入容器**，所以在这里单独设 `REDIS_URL` 是无效的（实测会被  
   编排里显式的 `environment.REDIS_URL` 覆盖）。日后接阿里云 Redis 要改三处：env 里设 `REDIS_URL`、  
   删掉编排中 backend 的 `REDIS_URL` 覆盖行、删掉 `redis` 服务与 `depends_on.redis`；应用代码零改动。

---

## 5. 阿里云侧配置

### 5.1 RDS MySQL

1. 控制台 → RDS 实例 → **数据库管理**：创建 `leixin_v2`，**必须显式指定**  
   `CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`。  
   ⚠️ 该 RDS 实例的**服务端默认是 utf8mb3**，若只填 `utf8mb4` 而不指定排序规则、  
   或让库继承默认值，库级对象会与迁移基线（逐表声明 `utf8mb4_unicode_ci`）不一致。  
   等价 SQL：`CREATE DATABASE IF NOT EXISTS leixin_v2 CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`
2. **账号管理**：确认账号拥有该库的 `CREATE / ALTER / INDEX / REFERENCES / SELECT / INSERT / UPDATE / DELETE`。  
   `entrypoint.sh` 会执行 `prisma migrate deploy` 建 87 张表，权限不足会直接启动失败。
3. **白名单**：把 ECS 的**内网 IP** 加入白名单（默认拒绝所有，这是最常见的连不上原因）。  
   若 ECS 与 RDS 不在同一 VPC，需要走外网地址并把 ECS 公网 IP 加白名单。  
   ⚠️ 一个 RDS 实例上可能同时有多个项目的库，建库/授权时**别选错库**。
4. **自动备份**：开启并设置保留天数 ≥7 天。回滚依赖它，因为迁移没有 down 脚本（ADR-0017）。

### 5.2 OSS

1. Bucket 权限设为**私有**，不要公共读（文件读取统一走后端 `/api/v1/files/serve`，由后端 SDK 带凭据读）。
2. RAM 子账号最小权限：仅授权该 bucket 的 `oss:PutObject`、`oss:GetObject`。  
   注意当前代码上传和**读取**都走 SDK，只给写权限会导致附件/Logo 预览 403。
3. 开启**版本控制**（防误删）+ 生命周期规则（可选）。
4. `OSS_BUCKET` 填控制台「概览」页的 Bucket 名称，不是 Bucket 域名。
5. 确认 `OSS_ENDPOINT` 网络可达：在服务器执行  
   `nc -zv <endpoint> 443`（或 `curl -I https://<bucket>.<endpoint>`，私有 bucket 返回 403 也算通）。  
   默认外网 endpoint 已在部署前实测 put/get/delete 全链路通过；**若改用内网域名必须先在 ECS 上验通**，  
   内网域名在非北京 VPC 下会解析到 `100.x` 段并直接超时。

> OSS 目录说明：系统写入路径固定为 `uploads/<bizType>/<文件名>`，业务目录只有  
> `common / contract / reimbursement / system / knowledge`。Bucket 里若存在  
> `avatar/`、`id_cards/`、`leixi-system/` 等旧目录，**不是当前系统生成的**，  
> 删除前先确认 RDS 里是否有数据引用，建议先开版本控制再逐个清理。

---

## 6. 启动应用栈

### 6.1 推荐方式：命令行启动 + 1Panel 管外层

理由：`build.context: .` 需要源码就在编排目录、且 `${...}` 变量要正确注入；  
命令行方式最可控，1Panel 依然能直接在「容器」里看到并管理这些容器。

```bash
cd /opt/leixi

# 校验配置能被正确解析（不打印全部内容，避免泄露密钥）
docker compose -f docker-compose.prod.yml --env-file .env.production config -q && echo OK

# 首次启动：先确认 .env.production 里 SEED_ON_BOOT=true
# 构建分两步串行执行，不要用 up -d --build 并行构建（4G 机器会 OOM，见步骤 5）
docker compose -f docker-compose.prod.yml --env-file .env.production build backend
docker compose -f docker-compose.prod.yml --env-file .env.production build frontend
docker compose -f docker-compose.prod.yml --env-file .env.production up -d

# 观察启动链：迁移 → 种子 → 服务
docker compose -f docker-compose.prod.yml --env-file .env.production logs -f backend
```

启动链（`backend/entrypoint.sh`，任一步失败容器不启动）：

1. `prisma migrate deploy` —— 空库由 `0_init` 基线一次性建表；既有库走 P3005 基线标记分支。
2. `SEED_ON_BOOT=true` 时执行种子（配合 `SEED_DEMO=false` 只灌权限点/角色/admin/默认部门/13 条默认审批流程）。
3. `node --require ts-node/register src/main.ts` 启动服务（不能用 tsx，装饰器元数据会丢）。

看到「数据库迁移完成」+ 种子执行完成后：

```bash
# 把 SEED_ON_BOOT 改回 false（下次 up -d 重建容器时生效；docker restart 不生效）
sed -i 's/^SEED_ON_BOOT=true/SEED_ON_BOOT=false/' .env.production

# 本机验收
curl -I http://127.0.0.1:8088/api/v1/health
curl -s  http://127.0.0.1:8088/api/v1/health
```

`depends_on` 会等 redis / backend / frontend 依次 healthy，nginx 最后起，首次构建约几分钟。

### 6.2 想完全在 1Panel 里点按钮（可选）

左侧「容器」→「编排」→「创建编排」：

- 名称填 `leixi`（多客户时填对应 `STACK_NAME`）；
- 把 `docker-compose.prod.yml` 的**内容**粘贴进编辑框；
- 在「环境变量」里逐项填入 `.env.production` 的键值（或把 `.env.production` 复制成该编排  
  目录下的 `.env`，compose 会自动加载）；
- 编排目录通常在 `/opt/1panel/docker/compose/<名称>/`，**源码必须在这个目录里**，  
  否则 `build.context: .` 找不到 Dockerfile；
- 点「启动 / 重建」。

> 面板编排会重写 `docker-compose.yml`，改配置后注意在面板里同步编辑，别只改磁盘文件。

### 6.3 构建失败排查

| 现象                                        | 原因                                                                                 |
| ----------------------------------------- | ---------------------------------------------------------------------------------- |
| `failed to solve: ... --mount=type=cache` | Docker Compose v1 或 BuildKit 未开，装 docker-ce + compose-plugin v2                    |
| 日志末尾 `Killed`，`exit code 137`             | **内核 OOM killer**，不是代码错。`next build` 类型检查阶段峰值 ~2.4G；见步骤 1.1 加 swap + 串行构建        |
| `Failed to patch lockfile` / `reading 'os'` | 构建上下文里混进了 `frontend/package-lock.json`，Next 会联网补 swc 依赖。`.dockerignore` 已排除，属历史残留，不影响构建 |
| `pnpm` 报 `ERR_PNPM_IGNORED_BUILDS`        | 构建白名单需在 `pnpm-workspace.yaml` 的 `allowBuilds`（pnpm 11 已废弃 `onlyBuiltDependencies`） |
| nginx 502 / 健康检查一直不通过                     | `PORT` 没传 4001（main.ts 兜底 3001），或 backend 迁移失败                                     |
| `pnpm install` 卡住或反复超时                    | 构建走 `registry.npmmirror.com`；`--fetch-timeout` 等调优参数必须写成 CLI 参数，pnpm 11 不读 `npm_config_*` |

**镜像预构建（内存长期方案）**：现场编译本质是在生产机上跑一次前端构建，4G 机器每次发版都要赌  
内存。更稳的做法是本地或 CI 构建、推阿里云 ACR，服务器只拉镜像：

```bash
# 本地/CI（架构必须是 linux/amd64，与 ECS 一致）
docker buildx build --platform linux/amd64 -f backend/Dockerfile  -t registry.cn-beijing.aliyuncs.com/<ns>/leixi-backend:<tag>  --push .
docker buildx build --platform linux/amd64 -f frontend/Dockerfile -t registry.cn-beijing.aliyuncs.com/<ns>/leixi-frontend:<tag> --push .

# 服务器：把编排里的 build: 段替换成 image:，之后发版只需
docker compose -f docker-compose.prod.yml --env-file .env.production pull
docker compose -f docker-compose.prod.yml --env-file .env.production up -d
```


---

## 7. 1Panel「网站」：反向代理 + HTTPS

### 7.1 创建反代站点

左侧「网站」→「创建网站」：

- **类型**：反向代理
- **主域名**：`www.leixidianshang.com`（如需裸域，额外加 `leixidianshang.com`）
- **代理地址**：见下方"⚠️ 关键" —— **不要无脑填 `127.0.0.1:8088`**
- **端口**：80，暂不勾 HTTPS

> ⚠️ **关键坑（90% 的人栽在这）**：1Panel 的 OpenResty 自己也是一个 Docker 容器，  
> 在它内部 `127.0.0.1` 指向的是 **OpenResty 容器自己**，不是宿主机，直接填会 502。  
> 按下面顺序试，用「网站 → 配置文件」保存后访问验证：
>
> 1. 宿主机**内网 IP**：`http://<ECS内网IP>:8088`（最稳，可用 `hostname -I` 查）；
> 2. Docker 默认网关：`http://172.17.0.1:8088`（`ip addr show docker0` 查看）；
> 3. 若 1Panel 用的是独立网络，用该网络网关地址。
>
> 验证方法（在 1Panel「主机 → 终端」）：
>
> ```bash
> docker ps | grep -i openresty          # 找到 OpenResty 容器名
> docker exec -it <openresty容器名> sh -c "wget -qO- http://<候选地址>:8088/api/v1/health"
> ```
>
> 哪个能返回健康响应就用哪个。宿主机上 `curl 127.0.0.1:8088` 能通**不能**证明容器里也能通。

### 7.2 修改反代配置（**必做**，三个坑一次解决）

站点 →「配置文件」，1Panel 的反向代理配置一般在  
`/opt/1panel/www/sites/<域名>/proxy/root.conf`（也可在「文件」管理里逐层进入该目录编辑）。  
找到 `location ^~ / { ... }` 块，确保内容包含以下指令：

```nginx
location ^~ / {
    proxy_pass http://<上一步验证可用的地址>:8088;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header REMOTE-HOST $remote_addr;

    # ① Socket.IO 实时推送（不加会页面能开但实时通知收不到）
    #    路径是 /socket.io/ —— `/ws` 只是 Socket.IO 的命名空间，不是 HTTP 路径
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_buffering off;
    proxy_read_timeout 600s;
    proxy_send_timeout 600s;

    # ② 外层上传限制：内层 nginx 是 20m，后端 multipart 上限 200MB，
    #    外层默认值过小会导致上传附件 413
    client_max_body_size 20m;
}

# ③ 指标端点禁止公网访问。
#    内层 nginx 的 /metrics 白名单按 $remote_addr 放行私网段，套了外层反代后
#    $remote_addr 变成 OpenResty 容器 IP（正好命中 172.16.0.0/12 白名单），
#    指标会被公网读到。必须在外层单独收口。
location = /metrics {
    deny all;
}

# ④ 考勤机 Push 端点：无考勤机就直接拒绝；有则只放行考勤机网段
location ^~ /iclock/ {
    # allow <考勤机网段，如 192.168.1.0/24>;
    deny all;
}
```

确认是 `location ^~ /`（前缀匹配后不再走静态资源正则），否则带后缀的 API 路径可能被  
静态规则截走。改完重载 OpenResty（面板站点里点保存 / 「重载」）。


> 如果业务要上传 >20m 的附件，需**同时**改 `docker/nginx.local.conf` 的  
> `client_max_body_size` 和上面外层的这个值。

### 7.3 申请 SSL 并强制 HTTPS

站点 →「HTTPS」*→「Let's Encrypt」→ 选 HTTP 验证 → 申请证书* → 开启**强制 HTTPS**。

前置条件：域名 A 记录已生效、80 端口在防火墙和云安全组都已放行、备案通过。  
证书由 1Panel 自动续期。

> `NODE_ENV=production` 时登录 cookie 带 `; Secure`，**必须走 HTTPS**，  
> 用 `http://域名` 或 `IP:8088` 访问会出现"登录没反应/反复回登录页"。

### 7.4 防火墙与安全组

- 1Panel「主机」→「防火墙」：放行 **80、443**。
- 云厂商控制台「安全组」：同样放行 80、443。
- **不要**放行 8088（内层 nginx）、6379（Redis）、3306；  
  Redis 未授权访问是经典入侵入口，6379 绝不能暴露公网。
- 可选加固：把编排的端口映射改成 `127.0.0.1:${WEB_PORT:-8088}:80`。  
  ⚠️ 但这样 OpenResty 容器就访问不到了，需先确认 7.1 选的是宿主机可达地址；  
  两者要一起调整，改完务必重新验证。
- 若启用了 `ufw`，注意它会默认拒绝其他入站端口，别把已有服务一起挡掉。
- **排查期临时放行过 8088 的，上线后必须收回。** 典型过程：为了用 `IP:8088` 看页面，  
  在安全组开了 `8088/TCP 0.0.0.0/0`，验完 HTTPS 就忘了关，等于把内层 nginx 直接暴露公网。  
  收回后自检（应全部超时）：
  ```bash
  curl -m 5 -I http://<公网IP>:8088/     # 期望超时，而不是 200
  ```
  注意：`8088` 的可用性判断不能只看「浏览器能不能打开」，要用上面的 `curl` 从**外网**测。

---

## 8. 验收清单（逐项实测）

| #  | 检查                                            | 期望                                                      |
| -- | --------------------------------------------- | ------------------------------------------------------- |
| 1  | `curl -s http://127.0.0.1:8088/api/v1/health` | 健康响应                                                    |
| 2  | 浏览器打开 `https://www.leixidianshang.com`        | 登录页，证书有效，地址栏是锁                                          |
| 3  | 用 `admin / 123456` 登录                         | 登录成功进首页（**立刻改掉默认密码**）                                   |
| 4  | 浏览器 F12 → Application → Cookies               | `access_token` 带 `HttpOnly` + `Secure` + `SameSite=Lax` |
| 5  | 实时通知 / WebSocket                              | F12 → Network 里有 `socket.io/?EIO=4&transport=websocket` 且状态 **101**；用两个账号走一次审批，审批人**不刷新页面**就能弹提示（验证 7.2 ①） |
| 6  | 上传一张报销发票附件                                    | OSS 的 `uploads/reimbursement/` 出现新文件，前端能预览/下载           |
| 7  | 系统设置上传 Logo                                   | 登录页正常显示（后端走 OSS SDK 读取）                                 |
| 8  | 上传一个 15MB 文件                                  | 不报 413（验证 7.2 ②）                                        |
| 9  | 外网访问 `https://域名/metrics`                     | **403**（验证 7.2 ③）                                       |
| 10 | `docker compose ... ps`                       | 4 个容器 healthy                                           |

---

## 9. 备份与日常运维

### 9.1 备份（不可重建的数据才是重点）

| 对象       | 方式                                                                                |
| -------- | --------------------------------------------------------------------------------- |
| RDS 业务数据 | 阿里云 RDS 自动备份（≥7 天），重大变更前手动 `mysqldump` 一份                                         |
| OSS 附件   | Bucket 版本控制；重要客户可开跨区域复制                                                           |
| 部署配置     | 1Panel「计划任务」定期打包 `/opt/leixi/docker-compose.prod.yml`、`.env.production`、站点配置到异地存储 |
| 服务器      | ECS 云盘快照                                                                          |

> Redis 里只有可重建的 session/缓存/限流计数，代码有进程内兜底，不必单独备份。  
> 迁移没有 down 脚本，**回滚依赖事前 mysqldump**（ADR-0017）。

### 9.2 发版

> 快捷方式（服务器没装 pnpm 时用下方原始命令）：`pnpm prod:deploy` = pull + 串行构建 + up -d；
> 分步用 `pnpm prod:build:frontend` / `pnpm prod:build:backend` / `pnpm prod:up`。

```bash
cd /opt/leixi
git pull

# 串行构建，避免两个 Node 编译进程并发把内存打满（见步骤 5）
docker compose -f docker-compose.prod.yml --env-file .env.production build backend
docker compose -f docker-compose.prod.yml --env-file .env.production build frontend

docker compose -f docker-compose.prod.yml --env-file .env.production up -d
docker compose -f docker-compose.prod.yml --env-file .env.production logs -f backend
```

`up -d` 会自动执行 `migrate deploy`。redis 服务配置未变时 compose 不会重建它，  
不会把在线用户的登录态清掉。

> 只改了前端时，`build backend` 那一步会命中缓存、几乎瞬间结束，不必刻意跳过。

> **加速小改发版**：依赖安装层始终走 pnpm store 缓存（不重装）；前端 `next build`  
> 与后端 `tsc` 均挂了 BuildKit 增量编译缓存（`.next/cache` / tsbuildinfo），  
> 只改源码的重复构建走增量，比全量快一半以上。改哪边就只构建哪边：  
> 改前端 `pnpm prod:build:frontend && pnpm prod:up`；改后端 `pnpm prod:build:backend && pnpm prod:up`。  
> 注意：改了 `package.json` / `pnpm-lock.yaml` / Dockerfile 本身，增量缓存会自然失效回退全量，属正常。


### 9.3 改了 env 之后

改 `.env.production` 不会自动作用于已运行的容器，需要重建受影响服务：

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --force-recreate backend
```

### 9.4 看日志 / 状态

- 命令行：`docker compose -f docker-compose.prod.yml --env-file .env.production logs -f backend`
- 1Panel：「容器」→ 选中容器 →「日志」；「主机」→「监控」看资源曲线。

---

## 10. 复制部署下一家公司（多客户）

每客户一套**完整独立栈**：独立 redis 容器、独立 RDS 库、独立 OSS bucket、独立密钥、独立端口。  
不共享 Redis、不共享 `JWT_SECRET`（物理隔离，不靠配置约定）。

```bash
cp -a /opt/leixi /opt/leixi-b       # 或用 git clone 新目录
cd /opt/leixi-b
# 编辑 .env.production，逐项重填（见下）
# 同样串行构建，避免与 A 客户同时在跑的容器抢内存
docker compose -f docker-compose.prod.yml --env-file .env.production build backend
docker compose -f docker-compose.prod.yml --env-file .env.production build frontend
docker compose -f docker-compose.prod.yml --env-file .env.production up -d
```

**每客户必改 8 项**：

| 变量                                                    | 客户 A                             | 客户 B             |
| ----------------------------------------------------- | -------------------------------- | ---------------- |
| `STACK_NAME`                                          | `leixi`                          | `leixi-b`        |
| `WEB_PORT`                                            | `8088`                           | `8089`           |
| `DATABASE_URL`                                        | A 的 RDS 库                        | B 的 RDS 库        |
| `JWT_SECRET`                                          | 独立随机                             | **必须重新生成**       |
| `PREVIEW_SECRET`                                      | 独立随机                             | **必须重新生成**       |
| `REDIS_PASSWORD`                                      | 独立随机                             | 重新生成             |
| `REDIS_KEY_PREFIX`                                    | `leixi-prod:`                    | `leixi-b-prod:`  |
| `CORS_ORIGIN`                                         | `https://www.leixidianshang.com` | B 的域名            |
| `OSS_BUCKET` / `OSS_ACCESS_KEY` / `OSS_ACCESS_SECRET` | A 的 bucket + RAM                 | B 的 bucket + RAM |

然后：1Panel「网站」再建一个反向代理站点，指向 `http://<宿主可达地址>:8089`，  
按第 7.2 节同样补 WebSocket / 上传大小 / `/metrics` 收口，再申请该域名的 SSL。

容器名已用 `${STACK_NAME}` 参数化（`leixi-b-backend` 等），命名卷和网络随 compose  
项目名自动隔离，不会互相覆盖。

| 实例    | STACK_NAME | WEB_PORT | 1Panel 反代目标   |
| ----- | ---------- | -------- | ------------- |
| 雷犀 A  | `leixi`    | 8088     | `<宿主地址>:8088` |
| 雷犀 B  | `leixi-b`  | 8089     | `<宿主地址>:8089` |
| 另一个项目 | `projx`    | 8090     | `<宿主地址>:8090` |

> 客户数超过 ~10 家时，应转向真正的 SaaS 化（单实例 + `tenant_id` 行级隔离），  
> 那时才考虑把缓存层集中到阿里云托管 Redis。属产品架构改造，不在本手册范围。

---

## 11. 故障排查速查表

| 现象                                 | 最可能原因                                           | 处理                                                                                               |
| ---------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 站点 502                             | 代理地址填了 `127.0.0.1` 但 OpenResty 在容器里             | 按 7.1 换宿主机内网 IP / docker0 网关                                                                     |
| 登录没反应、反复回登录页                       | 用了 HTTP；`NODE_ENV=production` cookie 带 `Secure` | 强制 HTTPS，检查 `CORS_ORIGIN` 协议                                                                     |
| `Access denied for user`           | RDS 密码里的 `%` 没写成 `%25`，或白名单没放 ECS IP            | 修 `DATABASE_URL` + RDS 白名单                                                                       |
| `migrate deploy` 建表失败              | RDS 账号缺 DDL 权限 / 库不存在                           | 授权 + 建 `leixin_v2`                                                                               |
| 启动日志出现 P3005 后退出                   | 非空库但无迁移历史                                       | `entrypoint.sh` 会自动 `migrate resolve --applied 0_init` 后重试；`_prisma_migrations` 已存在时不要手工 resolve |
| 附件上传成功但预览 404/403                  | RAM 子账号缺 `GetObject`；或 `OSS_ENDPOINT` 内网不通      | 补权限 / 改外网 endpoint                                                                               |
| 页面能开、实时通知不工作                       | 内层 nginx 只反代了 `/ws/`（那是命名空间，握手走 `/socket.io/`）；或外层缺升级头 | 内层加 `location /socket.io/`（附录 B），外层按 7.2 ① |
| 实时通知只在开发环境有效、域名上收不到            | 开发直连 4001 不经过 nginx，问题被掩盖                     | F12 Network 看 `socket.io/?EIO=4` 是否 101；404 即内层路径没配对                                              |
| 上传大文件 413                          | 外层/内层 `client_max_body_size` 过小                 | 7.2 ② 两处一起改                                                                                      |
| `/metrics` 公网能访问                   | 外层没单独 deny                                      | 7.2 ③                                                                                            |
| 前台 502、backend 起不来                 | `PORT` 不是 4001                                  | 编排已显式传 4001，检查是否被 env 覆盖                                                                         |
| 登录 IP 限流"一个人试错全公司被锁"               | 反代后后端 `req.ip` 是代理容器 IP                         | 见 11.2 已知限制                                                                                      |
| 外网打不开 `http://<IP>:8088`，服务器内 `curl` 却通 | 安全组/防火墙没放行，或根本没监听                       | 见 11.1 三层定位                                                                                      |
| `IP:8088` 能开登录页、登录没反应              | HTTP 下 `Secure` cookie 不回传，属预期行为                | 走 HTTPS 域名（步骤 7），不要改代码                                                                         |
| 构建日志 `Killed` / `exit code 137`    | 内存不足被 OOM killer 杀掉                            | 步骤 1.1 加 swap + 步骤 5 串行构建                                                                         |
| OSS 里出现 `test-connection.txt` 等旧目录 | 历史遗留，非当前系统生成                                    | 先开版本控制，核对 RDS 引用后再清                                                                              |

### 11.1 `8088` 不通的三层定位

外网打不开时不要先怀疑 nginx 配置，按「本机 → 端口映射 → 网络放行」自下而上排：

```bash
cd /opt/leixi

# ① 容器是否在跑、nginx 是否 healthy
docker compose -f docker-compose.prod.yml --env-file .env.production ps

# ② 端口映射是否真是 8088（WEB_PORT 可能被改成别的值）
docker compose -f docker-compose.prod.yml --env-file .env.production port nginx 80

# ③ 宿主机能不能访问（绕过公网）
curl -I http://127.0.0.1:8088/
```

对号入座：

| ③ 的结果 | 结论 | 处理 |
| --- | --- | --- |
| 有响应（200/302/502） | 栈是好的，问题在网络层 | 阿里云安全组入方向放行 `8088/TCP`（仅排查期）+ 1Panel 防火墙；验完收回 |
| 连接被拒 / 无响应，且 ① 里 nginx 不是 `healthy` | 容器没起来 | 回步骤 5 看构建与启动链日志 |
| ② 输出的不是 `0.0.0.0:8088` | `WEB_PORT` 不是 8088 | 改 `.env.production` 后 `up -d --force-recreate nginx` |

> 云厂商安全组对未放行端口是 **DROP**（超时），不是 REJECT（连接被拒）。所以「浏览器一直转圈  
> 最后超时」几乎一定是放行问题；「立刻提示无法连接」更可能是本机没监听。


### 11.2 已知限制（上线后建议修复）

|   |   |   |
| - | - | - |

- **IP 维度限流 / 操作日志 IP**：`auth.controller.ts` 取 `req.ip || x-forwarded-for`，  
  而 `main.ts` 用 `new FastifyAdapter()` **未开启 `trustProxy`**。套了两层反代后  
  `req.ip` 是内层 nginx 容器 IP，所有用户被算成同一 IP，20 次/15 分钟的 IP 阈值由全体共享。  
  **用户名维度限流（5 次/15 分钟）不受影响，仍有效**，登录功能不受影响。  
  建议后续改动：`FastifyAdapter({ trustProxy: 2 })`（跳过两跳代理取真实客户端 IP），  
  并补一条单测断言从 `X-Forwarded-For` 解析出的 IP 正确。改前请确认外层反代的  
  `X-Forwarded-For` 是 `$proxy_add_x_forwarded_for`（追加而非覆盖），避免伪造绕过。
- **`/iclock/` 考勤机端点**：内层 nginx 注释里预留了 IP 白名单但未启用，本文档 7.2 ④  
  在外层收口；若考勤机走公网访问，需按实际网段精确放行。

---

## 12. 回滚与应急

1. **变更前备份**：`mysqldump` 一份 RDS 库 + OSS 开版本控制 + ECS 快照。
2. **应用回滚**：`git checkout <上一个提交>` 后按步骤 5 串行重建（`build backend` → `build frontend` → `up -d`）；  
   注意迁移是单向的，**代码回退不等于数据库结构回退**，必要时用备份恢复库。
3. **站点回滚**：1Panel「网站」停用该反代站点，或把代理地址临时指回旧栈端口。
4. **紧急只读**：先把 `/api/v1/files/upload`、`/iclock/` 在外层 deny，保留查询能力再排查。

---

## 附录 A：环境变量全表

| 变量                                                                                    | 必填 | 说明                                        |
| ------------------------------------------------------------------------------------- | -- | ----------------------------------------- |
| `NODE_ENV`                                                                            | 是  | `production`（决定 cookie Secure、关闭 Swagger） |
| `PORT`                                                                                | 是  | `4001`，编排已显式传入                            |
| `STACK_NAME`                                                                          | 是  | 容器名前缀，同机多套必须唯一                            |
| `WEB_PORT`                                                                            | 是  | nginx 宿主端口，同机多套必须唯一                       |
| `SEED_ON_BOOT`                                                                        | 是  | 首次 `true`，之后恒 `false`                     |
| `SEED_DEMO`                                                                           | 是  | 生产恒 `false`                               |
| `JWT_SECRET`                                                                          | 是  | ≥32 位，每客户唯一（Zod 强制 ≥32 位）                 |
| `JWT_EXPIRES_IN`                                                                      | 否  | 默认 `8h`                                   |
| `PREVIEW_SECRET`                                                                      | 是  | ≥16 位，每客户唯一                               |
| `CORS_ORIGIN`                                                                         | 是  | 完整 https 域名，逗号分隔多个                        |
| `DATABASE_URL`                                                                        | 是  | `mysql://`，特殊字符需 URL 编码                   |
| `REDIS_PASSWORD`                                                                      | 是  | 本栈 Redis 容器密码                             |
| `REDIS_KEY_PREFIX`                                                                    | 否  | 默认 `leixi:`，共享 Redis 时必须每客户唯一             |
| `FILE_STORAGE`                                                                        | 是  | 生产 `oss`                                  |
| `OSS_REGION` / `OSS_BUCKET` / `OSS_ACCESS_KEY` / `OSS_ACCESS_SECRET` / `OSS_ENDPOINT` | 是  | OSS 五项                                    |
| `API_PROXY_TARGET`                                                                    | 否  | 编排内固定 `http://backend:4001`               |

## 附录 B：端口与路径对照

| 端口                 | 位置               | 是否对公网         |
| ------------------ | ---------------- | ------------- |
| 80 / 443           | 1Panel OpenResty | **是**（唯一对外入口） |
| 8088（或 `WEB_PORT`） | 内层 leixi-nginx   | 否，仅宿主/容器网络可达  |
| 4001               | backend          | 否             |
| 4000               | frontend         | 否             |
| 6379               | redis            | 否，**绝不**暴露公网  |
| 3306               | 阿里云 RDS          | 仅 ECS 内网白名单   |

| 路径            | 内层 nginx 转发                                  |
| ------------- | -------------------------------------------- |
| `/api/v1/`    | `backend:4001`（带限流 `burst=20`）               |
| `/socket.io/` | `backend:4001`（Socket.IO 握手 / WebSocket 升级）   |
| `/iclock/`    | `backend:4001`（考勤机 Push，外层需收口）               |
| `/metrics`    | `backend:4001/api/v1/metrics`（外层必须 deny all） |
| `/`           | `frontend:4000`                              |

---

## 附录 C：相关决策与配置来源

- `docker-compose.prod.yml` —— 生产编排（不启本地 mysql、直连 RDS、FILE_STORAGE=oss）
- `docker/nginx.local.conf` —— 内层按路径反代 + 安全头 + 限流
- `backend/entrypoint.sh` —— 启动链（migrate deploy → 可选种子 → 服务）
- `.env.production.example` —— 变量模板（真实值只在服务器 `.env.production`）
- `docs/adr/0017-migration-baseline-and-boot-chain.md` —— 迁移基线与回滚约定
- `docs/adr/0020-workflow-business-binding.md` —— 审批流程业务绑定
- `backend/scripts/company-attendance/` —— 公司考勤 Excel 抽取与一次性导入脚本
- `backend/scripts/run-e2e.js` / `backend/tests/e2e-global-setup.js` —— e2e 独立测试库运行与防误连守卫（禁止在生产库运行 e2e）

---

## 11. 上线前预检与运维保障

### 11.1 生产上线预检

在服务器项目根目录执行（不连接数据库、不输出密钥明文）：

```bash
npm run prod:preflight
```

会检查：
- `.env.production` 是否存在，`NODE_ENV=production`
- `JWT_SECRET` / `PREVIEW_SECRET` 是否至少 32 位且不是占位值
- `DATABASE_URL` 是否为 `mysql://` 且不指向 `localhost`
- `REDIS_PASSWORD` 是否已配置且至少 8 位
- `SEED_DEMO=false`（禁止生产注入演示数据）
- `SEED_ON_BOOT=true` 会给出提醒：仅首次空库初始化可临时开启，初始化后必须改回 `false`
- `FILE_STORAGE=oss` 时 OSS 五项配置是否齐全
- `CORS_ORIGIN` 是否为正式域名
- `docker-compose.prod.yml` 是否已上传

存在阻塞项时退出码为 1，修复后再执行部署。

### 11.2 健康检查与监控指标

后端已提供：
- `GET /api/v1/live`：进程存活
- `GET /api/v1/ready` / `GET /api/v1/health`：数据库与 Redis 连通性，异常时返回 503
- `GET /api/v1/metrics`：Prometheus 指标（HTTP 请求量/耗时、分布式锁获取、缓存命中、Node 进程指标）

建议：
- Nginx 只允许内网/监控系统访问 `/api/v1/metrics`，不要直接暴露公网
- 监控系统对 `/api/v1/ready` 做 30 秒探活，连续失败告警
- 至少配置：接口 5xx 比例、P95 响应时间、MySQL/Redis 连接失败、磁盘使用率、证书到期提醒

### 11.2.1 错误监控与告警（企业微信/钉钉机器人）

后端已内置告警服务：所有接口 5xx 异常、未捕获异常（`unhandledRejection` / `uncaughtException`）都会尝试推送告警，未配置时静默跳过，不影响业务。

在 `.env.production` 中配置（企业微信或钉钉群机器人「自定义机器人」Webhook）：

```bash
# 企业微信群机器人（URL 含 qyapi.weixin.qq.com 时自动识别为 wecom）
ALERT_WEBHOOK_URL=https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=<你的key>
# 或钉钉群机器人（URL 含 oapi.dingtalk.com 时自动识别为 dingtalk）
# ALERT_WEBHOOK_URL=https://oapi.dingtalk.com/robot/send?access_token=<你的token>
# 通用 JSON Webhook（可选显式指定类型）
# ALERT_WEBHOOK_TYPE=generic
# 同类告警冷却秒数，默认 60，避免异常风暴刷屏
ALERT_COOLDOWN_SECONDS=60
```

告警内容包含：北京时间、请求方法/路径、HTTP 状态、错误信息与堆栈摘要。

补充能力：
- **邮件兜底**：配置 `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` 与 `ALERT_EMAIL_TO`（多个收件人用英文逗号分隔）后，Webhook 未配置或发送失败时自动改用 SMTP 邮件发送告警。
- **定时任务失败告警**：所有通过 `runWithCronLock` 执行的定时任务异常会自动推送「定时任务执行失败」告警（含任务名与堆栈摘要）。
- **健康检查自监控**：后端每分钟探测数据库与 Redis，连续 3 次失败推送「健康检查异常」，恢复后推送「健康检查已恢复」。

### 11.2.2 存量数据迁移（随机工号 + 员工账号）

老版本升级时，用仓库内迁移脚本把旧工号（如 `LX0001`）重新生成为随机工号并同步 `PunchLog.employeeNo`，同时为未开通账号的在职员工批量创建账号（姓名登录名、重名数字后缀、随机初始密码、首次登录强制改密），并导出带水印的账号清单：

```bash
cd backend
# 先 dry-run 预览将变更的数量
npx dotenv -e ../.env.production -- npx tsx scripts/company-attendance/migrate-employee-accounts.ts
# 确认后落库
npx dotenv -e ../.env.production -- npx tsx scripts/company-attendance/migrate-employee-accounts.ts --apply
```

脚本可重复执行：已是新格式的工号默认跳过（`--force` 可强制重生成），已有登录账号的员工自动跳过；账号清单默认输出到 `backend/exports/`，请线下发放后妥善保管。

### 11.3 定时任务多实例防重入

所有定时任务（考勤日报重算、打卡同步、假期额度初始化/结转、数据清理、审批补偿、审批超时提醒）均已接入 Redis 分布式锁：

- 同一任务同一时刻只允许一个实例执行
- 拿不到锁的实例直接跳过本次，不排队、不堆积
- 单实例或 Redis 不可用时退化为进程内执行

### 11.4 导出保护

公司考勤报表导出单次最大时间跨度为 **92 天**，超出会返回参数错误，请分段导出，避免整年导出占用过多内存。

### 11.5 备份与恢复建议

- RDS：开启自动备份 + binlog，保留至少 7 天；上线前手动创建一次快照
- 自建/本地 MySQL：使用 `scripts/backup-db.sh` 每日逻辑备份（gzip，默认保留 14 天），在 1Panel「计划任务」或 crontab 中每天 02:30 执行：

```bash
# 服务器 crontab -e 添加（需要已安装 mysql-client；脚本从 .env.production 读取 DATABASE_URL）
30 2 * * * cd /opt/leixi && bash scripts/backup-db.sh >> /var/log/leixi-backup.log 2>&1
```

  备份文件默认落在 `/opt/leixi/backups/`（已在 `.gitignore` 忽略），脚本会校验非空与 gzip 完整性；建议再同步到 OSS 或开启服务器快照。  
  如需自动同步异地，可在执行环境配置 `BACKUP_SYNC_CMD`（脚本会把刚生成的备份路径放进 `BACKUP_FILE`）：

```bash
BACKUP_SYNC_CMD='ossutil cp "$BACKUP_FILE" oss://your-bucket/leixi-backups/' \
  bash scripts/backup-db.sh
```

  也可在 1Panel「计划任务 → 备份数据库」直接配置同等备份；恢复前先用 `gunzip -c xxx.sql.gz | mysql ...` 在测试库验证。
- OSS：开启版本控制或跨区域备份
- Redis：生产开启 AOF/RDB 持久化；Redis 仅作缓存与锁，不作为唯一数据源
- 每次发布前记录当前镜像版本，保留可回滚的上一个版本

### 11.6 账号与登录安全基线

- 员工账号登录名 = 员工姓名（重名自动加数字后缀，如 `于虹玉1`/`于虹玉2`），同时支持使用随机工号登录（4 位大写字母 + 4 位数字，排除 `I/O/0/1`）
- 初始密码随机生成，HR 导出账号清单线下发放；首次登录强制修改密码（`mustChangePassword`）
- 管理员可在「系统管理 → 用户管理」重置密码；员工忘记密码由管理员重置后再次触发强制改密
- 登录失败限制与账号锁定由后端 `LoginRateLimitService` 控制，操作审计由 `OperationLogInterceptor` 全局记录
- 居家/异地办公授权由管理员/HR 在「考勤 → 打卡设置 → 居家/异地办公」设置，授权期间允许围栏外打卡并标记办公类型，正常计入出勤、不计入外勤/出差
- 敏感导出（考勤报表、员工名单、工资条、账号清单等）统一带导出水印：导出人姓名/工号 + 导出时间 + 内部资料
