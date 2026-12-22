function isSessionInvalid(result) {
    return !result || result.DLSF_SUCCESS === false
}

class SessionManager {
    constructor(options) {
        this.client = options.client
        this.username = options.username || ''
        this.password = options.password || ''
        this.logger = options.logger || console
        this.onCookieChange = options.onCookieChange || (() => {})
        this.reloginBaseDelayMs = options.reloginBaseDelayMs || 30000
        this.reloginMaxDelayMs = options.reloginMaxDelayMs || 30 * 60 * 1000
        this.now = options.now || (() => Date.now())

        this.probeInFlight = null
        this.reloginInFlight = null
        this.consecutiveFailures = 0
        this.lastLoginAttemptAt = 0
        this.lastLoginSuccessAt = 0
        this.nextLoginAt = 0
        this.lastLoginError = ''
        this.warnedMissingCredentials = false
        this.lastHealthCheckAt = 0
        this.lastHealthCheckOk = null
        this.lastHealthCheckMessage = ''

        this.client.setCookie(options.cookie)
    }

    _notifyCookieChange() {
        this.onCookieChange(this.client.getCookie())
    }

    _loginDelayMs() {
        const exponent = Math.max(0, this.consecutiveFailures - 1)
        return Math.min(this.reloginBaseDelayMs * (2 ** exponent), this.reloginMaxDelayMs)
    }

    async probe(signal) {
        if (this.probeInFlight) {
            return this.probeInFlight
        }
        this.probeInFlight = (async () => {
            try {
                const result = await this.client.getStudentInfo(
                    { _: `probe-${this.now()}` },
                    { signal }
                )
                return !!(result && result.success === true)
            } catch (error) {
                return false
            } finally {
                this.probeInFlight = null
            }
        })()
        return this.probeInFlight
    }

    async relogin(signal) {
        if (this.reloginInFlight) {
            return this.reloginInFlight
        }

        if (!this.username || !this.password) {
            if (!this.warnedMissingCredentials) {
                this.logger.warn('Polling session expired and no username/password is configured')
                this.warnedMissingCredentials = true
            }
            return false
        }

        const now = this.now()
        if (now < this.nextLoginAt) {
            return false
        }

        this.reloginInFlight = (async () => {
            this.lastLoginAttemptAt = now
            try {
                this.logger.info('Attempting automatic CAS login for background polling')
                const result = await this.client.login(this.username, this.password, { signal })
                if (!result || !result.DLSF_SUCCESS) {
                    this.consecutiveFailures += 1
                    const delay = this._loginDelayMs()
                    this.nextLoginAt = this.now() + delay
                    this.lastLoginError = result?.message || 'Unknown login failure'
                    this.logger.warn(`Automatic login failed (${this.consecutiveFailures}), retry after ${Math.round(delay / 1000)}s: ${this.lastLoginError}`)
                    return false
                }

                this.client.setCookie({
                    JSESSIONID: result.JSESSIONID,
                    array: result.array
                })
                this.consecutiveFailures = 0
                this.nextLoginAt = 0
                this.lastLoginSuccessAt = this.now()
                this.lastLoginError = ''
                this.warnedMissingCredentials = false
                this._notifyCookieChange()
                this.logger.info('Automatic CAS login succeeded')
                return true
            } catch (error) {
                if (signal?.aborted) {
                    this.logger.debug('Automatic login canceled because the worker stopped')
                    return false
                }
                this.consecutiveFailures += 1
                const delay = this._loginDelayMs()
                this.nextLoginAt = this.now() + delay
                this.lastLoginError = error.message || String(error)
                this.logger.warn(`Automatic login error (${this.consecutiveFailures}), retry after ${Math.round(delay / 1000)}s: ${this.lastLoginError}`)
                return false
            } finally {
                this.reloginInFlight = null
            }
        })()

        return this.reloginInFlight
    }

    _markHealthy(message) {
        this.consecutiveFailures = 0
        this.nextLoginAt = 0
        this.lastLoginError = ''
        this.lastHealthCheckOk = true
        this.lastHealthCheckMessage = message || 'Session is healthy'
    }

    async checkHealth() {
        this.lastHealthCheckAt = this.now()
        let firstResult
        try {
            firstResult = await this.client.getStudentInfo({ _: `session-watchdog-${this.lastHealthCheckAt}` })
        } catch (error) {
            this.lastHealthCheckOk = false
            this.lastHealthCheckMessage = `API health check failed: ${error.message || error}`
            this.logger.warn(this.lastHealthCheckMessage)
            return { ok: false, reloggedIn: false, networkError: true, message: this.lastHealthCheckMessage }
        }

        if (firstResult && firstResult.success === true) {
            this._markHealthy('Session is healthy')
            this.logger.info('Scheduled session health check succeeded')
            return { ok: true, reloggedIn: false, message: this.lastHealthCheckMessage }
        }

        if (await this.probe()) {
            this._markHealthy('Session recovered on confirmation probe')
            this.logger.info('Scheduled session health check recovered on confirmation probe')
            return { ok: true, reloggedIn: false, message: this.lastHealthCheckMessage }
        }

        const loggedIn = await this.relogin()
        if (!loggedIn) {
            this.lastHealthCheckOk = false
            this.lastHealthCheckMessage = 'Session is invalid and automatic login failed'
            return { ok: false, reloggedIn: false, message: this.lastHealthCheckMessage }
        }

        let verifyResult
        try {
            verifyResult = await this.client.getStudentInfo({ _: `session-watchdog-login-${this.now()}` })
        } catch (error) {
            this.lastHealthCheckOk = false
            this.lastHealthCheckMessage = `Login succeeded but API verification failed: ${error.message || error}`
            this.logger.warn(this.lastHealthCheckMessage)
            return { ok: false, reloggedIn: true, networkError: true, message: this.lastHealthCheckMessage }
        }

        if (verifyResult && verifyResult.success === true) {
            this._markHealthy('Session was re-established and verified')
            this.logger.info('Scheduled session health check re-established the session')
            return { ok: true, reloggedIn: true, message: this.lastHealthCheckMessage }
        }

        this.lastHealthCheckOk = false
        this.lastHealthCheckMessage = 'Login returned cookies but the API verification failed'
        this.logger.warn(this.lastHealthCheckMessage)
        return { ok: false, reloggedIn: true, message: this.lastHealthCheckMessage }
    }

    async call(operation, signal) {
        const firstResult = await operation(this.client, signal)
        if (!isSessionInvalid(firstResult)) {
            return firstResult
        }

        const cookie = this.client.getCookie()
        if (cookie.JSESSIONID && cookie.array && await this.probe(signal)) {
            return firstResult
        }

        if (!await this.relogin(signal)) {
            return firstResult
        }

        return operation(this.client, signal)
    }

    getStatus() {
        const cookie = this.client.getCookie()
        return {
            hasCookie: !!(cookie.JSESSIONID && cookie.array),
            hasCredentials: !!(this.username && this.password),
            consecutiveLoginFailures: this.consecutiveFailures,
            lastLoginAttemptAt: this.lastLoginAttemptAt || null,
            lastLoginSuccessAt: this.lastLoginSuccessAt || null,
            nextLoginAt: this.nextLoginAt || null,
            lastLoginError: this.lastLoginError || null,
            lastHealthCheckAt: this.lastHealthCheckAt || null,
            lastHealthCheckOk: this.lastHealthCheckOk,
            lastHealthCheckMessage: this.lastHealthCheckMessage || null
        }
    }
}

module.exports = {
    SessionManager,
    isSessionInvalid
}
