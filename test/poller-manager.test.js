const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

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
