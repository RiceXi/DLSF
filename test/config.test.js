const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const { loadConfig, normalizeTargets } = require('../lib/config')

const TEMPLATE = path.join(__dirname, '..', 'config.yml.default')

function createTempRoot() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'dlsf-config-'))
}

test('loadConfig creates config.yml from the Linux-safe template', () => {
    const rootDir = createTempRoot()
    const config = loadConfig({ rootDir, env: {}, templatePath: TEMPLATE })

    assert.equal(config.port, 3000)
    assert.equal(config.host, '127.0.0.1')
    assert.equal(config.safeMode, true)
    assert.equal(config.autoStartBrowser, false)
    assert.equal(config.polling.enabled, false)
    assert.equal(config.polling.intervalMs, 3000)
    assert.equal(config.polling.progressLogIntervalMs, 30000)
    assert.equal(config.polling.sessionCheckIntervalMs, 7200000)
    assert.equal(config.polling.stateFile, path.join(rootDir, 'data', 'runtime.json'))
    assert.equal(fs.existsSync(config.configPath), true)
})

test('environment variables override config and polling credentials', () => {
    const rootDir = createTempRoot()
    loadConfig({ rootDir, env: {}, templatePath: TEMPLATE })
    const config = loadConfig({
        rootDir,
        templatePath: TEMPLATE,
        env: {
            DLSF_PORT: '4100',
            DLSF_SAFE_MODE: 'false',
            DLSF_POLLING_ENABLED: 'true',
            DLSF_INTERVAL_MS: '4500',
            DLSF_CHECK_IF_FULL: 'false',
            DLSF_PROGRESS_LOG_INTERVAL_MS: '15000',
            DLSF_SESSION_CHECK_INTERVAL_MS: '3600000',
            DLSF_USERNAME: 'student-id',
            DLSF_PASSWORD: 'secret'
        }
    })

    assert.equal(config.port, 4100)
    assert.equal(config.safeMode, false)
    assert.equal(config.host, '0.0.0.0')
    assert.equal(config.polling.enabled, true)
    assert.equal(config.polling.intervalMs, 4500)
    assert.equal(config.polling.checkIfFull, false)
    assert.equal(config.polling.progressLogIntervalMs, 15000)
    assert.equal(config.polling.sessionCheckIntervalMs, 3600000)
    assert.equal(config.polling.username, 'student-id')
    assert.equal(config.polling.password, 'secret')
})

test('loadConfig rejects an unsafe port range', () => {
    const rootDir = createTempRoot()
    loadConfig({ rootDir, env: {}, templatePath: TEMPLATE })
    assert.throws(
        () => loadConfig({ rootDir, env: { DLSF_PORT: '65535' }, templatePath: TEMPLATE }),
        /between 1024 and 65534/
    )
})

test('polling interval accepts a 100ms minimum and ignores lower values', () => {
    const rootDir = createTempRoot()
    loadConfig({ rootDir, env: {}, templatePath: TEMPLATE })

    const minimum = loadConfig({
        rootDir,
        templatePath: TEMPLATE,
        env: { DLSF_INTERVAL_MS: '100' }
    })
    const tooLow = loadConfig({
        rootDir,
        templatePath: TEMPLATE,
        env: { DLSF_INTERVAL_MS: '99' }
    })

    assert.equal(minimum.polling.intervalMs, 100)
    assert.equal(tooLow.polling.intervalMs, 3000)
})

test('session watchdog interval supports two hours, custom values, and disabling', () => {
    const rootDir = createTempRoot()
    loadConfig({ rootDir, env: {}, templatePath: TEMPLATE })

    const custom = loadConfig({
        rootDir,
        templatePath: TEMPLATE,
        env: { DLSF_SESSION_CHECK_INTERVAL_MS: '3600000' }
    })
    const disabled = loadConfig({
        rootDir,
        templatePath: TEMPLATE,
        env: { DLSF_SESSION_CHECK_INTERVAL_MS: '0' }
    })
    const tooFast = loadConfig({
        rootDir,
        templatePath: TEMPLATE,
        env: { DLSF_SESSION_CHECK_INTERVAL_MS: '59999' }
    })

    assert.equal(custom.polling.sessionCheckIntervalMs, 3600000)
    assert.equal(disabled.polling.sessionCheckIntervalMs, 0)
    assert.equal(tooFast.polling.sessionCheckIntervalMs, 7200000)
})

test('normalizeTargets accepts API aliases, deduplicates, and rejects bad IDs', () => {
    const targets = normalizeTargets([
        { courseCode: 'C001', cttId: '1001', swapFromId: '0999' },
        { course_code: 'C002', ctt_id: '1002', swap_from_id: '' },
        { courseCode: 'C001', cttId: '1001' }
    ])
    assert.deepEqual(targets, [
        { courseCode: 'C001', cttId: '1001', swapFromId: '0999' },
        { courseCode: 'C002', cttId: '1002', swapFromId: '' }
    ])
    assert.deepEqual(normalizeTargets([{ courseCode: 'C;rm', cttId: '1' }]), [])
    assert.throws(
        () => normalizeTargets([{ courseCode: 'C;rm', cttId: '1' }], true),
        /letters, digits/
    )
})
