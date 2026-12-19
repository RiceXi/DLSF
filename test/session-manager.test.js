const test = require('node:test')
const assert = require('node:assert/strict')

const { SessionManager, isSessionInvalid } = require('../lib/session-manager')

function createLogger() {
    return {
        debug() {},
        info() {},
        warn() {},
        error() {}
    }
}

class ReloginClient {
    constructor() {
        this.cookie = { JSESSIONID: '', array: '' }
        this.loggedIn = false
        this.loginCalls = 0
    }

    setCookie(cookie) {
        this.cookie = { ...this.cookie, ...(cookie || {}) }
    }

    getCookie() {
        return { ...this.cookie }
    }

    async getStudentInfo() {
        return { success: this.loggedIn }
    }

    async login() {
        this.loginCalls += 1
        await new Promise(resolve => setImmediate(resolve))
        this.loggedIn = true
        return { DLSF_SUCCESS: true, JSESSIONID: 'fresh-j', array: 'fresh-array' }
    }
}

test('SessionManager probes once, logs in once, and retries the operation', async () => {
    const client = new ReloginClient()
    const savedCookies = []
    const session = new SessionManager({
        client,
        username: 'student',
        password: 'secret',
        logger: createLogger(),
        onCookieChange: cookie => savedCookies.push(cookie)
    })

    let operationCalls = 0
    const operation = async currentClient => {
        operationCalls += 1
        return currentClient.loggedIn
            ? { success: true, aaData: [] }
            : { DLSF_SUCCESS: false }
    }

    const [first, second] = await Promise.all([
        session.call(operation),
        session.call(operation)
    ])

    assert.equal(first.success, true)
    assert.equal(second.success, true)
    assert.equal(client.loginCalls, 1)
    assert.equal(operationCalls, 4)
    assert.equal(savedCookies.length, 1)
    assert.equal(savedCookies[0].JSESSIONID, 'fresh-j')
})

test('SessionManager does not relogin when the session probe succeeds', async () => {
    const client = new ReloginClient()
    client.loggedIn = true
    client.cookie = { JSESSIONID: 'existing-j', array: 'existing-array' }
    const session = new SessionManager({
        client,
        username: 'student',
        password: 'secret',
        logger: createLogger()
    })

    const result = await session.call(async () => ({ DLSF_SUCCESS: false }))
    assert.deepEqual(result, { DLSF_SUCCESS: false })
    assert.equal(client.loginCalls, 0)
    assert.equal(isSessionInvalid(result), true)
})

test('SessionManager respects login failure backoff', async () => {
    const client = new ReloginClient()
    let now = 1000
    client.login = async () => {
        client.loginCalls += 1
        return { DLSF_SUCCESS: false, message: 'bad password' }
    }
    const session = new SessionManager({
        client,
        username: 'student',
        password: 'wrong',
        logger: createLogger(),
        now: () => now,
        reloginBaseDelayMs: 30000
    })

    assert.equal(await session.relogin(), false)
    assert.equal(await session.relogin(), false)
    assert.equal(client.loginCalls, 1)
    now += 30001
    assert.equal(await session.relogin(), false)
    assert.equal(client.loginCalls, 2)
})

test('SessionManager health check re-establishes and verifies an expired session', async () => {
    const client = new ReloginClient()
    const session = new SessionManager({
        client,
        username: 'student',
        password: 'secret',
        logger: createLogger()
    })

    const result = await session.checkHealth()

    assert.equal(result.ok, true)
    assert.equal(result.reloggedIn, true)
    assert.equal(client.loginCalls, 1)
    assert.equal(session.getStatus().lastHealthCheckOk, true)
})

test('SessionManager health check keeps a healthy session without logging in again', async () => {
    const client = new ReloginClient()
    client.loggedIn = true
    client.cookie = { JSESSIONID: 'existing-j', array: 'existing-array' }
    const session = new SessionManager({
        client,
        username: 'student',
        password: 'secret',
        logger: createLogger()
    })

    const result = await session.checkHealth()

    assert.equal(result.ok, true)
    assert.equal(result.reloggedIn, false)
    assert.equal(client.loginCalls, 0)
})

test('SessionManager health check reports network failures without attempting login', async () => {
    const client = new ReloginClient()
    client.getStudentInfo = async () => {
        throw new Error('network offline')
    }
    const session = new SessionManager({
        client,
        username: 'student',
        password: 'secret',
        logger: createLogger()
    })

    const result = await session.checkHealth()

    assert.equal(result.ok, false)
    assert.equal(result.networkError, true)
    assert.equal(client.loginCalls, 0)
})
