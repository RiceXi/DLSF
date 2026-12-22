function hasAvailableSeat(lessonData) {
    return Number(lessonData.maxCnt) > Number(lessonData.enrollCnt)
}

function isSelectSuccessResult(result) {
    if (!result) {
        return false
    }
    if (result.success === true) {
        return true
    }
    return typeof result.msg === 'string' && result.msg.includes('选课成功')
}

function isSelectRepeatResult(result) {
    if (!result || typeof result.msg !== 'string') {
        return false
    }
    return result.msg.includes('已经选了') || result.msg.includes('不允许再次选择')
}

function isCancelSuccessResult(result) {
    if (!result) {
        return false
    }
    if (result.success === true) {
        return true
    }
    return typeof result.msg === 'string' && (
        result.msg.includes('退课成功') || result.msg.includes('取消成功')
    )
}

function isCaptchaResult(result) {
    return !!(result && result.msg == 'F')
}

function isExplicitFailureResult(result) {
    return !!result && !isSelectSuccessResult(result) && !isCaptchaResult(result)
}

function summarizeResult(result) {
    if (!result || typeof result !== 'object') {
        return result ?? null
    }
    const summary = {}
    for (const key of ['success', 'DLSF_SUCCESS', 'code', 'msg', 'message']) {
        if (result[key] !== undefined) {
            const value = result[key]
            summary[key] = typeof value === 'string' ? value.slice(0, 300) : value
        }
    }
    return summary
}

function summarizeLesson(lesson) {
    if (!lesson) {
        return null
    }
    return {
        cttId: lesson.cttId,
        classNo: lesson.classNo,
        name: lesson.crName || lesson.kcmc || '',
        teacher: lesson.techName || lesson.teacher || '',
        week: lesson.useWeek1 || '',
        time: lesson.classTime1 || '',
        room: lesson.roomcode1 || '',
        info: lesson.priorMajors || '',
        maxCnt: Number(lesson.maxCnt),
        applyCnt: Number(lesson.applyCnt),
        enrollCnt: Number(lesson.enrollCnt)
    }
}

class CourseWorker {
    constructor(options) {
        this.target = options.target
        this.session = options.session
        this.logger = options.logger || console
        this.intervalMs = Math.max(100, options.intervalMs || 3000)
        this.checkIfFull = options.checkIfFull !== false
        this.maxErrorDelayMs = Math.max(this.intervalMs, options.maxErrorDelayMs || 60000)
        this.progressLogIntervalMs = Math.max(1000, options.progressLogIntervalMs || 30000)
        this.onUpdate = options.onUpdate || (() => {})
        this.now = options.now || (() => Date.now())
        this.state = options.state || {}

        const defaults = {
            status: 'idle',
            attempts: 0,
            consecutiveErrors: 0,
            lastAttemptAt: null,
            lastActionAt: null,
            completedAt: null,
            pausedAt: null,
            lastMessage: '',
            lastResult: null,
            lesson: null,
            lastCapacityCheckAt: null,
            capacityState: null
        }
        for (const [key, value] of Object.entries(defaults)) {
            if (this.state[key] === undefined) {
                this.state[key] = value
            }
        }

        this._running = false
        this._stopRequested = false
        this._externalStop = false
        this._sleepTimer = null
        this._wakeSleep = null
        this.promise = null
        this._hasLoggedStart = false
        this._lastLoggedStatus = ''
        this._hasLoggedCapacity = false
        this._lastProgressLogAt = 0
        this._abortController = null
    }

    _update(patch) {
        Object.assign(this.state, patch)
        const status = patch.status
        if (status === 'checking' && !this._hasLoggedStart) {
            this._hasLoggedStart = true
            this.logger.info(`Target ${this.target.cttId}: polling started`)
        } else if (
            status &&
            !['idle', 'starting', 'checking', 'swapping', 'selecting', 'stopped'].includes(status) &&
            status !== this._lastLoggedStatus
        ) {
            const message = this.state.lastMessage ? ` - ${this.state.lastMessage}` : ''
            this.logger.info(`Target ${this.target.cttId}: ${status}${message}`)
            this._lastLoggedStatus = status
        }
        this.onUpdate(this)
    }

    _delay(ms) {
        return new Promise(resolve => {
            this._wakeSleep = () => {
                clearTimeout(this._sleepTimer)
                this._sleepTimer = null
                this._wakeSleep = null
                resolve()
            }
            this._sleepTimer = setTimeout(this._wakeSleep, Math.max(0, ms))
        })
    }

    start() {
        if (this._running) {
            return this.promise
        }
        if (['success', 'paused_captcha'].includes(this.state.status)) {
            return Promise.resolve()
        }

        this._stopRequested = false
        this._externalStop = false
        this._abortController = new AbortController()
        this._running = true
        this.promise = this._runLoop().finally(() => {
            this._running = false
            if (this._externalStop) {
                this._update({
                    status: 'stopped',
                    lastMessage: 'Background polling stopped'
                })
            }
        })
        return this.promise
    }

    resume() {
        this._update({
            status: 'idle',
            completedAt: null,
            pausedAt: null,
            lastMessage: 'Background polling resumed'
        })
        return this.start()
    }

    stop() {
        this._stopRequested = true
        this._externalStop = true
        if (this._abortController && !this._abortController.signal.aborted) {
            const error = new Error('Worker stopped')
            error.code = 'ABORTED'
            this._abortController.abort(error)
        }
        if (this._wakeSleep) {
            this._wakeSleep()
        }
        return this.promise || Promise.resolve()
    }

    isRunning() {
        return this._running
    }

    async _runLoop() {
        while (!this._stopRequested) {
            let outcome
            try {
                outcome = await this.runOnce()
            } catch (error) {
                if (this._stopRequested) {
                    break
                }
                const errors = this.state.consecutiveErrors + 1
                const delay = Math.min(this.intervalMs * (2 ** Math.min(errors - 1, 5)), this.maxErrorDelayMs)
                this._update({
                    status: 'error',
                    consecutiveErrors: errors,
                    lastMessage: `Polling error: ${error.message || error}`
                })
                this.logger.warn(`Target ${this.target.cttId} polling failed: ${error.message || error}`)
                outcome = { delayMs: delay }
            }

            if (this._stopRequested) {
                break
            }
            if (outcome?.stop) {
                this._stopRequested = true
                break
            }
            await this._delay(outcome?.delayMs ?? this.intervalMs)
        }
    }

    async runOnce() {
        const now = this.now()
        this._update({
            status: 'checking',
            attempts: this.state.attempts + 1,
            lastAttemptAt: now,
            lastActionAt: now,
            lastMessage: 'Checking target course'
        })

        const lessonData = await this._getAccLessonByCttId(this.target.courseCode, this.target.cttId)
        if (!lessonData) {
            const errors = this.state.consecutiveErrors + 1
            const delayMs = Math.min(this.intervalMs * (2 ** Math.min(errors - 1, 5)), this.maxErrorDelayMs)
            this._update({
                status: 'retry',
                consecutiveErrors: errors,
                lastMessage: 'Course information unavailable'
            })
            return { delayMs }
        }

        const lessonSummary = summarizeLesson(lessonData)
        const hasSeat = hasAvailableSeat(lessonData)
        const capacityState = !this.checkIfFull ? 'bypass' : (hasSeat ? 'available' : 'full')
        const capacityCheckAt = this.now()
        this._update({
            lesson: lessonSummary,
            lastCapacityCheckAt: capacityCheckAt,
            capacityState
        })
        this._logCapacityProgress(lessonData, capacityCheckAt, capacityState)
        if (this.checkIfFull && !hasAvailableSeat(lessonData)) {
            this._update({
                status: 'waiting_full',
                consecutiveErrors: 0,
                lesson: lessonSummary,
                lastMessage: `Course is full (${lessonData.enrollCnt}/${lessonData.maxCnt})`
            })
            return {}
        }

        let didCancelOldCourse = false
        if (this.target.swapFromId) {
            this._update({
                status: 'swapping',
                lesson: lessonSummary,
                lastMessage: 'Target has a seat; checking the current course'
            })
            const cancelResult = await this._cancelSwapFromCourse()
            if (cancelResult.raw) {
                this._update({ lastResult: summarizeResult(cancelResult.raw) })
            }
            if (cancelResult.success === false) {
                if (cancelResult.captcha) {
                    this._update({
                        status: 'paused_captcha',
                        pausedAt: this.now(),
                        lastMessage: 'Captcha detected while cancelling the current course; target paused'
                    })
                    return { stop: true }
                }
                this._update({
                    status: 'retry',
                    consecutiveErrors: 0,
                    lastMessage: cancelResult.reason || 'Failed to cancel the current course'
                })
                return {}
            }
            didCancelOldCourse = !!cancelResult.didCancel
        }

        this._update({
            status: 'selecting',
            consecutiveErrors: 0,
            lastMessage: 'Submitting course selection'
        })

        let selectResult
        try {
            selectResult = await this._selectCourse(this.target.cttId)
        } catch (error) {
            if (didCancelOldCourse) {
                const rollback = await this._rollbackSwapCourse()
                if (rollback.captcha) {
                    this._update({
                        status: 'paused_captcha',
                        pausedAt: this.now(),
                        lastMessage: 'Captcha detected while restoring the original course; target paused'
                    })
                    return { stop: true }
                }
                this._update({
                    status: 'retry',
                    lastMessage: rollback.success
                        ? 'Selection request failed; original course restored'
                        : 'Selection request failed and the original course could not be restored'
                })
            } else {
                throw error
            }
            return {}
        }

        this._update({
            lastResult: summarizeResult(selectResult)
        })

        if (isCaptchaResult(selectResult)) {
            if (didCancelOldCourse) {
                const rollback = await this._rollbackSwapCourse()
                this._update({
                    status: 'paused_captcha',
                    pausedAt: this.now(),
                    lastMessage: rollback.success
                        ? 'Captcha detected; original course restored and target paused'
                        : 'Captcha detected; original course restoration failed and target paused'
                })
            } else {
                this._update({
                    status: 'paused_captcha',
                    pausedAt: this.now(),
                    lastMessage: 'Captcha detected; target paused'
                })
            }
            return { stop: true }
        }

        let selected = false
        try {
            selected = this.target.swapFromId
                ? await this._resolveSelectSuccess(selectResult, this.target.cttId)
                : await this._resolveNormalModeSelectSuccess(selectResult)
        } catch (error) {
            if (didCancelOldCourse) {
                const rollback = await this._rollbackSwapCourse()
                if (rollback.captcha) {
                    this._update({
                        status: 'paused_captcha',
                        pausedAt: this.now(),
                        lastMessage: 'Captcha detected while restoring the original course; target paused'
                    })
                    return { stop: true }
                }
                this._update({
                    status: 'retry',
                    lastMessage: rollback.success
                        ? 'Verification failed; original course restored'
                        : 'Verification failed and the original course could not be restored'
                })
                return {}
            }
            throw error
        }

        if (selected) {
            this._update({
                status: 'success',
                completedAt: this.now(),
                lastActionAt: this.now(),
                lastMessage: this.target.swapFromId ? 'Course swap completed' : 'Course selection completed'
            })
            return { stop: true }
        }

        if (didCancelOldCourse) {
            const rollback = await this._rollbackSwapCourse()
            if (rollback.captcha) {
                this._update({
                    status: 'paused_captcha',
                    pausedAt: this.now(),
                    lastMessage: 'Captcha detected while restoring the original course; target paused'
                })
                return { stop: true }
            }
            this._update({
                status: 'retry',
                lastMessage: rollback.success
                    ? 'Target selection failed; original course restored'
                    : 'Target selection failed and the original course could not be restored'
            })
            return {}
        }

        this._update({
            status: 'retry',
            lastMessage: 'Selection was not successful; retrying'
        })
        return {}
    }

    async _getAccLessonByCttId(courseCode, cttId) {
        const result = await this._sessionCall((client, signal) => {
            return client.getAccData(courseCode, { signal })
        })
        if (!result || !Array.isArray(result.aaData)) {
            return null
        }
        return result.aaData.find(course => String(course.cttId) === String(cttId)) || null
    }

    async _getSelectedCourseList() {
        const result = await this._sessionCall((client, signal) => {
            return client.getSelectedCourses({ signal })
        })
        if (!result || !Array.isArray(result.enrollCourses)) {
            return null
        }
        return result.enrollCourses
    }

    async _getSelectedCourseByCttId(cttId) {
        const enrollCourses = await this._getSelectedCourseList()
        if (!enrollCourses) {
            return null
        }
        return enrollCourses.find(course => String(course.jxbdm) === String(cttId)) || null
    }

    async _cancelSwapFromCourse() {
        if (!this.target.swapFromId) {
            return { skipped: true, reason: 'no swap source' }
        }

        const selectedCourse = await this._getSelectedCourseByCttId(this.target.swapFromId)
        if (!selectedCourse) {
            return { skipped: true, reason: 'old course is not selected' }
        }

        const oldLesson = await this._getAccLessonByCttId(this.target.courseCode, this.target.swapFromId)
        if (!oldLesson) {
            return { success: false, reason: 'old course details unavailable' }
        }
        if (!oldLesson.classNo) {
            return { success: false, reason: 'old course classNo is missing' }
        }

        const raw = await this._sessionCall((client, signal) => {
            return client.cancelCourse(this.target.courseCode, oldLesson.classNo, '1', { signal })
        })
        if (isCaptchaResult(raw)) {
            return {
                success: false,
                didCancel: false,
                captcha: true,
                raw,
                reason: 'captcha detected'
            }
        }
        const success = isCancelSuccessResult(raw)
        return {
            success,
            didCancel: success,
            raw,
            reason: success ? '' : 'cancel API rejected the request'
        }
    }

    _selectCourse(cttId) {
        return this._sessionCall((client, signal) => client.submitCourse(cttId, { signal }))
    }

    _sessionCall(operation) {
        const signal = this._abortController?.signal
        return this.session.call((client, callSignal) => operation(client, callSignal || signal), signal)
    }

    _logCapacityProgress(lessonData, checkAt, capacityState) {
        const now = this.now()
        if (
            this._hasLoggedCapacity &&
            now - this._lastProgressLogAt < this.progressLogIntervalMs
        ) {
            return
        }
        this._hasLoggedCapacity = true
        this._lastProgressLogAt = now
        const mode = this.checkIfFull ? 'check' : 'bypass'
        this.logger.info(
            `Target ${this.target.cttId}: capacity checked at ${new Date(checkAt).toISOString()} - ` +
            `${lessonData.enrollCnt}/${lessonData.maxCnt}, mode=${mode}, result=${capacityState}`
        )
    }

    async _resolveSelectSuccess(result, cttId) {
        if (isSelectSuccessResult(result)) {
            return true
        }
        if (!isSelectRepeatResult(result)) {
            return false
        }
        const selectedCourse = await this._getSelectedCourseByCttId(cttId)
        return !!selectedCourse
    }

    async _resolveNormalModeSelectSuccess(result) {
        if (await this._resolveSelectSuccess(result, this.target.cttId)) {
            return true
        }
        if (!isSelectRepeatResult(result)) {
            return false
        }

        const enrollCourses = await this._getSelectedCourseList()
        if (!enrollCourses) {
            return false
        }
        return enrollCourses.some(course => String(course.courseCode) === String(this.target.courseCode))
    }

    async _rollbackSwapCourse() {
        if (!this.target.swapFromId) {
            return { skipped: true, success: false, captcha: false, raw: null }
        }
        try {
            const raw = await this._selectCourse(this.target.swapFromId)
            const success = await this._resolveSelectSuccess(raw, this.target.swapFromId)
            this._update({ lastResult: summarizeResult(raw) })
            return {
                success,
                captcha: isCaptchaResult(raw),
                raw
            }
        } catch (error) {
            if (!this._stopRequested) {
                this.logger.warn(`Target ${this.target.cttId} rollback failed: ${error.message || error}`)
            }
            return { success: false, captcha: false, raw: null }
        }
    }

    getStatus() {
        return {
            courseCode: this.target.courseCode,
            cttId: this.target.cttId,
            swapFromId: this.target.swapFromId || '',
            running: this._running,
            ...this.state
        }
    }
}

module.exports = {
    CourseWorker,
    hasAvailableSeat,
    isCancelSuccessResult,
    isCaptchaResult,
    isExplicitFailureResult,
    isSelectRepeatResult,
    isSelectSuccessResult,
    summarizeLesson,
    summarizeResult
}
