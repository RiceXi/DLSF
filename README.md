# DLSF Ubuntu/Linux 后台版

基于 [Ltfjx/DLSF](https://github.com/Ltfjx/DLSF)，维护仓库：[RiceXi/DLSF](https://github.com/RiceXi/DLSF)。

## 最常用指令

### 第一次部署

```bash
sudo apt-get update && sudo apt-get install -y git
git clone https://github.com/RiceXi/DLSF.git
cd DLSF
sudo ./deploy/install-ubuntu.sh
sudo nano /etc/dlsf/dlsf.env
sudo systemctl restart dlsf   # 普通 Ubuntu
sudo dlsf-ctl restart         # 容器环境（没有 systemd）
```

`/etc/dlsf/dlsf.env` 至少填写：

```dotenv
DLSF_USERNAME=你的学号
DLSF_PASSWORD=你的密码
DLSF_POLLING_ENABLED=true
```

启动后在浏览器打开 `http://127.0.0.1:3000`，直接在页面里添加目标课程即可，前端会自动同步到后端。

### 关闭

```bash
sudo systemctl stop dlsf   # 普通 Ubuntu
sudo dlsf-ctl stop         # 容器环境
```

### 启动

```bash
sudo systemctl start dlsf   # 普通 Ubuntu
sudo dlsf-ctl start         # 容器环境
```

### 更新

```bash
cd /path/to/DLSF
git pull --ff-only
sudo ./deploy/install-ubuntu.sh
```

安装脚本已设置开机自启。更新不会覆盖 `/etc/dlsf/dlsf.env`、`/opt/dlsf/config.yml` 和 `/opt/dlsf/data/runtime.json`。

## 状态与日志

```bash
sudo systemctl status dlsf --no-pager   # 普通 Ubuntu
sudo dlsf-ctl status                    # 容器环境
curl http://127.0.0.1:3000/healthz
curl http://127.0.0.1:3000/api/dlsf/worker/status
journalctl -u dlsf -f                   # 普通 Ubuntu
dlsf-ctl logs                           # 容器环境
```

网页左侧的 **Logs** 页面会自动滚动显示最近 500 条后端日志。目标表会实时显示每个目标最近一次人数校验时间和累计请求次数；即使一直满员，也会按心跳间隔输出带时间戳的人数检查日志。

## 常用配置

在 `/etc/dlsf/dlsf.env` 中设置：

```dotenv
# 轮询间隔（毫秒），最小 100ms（0.1 秒），默认 3000ms
DLSF_INTERVAL_MS=3000

# 每 2 小时检查一次登录态；设为 0 关闭
DLSF_SESSION_CHECK_INTERVAL_MS=7200000

# 人数检查心跳日志间隔（毫秒）
DLSF_PROGRESS_LOG_INTERVAL_MS=30000
```

`100ms` 属于高频请求，更容易触发限流或验证码。检测到验证码后目标会进入 `paused_captcha` 并停止请求。

恢复验证码暂停或已完成的目标：

```bash
curl -X POST http://127.0.0.1:3000/api/dlsf/worker/resume \
  -H 'Content-Type: application/json' -d '{}'
```

## 其他后端接口

```bash
# 启动或替换目标
curl -X POST http://127.0.0.1:3000/api/dlsf/worker/start \
  -H 'Content-Type: application/json' \
  -d '{"intervalMs":3000,"checkIfFull":true,"targets":[{"courseCode":"C001","cttId":"1001","swapFromId":""}]}'

# 停止轮询
curl -X POST http://127.0.0.1:3000/api/dlsf/worker/stop

# 仅更新网页端管理的目标和参数，不改变后端启停状态
curl -X POST http://127.0.0.1:3000/api/dlsf/worker/config \
  -H 'Content-Type: application/json' \
  -d '{"intervalMs":3000,"checkIfFull":true,"targets":[]}'
```

## 手动运行与测试

```bash
npm ci --omit=dev
npm run start
npm test
```

手动运行默认读取项目目录下的 `config.yml`，访问地址为 `http://127.0.0.1:3000`。

## 说明

- 后端常驻轮询，不需要浏览器保持打开。
- 网页端自动读取并同步后端目标、轮询间隔和人数校验设置；Console 开关只显示后端状态，不控制后端启停。
- 网页 Logs 页面实时显示最近的后端服务日志。
- Material Icons 字体已随项目本地提供，页面样式不再依赖外网 CDN。
- 修改目标或设置时会中止旧 worker 的在途请求，避免网络挂起阻塞配置生效。
- 会话失效时自动重登录；每 2 小时另有主动登录态检查。
- 支持普通抢课、换课及失败后抢回原课程。
- 默认只监听 `127.0.0.1`，状态文件权限为 `0600`。
- 仅使用 `DLSF_POLLING_ENABLED=true` 和账号密码时，目标可在启动后通过上面的 `worker/start` 接口添加。

## License

GPL

## Disclaimer

**仅供学习交流使用，严禁用于一切违法及盈利倒卖行为。**
