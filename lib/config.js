const fs = require('fs')
const path = require('path')
const yaml = require('yaml')

const LOG_LEVELS = new Set(['TRACE', 'DEBUG', 'INFO', 'WARNING', 'ERROR', 'FATAL'])
const ID_PATTERN = /^[A-Za-z0-9_-]+$/

function parseBoolean(value, fallback) {
    if (value === undefined || value === null || value === '') {
        return fallback
    }
    if (typeof value === 'boolean') {
        return value
    }
    const normalized = String(value).trim().toLowerCase()
    if (['true', '1', 'yes', 'on'].includes(normalized)) {
        return true
    }
    if (['false', '0', 'no', 'off'].includes(normalized)) {
        return false
    }
    return fallback
}

function parseInteger(value, fallback, min, max) {
    if (value === undefined || value === null || value === '') {
        return fallback
    }
    const number = Number(value)
    if (!Number.isInteger(number) || number < min || number > max) {
        return fallback
    }
    return number
}

function normalizeTarget(raw, strict = false) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        if (strict) {
            throw new Error('Polling target must be an object')
        }
        return null
    }

    const courseCode = String(raw.course_code ?? raw.courseCode ?? '').trim()
    const cttId = String(raw.ctt_id ?? raw.cttId ?? raw.id ?? '').trim()
    const swapFromId = String(raw.swap_from_id ?? raw.swapFromId ?? '').trim()

    if (!ID_PATTERN.test(courseCode) || !ID_PATTERN.test(cttId) || (swapFromId && !ID_PATTERN.test(swapFromId))) {
        if (strict) {
            throw new Error('Polling target IDs may only contain letters, digits, underscores, and hyphens')
        }
        return null
    }

    return {
        courseCode,
        cttId,
        swapFromId
    }
}

function normalizeTargets(rawTargets, strict = false) {
    if (!Array.isArray(rawTargets)) {
        if (strict && rawTargets !== undefined && rawTargets !== null) {
            throw new Error('polling.targets must be an array')
        }
        return []
    }

    const targets = []
    const seen = new Set()
    for (const raw of rawTargets) {
        const target = normalizeTarget(raw, strict)
        if (!target) {
            continue
        }
        if (seen.has(target.cttId)) {
            if (strict) {
                throw new Error(`Duplicate polling target ctt_id: ${target.cttId}`)
            }
            continue
        }
        seen.add(target.cttId)
        targets.push(target)
    }
    return targets
}

function resolveConfigPath(rootDir, env) {
    if (env.DLSF_CONFIG) {
        return path.resolve(rootDir, env.DLSF_CONFIG)
    }
    return path.join(rootDir, 'config.yml')
}

function loadConfig(options = {}) {
    const rootDir = path.resolve(options.rootDir || path.join(__dirname, '..'))
    const env = options.env || process.env
    const templatePath = options.templatePath || path.join(rootDir, 'config.yml.default')
    const configPath = resolveConfigPath(rootDir, env)

    if (!fs.existsSync(configPath)) {
        fs.mkdirSync(path.dirname(configPath), { recursive: true })
        fs.copyFileSync(templatePath, configPath)
        if (process.platform !== 'win32') {
            fs.chmodSync(configPath, 0o600)
        }
    }

    let rawConfig
    try {
        rawConfig = yaml.parse(fs.readFileSync(configPath, 'utf8')) || {}
    } catch (error) {
        const wrapped = new Error(`Failed to parse ${configPath}: ${error.message}`)
        wrapped.cause = error
        throw wrapped
    }

    if (typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
        throw new Error(`${configPath} must contain a YAML object`)
    }

    const rawPort = env.DLSF_PORT ?? rawConfig.port ?? 3000
    const port = Number(rawPort)
    if (!Number.isInteger(port) || port < 1024 || port > 65534) {
        throw new Error('port must be an integer between 1024 and 65534')
    }

    const safeMode = parseBoolean(env.DLSF_SAFE_MODE, rawConfig.safe_mode !== false)
    const host = String(env.DLSF_HOST || (safeMode ? '127.0.0.1' : '0.0.0.0')).trim()
    if (!host) {
        throw new Error('host must not be empty')
    }

    const rawLogLevel = String(env.DLSF_LOG_LEVEL || rawConfig.log_level || 'INFO').toUpperCase()
    const logLevel = LOG_LEVELS.has(rawLogLevel) ? rawLogLevel : 'INFO'

    const legacyBrowserFlag = rawConfig.auto_start_browser ?? rawConfig.auto_satart_browser
    const autoStartBrowser = parseBoolean(env.DLSF_AUTO_START_BROWSER, parseBoolean(legacyBrowserFlag, false))

    const rawPolling = rawConfig.polling && typeof rawConfig.polling === 'object' ? rawConfig.polling : {}
    const intervalMs = parseInteger(env.DLSF_INTERVAL_MS ?? rawPolling.interval_ms, 3000, 100, 3600000)
    const requestTimeoutMs = parseInteger(
        env.DLSF_REQUEST_TIMEOUT_MS ?? rawPolling.request_timeout_ms,
        15000,
        1000,
        120000
    )
    const progressLogIntervalMs = parseInteger(
        env.DLSF_PROGRESS_LOG_INTERVAL_MS ?? rawPolling.progress_log_interval_ms,
        30000,
        1000,
        3600000
    )
    const rawSessionCheck = env.DLSF_SESSION_CHECK_INTERVAL_MS ?? rawPolling.session_check_interval_ms
    let sessionCheckIntervalMs = 2 * 60 * 60 * 1000
    if (rawSessionCheck !== undefined && rawSessionCheck !== null && rawSessionCheck !== '') {
        const parsedSessionCheck = Number(rawSessionCheck)
        if (parsedSessionCheck === 0 || (
            Number.isInteger(parsedSessionCheck) &&
            parsedSessionCheck >= 60000 &&
            parsedSessionCheck <= 7 * 24 * 60 * 60 * 1000
        )) {
            sessionCheckIntervalMs = parsedSessionCheck
        }
    }
    const stateFileSetting = env.DLSF_STATE_FILE || rawPolling.state_file || './data/runtime.json'
    const polling = {
        enabled: parseBoolean(env.DLSF_POLLING_ENABLED, rawPolling.enabled === true),
        intervalMs,
        checkIfFull: parseBoolean(env.DLSF_CHECK_IF_FULL, rawPolling.check_if_full !== false),
        autoResume: parseBoolean(env.DLSF_AUTO_RESUME, rawPolling.auto_resume !== false),
        requestTimeoutMs,
        progressLogIntervalMs,
        sessionCheckIntervalMs,
        stateFile: path.resolve(rootDir, stateFileSetting),
        username: String(env.DLSF_USERNAME ?? rawPolling.username ?? '').trim(),
        password: String(env.DLSF_PASSWORD ?? rawPolling.password ?? ''),
        targets: normalizeTargets(rawPolling.targets, true)
    }

    return {
        rootDir,
        configPath,
        port,
        host,
        safeMode,
        logLevel,
        autoStartBrowser,
        polling
    }
}

module.exports = {
    loadConfig,
    normalizeTarget,
    normalizeTargets,
    parseBoolean,
    parseInteger
}
