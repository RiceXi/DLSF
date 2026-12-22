const fs = require('fs')
const path = require('path')
const { CourseWorker } = require('./course-worker')
const { normalizeTargets, parseBoolean, parseInteger } = require('./config')
const { SessionManager } = require('./session-manager')

class JsonStateStore {
    constructor(filePath, logger) {
        this.filePath = filePath
        this.logger = logger || console
        this._writeQueue = Promise.resolve()
    }

    load() {
        try {
            if (!fs.existsSync(this.filePath)) {
                return {}
            }
            const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
        } catch (error) {
            this.logger.warn(`Failed to read state file ${this.filePath}: ${error.message}`)
            return {}
        }
    }

    save(state) {
        const snapshot = JSON.stringify(state, null, 2)
        this._writeQueue = this._writeQueue
            .catch(() => {})
            .then(async () => {
                const directory = path.dirname(this.filePath)
                await fs.promises.mkdir(directory, { recursive: true })
                const temporary = `${this.filePath}.${process.pid}.tmp`
                await fs.promises.writeFile(temporary, snapshot, { encoding: 'utf8', mode: 0o600 })
                try {
                    await fs.promises.rename(temporary, this.filePath)
                } catch (error) {
                    if (!['EEXIST', 'EPERM'].includes(error.code)) {
                        throw error
                    }
                    await fs.promises.rm(this.filePath, { force: true })
                    await fs.promises.rename(temporary, this.filePath)
                }
                if (process.platform !== 'win32') {
                    await fs.promises.chmod(this.filePath, 0o600)
                }
            })
        return this._writeQueue
    }
}

class PollerManager {
    constructor(options) {
        this.client = options.client
        this.pollingConfig = options.pollingConfig
        this.logger = options.logger || console
        this.store = options.store || new JsonStateStore(this.pollingConfig.stateFile, this.logger)
        this.WorkerClass = options.WorkerClass || CourseWorker
        this.SessionClass = options.SessionClass || SessionManager
        this.saveThrottleMs = options.saveThrottleMs ?? 5000
        this.workerOptions = options.workerOptions || {}
        this.now = options.now || (() => Date.now())

        this._targets = []
        this._workers = new Map()
        this._targetStates = {}
        this._saveTimer = null
        this._lastSaveAt = 0
        this._sessionWatchdogTimer = null
        this._sessionWatchdogRunning = false
        this._lastSessionCheckResult = null
        this._applyingConfig = false
        this._configQueue = Promise.resolve()
        this._initialized = false
        this._state = {
            version: 1,
            enabled: false,
            cookie: null,
            settings: {
                intervalMs: this.pollingConfig.intervalMs,
                checkIfFull: this.pollingConfig.checkIfFull
            },
            targets: [],
            targetStates: {}
        }
    }

    async init() {
        const persisted = this.store.load()
        const persistedSettings = persisted.settings && typeof persisted.settings === 'object' ? persisted.settings : {}
        const intervalMs = parseInteger(persistedSettings.intervalMs, this.pollingConfig.intervalMs, 100, 3600000)
        const checkIfFull = parseBoolean(persistedSettings.checkIfFull, this.pollingConfig.checkIfFull)

        let targets = []
        if (this.pollingConfig.targets.length > 0) {
            targets = this.pollingConfig.targets
        } else {
            try {
                targets = normalizeTargets(persisted.targets, false)
            } catch (error) {
                targets = []
            }
        }

        this._state = {
            version: 1,
            enabled: this.pollingConfig.enabled || persisted.enabled === true,
            cookie: persisted.cookie && typeof persisted.cookie === 'object' ? {
                JSESSIONID: persisted.cookie.JSESSIONID || '',
                array: persisted.cookie.array || ''
            } : null,
            settings: {
                intervalMs,
                checkIfFull
            },
            targets,
            targetStates: persisted.targetStates && typeof persisted.targetStates === 'object' && !Array.isArray(persisted.targetStates)
                ? persisted.targetStates
                : {}
        }
        this._targets = targets
        this._targetStates = this._state.targetStates

        this.session = new this.SessionClass({
            client: this.client,
            username: this.pollingConfig.username,
            password: this.pollingConfig.password,
            cookie: this._state.cookie,
            logger: this.logger,
            onCookieChange: cookie => {
                this._state.cookie = cookie
                this._persistNow().catch(error => {
                    this.logger.error(`Failed to persist polling session: ${error.message}`)
                })
            }
        })

        this._buildWorkers()
        this._initialized = true

        if (this._state.enabled && this.pollingConfig.autoResume) {
            this.logger.info(`Background polling enabled for ${this._workers.size} target(s)`)
            for (const worker of this._workers.values()) {
                if (!['success', 'paused_captcha'].includes(worker.state.status)) {
                    worker.start()
                }
            }
        }
        this._syncSessionWatchdog()
        this._scheduleSave(0)
    }

    _ensureInitialized() {
        if (!this._initialized) {
            throw new Error('PollerManager.init() must be called first')
        }
    }

    _buildWorkers() {
        this._workers = new Map()
        for (const target of this._targets) {
            const persistedState = this._targetStates[target.cttId]
                ? { ...this._targetStates[target.cttId] }
                : {}
            if (['running', 'starting', 'checking', 'swapping', 'selecting'].includes(persistedState.status)) {
                persistedState.status = 'idle'
            }
            this._targetStates[target.cttId] = persistedState
            const worker = new this.WorkerClass({
                target,
                session: this.session,
                logger: this.logger,
                intervalMs: this._state.settings.intervalMs,
                checkIfFull: this._state.settings.checkIfFull,
                progressLogIntervalMs: this.pollingConfig.progressLogIntervalMs ?? 30000,
                state: persistedState,
                onUpdate: updated => this._onWorkerUpdate(updated),
                ...this.workerOptions
            })
            this._workers.set(target.cttId, worker)
        }
    }

    _validateRuntimeOptions(options = {}) {
        let intervalMs = this._state.settings.intervalMs
        let checkIfFull = this._state.settings.checkIfFull
        if (options.intervalMs !== undefined || options.interval_ms !== undefined) {
            const raw = options.intervalMs ?? options.interval_ms
            const parsed = Number(raw)
            if (!Number.isInteger(parsed) || parsed < 100 || parsed > 3600000) {
                throw new Error('intervalMs must be an integer between 100 and 3600000')
            }
            intervalMs = parsed
        }
        if (options.checkIfFull !== undefined || options.check_if_full !== undefined) {
            checkIfFull = parseBoolean(options.checkIfFull ?? options.check_if_full, checkIfFull)
        }

        let targets = null
        if (options.targets !== undefined) {
            if (!Array.isArray(options.targets)) {
                throw new Error('targets must be an array')
            }
            targets = normalizeTargets(options.targets, true)
        }

        return { intervalMs, checkIfFull, targets }
    }

    async _applyRuntimeConfig(options, behavior) {
        this._ensureInitialized()
        const validated = this._validateRuntimeOptions(options)
        const nextTargets = validated.targets !== null ? validated.targets : this._targets
        if (behavior.requireTargets && nextTargets.length === 0) {
            throw new Error('At least one polling target is required')
        }

        this._stopSessionWatchdog()
        this._state.settings.intervalMs = validated.intervalMs
        this._state.settings.checkIfFull = validated.checkIfFull
        this._state.targets = nextTargets
        if (behavior.enabled !== null) {
            this._state.enabled = behavior.enabled
        }
        this._targets = nextTargets

        const activeTargetIds = new Set(nextTargets.map(target => target.cttId))
        for (const cttId of Object.keys(this._targetStates)) {
            if (!activeTargetIds.has(cttId)) {
                delete this._targetStates[cttId]
            }
        }

        this._applyingConfig = true
        try {
            await this._stopWorkers({ markDisabled: false })
            this._buildWorkers()

            if (this._state.enabled) {
                for (const target of this._targets) {
                    const state = this._targetStates[target.cttId]
                    if (behavior.force === true) {
                        state.status = 'idle'
                        state.completedAt = null
                        state.pausedAt = null
                        state.lastMessage = 'Background polling started'
                    }
                    if (['success', 'paused_captcha'].includes(state.status)) {
                        continue
                    }
                    this._workers.get(target.cttId).start()
                }
            }
        } finally {
            this._applyingConfig = false
        }

        if (this._state.enabled) {
            this.logger.info(`Background polling configured for ${this._targets.length} target(s)`)
        } else {
            this.logger.info(`Background polling configuration saved while disabled (${this._targets.length} target(s))`)
        }
        this._syncSessionWatchdog()
        await this._persistNow()
        return this.getStatus()
    }

    async start(options = {}) {
        return this._enqueueRuntimeConfig(options, {
            enabled: true,
            requireTargets: true,
            force: options.force === true
        })
    }

    async configure(options = {}) {
        return this._enqueueRuntimeConfig(options, {
            enabled: null,
            requireTargets: false,
            force: options.force === true
        })
    }

    _enqueueRuntimeConfig(options, behavior) {
        const run = () => this._applyRuntimeConfig(options, behavior)
        const queued = this._configQueue.then(run, run)
        this._configQueue = queued.catch(() => {})
        return queued
    }

    async stop() {
        this._ensureInitialized()
        this._state.enabled = false
        this._stopSessionWatchdog()
        await this._stopWorkers({ markDisabled: true })
        this.logger.info('Background polling stopped')
        await this._persistNow()
        return this.getStatus()
    }

    async resume(targetId) {
        this._ensureInitialized()
        if (this._targets.length === 0) {
            throw new Error('No polling targets are configured')
        }

        this._state.enabled = true
        let resumed = 0
        for (const [cttId, worker] of this._workers.entries()) {
            if (targetId && String(cttId) !== String(targetId)) {
                continue
            }
            if (!worker.isRunning()) {
                worker.resume()
                resumed += 1
            }
        }

        if (targetId && resumed === 0 && !this._workers.has(String(targetId))) {
            throw new Error(`Unknown polling target: ${targetId}`)
        }
        this.logger.info(`Background polling resumed for ${resumed} target(s)`)
        this._syncSessionWatchdog()
        await this._persistNow()
        return this.getStatus()
    }

    async _stopWorkers(options) {
        const tasks = Array.from(this._workers.values()).map(worker => worker.stop())
        await Promise.allSettled(tasks)
        if (options.markDisabled) {
            for (const worker of this._workers.values()) {
                worker._update({
                    status: 'stopped',
                    lastMessage: 'Background polling stopped'
                })
            }
        }
    }

    async shutdown() {
        if (!this._initialized) {
            return
        }
        if (this._saveTimer) {
            clearTimeout(this._saveTimer)
            this._saveTimer = null
        }
        this._stopSessionWatchdog()
        await this._stopWorkers({ markDisabled: false })
        await this._persistNow()
    }

    _onWorkerUpdate(worker) {
        this._targetStates[worker.target.cttId] = worker.state
        if (!this._applyingConfig) {
            this._syncSessionWatchdog()
        }
        const terminal = ['success', 'paused_captcha'].includes(worker.state.status)
        this._scheduleSave(terminal ? 0 : this.saveThrottleMs)
    }

    _hasActiveWorkers() {
        if (!this._state.enabled) {
            return false
        }
        return Array.from(this._workers.values()).some(worker => {
            return worker.isRunning() && !['success', 'paused_captcha'].includes(worker.state.status)
        })
    }

    _syncSessionWatchdog() {
        if (this._hasActiveWorkers()) {
            this._startSessionWatchdog()
        } else {
            this._stopSessionWatchdog()
        }
    }

    _startSessionWatchdog() {
        if (this._sessionWatchdogTimer) {
            return
        }
        const intervalMs = this.pollingConfig.sessionCheckIntervalMs ?? 2 * 60 * 60 * 1000
        if (!intervalMs || intervalMs <= 0) {
            return
        }
        this._sessionWatchdogTimer = setInterval(() => {
            this._runSessionHealthCheck().catch(error => {
                this.logger.warn(`Scheduled session health check error: ${error.message || error}`)
            })
        }, intervalMs)
        this._sessionWatchdogTimer.unref?.()
        this.logger.info(`Session watchdog enabled: checking every ${Math.round(intervalMs / 60000)} minute(s)`)
    }

    _stopSessionWatchdog() {
        if (this._sessionWatchdogTimer) {
            clearInterval(this._sessionWatchdogTimer)
            this._sessionWatchdogTimer = null
        }
    }

    async _runSessionHealthCheck() {
        if (this._sessionWatchdogRunning || !this._hasActiveWorkers()) {
            return
        }
        this._sessionWatchdogRunning = true
        try {
            const result = await this.session.checkHealth()
            this._lastSessionCheckResult = {
                at: this.now(),
                ...result
            }
            if (result.reloggedIn) {
                this._scheduleSave(0)
            }
        } finally {
            this._sessionWatchdogRunning = false
            this._syncSessionWatchdog()
        }
    }

    _scheduleSave(delayMs) {
        if (this._saveTimer) {
            if (delayMs === 0) {
                clearTimeout(this._saveTimer)
            } else {
                return
            }
        }
        const elapsed = this.now() - this._lastSaveAt
        const wait = Math.max(0, delayMs === 0 ? 0 : this.saveThrottleMs - elapsed)
        this._saveTimer = setTimeout(() => {
            this._saveTimer = null
            this._persistNow().catch(error => {
                this.logger.error(`Failed to persist polling state: ${error.message}`)
            })
        }, wait)
        this._saveTimer.unref?.()
    }

    _snapshot() {
        return {
            version: 1,
            enabled: this._state.enabled,
            cookie: this._state.cookie,
            settings: { ...this._state.settings },
            targets: this._targets.map(target => ({ ...target })),
            targetStates: Object.fromEntries(
                Object.entries(this._targetStates).map(([cttId, state]) => [cttId, { ...state }])
            ),
            updatedAt: new Date(this.now()).toISOString()
        }
    }

    async _persistNow() {
        if (this._saveTimer) {
            clearTimeout(this._saveTimer)
            this._saveTimer = null
        }
        this._lastSaveAt = this.now()
        await this.store.save(this._snapshot())
    }

    getStatus() {
        const targets = this._targets.map(target => {
            const worker = this._workers.get(target.cttId)
            if (worker) {
                return worker.getStatus()
            }
            return {
                courseCode: target.courseCode,
                cttId: target.cttId,
                swapFromId: target.swapFromId || '',
                running: false,
                ...(this._targetStates[target.cttId] || {})
            }
        })

        let session = this.session?.getStatus ? this.session.getStatus() : null
        if (session) {
            session = {
                ...session,
                watchdog: {
                    enabled: !!this._sessionWatchdogTimer,
                    running: this._sessionWatchdogRunning,
                    intervalMs: this.pollingConfig.sessionCheckIntervalMs ?? 2 * 60 * 60 * 1000,
                    lastCheck: this._lastSessionCheckResult
                }
            }
        }

        return {
            enabled: this._state.enabled,
            running: targets.some(target => target.running),
            settings: {
                intervalMs: this._state.settings.intervalMs,
                checkIfFull: this._state.settings.checkIfFull
            },
            session,
            stats: {
                total: targets.length,
                running: targets.filter(target => target.running).length,
                waitingFull: targets.filter(target => target.status === 'waiting_full').length,
                completed: targets.filter(target => target.status === 'success').length,
                pausedCaptcha: targets.filter(target => target.status === 'paused_captcha').length
            },
            targets
        }
    }
}

module.exports = {
    JsonStateStore,
    PollerManager
}
