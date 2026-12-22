#!/usr/bin/env node

const path = require('path')
const express = require('express')
const simpleGit = require('simple-git')
const ejs = require('ejs')
const log4js = require('log4js')
const WebSocket = require('ws')

const { loadConfig } = require('./lib/config')
const { JwglClient } = require('./lib/jwgl-client')
const { PollerManager } = require('./lib/poller-manager')
const { LogBuffer } = require('./lib/log-buffer')

const ROOT_DIR = __dirname
const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const QUIET_API_PATHS = new Set([
    '/api/dlsf/ping',
    '/api/dlsf/worker/status',
    '/api/dlsf/worker/logs'
])

console.log(`
██████╗ ██╗     ███████╗    ███████╗██╗   ██╗ ██████╗██╗  ██╗███████╗██████╗ 
██╔══██╗██║     ██╔════╝    ██╔════╝██║   ██║██╔════╝██║ ██╔╝██╔════╝██╔══██╗
██║  ██║██║     ███████╗    █████╗  ██║   ██║██║     █████╔╝ █████╗  ██████╔╝
██║  ██║██║     ╚════██║    ██╔══╝  ██║   ██║██║     ██╔═██╗ ██╔══╝  ██╔══██╗
██████╔╝███████╗███████║    ██║     ╚██████╔╝╚██████╗██║  ██╗███████╗██║  ██║
╚═════╝ ╚══════╝╚══════╝    ╚═╝      ╚═════╝  ╚═════╝╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝`)
console.log('DLS FUCKER @PotatoDev | Ubuntu/Linux service edition')
console.log('============================================================================')

function isLoopbackIp(ip) {
    return LOOPBACK_IPS.has(ip)
}

function sanitizeLogUrl(url) {
    return String(url).replace(/([?&](?:password|j|a|username)=)[^&]*/gi, '$1***')
}

function closeServer(server) {
    return new Promise(resolve => {
        if (!server || !server.listening) {
            resolve()
            return
        }
        server.close(() => resolve())
    })
}

function closeWebSocketServer(wss) {
    return new Promise(resolve => {
        if (!wss) {
            resolve()
            return
        }
        try {
            wss.close(() => resolve())
        } catch (error) {
            resolve()
        }
    })
}

async function main() {
    let config
    try {
        config = loadConfig({ rootDir: ROOT_DIR })
    } catch (error) {
        console.error(`[FATAL] ${error.message}`)
        process.exit(1)
    }

    const logBuffer = new LogBuffer(500)
    const memoryAppender = {
        configure: () => loggingEvent => {
            logBuffer.push(loggingEvent)
        }
    }
    log4js.configure({
        appenders: {
            stdout: { type: 'console' },
            memory: { type: memoryAppender }
        },
        categories: {
            default: {
                appenders: ['stdout', 'memory'],
                level: config.logLevel
            }
        }
    })
    const logger = log4js.getLogger('main')
    logger.level = config.logLevel
    logger.info(`Configuration loaded from ${config.configPath}`)

    const client = new JwglClient({
        logger,
        timeoutMs: config.polling.requestTimeoutMs
    })
    const poller = new PollerManager({
        client,
        pollingConfig: config.polling,
        logger
    })
    await poller.init()

    const app = express()
    app.disable('x-powered-by')
    app.set('trust proxy', false)

    if (config.safeMode) {
        app.use((req, res, next) => {
            if (!isLoopbackIp(req.ip)) {
                logger.warn(`Blocked non-local request from ${req.ip}`)
                res.status(403).send('DLSF_403_FORBIDDEN')
                return
            }
            next()
        })
    } else {
        logger.warn('Safe mode is disabled; make sure the service is protected by a firewall or reverse proxy')
    }

    app.use((req, res, next) => {
        if (req.path.startsWith('/api') && !QUIET_API_PATHS.has(req.path)) {
            logger.info(`${req.method} ${sanitizeLogUrl(req.originalUrl)}`)
        }
        next()
    })
    app.use(express.json({ limit: '64kb' }))

    function clientForRequest(req) {
        return new JwglClient({
            logger,
            timeoutMs: config.polling.requestTimeoutMs,
            cookie: {
                JSESSIONID: req.query.j || '',
                array: req.query.a || ''
            }
        })
    }

    function proxyRoute(operation) {
        return async (req, res) => {
            try {
                const result = await operation(clientForRequest(req), req)
                res.json(result || { DLSF_SUCCESS: false })
            } catch (error) {
                logger.error(`${req.method} ${req.path} failed: ${error.message || error}`)
                res.json({ DLSF_SUCCESS: false })
            }
        }
    }

    app.get('/api/dlsf/ping', (req, res) => {
        res.json({ ok: true, timestamp: Date.now() })
    })

    app.get('/healthz', (req, res) => {
        const polling = poller.getStatus()
        res.json({
            ok: true,
            uptimeSeconds: Math.round(process.uptime()),
            polling: {
                enabled: polling.enabled,
                running: polling.running,
                stats: polling.stats
            }
        })
    })

    app.get('/api/studentui/initstudinfo', proxyRoute((client, req) => {
        return client.getStudentInfo(req.query._ ? { _: req.query._ } : {})
    }))

    app.get('/api/selectcourse/initACC', proxyRoute((client, req) => {
        return client.getAccData(req.query.courseCode)
    }))

    app.post('/api/selectcourse/scSubmit', proxyRoute((client, req) => {
        return client.submitCourse(req.query.cttId)
    }))

    app.post('/api/selectcourse/cancelSC', proxyRoute((client, req) => {
        return client.cancelCourse(req.query.courseCode, req.query.classNo, req.query.cancelType || '1')
    }))

    app.get('/api/common/semesterSS', proxyRoute(client => client.getSemesters()))

    app.get('/api/StudentCourseTable/getData', proxyRoute((client, req) => {
        return client.getCourseTable(req.query.studentCode, req.query.yearTermId, req.query.yearTermName)
    }))

    app.get('/api/PublicQuery/getSelectCourseTermList', proxyRoute((client, req) => {
        return client.getPublicCourseList(req.query.termId)
    }))

    app.get('/api/selectcourse/initSelCourses', proxyRoute(client => client.getSelectedCourses()))

    app.get('/api/dlsf/loginGetToken', async (req, res) => {
        try {
            const loginClient = new JwglClient({
                logger,
                timeoutMs: config.polling.requestTimeoutMs
            })
            const result = await loginClient.login(req.query.username, req.query.password)
            if (!result.DLSF_SUCCESS) {
                logger.warn(`Manual login request failed: ${result.message || 'unknown error'}`)
                res.json({
                    DLSF_SUCCESS: false,
                    message: result.message === 'Invalid username or password'
                        ? '用户名或密码错误'
                        : '自动登陆失败，请手动填写 Cookie。'
                })
                return
            }
            logger.info('Manual login request succeeded')
            res.json(result)
        } catch (error) {
            logger.error(`Manual login request failed: ${error.message || error}`)
            res.json({ DLSF_SUCCESS: false, message: '自动登陆失败，请手动填写 Cookie。' })
        }
    })

    const git = simpleGit(ROOT_DIR)
    app.get('/api/dlsf/version', async (req, res) => {
        try {
            const log = await git.log()
            res.json({ currentVersion: log.latest.hash })
        } catch (error) {
            logger.warn('Git history is unavailable; version display is disabled')
            res.status(500).json({ DLSF_SUCCESS: false })
        }
    })

    function requireRemoteAdmin(req, res, next) {
        if (isLoopbackIp(req.ip)) {
            next()
            return
        }
        const expectedToken = process.env.DLSF_ADMIN_TOKEN || ''
        const authorization = req.get('authorization') || ''
        if (expectedToken && authorization === `Bearer ${expectedToken}`) {
            next()
            return
        }
        res.status(403).json({ DLSF_SUCCESS: false, message: 'Admin token required' })
    }

    app.get('/api/dlsf/worker/status', requireRemoteAdmin, (req, res) => {
        res.json(poller.getStatus())
    })

    app.get('/api/dlsf/worker/logs', requireRemoteAdmin, (req, res) => {
        const afterId = Number.parseInt(req.query.after, 10)
        const limit = Number.parseInt(req.query.limit, 10)
        res.json({
            logs: logBuffer.since(Number.isFinite(afterId) ? afterId : 0, Number.isFinite(limit) ? limit : undefined),
            latestId: logBuffer.latestId(),
            maxEntries: logBuffer.limit
        })
    })

    app.post('/api/dlsf/worker/start', requireRemoteAdmin, async (req, res) => {
        try {
            logger.info('Applying worker start configuration')
            const status = await poller.start(req.body || {})
            logger.info(`Worker poller enabled (${status.stats?.total || 0} target(s))`)
            res.json({ DLSF_SUCCESS: true, ...status })
        } catch (error) {
            logger.warn(`Worker start configuration failed: ${error.message}`)
            res.status(400).json({ DLSF_SUCCESS: false, message: error.message })
        }
    })

    app.post('/api/dlsf/worker/stop', requireRemoteAdmin, async (req, res) => {
        try {
            const status = await poller.stop()
            res.json({ DLSF_SUCCESS: true, ...status })
        } catch (error) {
            res.status(500).json({ DLSF_SUCCESS: false, message: error.message })
        }
    })

    app.post('/api/dlsf/worker/config', requireRemoteAdmin, async (req, res) => {
        try {
            const body = req.body || {}
            logger.info(
                `Applying worker configuration (interval=${body.intervalMs ?? 'unchanged'}, ` +
                `checkIfFull=${body.checkIfFull ?? 'unchanged'}, targets=${Array.isArray(body.targets) ? body.targets.length : 'unchanged'})`
            )
            const status = await poller.configure(req.body || {})
            logger.info(`Worker configuration applied (${status.stats?.total || 0} target(s))`)
            res.json({ DLSF_SUCCESS: true, ...status })
        } catch (error) {
            logger.warn(`Worker configuration failed: ${error.message}`)
            res.status(400).json({ DLSF_SUCCESS: false, message: error.message })
        }
    })

    app.post('/api/dlsf/worker/resume', requireRemoteAdmin, async (req, res) => {
        try {
            const status = await poller.resume(req.body?.targetId)
            res.json({ DLSF_SUCCESS: true, ...status })
        } catch (error) {
            res.status(400).json({ DLSF_SUCCESS: false, message: error.message })
        }
    })

    app.get('/', (req, res, next) => {
        ejs.renderFile(path.join(ROOT_DIR, 'views', 'index', 'index.ejs'))
            .then(html => res.send(html))
            .catch(next)
    })

    app.use(express.static(path.join(ROOT_DIR, 'public')))

    app.use((error, req, res, next) => {
        if (res.headersSent) {
            next(error)
            return
        }
        const status = error.type === 'entity.parse.failed' ? 400 : 500
        logger.error(`HTTP error on ${req.path}: ${error.message || error}`)
        res.status(status).json({ DLSF_SUCCESS: false, message: error.message || 'Internal server error' })
    })

    const httpServer = app.listen(config.port, config.host, () => {
        logger.info(`DLSF HTTP server listening on http://${config.host}:${config.port}`)
    })
    httpServer.on('error', error => {
        logger.fatal(`HTTP server error: ${error.message}`)
        shutdown('http-error', 1)
    })

    const wss = new WebSocket.Server({
        host: config.host,
        port: config.port + 1
    })
    wss.on('listening', () => {
        logger.info(`DLSF WebSocket server listening on ws://${config.host}:${config.port + 1}`)
    })
    wss.on('error', error => {
        logger.fatal(`WebSocket server error: ${error.message}`)
        shutdown('websocket-error', 1)
    })
    wss.on('connection', ws => {
        ws.send(JSON.stringify({ type: 'dlsf-ws-ready' }))
    })

    if (config.autoStartBrowser) {
        import('open')
            .then(module => module.default(`http://localhost:${config.port}`))
            .catch(error => logger.warn(`Failed to open the browser automatically: ${error.message}`))
    }

    let shutdownPromise = null
    function shutdown(signal, exitCode = 0) {
        if (shutdownPromise) {
            return shutdownPromise
        }
        shutdownPromise = (async () => {
            logger.info(`Shutting down (${signal})`)
            const forceExit = setTimeout(() => {
                console.error('[FATAL] Graceful shutdown timed out')
                process.exit(1)
            }, 20000)
            forceExit.unref()

            try {
                await poller.shutdown()
                for (const ws of wss.clients) {
                    ws.terminate()
                }
                await closeWebSocketServer(wss)
                await closeServer(httpServer)
            } catch (error) {
                logger.error(`Shutdown error: ${error.message || error}`)
                exitCode = 1
            }

            clearTimeout(forceExit)
            await new Promise(resolve => log4js.shutdown(() => resolve()))
            process.exit(exitCode)
        })()
        return shutdownPromise
    }

    process.on('SIGTERM', () => shutdown('SIGTERM'))
    process.on('SIGINT', () => shutdown('SIGINT'))
    process.on('unhandledRejection', reason => {
        logger.error(`Unhandled rejection: ${reason?.stack || reason}`)
    })
    process.on('uncaughtException', error => {
        logger.fatal(`Uncaught exception: ${error.stack || error}`)
        shutdown('uncaughtException', 1)
    })
}

main().catch(error => {
    console.error(`[FATAL] ${error.stack || error}`)
    process.exit(1)
})
