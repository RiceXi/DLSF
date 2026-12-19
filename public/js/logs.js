let lastLogId = 0
let logsFetching = false
const MAX_VISIBLE_LOGS = 500

function logTime(isoString) {
    const date = new Date(isoString)
    if (Number.isNaN(date.getTime())) return isoString || ""
    return date.toLocaleTimeString("zh-CN", {
        hour12: false,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
    }) + "." + String(date.getMilliseconds()).padStart(3, "0")
}

function setLogsStatus(ok, text) {
    const badge = document.getElementById("logs-status-badge")
    const label = document.getElementById("logs-status-text")
    if (!badge || !label) return
    badge.style["background"] = ok ? "lightgreen" : "lightcoral"
    label.textContent = text
}

function appendLogEntry(entry) {
    const output = document.getElementById("log-output")
    if (!output) return
    const empty = output.querySelector(".log-empty")
    if (empty) empty.remove()

    const row = document.createElement("div")
    row.className = "log-entry log-" + String(entry.level || "info").toLowerCase()

    const time = document.createElement("span")
    time.className = "log-time"
    time.textContent = logTime(entry.timestamp)

    const level = document.createElement("span")
    level.className = "log-level"
    level.textContent = entry.level || "INFO"

    const message = document.createElement("span")
    message.className = "log-message"
    message.textContent = entry.message || ""

    row.append(time, level, message)
    output.appendChild(row)
    while (output.querySelectorAll(".log-entry").length > MAX_VISIBLE_LOGS) {
        const first = output.querySelector(".log-entry")
        if (!first) break
        first.remove()
    }
}

function updateLogsCount() {
    const count = document.getElementById("logs-count")
    const output = document.getElementById("log-output")
    if (count && output) {
        count.textContent = output.querySelectorAll(".log-entry").length + " 条"
    }
}

function clearLogsOutput() {
    const output = document.getElementById("log-output")
    if (!output) return
    output.innerHTML = ""
    const empty = document.createElement("div")
    empty.className = "log-empty"
    empty.textContent = "暂无日志"
    output.appendChild(empty)
    updateLogsCount()
}

function scrollLogsToBottom() {
    const output = document.getElementById("log-output")
    if (output) output.scrollTop = output.scrollHeight
}

async function fetchLogs(afterId) {
    const response = await axios.get(window.location.origin + "/api/dlsf/worker/logs", {
        params: { after: afterId },
        timeout: 5000
    })
    return response.data
}

async function refreshLogsView(forceScroll = false) {
    if (logsFetching) return
    const output = document.getElementById("log-output")
    if (!output) return

    logsFetching = true
    const shouldScroll = forceScroll || (
        output.scrollHeight - output.scrollTop - output.clientHeight < 100
    )
    try {
        let data = await fetchLogs(lastLogId)
        if (Number(data.latestId || 0) < lastLogId) {
            lastLogId = 0
            clearLogsOutput()
            data = await fetchLogs(0)
        }
        const entries = Array.isArray(data.logs) ? data.logs : []
        entries.forEach(entry => {
            appendLogEntry(entry)
            lastLogId = Math.max(lastLogId, Number(entry.id) || 0)
        })
        updateLogsCount()
        setLogsStatus(true, "实时更新")
        if (shouldScroll) scrollLogsToBottom()
    } catch (error) {
        console.error("Failed to refresh service logs", error)
        setLogsStatus(false, "连接断开")
    } finally {
        logsFetching = false
    }
}

setInterval(() => {
    const panel = document.getElementById("logs-content")
    if (panel && !panel.hidden) {
        refreshLogsView(false)
    }
}, 1000)
