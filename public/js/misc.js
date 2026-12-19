function isNumeric(str) {
    if (typeof str !== "string") return false
    return !isNaN(str) && !isNaN(parseFloat(str))
}

// 版本检查
if (localStorage.getItem("DLSF_checkupdate") == "true") {
    api("/dlsf/version").then(async result => {
        document.getElementById("version-current").innerText = result.currentVersion
        const versionCurrent = result.currentVersion.slice(0, 7)
        try {
            const response = await fetch(`https://api.github.com/repos/Ltfjx/DLSF/commits`)
            const data = await response.json()
            document.getElementById("version-latest").innerText = data[0].sha
            const versionLatest = data[0].sha.slice(0, 7)
            if (versionCurrent != versionLatest) {
                mdui.snackbar({
                    message: `检测到新版本 ${versionCurrent} -> ${versionLatest}，请前往 Github 获取更新。`,
                    placement: "top"
                })
            }
        } catch (error) {
            console.error('Error fetching latest commit hash:', error)
        }
    })
}


// 心跳包

function websocketUrl() {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:"
    const host = window.location.hostname
    const formattedHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host
    const port = Number(window.location.port || (window.location.protocol === "https:" ? 443 : 80))
    return `${protocol}//${formattedHost}:${port + 1}`
}

ws = new WebSocket(websocketUrl())

ws.onopen = () => {
    console.log('连接到 WebSocket 服务器')
    document.getElementById("dialog-backend-disconnected").open = false
}

ws.onclose = () => {
    console.log('WebSocket 连接关闭，尝试重新连接')
    document.getElementById("dialog-backend-disconnected").open = true
    setTimeout(() => {
        ws = new WebSocket(websocketUrl())
    }, 1000)
}

ws.onmessage = (event) => {
    const data = JSON.parse(event.data)
    if (data.type == "workwechat-verify") {
        dialogWorkWechatVerifyOpen()
    }
}


// 通用消息条
function showMessage(message, position = "bottom-end") {
    mdui.snackbar({
        message: message,
        closeable: true,
        placement: position
    })
}

// DLSF-CLI 脚本生成
function generateCli() {
    let _ = []
    _.push("dlsf-cli")
    targetList.forEach(target => {
        _.push("-t")
        _.push(`${target.courseCode}:${target.id}`)
    })
    const cookie = JSON.parse(localStorage.getItem("DLSF_cookie"))
    _.push("-j")
    _.push(cookie.JSESSIONID)
    _.push("-n")
    _.push(cookie.array)
    _.push("-i")
    _.push(interval / 1000)
    checkIfFull ? "" : _.push("--nc")
    _.push("-a")
    _.push(document.location + "api")
    document.getElementById("dialog-cli-generate-output").value = _.join(" ")
    document.getElementById("dialog-cli-generate").open = true
}

// 复制
function copyToClipboard(element) {
    const urlInput = document.querySelector(element)
    urlInput.select()
    document.execCommand('copy')
    mdui.snackbar({ "message": "复制成功" })
}


async function measureTime(fn, ...args) {
    const isAsync = fn.constructor.name === 'AsyncFunction'
    const start = performance.now()

    let result
    if (isAsync) {
        result = await fn(...args)
    } else {
        result = fn(...args)
    }

    const end = performance.now()
    console.log(`${fn.name || 'anonymous'} 执行耗时: ${(end - start).toFixed(3)} ms`)
    return result
}
