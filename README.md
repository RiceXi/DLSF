# DLSF Ubuntu/Linux 后台版

DLS Fucker 的 Ubuntu/Linux 移植版本，基于 [Ltfjx/DLSF](https://github.com/Ltfjx/DLSF)，维护仓库为 [RiceXi/DLSF](https://github.com/RiceXi/DLSF)。

> 悩めど悩めど答えは得られず、  
> ならば咲かせよ刹那に飾る花。

![](/pics/1.webp)

## Linux 版本特性

- **后端常驻抢课轮询**：轮询运行在 Node.js 服务进程内，不需要浏览器保持打开。
- **7x24 systemd 守护**：进程异常退出后自动重启，状态文件跨重启恢复。
- **自动重登录**：教务会话失效时自动重新执行 CAS 登录；并发任务共享一次登录请求，并对连续失败做指数退避。
- **会话看门狗**：默认每 2 小时主动调用一次教务 API 验证 Cookie/登录态；失效时自动重登录并再次验证。
- **完整换课逻辑**：目标课程有余量时退旧课、抢新课，目标失败时自动尝试抢回原课程。
- **验证码保护**：检测到验证码后暂停对应目标，避免继续高频请求导致账号风控，可通过接口手动恢复。
- **串行轮询**：每个目标上一次请求完成后再等待间隔，不会像 `setInterval` 一样堆积并发请求。
- **Ubuntu 友好**：默认仅监听 `127.0.0.1`，不自动弹浏览器，路径不依赖启动目录，提供 systemd 单元和安装脚本。
- **安全加固**：状态文件原子写入且权限为 `0600`，密码建议只放在环境变量文件中；已移除网页端远程 `eval` 脚本加载。

## 环境要求

- Ubuntu 22.04/24.04 或更新版本（Debian 系也可使用 systemd 单元）
- Node.js 20 或更新版本
- npm、Git

在 Ubuntu 上安装 Node.js 22：

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl git gnupg
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node --version
```

## 推荐：systemd 7x24 部署

```bash
git clone https://github.com/RiceXi/DLSF.git
cd DLSF
chmod +x deploy/install-ubuntu.sh
sudo ./deploy/install-ubuntu.sh
```

安装脚本会：

1. 将程序安装到 `/opt/dlsf`；
2. 若 Node.js 低于 20，则安装 Node.js 22；
3. 执行 `npm ci --omit=dev`；
4. 创建低权限用户 `dlsf`、数据目录 `/opt/dlsf/data` 和配置文件 `/etc/dlsf/dlsf.env`；
5. 安装并启用 `dlsf.service`。

编辑凭据和轮询参数：

```bash
sudo nano /etc/dlsf/dlsf.env
```

至少填写：

```dotenv
DLSF_USERNAME=你的学号
DLSF_PASSWORD=你的密码
DLSF_POLLING_ENABLED=true
DLSF_INTERVAL_MS=3000
DLSF_CHECK_IF_FULL=true
```

如果密码包含空格、`#` 或引号，请用双引号包住并转义双引号。随后重启：

```bash
sudo systemctl restart dlsf
curl http://127.0.0.1:3000/healthz
journalctl -u dlsf -f
```

### 常态化启动与更新

安装脚本已经执行过 `systemctl enable dlsf`，服务器重启后会自动拉起服务。需要手动检查或控制时使用：

```bash
# 重新加载 systemd 配置（修改 unit 文件后使用）
sudo systemctl daemon-reload

# 设置开机自启并立即启动
sudo systemctl enable dlsf
sudo systemctl start dlsf

# 查看是否已开机自启、是否正在运行
systemctl is-enabled dlsf
systemctl is-active dlsf
sudo systemctl status dlsf --no-pager

# 重启服务或查看实时日志
sudo systemctl restart dlsf
journalctl -u dlsf -f
```

更新已部署服务时，在放有 Git 源码的目录执行：

```bash
cd /path/to/DLSF
git pull --ff-only
sudo ./deploy/install-ubuntu.sh
```

安装脚本会更新 `/opt/dlsf` 中的程序、重新执行 `npm ci` 并重启 `dlsf.service`，同时保留现有 `/etc/dlsf/dlsf.env`、`/opt/dlsf/config.yml` 和 `/opt/dlsf/data/runtime.json`。若首次安装时自定义了目录，则更新时传入同一个变量：

```bash
sudo DLSF_INSTALL_DIR=/your/install/path ./deploy/install-ubuntu.sh
```

### 设置抢课目标

有“不校验人数”需求时把 `DLSF_CHECK_IF_FULL=false`。目标课程可以直接写入 `/opt/dlsf/config.yml`：

```yaml
polling:
  targets:
    - course_code: "课程编号"
      ctt_id: "选课序号"
      swap_from_id: ""
```

修改配置后执行 `sudo systemctl restart dlsf`。

也可以不重启服务，直接调用后端接口：

```bash
curl -X POST http://127.0.0.1:3000/api/dlsf/worker/start \
  -H 'Content-Type: application/json' \
  -d '{
    "intervalMs": 3000,
    "checkIfFull": true,
    "targets": [
      {"courseCode": "课程编号", "cttId": "选课序号", "swapFromId": ""}
    ]
  }'
```

目标会被写入 `/opt/dlsf/data/runtime.json`，服务重启后自动恢复。`swapFromId` 是换老师时的原课程选课序号，不需要换课时留空。

## 手动运行

```bash
git clone https://github.com/RiceXi/DLSF.git
cd DLSF
npm ci --omit=dev
cp config.yml.default config.yml
chmod 600 config.yml

export DLSF_USERNAME='你的学号'
export DLSF_PASSWORD='你的密码'
export DLSF_POLLING_ENABLED=true
npm run start
```

默认访问地址为 `http://127.0.0.1:3000`。

## 配置项

`config.yml` 的主要配置：

```yaml
auto_start_browser: False
log_level: INFO
port: 3000
safe_mode: True

polling:
  enabled: False
  interval_ms: 3000
  check_if_full: True
  auto_resume: True
  request_timeout_ms: 15000
  session_check_interval_ms: 7200000
  state_file: ./data/runtime.json
  username: ""
  password: ""
  targets: []
```

以下环境变量优先级高于 `config.yml`：

| 环境变量 | 说明 | 默认值 |
| --- | --- | --- |
| `DLSF_CONFIG` | 配置文件路径 | `./config.yml` |
| `DLSF_PORT` | HTTP 端口，WebSocket 使用端口 + 1 | `3000` |
| `DLSF_HOST` | 监听地址 | 安全模式为 `127.0.0.1`，否则 `0.0.0.0` |
| `DLSF_SAFE_MODE` | 只允许本机回环地址访问 | `true` |
| `DLSF_AUTO_START_BROWSER` | 启动时自动打开浏览器 | `false` |
| `DLSF_LOG_LEVEL` | 日志等级 | `INFO` |
| `DLSF_POLLING_ENABLED` | 启动后启用后端常驻轮询 | `false` |
| `DLSF_INTERVAL_MS` | 每轮请求间隔（毫秒），范围 100-3600000，最小 0.1 秒 | `3000` |
| `DLSF_CHECK_IF_FULL` | 抢课前检查是否还有余量 | `true` |
| `DLSF_REQUEST_TIMEOUT_MS` | 单次上游请求超时，范围 1000-120000 | `15000` |
| `DLSF_SESSION_CHECK_INTERVAL_MS` | 主动检测登录态/API 可用性的间隔（毫秒），最小 60000，`0` 为关闭 | `7200000`（2 小时） |
| `DLSF_STATE_FILE` | 运行状态文件 | `./data/runtime.json` |
| `DLSF_USERNAME` / `DLSF_PASSWORD` | CAS 自动登录凭据 | 空 |
| `DLSF_ADMIN_TOKEN` | 关闭安全模式后远程管理轮询接口的 Bearer Token | 空 |

兼容旧配置中的拼写 `auto_satart_browser`，新配置建议使用 `auto_start_browser`。端口范围是 `1024-65534`，因为 WebSocket 固定监听 `port + 1`。

轮询间隔最小支持 `100ms`（`0.1` 秒），默认仍为 `3000ms`。`100ms` 属于高频请求，更容易触发教务系统限流或验证码；建议只在确认风险可控时使用。

登录态检测分为两层：每次轮询遇到 `DLSF_SUCCESS: false` 时立即探测并重登录；另外会话看门狗默认每 2 小时主动调用 `initstudinfo` 验证登录态，重登录后还会再次调用 API 确认真正可用。可通过 `GET /api/dlsf/worker/status` 查看 `session.watchdog.lastCheck`。

## 后端轮询接口

本机访问不需要额外认证：

```bash
# 进程与轮询状态
curl http://127.0.0.1:3000/healthz
curl http://127.0.0.1:3000/api/dlsf/worker/status

# 启动或替换目标
curl -X POST http://127.0.0.1:3000/api/dlsf/worker/start \
  -H 'Content-Type: application/json' \
  -d '{"targets":[{"courseCode":"C001","cttId":"1001","swapFromId":""}]}'

# 停止轮询
curl -X POST http://127.0.0.1:3000/api/dlsf/worker/stop

# 恢复全部暂停/已完成目标，或只恢复一个目标
curl -X POST http://127.0.0.1:3000/api/dlsf/worker/resume \
  -H 'Content-Type: application/json' -d '{}'
curl -X POST http://127.0.0.1:3000/api/dlsf/worker/resume \
  -H 'Content-Type: application/json' -d '{"targetId":"1001"}'
```

目标状态包括 `checking`、`waiting_full`、`swapping`、`selecting`、`retry`、`error`、`success`、`paused_captcha` 和 `stopped`。`success`/`paused_captcha` 不会随服务重启再次自动请求，需调用 `resume` 才会重新开始。

若设置 `safe_mode: False` 并允许远程访问，轮询管理接口必须携带：

```bash
curl -H "Authorization: Bearer $DLSF_ADMIN_TOKEN" \
  http://服务器地址:3000/api/dlsf/worker/status
```

## 运维与排障

```bash
sudo systemctl status dlsf
sudo systemctl restart dlsf
journalctl -u dlsf -n 200 --no-pager
journalctl -u dlsf -f
ss -lntp | grep -E ':(3000|3001)\b'
```

- **端口占用**：HTTP 使用 `3000`，WebSocket 使用 `3001`，两者都必须可用。
- **出现验证码**：对应目标进入 `paused_captcha`。增大 `DLSF_INTERVAL_MS`（例如 `10000`）降低请求频率后再调用 `resume`。
- **登录失败**：检查 `DLSF_USERNAME`、`DLSF_PASSWORD` 和教务系统是否可访问。后台登录失败后会逐步延长重试间隔，最长 30 分钟。
- **状态文件**：`/opt/dlsf/data/runtime.json` 权限为 `0600`，只保存 Cookie 和轮询状态，不保存密码。不要提交或分享该文件。
- **浏览器模式**：后端轮询启用时，网页上的抢课开关会提示并拒绝启动第二套轮询，避免重复请求。后端轮询关闭时，原网页模式仍可使用。

## 测试

```bash
npm test
```

测试覆盖配置校验、CAS 登录流程、教务接口解析、自动重登录单飞/退避、普通抢课、换课回滚、验证码暂停和状态跨重启恢复。

## 原有功能说明

新增了换课的功能，用于在你想选的某个课程的某个老师没有名额时，可以先选另一个老师，同时对你想选的老师进行检测，当出现空闲名额时，会自动退掉已经选择的班级，并选择你想选的班级。

使用方法：输入课程编号，选课序号和已经选择的课程的选课序号即可，后面两个是可选的，如果不输入会执行默认的抢课模式。

注意：当你想选的课程出现空闲名额时，在退掉原课程的这个时间窗口可能会有人抢走了这个名额，此时会触发回退机制，抢回你原来的课，但是有非常低的概率会出现你原来的课程也被抢走。

## DLSF-CLI

[https://github.com/Ltfjx/DLSF-cli](https://github.com/Ltfjx/DLSF-cli)

## License

GPL

## Disclaimer

**仅供学习交流使用，严禁用于一切违法及盈利倒卖行为。**
