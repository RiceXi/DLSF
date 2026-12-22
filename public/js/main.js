
let cancelTokens = {}
let workers = []
let interval = 3000
let checkIfFull = true
let particlesLoaded = false
let particlesPaused = false
let studentId
let backendStatus = null
let backendStatusFingerprint = ""
let backendStateLoaded = false
let backendConfigSyncing = false
let backendConfigTimer = null
let applyingBackendSettings = false

// 自动重登录相关状态
let reloginPromise = null          // 单飞（single-flight）：多个 worker 同时发现登录失效时只会真正登录一次
let sessionProbePromise = null     // 探测 cookie 是否有效时同样做单飞处理
let lastReloginAttempt = 0         // 上次尝试重新登录的时间戳
let consecutiveReloginFailures = 0 // 连续登录失败次数
const RELOGIN_COOLDOWN = 30000     // 两次登录尝试之间的最小间隔，避免频繁登录触发 CAS 风控
const MAX_RELOGIN_FAILURES = 3     // 连续失败达到该次数后停止自动重登录，改为提醒用户

// 导轨
!(function () {
    let railItems = ["fucker", "cookie", "table", "settings", "logs", "query", "arrange", "about"]
    function hideAll() {
        railItems.forEach(item => {
            document.getElementById(`${item}-content`).setAttribute("hidden", "true")
        })
    }
    railItems.forEach(item => {
        document.getElementById(`rail-${item}`).addEventListener("click", async () => {
            hideAll()
            document.getElementById(`${item}-content`).removeAttribute("hidden")

            // 加载课表
            if (item == "table") {
                buttonTableUpdate()
            }

            if (item == "arrange") {
                arrangeSetWeek(arrangeSelectedWeek)
            }

            if (item == "query") {
                loadLessonDatabase(document.getElementById("input-query-term").value)
            }

            if (item == "logs") {
                refreshLogsView(true)
            }

            // 粒子效果控制逻辑
            if (item == "about") {
                if (!particlesLoaded) {
                    particlesJS.load('particles-js', 'particles.json')
                    particlesLoaded = true
                } else if (particlesPaused) {
                    pJSDom[0].pJS.fn.vendors.start()
                    particlesPaused = false
                }
            } else if (particlesLoaded && !particlesPaused) {
                cancelRequestAnimFrame(pJSDom[0].pJS.fn.checkAnimFrame)
                cancelRequestAnimFrame(pJSDom[0].pJS.fn.drawAnimFrame)
                pJSDom[0].pJS.fn.particlesEmpty()
                pJSDom[0].pJS.fn.canvasClear()
                particlesPaused = true
            }


        })
    })
    document.getElementById(`rail-${railItems[0]}`).click()
})()


// 设置项初始化
var cookie = JSON.parse(localStorage.getItem("DLSF_cookie")) || {}
var targetList = JSON.parse(localStorage.getItem("DLSF_target")) || []


!(async function () {
    if (!localStorage.getItem("DLSF_checkupdate")) { localStorage.setItem("DLSF_checkupdate", "true") }
    document.getElementById("input-cookie-JSESSIONID").value = cookie.JSESSIONID ? cookie.JSESSIONID : ""
    document.getElementById("input-cookie-array").value = cookie.array ? cookie.array : ""
    document.getElementById("input-cookie-username").value = localStorage.getItem("DLSF_username") || ""
    document.getElementById("input-cookie-password").value = localStorage.getItem("DLSF_password") || ""
    document.getElementById("settings-checkbox-checkupdate").checked = localStorage.getItem("DLSF_checkupdate") == "true" ? true : false
    await initializeBackendState()
    targetListRender()
    // 如果 cookie 失效，尝试使用用户名密码登录
    if (!await checkCookie()) { buttonSaveUser() }
    setInterval(refreshBackendStatus, 2000)
})()


async function buttonSaveCookie() {
    cookie.JSESSIONID = document.getElementById("input-cookie-JSESSIONID").value
    cookie.array = document.getElementById("input-cookie-array").value
    localStorage.setItem("DLSF_cookie", JSON.stringify(cookie))
    if (await checkCookie()) { showMessage("Token 检查通过") } else { showMessage("Token 验证失败，请检查填写是否有误") }
}

async function checkCookie() {
    document.getElementById("checker-status").children[0].style["background"] = "lightgoldenrodyellow"
    document.getElementById("checker-status").children[1].innerHTML = "正在检查..."
    document.getElementById("checker-raw-text").innerHTML = "..."
    const result = await api("/studentui/initstudinfo")
    if (result.success) {
        document.getElementById("checker-status").children[0].style["background"] = "lightgreen"
        document.getElementById("checker-status").children[1].innerHTML = "Token 检查通过"
        document.getElementById("checker-raw-text").innerHTML = JSON.stringify(result, null, 2).replace(/ /g, "&nbsp;").replace(/\n/g, "<br>")
        studentId = result.studBasis.basisNo
        return true
    } else {
        document.getElementById("checker-status").children[0].style["background"] = "lightcoral"
        document.getElementById("checker-status").children[1].innerHTML = "Token 验证失败，请检查填写是否有误"
        document.getElementById("checker-raw-text").innerHTML = "(╯‵□′)╯︵┻━┻"
        return false
    }
}


async function buttonSaveUser() {
    const username = document.getElementById("input-cookie-username").value
    const password = document.getElementById("input-cookie-password").value
    localStorage.setItem("DLSF_username", username)
    localStorage.setItem("DLSF_password", password)
    if (await loginUser()) { showMessage("自动登录成功") } else { showMessage("自动登录失败，请检查用户名和密码") }
}

// 读取登录用的用户名密码
// 输入框里是用户当前填写的内容，优先使用，避免用户改了输入框但没保存时仍然拿旧密码去登录
function getCredentials() {
    const usernameInput = document.getElementById("input-cookie-username")
    const passwordInput = document.getElementById("input-cookie-password")
    const username = ((usernameInput && usernameInput.value) || localStorage.getItem("DLSF_username") || "").trim()
    const password = (passwordInput && passwordInput.value) || localStorage.getItem("DLSF_password") || ""
    return { username: username, password: password }
}

async function loginUser() {
    const credentials = getCredentials()
    if (!credentials.username || !credentials.password) {
        console.log("[自动重登录] 用户名或密码为空，跳过登录")
        return false
    }

    const result = await api("/dlsf/loginGetToken", { username: credentials.username, password: credentials.password })
    if (result && result.DLSF_SUCCESS) {
        document.getElementById("input-cookie-JSESSIONID").value = result.JSESSIONID
        document.getElementById("input-cookie-array").value = result.array
        cookie.JSESSIONID = result.JSESSIONID
        cookie.array = result.array
        localStorage.setItem("DLSF_cookie", JSON.stringify(cookie))
        // 记录本次登录使用的凭据与登录时间，登录时间用于统计 cookie 实际存活了多久
        localStorage.setItem("DLSF_username", credentials.username)
        localStorage.setItem("DLSF_password", credentials.password)
        localStorage.setItem("DLSF_loginTime", String(Date.now()))
        consecutiveReloginFailures = 0
        await checkCookie()
        return true
    } else {
        return false
    }
}

// 判断接口返回是否代表登录状态（cookie）已经失效
// 服务端拿不到教务系统的有效响应时（例如被重定向到登录页导致 JSON 解析失败）会返回 DLSF_SUCCESS: false
function isSessionInvalidResult(result) {
    return !result || result.DLSF_SUCCESS === false
}

// 探测当前 cookie 是否仍然有效，用来排除偶发的网络错误
function probeSession() {
    if (sessionProbePromise) {
        return sessionProbePromise
    }

    sessionProbePromise = (async () => {
        try {
            // 带上 _ 参数以免和 cookie 面板手动触发的 checkCookie 请求互相取消
            const result = await api("/studentui/initstudinfo", { _: "probe" })
            return !!(result && result.success)
        } catch (error) {
            return false
        } finally {
            sessionProbePromise = null
        }
    })()

    return sessionProbePromise
}

// 单飞（single-flight）自动重登录：多个 worker 同时发现失效时只会真正登录一次
function autoRelogin() {
    if (reloginPromise) {
        return reloginPromise
    }

    reloginPromise = (async () => {
        try {
            const credentials = getCredentials()
            if (!credentials.username || !credentials.password) {
                console.log("[自动重登录] 未填写用户名或密码，无法自动重登录")
                return false
            }

            if (consecutiveReloginFailures >= MAX_RELOGIN_FAILURES) {
                console.log("[自动重登录] 连续登录失败次数过多，已停止自动重登录")
                return false
            }

            if (Date.now() - lastReloginAttempt < RELOGIN_COOLDOWN) {
                console.log("[自动重登录] 距离上次尝试时间过短，跳过本次重登录")
                return false
            }

            const loginTime = Number(localStorage.getItem("DLSF_loginTime"))
            if (loginTime) {
                console.log(`[自动重登录] 距上次登录约 ${Math.round((Date.now() - loginTime) / 60000)} 分钟时检测到登录失效，尝试重新登录...`)
            } else {
                console.log("[自动重登录] 检测到登录失效，尝试重新登录...")
            }

            lastReloginAttempt = Date.now()
            const success = await loginUser()
            if (success) {
                console.log("[自动重登录] 重新登录成功")
                showMessage("登录已失效，已自动重新登录")
            } else {
                consecutiveReloginFailures++
                console.log(`[自动重登录] 重新登录失败（连续 ${consecutiveReloginFailures} 次）`)
                if (consecutiveReloginFailures >= MAX_RELOGIN_FAILURES) {
                    showMessage("自动重新登录多次失败，请检查用户名和密码")
                }
            }
            return success
        } finally {
            reloginPromise = null
        }
    })()

    return reloginPromise
}

// 请求封装：返回内容疑似登录失效时先二次确认，确认失效后自动重登录并重试原请求
async function apiWithRelogin(target, params) {
    let result
    try {
        result = await api(target, params)
    } catch (error) {
        result = null
    }

    if (!isSessionInvalidResult(result)) {
        return result
    }

    // 二次确认：如果只是偶发错误、cookie 其实有效，就不要白白重登录
    if (await probeSession()) {
        return result
    }

    if (!await autoRelogin()) {
        return result
    }

    try {
        return await api(target, params)
    } catch (error) {
        return null
    }
}

// 获取某门课的全部教学班信息
async function getAccData(courseCode, requestKey = "") {
    // 给并发请求加区分标识，避免不同 worker 互相取消请求
    const params = { courseCode: courseCode }
    if (requestKey) {
        params._ = requestKey
    }

    const result = await apiWithRelogin("/selectcourse/initACC", params)
    if (!result || !result.aaData) {
        return null
    }
    return result
}

// 按选课序号查找教学班详情
async function getAccLessonByCttId(courseCode, cttId, requestKey = cttId) {
    const result = await getAccData(courseCode, requestKey)
    if (!result) {
        return null
    }
    return result.aaData.find(course => String(course.cttId) === String(cttId)) || null
}

// 获取当前已选课程列表
async function getSelectedCourseList(requestKey = "") {
    // 给并发请求加区分标识，避免不同 worker 互相取消请求
    const params = requestKey ? { _: requestKey } : undefined
    const result = await apiWithRelogin("/selectcourse/initSelCourses", params)
    if (!result || !result.enrollCourses) {
        return null
    }
    return result.enrollCourses
}

// 查询当前是否还选着指定教学班
async function getSelectedCourseByCttId(cttId, requestKey = cttId) {
    const enrollCourses = await getSelectedCourseList(requestKey)
    if (!enrollCourses) {
        return null
    }
    return enrollCourses.find(course => String(course.jxbdm) === String(cttId)) || null
}

// 调用退课接口
async function cancelCourse(courseCode, classNo) {
    return await api("/selectcourse/cancelSC", {
        courseCode: courseCode,
        classNo: classNo,
        cancelType: 1
    })
}

// 调用选课接口
async function selectCourse(cttId) {
    return await apiWithRelogin("/selectcourse/scSubmit", { cttId: cttId })
}

// 换课失败时，尝试把原来的课抢回来
async function rollbackSwapCourse(target) {
    if (!target.swapFromId) {
        return { skipped: true, reason: "no swapFromId" }
    }

    const result = await selectCourse(target.swapFromId)
    return {
        success: await resolveSelectSuccess(result, target.swapFromId, `rollback-${target.id}-${target.swapFromId}`),
        raw: result
    }
}

// 判断目标教学班是否还有余量
function hasAvailableSeat(lessonData) {
    return Number(lessonData.maxCnt) > Number(lessonData.enrollCnt)
}

// 判断选课接口是否成功
function isSelectSuccessResult(result) {
    if (!result) {
        return false
    }
    if (result.success === true) {
        return true
    }
    if (typeof result.msg === "string" && result.msg.includes("选课成功")) {
        return true
    }
    return false
}

// 判断是否是“这门课已经选了”的重复提示
function isSelectRepeatResult(result) {
    if (!result || typeof result.msg !== "string") {
        return false
    }
    return result.msg.includes("已经选了") || result.msg.includes("不允许再次选择")
}

// 判断退课接口是否成功
function isCancelSuccessResult(result) {
    if (!result) {
        return false
    }
    if (result.success === true) {
        return true
    }
    if (typeof result.msg === "string" && (
        result.msg.includes("退课成功") ||
        result.msg.includes("取消成功")
    )) {
        return true
    }
    return false
}

// 对“已选”提示做二次确认，确保真的选中了目标教学班
async function resolveSelectSuccess(result, cttId, requestKey = cttId) {
    if (isSelectSuccessResult(result)) {
        return true
    }
    if (isSelectRepeatResult(result)) {
        const selectedCourse = await getSelectedCourseByCttId(cttId, requestKey)
        return !!selectedCourse
    }
    return false
}

// 普通抢课模式下，只要同课程任意一个老师已选上，就可以视为成功
async function resolveNormalModeSelectSuccess(result, target, requestKey = target.id) {
    if (await resolveSelectSuccess(result, target.id, requestKey)) {
        return true
    }
    if (!isSelectRepeatResult(result)) {
        return false
    }

    const enrollCourses = await getSelectedCourseList(`normal-${requestKey}`)
    if (!enrollCourses) {
        return false
    }

    return enrollCourses.some(course => String(course.courseCode) === String(target.courseCode))
}

// 判断是否命中了验证码风控
function isCaptchaResult(result) {
    return result && result.msg == "F"
}

// 判断是否是明确失败的选课结果
function isExplicitFailureResult(result) {
    if (!result) {
        return false
    }
    return !isSelectSuccessResult(result) && !isCaptchaResult(result)
}

// 统一渲染接口返回内容
function setWorkerRawText(element, result) {
    element.innerHTML = JSON.stringify(result, null, 2).replace(/ /g, "&nbsp;").replace(/\n/g, "<br>")
    element.style["opacity"] = "1"
}

// 停止单个 worker，避免重复写同一段逻辑
function stopWorkerByTarget(target, activeWorker) {
    const workerItem = workers.find(worker => worker.target == target)
    if (workerItem) {
        clearInterval(workerItem.worker)
    }
    return activeWorker - 1
}

// 目标课失败后，尽量把原来的课抢回来
async function handleSwapRollback(target, w, r, activeWorker, pendingMessage, successMessage, failureMessage) {
    try {
        w.children[1].innerHTML = pendingMessage
        const rollbackResult = await rollbackSwapCourse(target)
        if (rollbackResult.raw) {
            setWorkerRawText(r, rollbackResult.raw)
        }

        if (isCaptchaResult(rollbackResult.raw)) {
            w.children[0].style["background"] = "lightcoral"
            w.children[1].innerHTML = "回抢原课时出现验证码，本线程已停止！"
            activeWorker = stopWorkerByTarget(target, activeWorker)
            document.getElementById("switch-main-status").children[2].innerHTML = `脚本运行中 (${activeWorker}/${targetList.length})`
            return { activeWorker, stopped: true }
        }

        if (rollbackResult.success) {
            w.children[0].style["background"] = "lightsalmon"
            w.children[1].innerHTML = successMessage
        } else {
            w.children[0].style["background"] = "lightcoral"
            w.children[1].innerHTML = failureMessage
        }
        return { activeWorker, stopped: false }
    } catch (error) {
        console.error(error)
        w.children[0].style["background"] = "lightcoral"
        w.children[1].innerHTML = "尝试抢回原课时请求异常！"
        return { activeWorker, stopped: false }
    }
}

// 换课模式下，先退掉当前已选的旧课
async function cancelSwapFromCourse(target) {
    if (!target.swapFromId) {
        return { skipped: true, reason: "no swapFromId" }
    }

    const selectedCourse = await getSelectedCourseByCttId(target.swapFromId, `selected-${target.id}-${target.swapFromId}`)
    if (!selectedCourse) {
        return { skipped: true, reason: "old course not selected" }
    }

    const oldLessonData = await getAccLessonByCttId(target.courseCode, target.swapFromId, `swap-${target.id}-${target.swapFromId}`)
    if (!oldLessonData) {
        return { success: false, reason: "old lesson data not found" }
    }

    if (!oldLessonData.classNo) {
        return { success: false, reason: "classNo missing" }
    }

    const result = await cancelCourse(target.courseCode, oldLessonData.classNo)
    return {
        success: isCancelSuccessResult(result),
        didCancel: isCancelSuccessResult(result),
        raw: result
    }
}

async function switchMain() {
    let s = document.getElementById("switch-main")
    let activeWorker = undefined
    if (s.checked) {
        try {
            const statusResponse = await fetch(window.location.origin + "/api/dlsf/worker/status")
            if (statusResponse.ok) {
                const serverStatus = await statusResponse.json()
                if (serverStatus.enabled) {
                    s.checked = false
                    showMessage("后端常驻轮询已启用，请通过后端接口或配置管理，避免重复请求")
                    return
                }
            }
        } catch (error) {
            console.warn("Failed to check backend polling status", error)
        }
        console.log("Start!")
        targetList.forEach((target, i) => {
            setTimeout(() => {
                // 防止上一次请求还没结束时又发起新请求
                let busy = false
                let worker = setInterval(async () => {
                    if (busy) {
                        return
                    }
                    busy = true

                    let w = document.getElementById(`worker-status-${i + 1}`)
                    let r = document.getElementById(`worker-raw-text-${i + 1}`)
                    w.children[0].style["background"] = "lightgoldenrodyellow"
                    w.children[1].innerHTML = `正在发送请求`
                    r.style["opacity"] = "0.3"

                    try {
                        let lessonData = await getAccLessonByCttId(target.courseCode, target.id, `target-${target.id}`)
                        if (!lessonData) {
                            w.children[0].style["background"] = "lightgray"
                            w.children[1].innerHTML = "课程信息获取失败，即将重试..."
                            return
                        }

                        if (checkIfFull && !hasAvailableSeat(lessonData)) {
                            r.innerHTML = `最大：${lessonData.maxCnt}<br>已录：${lessonData.enrollCnt}<br>申请：${lessonData.applyCnt}`
                            r.style["opacity"] = "1"
                            w.children[0].style["background"] = "lightgray"
                            w.children[1].innerHTML = "课程人数已满，即将重试..."
                            return
                        }

                        // 有换课来源时，先退掉旧老师的课
                        let didCancelOldCourse = false
                        if (target.swapFromId) {
                            w.children[1].innerHTML = "发现目标课有余量，正在检查旧课..."
                            const cancelResult = await cancelSwapFromCourse(target)

                            if (cancelResult.raw) {
                                setWorkerRawText(r, cancelResult.raw)
                            }

                            if (cancelResult.success === false) {
                                w.children[0].style["background"] = "lightgray"
                                w.children[1].innerHTML = "退课失败，即将重试..."
                                return
                            }

                            didCancelOldCourse = !!cancelResult.didCancel

                            if (cancelResult.skipped && cancelResult.reason == "old course not selected") {
                                w.children[1].innerHTML = "旧课已不存在，直接尝试选择新老师..."
                            } else if (!cancelResult.skipped) {
                                w.children[1].innerHTML = "旧课退课成功，正在选择新老师..."
                            }
                        }

                        let selectResult
                        try {
                            selectResult = await selectCourse(target.id)
                        } catch (error) {
                            // 退课成功后如果请求异常，也要尝试把原课抢回来
                            if (didCancelOldCourse) {
                                const rollbackState = await handleSwapRollback(
                                    target,
                                    w,
                                    r,
                                    activeWorker,
                                    "目标课请求异常，正在尝试抢回原课...",
                                    "目标课请求异常，已成功抢回原课，稍后继续重试...",
                                    "目标课请求异常，原课回抢也失败了！"
                                )
                                activeWorker = rollbackState.activeWorker
                                if (rollbackState.stopped) {
                                    return
                                }
                            } else {
                                throw error
                            }
                            return
                        }

                        setWorkerRawText(r, selectResult)

                        if (isCaptchaResult(selectResult)) {
                            // 已经退过旧课时，先尝试把原课抢回来再停掉线程
                            if (didCancelOldCourse) {
                                const rollbackState = await handleSwapRollback(
                                    target,
                                    w,
                                    r,
                                    activeWorker,
                                    "目标课触发验证码，正在尝试抢回原课...",
                                    "目标课触发验证码，已成功抢回原课，本线程已停止！",
                                    "目标课触发验证码，原课回抢失败，本线程已停止！"
                                )
                                activeWorker = rollbackState.activeWorker
                                if (!rollbackState.stopped) {
                                    activeWorker = stopWorkerByTarget(target, activeWorker)
                                    document.getElementById("switch-main-status").children[2].innerHTML = `脚本运行中 (${activeWorker}/${targetList.length})`
                                }
                            } else {
                                w.children[0].style["background"] = "lightcoral"
                                w.children[1].innerHTML = `出现验证码，请降低请求速度，本线程已停止！`
                                activeWorker = stopWorkerByTarget(target, activeWorker)
                                document.getElementById("switch-main-status").children[2].innerHTML = `脚本运行中 (${activeWorker}/${targetList.length})`
                            }
                        } else if (
                            target.swapFromId
                                ? await resolveSelectSuccess(selectResult, target.id, `verify-${target.id}`)
                                : await resolveNormalModeSelectSuccess(selectResult, target, `verify-${target.id}`)
                        ) {
                            w.children[0].style["background"] = "lightgreen"
                            w.children[1].innerHTML = target.swapFromId ? `换课成功！` : `抢课成功！`
                            activeWorker = stopWorkerByTarget(target, activeWorker)
                            document.getElementById("switch-main-status").children[2].innerHTML = `脚本运行中 (${activeWorker}/${targetList.length})`
                        } else {
                            // 只有明确退过旧课且新课明确失败时，才尝试回抢原课
                            if (didCancelOldCourse && isExplicitFailureResult(selectResult)) {
                                const rollbackState = await handleSwapRollback(
                                    target,
                                    w,
                                    r,
                                    activeWorker,
                                    "目标课未抢到，正在尝试抢回原课...",
                                    "目标课未抢到，已成功抢回原课，稍后继续重试...",
                                    "目标课未抢到，原课回抢也失败了！"
                                )
                                activeWorker = rollbackState.activeWorker
                                if (rollbackState.stopped) {
                                    return
                                }
                            } else {
                                w.children[0].style["background"] = "lightgray"
                                w.children[1].innerHTML = `抢课失败，即将重试...`
                            }
                        }
                    } catch (error) {
                        console.error(error)
                        w.children[0].style["background"] = "lightgray"
                        w.children[1].innerHTML = "请求异常，即将重试..."
                    } finally {
                        busy = false
                    }
                }, interval)
                workers.push({ "target": target, "worker": worker })

                let newParagraph = document.createElement('mdui-card')
                newParagraph.variant = "elevated"
                newParagraph.classList.add("grid-card")
                newParagraph.innerHTML = `
                <div style="display: flex;align-items: center;margin-bottom: 1rem;">
                    <mdui-icon name="smart_toy--outlined"
                        style="font-size: 2rem;margin-right: 1rem;"></mdui-icon>
                    <div style="font-size: x-large;font-weight: bold;">Worker #${i + 1}</div>
                </div>

                <div style="margin-bottom: 1rem;opacity: 0.75;">@ ${target.id} ${target.name} ${target.teacher}</div>


                <div id="worker-status-${i + 1}" style="display: flex;align-items: center;margin-bottom: 1rem;opacity: 0.75;">
                    <mdui-badge style="background-color: lightgoldenrodyellow;"></mdui-badge>
                    &nbsp;
                    <div>
                        即将开始抢课任务...
                    </div>
                </div>

                <mdui-card variant="filled" style="width: 100%;height: auto;padding: 1rem;">
                    <code id="worker-raw-text-${i + 1}" style="background: 0 0;">...</code>
                </mdui-card>
                `
                let parentDiv = document.getElementById('container-worker')
                parentDiv.appendChild(newParagraph)
            }, 50 * i)
        })
        document.getElementById("switch-main-status").children[1].style["background"] = "lightgreen"
        activeWorker = targetList.length
        document.getElementById("switch-main-status").children[2].innerHTML = `脚本运行中 (${activeWorker}/${targetList.length})`
        document.getElementById("slider-main-speed").disabled = true
        document.getElementById("switch-checkiffull").disabled = true
        document.getElementById("switch-lowspeed").disabled = true
    } else {
        console.log("Stop!")
        workers.forEach(worker => {
            clearInterval(worker.worker)
        })
        workers = []
        let parentDiv = document.getElementById('container-worker')
        for (var i = parentDiv.children.length - 1; i > 1; i--) {
            parentDiv.removeChild(parentDiv.children[i])
        }
        document.getElementById("switch-main-status").children[1].style["background"] = "lightcoral"
        document.getElementById("switch-main-status").children[2].innerHTML = "脚本已停止"
        document.getElementById("slider-main-speed").disabled = false
        document.getElementById("switch-checkiffull").disabled = false
        document.getElementById("switch-lowspeed").disabled = false
    }
}




function backendWorkerRequest(action, method = "GET", data) {
    const config = {
        method,
        url: window.location.origin + "/api/dlsf/worker/" + action,
        timeout: 8000
    }
    if (data !== undefined) {
        config.data = data
    }
    return axios(config).then(response => {
        if (response.data && response.data.DLSF_SUCCESS === false) {
            throw new Error(response.data.message || "后端请求失败")
        }
        return response.data
    })
}

function backendTargetPayload() {
    return targetList.map(target => ({
        courseCode: target.courseCode,
        cttId: target.id,
        swapFromId: target.swapFromId || ""
    }))
}

function backendTargetFingerprint(status) {
    return JSON.stringify({
        enabled: status.enabled,
        settings: status.settings,
        targets: (status.targets || []).map(target => ({
            courseCode: target.courseCode,
            cttId: String(target.cttId),
            swapFromId: target.swapFromId || "",
            status: target.status,
            lastMessage: target.lastMessage,
            attempts: target.attempts,
            lastAttemptAt: target.lastAttemptAt,
            lastCapacityCheckAt: target.lastCapacityCheckAt,
            capacityState: target.capacityState,
            lesson: target.lesson
        }))
    })
}

function backendTargetStatusMeta(status) {
    const meta = {
        checking: ["检查中", "lightgoldenrodyellow"],
        waiting_full: ["等待余量", "lightgray"],
        swapping: ["正在换课", "lightgoldenrodyellow"],
        selecting: ["正在选课", "lightgoldenrodyellow"],
        retry: ["等待重试", "lightgray"],
        error: ["请求异常", "lightcoral"],
        success: ["已完成", "lightgreen"],
        paused_captcha: ["验证码暂停", "lightsalmon"],
        stopped: ["已停止", "lightgray"],
        idle: ["待处理", "lightgray"]
    }
    return meta[status] || [status || "未知", "lightgray"]
}

function syncTargetFromBackend(remote, existing) {
    const lesson = remote.lesson || {}
    const hasLesson = !!remote.lesson
    return {
        id: String(remote.cttId),
        courseCode: remote.courseCode,
        swapFromId: remote.swapFromId || "",
        name: hasLesson ? (lesson.name || "") : (existing?.name || ""),
        num: hasLesson ? `${lesson.maxCnt ?? ""}/${lesson.applyCnt ?? ""}/${lesson.enrollCnt ?? ""}` : (existing?.num || ""),
        teacher: hasLesson ? (lesson.teacher || "") : (existing?.teacher || ""),
        week: hasLesson ? (lesson.week || "") : (existing?.week || ""),
        time: hasLesson ? (lesson.time || "") : (existing?.time || ""),
        room: hasLesson ? (lesson.room || "") : (existing?.room || ""),
        info: hasLesson ? (lesson.info || "") : (existing?.info || ""),
        backendStatus: remote.status || "idle",
        backendMessage: remote.lastMessage || "",
        attempts: Number(remote.attempts) || 0,
        lastAttemptAt: remote.lastAttemptAt || null,
        lastCapacityCheckAt: remote.lastCapacityCheckAt || null,
        capacityState: remote.capacityState || ""
    }
}

function formatBackendTimestamp(timestamp) {
    if (!timestamp) return "--"
    const date = new Date(timestamp)
    if (Number.isNaN(date.getTime())) return "--"
    return date.toLocaleTimeString("zh-CN", {
        hour12: false,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
    }) + "." + String(date.getMilliseconds()).padStart(3, "0")
}

function applyBackendSettings(settings) {
    if (!settings) return
    interval = Number(settings.intervalMs) || 3000
    checkIfFull = settings.checkIfFull !== false

    applyingBackendSettings = true
    const slider = document.getElementById("slider-main-speed")
    const lowSpeed = document.getElementById("switch-lowspeed")
    const seconds = interval / 1000
    if (seconds > 15) {
        lowSpeed.checked = true
    }
    if (lowSpeed.checked) {
        slider.setAttribute("min", "5")
        slider.setAttribute("max", "60")
        slider.setAttribute("step", "5")
    } else {
        slider.setAttribute("min", "0.1")
        slider.setAttribute("max", "15")
        slider.setAttribute("step", "0.1")
    }
    const min = Number(slider.getAttribute("min"))
    const max = Number(slider.getAttribute("max"))
    const displayValue = Math.min(max, Math.max(min, seconds))
    slider.value = displayValue
    slider.setAttribute("value", String(displayValue))
    document.getElementById("switch-checkiffull").checked = !checkIfFull
    setTimeout(() => {
        applyingBackendSettings = false
    }, 100)
}

function updateBackendConsole(status) {
    const toggle = document.getElementById("switch-main")
    const badge = document.getElementById("backend-status-badge")
    const text = document.getElementById("backend-status-text")
    if (!toggle || !badge || !text) return

    toggle.disabled = true
    if (!status) {
        toggle.checked = false
        badge.style["background"] = "lightcoral"
        text.innerHTML = "无法连接后端"
        return
    }

    toggle.checked = !!status.enabled
    const stats = status.stats || {}
    if (!status.enabled) {
        badge.style["background"] = "lightcoral"
        text.innerHTML = "后端轮询未启用"
    } else if (!stats.total) {
        badge.style["background"] = "lightgoldenrodyellow"
        text.innerHTML = "后端已启用，等待添加目标"
    } else if (stats.running > 0) {
        badge.style["background"] = "lightgreen"
        text.innerHTML = `后端轮询运行中 (${stats.running}/${stats.total})`
    } else if (stats.pausedCaptcha > 0) {
        badge.style["background"] = "lightsalmon"
        text.innerHTML = `后端已暂停 (${stats.pausedCaptcha}/${stats.total})`
    } else if (stats.completed > 0) {
        badge.style["background"] = "lightgreen"
        text.innerHTML = `后端已完成 (${stats.completed}/${stats.total})`
    } else {
        badge.style["background"] = "lightgray"
        text.innerHTML = "后端已启用"
    }
}

function applyBackendStatus(status, force = false) {
    if (!status) return
    const fingerprint = backendTargetFingerprint(status)
    const settingsChanged = !backendStatus ||
        JSON.stringify(backendStatus.settings || {}) !== JSON.stringify(status.settings || {})
    if (!force && fingerprint === backendStatusFingerprint) {
        backendStatus = status
        return
    }

    backendStatus = status
    backendStatusFingerprint = fingerprint
    backendStateLoaded = true
    const existing = new Map(targetList.map(target => [String(target.id), target]))
    targetList = (status.targets || []).map(remote => {
        return syncTargetFromBackend(remote, existing.get(String(remote.cttId)))
    })
    targetSave()
    if (settingsChanged) {
        applyBackendSettings(status.settings || {})
    }
    updateBackendConsole(status)
    targetListRender()
}

async function refreshBackendStatus(options = {}) {
    if (backendConfigSyncing && !options.force) {
        return backendStatus
    }
    const status = await backendWorkerRequest("status")
    if (!backendConfigSyncing || options.force) {
        applyBackendStatus(status, !!options.force)
    }
    return status
}

async function initializeBackendState() {
    try {
        await refreshBackendStatus({ force: true })
    } catch (error) {
        console.error("Failed to load backend worker status", error)
        backendStateLoaded = false
        updateBackendConsole(null)
    }
}

async function syncBackendConfig() {
    if (backendConfigTimer) {
        clearTimeout(backendConfigTimer)
        backendConfigTimer = null
    }
    backendConfigSyncing = true
    try {
        const status = await backendWorkerRequest("config", "POST", {
            targets: backendTargetPayload(),
            intervalMs: interval,
            checkIfFull: checkIfFull
        })
        backendConfigSyncing = false
        applyBackendStatus(status, true)
        return status
    } catch (error) {
        backendConfigSyncing = false
        console.error("Failed to sync backend configuration", error)
        if (backendStatus?.settings) {
            applyBackendSettings(backendStatus.settings)
        }
        showMessage("后端配置同步失败：" + (error.message || "请求错误"))
        throw error
    }
}

function scheduleBackendConfigSync(delay = 300) {
    if (applyingBackendSettings) return
    if (backendConfigTimer) {
        clearTimeout(backendConfigTimer)
    }
    backendConfigTimer = setTimeout(() => {
        backendConfigTimer = null
        syncBackendConfig().catch(() => {})
    }, delay)
}

async function targetResume(id) {
    try {
        const status = await backendWorkerRequest("resume", "POST", { targetId: id })
        applyBackendStatus(status, true)
        showMessage("已恢复该目标")
    } catch (error) {
        console.error("Failed to resume target", error)
        showMessage("恢复失败：" + (error.message || "请求错误"))
    }
}

function targetListRender() {
    let t = document.getElementById("target-tbody")
    t.innerHTML = ""
    targetList.forEach(target => {
        const [statusText, statusColor] = backendTargetStatusMeta(target.backendStatus)
        const canResume = ["paused_captcha", "success"].includes(target.backendStatus)
        t.innerHTML += `
        <tr>
            <td>${target.id}</td>
            <td>${target.swapFromId || "-"}</td>
            <td>${target.name}</td>
            <th>${target.num}</th>
            <td>${target.teacher}</td>
            <td>${target.week}</td>
            <td>${target.time}</td>
            <td>${target.room}</td>
            <td>${target.info}</td>
            <td>
                <div style="display:flex;align-items:center;">
                    <mdui-badge style="background-color:${statusColor};"></mdui-badge>
                    &nbsp;${statusText}
                </div>
                <div style="font-size:0.75rem;opacity:0.65;">${target.backendMessage || ""}</div>
                <div style="font-size:0.75rem;opacity:0.65;">
                    最近请求 ${formatBackendTimestamp(target.lastAttemptAt)}
                    ${target.attempts ? ` · 第 ${target.attempts} 次` : ""}
                </div>
            </td>
            <td style="padding: 0.3rem;display: flex;height: 100%;align-items: center;">
                ${canResume ? `<mdui-button-icon icon="play_arrow" aria-label="恢复" onclick="targetResume('${target.id}')"></mdui-button-icon>` : ""}
                <mdui-button-icon icon="delete" onclick="targetDelete('${target.id}')"></mdui-button-icon>
                <mdui-button-icon icon="refresh" onclick="targetRefresh('${target.courseCode}','${target.id}')"></mdui-button-icon>
            </td>
        </tr>
        `
    })
}

// 清理输入内容，避免把异常字符直接写进页面事件
function sanitizeTargetInput(value) {
    return String(value || "").trim().replace(/[^\w-]/g, "")
}

// 弹窗里点击添加时，复用当前输入的换课来源
function targetAddFromDialog(courseCode, id, swapFromId = "") {
    targetAdd(courseCode, id, swapFromId)
}

function buttonTargetAdd() {
    let id = sanitizeTargetInput(document.getElementById("input-target").value)
    let courseCode = sanitizeTargetInput(document.getElementById("input-target-courseCode").value)
    let swapFromId = sanitizeTargetInput(document.getElementById("input-target-swapFromId").value)

    // 仅在填写了换课来源时做额外校验
    if (document.getElementById("input-target-swapFromId").value && !swapFromId) {
        showMessage("已选课程序号格式不正确")
        return
    }

    document.getElementById("input-target").value = ""
    document.getElementById("input-target-courseCode").value = ""
    document.getElementById("input-target-swapFromId").value = ""

    if (id && courseCode) {
        targetAdd(courseCode, id, swapFromId)
    } else if (courseCode) {
        dialogTargetAddOpen()

        let t = document.getElementById("target-add-tbody")
        t.innerHTML = ""
        document.getElementById("dialog-target-add-title").innerHTML = ""

        api("/selectcourse/initACC", { courseCode: courseCode }).then(result => {
            document.getElementById("dialog-target-add-title").innerHTML = result.curCourse.kcmc
            result.aaData.forEach(course => {
                t.innerHTML += `
                <tr style="background-color: ${course.enrollCnt >= course.maxCnt ? "#FF000018" : ""};">
                    <td>${course.cttId}</td>
                    <th>${course.maxCnt}/${course.applyCnt}/${course.enrollCnt}</th>
                    <td>${course.techName}</td>
                    <td>${course.useWeek1}</td>
                    <td>${course.classTime1}</td>
                    <td>${course.roomcode1}</td>
                    <td>${course.priorMajors}</td>
                    <td style="padding: 0.3rem;display: flex;height: 100%;align-items: center;">
                        <mdui-button-icon icon="add" onclick="targetAddFromDialog('${courseCode}','${course.cttId}','${swapFromId}')"></mdui-button-icon>
                    </td>
                </tr>
                `
            })
        })


    } else {
        showMessage("请填写课程编号")
    }

}

async function targetAdd(courseCode, id, swapFromId = "") {
    courseCode = sanitizeTargetInput(courseCode)
    id = sanitizeTargetInput(id)
    swapFromId = sanitizeTargetInput(swapFromId)

    if (!courseCode || !id) {
        showMessage("课程编号或选课序号格式不正确")
        return
    }

    if (targetList.some(t => t.id == id)) {
        showMessage("该课程已存在于列表中")
    } else {
        targetList.push({
            "id": id,
            "courseCode": courseCode,
            "swapFromId": swapFromId,
            "name": "",
            "num": "",
            "teacher": "",
            "week": "",
            "time": "",
            "room": "",
            "info": "",
            "backendStatus": "idle",
            "backendMessage": ""
        })
        targetListRender()
        targetSave()
        dialogTargetAddClose()
        try {
            await syncBackendConfig()
            if (!backendStatus?.enabled) {
                targetRefresh(courseCode, id)
            }
        } catch (error) {
            console.error("Failed to add target to backend", error)
        }
    }
}

function targetDeleteAll() {
    if (targetList.length > 0) {
        mdui.confirm({
            headline: "要删除所有课程吗？",
            description: "即将删除所有已添加至Fucker的课程",
            icon: "delete",
            confirmText: "确定",
            cancelText: "取消",
            onConfirm: async () => {
                targetList = []
                targetListRender()
                targetSave()
                await syncBackendConfig().catch(() => {})
            },
            onCancel: () => { }
        })
    } else {
        showMessage("你还未添加任何课程!")
    }
}

function targetDelete(id) {
    const name = targetList.filter(t => t.id == id)[0].name
    mdui.confirm({
        headline: "要删除这门课吗？",
        description: "即将删除课程：" + (name == "..." ? id : name),
        icon: "delete",
        confirmText: "确定",
        cancelText: "取消",
        onConfirm: async () => {
            targetList = targetList.filter(t => t.id != id)
            targetListRender()
            targetSave()
            await syncBackendConfig().catch(() => {})
        },
        onCancel: () => { }
    })

}

function targetRefresh(courseCode, id) {

    let target = targetList.filter(t => t.id == id)[0]
    target.name = "..."
    target.num = "..."
    target.teacher = "..."
    target.week = "..."
    target.time = "..."
    target.room = "..."
    target.info = "..."
    targetListRender()

    api("/selectcourse/initACC", { courseCode: courseCode, _: id }).then((result) => {
        lessonData = result.aaData.filter(course => course.cttId == id)[0]
        target.name = lessonData.crName
        target.num = `${lessonData.maxCnt}/${lessonData.applyCnt}/${lessonData.enrollCnt}`
        target.teacher = lessonData.techName
        target.week = lessonData.useWeek1
        target.time = lessonData.classTime1
        target.room = lessonData.roomcode1
        target.info = lessonData.priorMajors
        targetListRender()
        targetSave()
    }).catch(error => {
        console.error(error)
        showMessage("课程信息获取失败")
    })
}

function targetSave() {
    localStorage.setItem("DLSF_target", JSON.stringify(targetList))
}


function dialogTargetAddOpen() {
    document.getElementById("dialog-target-add").open = true
}

function dialogTargetAddClose() {
    document.getElementById("dialog-target-add").open = false
}

function alertSwitchCheckIfFull(s) {
    if (applyingBackendSettings) return
    if (s.checked) {
        mdui.confirm({
            headline: "要开启不校验人数模式吗？",
            description: `由于系统限制，长时间连续请求选课接口会被限速。如果打开了本开关，脚本将不再检查课程是否有空余人数，可能导致被系统限速的情况。`,
            icon: "warning",
            confirmText: "确定",
            cancelText: "取消",
            onConfirm: () => {
                checkIfFull = false
                scheduleBackendConfigSync()
            },
            onCancel: () => {
                s.checked = false
            },
        })

    } else {
        checkIfFull = true
        scheduleBackendConfigSync()
    }
}

function switchLowSpeed(s) {
    if (applyingBackendSettings) return
    let e = document.getElementById("slider-main-speed")
    if (s.checked) {
        e.setAttribute("max", "60")
        e.setAttribute("value", "10")
        e.setAttribute("step", "5")
        e.setAttribute("min", "5")
    } else {
        e.setAttribute("max", "15")
        e.setAttribute("value", "3")
        e.setAttribute("step", "0.1")
        e.setAttribute("min", "0.1")
    }
    interval = Number(e.getAttribute("value")) * 1000
    e.value = Number(e.getAttribute("value"))
    e.setAttribute("value", String(e.value))
    scheduleBackendConfigSync()
}

function buttonTableUpdate() {
    let id = document.getElementById("input-table-stdudent-id").value || studentId
    let termId = document.getElementById("input-table-term").value
    let termName = semesterList.find(semester => semester.id == termId).name
    api("/StudentCourseTable/getData", { studentCode: id, yearTermId: termId, yearTermName: termName }).then(result => {
        let t = result.content
        t = t.replace(/<table[^>]*>/, "")
        t = t.replace(/<\/table>/, "")
        t = t.replace(/width="8%"/g, "")
        t = t.replace(/width="11%"/g, "")
        t = t.replace(/style="border-top:2pt solid black"/g, "")
        t = t.replace(/<tr>(?:\s*<td>[^<]*<\/td>\s*){8}<\/tr>/, "")
        t = t.replace('一节', 1)
        t = t.replace('二节', 2)
        t = t.replace('三节', 3)
        t = t.replace('四节', 4)
        t = t.replace('五节', 5)
        t = t.replace('六节', 6)
        t = t.replace('七节', 7)
        t = t.replace('八节', 8)
        t = t.replace('九节', 9)
        t = t.replace('十节', 10)
        t = t.replace('十一节', 11)
        t = t.replace('十二节', 12)
        t = t.replace('十三节', 13)

        document.getElementById("table-tbody").innerHTML = t
        tb = document.getElementById("table-tbody").innerHTML
        var cells = document.querySelectorAll('#table-tbody td');
        cells.forEach(cell => {
            cell.style.verticalAlign = 'top'
            if (cell.innerText && !isNumeric(cell.innerText)) {
                cell.style["background-color"] = "#FFFFFF20"
                cell.innerText = cell.innerText.replace("\n", " ")
                let lesson = cell.innerText.split(" ")
                cell.innerText = ""
                for (let i = 0; i < lesson.length / 4; i++) {
                    cell.innerHTML += `<div style="font-size: larger;font-weight: bold;">${lesson[4 * i + 0]}</div>`
                    cell.innerHTML += `<div style="opacity: 0.75;">${lesson[4 * i + 1]} · ${lesson[4 * i + 3]}</div>`
                    cell.innerHTML += `<div style="opacity: 0.35;">${lesson[4 * i + 2]}</div>`
                    if (i + 1 < lesson.length / 4) { cell.innerHTML += `<hr style="opacity: 0.5;">` }
                }
            }
        })
    })

}

function buttonClearAllData() {
    mdui.confirm({
        headline: "要清除所有数据吗？",
        description: "仅在出现错误时使用，清除后将无法恢复，请谨慎操作！",
        icon: "warning",
        confirmText: "确定",
        cancelText: "取消",
        onConfirm: () => {
            localStorage.clear()
            location.reload()
        },
        onCancel: () => { }
    })
}

function checkboxCheckupdate() {
    if (document.getElementById("settings-checkbox-checkupdate").checked) {
        localStorage.setItem("DLSF_checkupdate", "true")
    } else {
        localStorage.setItem("DLSF_checkupdate", "false")
    }
}

// 获取学期列表
var semesterList = []
!(function getSemester() {
    api("/common/semesterSS").then(result => {
        semesterList = result.semesterSS.slice(0, 10);
        semesterList.forEach(semester => {
            const menuItem = document.createElement("mdui-menu-item")
            menuItem.setAttribute("value", semester.id)
            menuItem.innerText = semester.name

            Array.from(document.getElementsByClassName("semester-select")).forEach(element => {
                const newMenuItem = menuItem.cloneNode(true)
                element.appendChild(newMenuItem)
            })

            if (semester.current) {
                Array.from(document.getElementsByClassName("semester-select")).forEach(element => {
                    element.setAttribute("value", semester.id)
                })
            }
        })
    }).catch(() => {
        console.log("Error fetching semester list, retrying in 5 seconds...")
        setTimeout(() => {
            getSemester()
        }, 5000)
    })
})()



