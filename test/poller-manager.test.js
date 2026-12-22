const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const { CourseWorker } = require('../lib/course-worker')
const { PollerManager } = require('../lib/poller-manager')

const quietLogger = {
    debug() {},
    info() {},
    warn() {},
    error() {}
}

class FakeWorker {
    constructor(options) {
        this.target = options.target
        this.state = options.state
        this._running = false
        this.starts = 0
        this.stops = 0
    }

    start() {
        this._running = true
        this.starts += 1
        this.state.status = 'checking'
        return Promise.resolve()
    }

    stop() {
        this._running = false
        this.stops += 1
        return Promise.resolve()
    }

    resume() {
        this.state.status = 'idle'
        return this.start()
    }

    isRunning() {
        return this._running
    }

    _update(patch) {
        Object.assign(this.state, patch)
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

function createClient() {
    return {
        setCookie() {},
        getCookie() {
            return { JSESSIONID: '', array: '' }
        }
    }
}

function pollingConfig(stateFile, overrides = {}) {
    return {
        enabled: true,
        intervalMs: 3000,
        checkIfFull: true,
        autoResume: true,
        requestTimeoutMs: 15000,
        sessionCheckIntervalMs: 7200000,
        stateFile,
        username: 'student',
        password: 'secret',
        targets: [
            { courseCode: 'C001', cttId: '1001', swapFromId: '' }
        ],
        ...overrides
    }
}

test('PollerManager starts, persists, restores, and stops background work', async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlsf-poller-'))
    const stateFile = path.join(rootDir, 'runtime.json')

    const first = new PollerManager({
        client: createClient(),
        pollingConfig: pollingConfig(stateFile),
        logger: quietLogger,
        WorkerClass: FakeWorker,
        saveThrottleMs: 0
    })
    await first.init()
    assert.equal(first.getStatus().enabled, true)
    assert.equal(first.getStatus().running, true)
    assert.equal(first.getStatus().stats.total, 1)
    assert.equal(first.getStatus().session.watchdog.enabled, true)
    assert.equal(first.getStatus().session.watchdog.intervalMs, 7200000)
    await first.shutdown()

    const persisted = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    assert.equal(persisted.enabled, true)
    assert.equal(persisted.targets[0].cttId, '1001')
    assert.equal(persisted.cookie, null)

    const second = new PollerManager({
        client: createClient(),
        pollingConfig: pollingConfig(stateFile, { enabled: false, targets: [] }),
        logger: quietLogger,
        WorkerClass: FakeWorker,
        saveThrottleMs: 0
    })
    await second.init()
    assert.equal(second.getStatus().enabled, true)
    assert.equal(second.getStatus().running, true)
    await second.stop()

    const stopped = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    assert.equal(stopped.enabled, false)
    assert.equal(second.getStatus().enabled, false)
    assert.equal(second.getStatus().session.watchdog.enabled, false)
})

test('PollerManager keeps successful and captcha-paused targets stopped after restart', async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlsf-poller-'))
    const stateFile = path.join(rootDir, 'runtime.json')
    fs.writeFileSync(stateFile, JSON.stringify({
        version: 1,
        enabled: true,
        cookie: null,
        settings: { intervalMs: 3000, checkIfFull: true },
        targets: [
            { courseCode: 'C001', cttId: '1001', swapFromId: '' },
            { courseCode: 'C002', cttId: '1002', swapFromId: '' }
        ],
        targetStates: {
            1001: { status: 'success' },
            1002: { status: 'paused_captcha' }
        }
    }))

    const manager = new PollerManager({
        client: createClient(),
        pollingConfig: pollingConfig(stateFile, { targets: [] }),
        logger: quietLogger,
        WorkerClass: FakeWorker,
        saveThrottleMs: 0
    })
    await manager.init()

    const status = manager.getStatus()
    assert.equal(status.running, false)
    assert.equal(status.stats.completed, 1)
    assert.equal(status.stats.pausedCaptcha, 1)
    await manager.shutdown()
})

test('PollerManager runtime API accepts 100ms and rejects values below the minimum', async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlsf-poller-'))
    const stateFile = path.join(rootDir, 'runtime.json')
    const manager = new PollerManager({
        client: createClient(),
        pollingConfig: pollingConfig(stateFile, { enabled: false }),
        logger: quietLogger,
        WorkerClass: FakeWorker,
        saveThrottleMs: 0
    })
    await manager.init()

    const status = await manager.start({ intervalMs: 100 })
    assert.equal(status.settings.intervalMs, 100)
    await assert.rejects(
        () => manager.start({ intervalMs: 99 }),
        /between 100 and 3600000/
    )
    await manager.shutdown()
})

test('PollerManager configure updates targets and settings without changing enabled state', async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlsf-poller-'))
    const stateFile = path.join(rootDir, 'runtime.json')
    const manager = new PollerManager({
        client: createClient(),
        pollingConfig: pollingConfig(stateFile),
        logger: quietLogger,
        WorkerClass: FakeWorker,
        saveThrottleMs: 0
    })
    await manager.init()

    const empty = await manager.configure({
        targets: [],
        intervalMs: 100,
        checkIfFull: false
    })
    assert.equal(empty.enabled, true)
    assert.equal(empty.running, false)
    assert.equal(empty.stats.total, 0)
    assert.equal(empty.settings.intervalMs, 100)
    assert.equal(empty.settings.checkIfFull, false)

    const restored = await manager.configure({
        targets: [{ courseCode: 'C002', cttId: '1002', swapFromId: '' }]
    })
    assert.equal(restored.enabled, true)
    assert.equal(restored.running, true)
    assert.equal(restored.stats.total, 1)
    assert.equal(restored.targets[0].cttId, '1002')
    await manager.shutdown()
})

test('PollerManager watchdog invokes session health checks and exposes the result', async () => {
    class FakeSession {
        constructor() {
            this.checkCalls = 0
        }

        getStatus() {
            return {
                hasCookie: true,
                hasCredentials: true
            }
        }

        async checkHealth() {
            this.checkCalls += 1
            return {
                ok: true,
                reloggedIn: true,
                message: 'repaired'
            }
        }
    }

    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlsf-poller-'))
    const stateFile = path.join(rootDir, 'runtime.json')
    const manager = new PollerManager({
        client: createClient(),
        pollingConfig: pollingConfig(stateFile, { enabled: false }),
        logger: quietLogger,
        WorkerClass: FakeWorker,
        SessionClass: FakeSession,
        saveThrottleMs: 0
    })
    await manager.init()
    await manager.start({ force: true })

    await manager._runSessionHealthCheck()
    const status = manager.getStatus()

    assert.equal(manager.session.checkCalls, 1)
    assert.equal(status.session.watchdog.lastCheck.ok, true)
    assert.equal(status.session.watchdog.lastCheck.reloggedIn, true)
    await manager.shutdown()
})

test('PollerManager configure aborts hung in-flight worker requests', async () => {
    let aborts = 0
    const hangingClient = {
        setCookie() {},
        getCookie() {
            return { JSESSIONID: '', array: '' }
        },
        getAccData(courseCode, options = {}) {
            return new Promise((resolve, reject) => {
                const abort = () => {
                    aborts += 1
                    const error = new Error('aborted')
                    error.code = 'ABORTED'
                    reject(error)
                }
                if (options.signal?.aborted) {
                    abort()
                } else {
                    options.signal?.addEventListener('abort', abort, { once: true })
                }
            })
        }
    }
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlsf-poller-'))
    const stateFile = path.join(rootDir, 'runtime.json')
    const manager = new PollerManager({
        client: hangingClient,
        pollingConfig: pollingConfig(stateFile, { intervalMs: 1000 }),
        logger: quietLogger,
        WorkerClass: CourseWorker,
        saveThrottleMs: 0
    })
    await manager.init()
    await new Promise(resolve => setTimeout(resolve, 20))

    const started = Date.now()
    const status = await Promise.race([
        manager.configure({ checkIfFull: false, intervalMs: 1000 }),
        new Promise((resolve, reject) => {
            setTimeout(() => reject(new Error('configure timed out')), 1000)
        })
    ])

    assert.equal(status.settings.checkIfFull, false)
    assert.ok(Date.now() - started < 500)
    assert.ok(aborts >= 1)
    await manager.shutdown()
})
