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

        this.client.setCookie(options.cookie)
    }

    _notifyCookieChange() {
        this.onCookieChange(this.client.getCookie())
    }

    _loginDelayMs() {
        const exponent = Math.max(0, this.consecutiveFailures - 1)
        return Math.min(this.reloginBaseDelayMs * (2 ** exponent), this.reloginMaxDelayMs)
    }

    async probe() {
        if (this.probeInFlight) {
            return this.probeInFlight
        }
        this.probeInFlight = (async () => {
            try {
                const result = await this.client.getStudentInfo({ _: `probe-${this.now()}` })
                return !!(result && result.success === true)
            } catch (error) {
                return false
            } finally {
                this.probeInFlight = null
            }
        })()
        return this.probeInFlight
    }

    async relogin() {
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
                const result = await this.client.login(this.username, this.password)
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

    async call(operation) {
        const firstResult = await operation(this.client)
        if (!isSessionInvalid(firstResult)) {
            return firstResult
        }

        const cookie = this.client.getCookie()
        if (cookie.JSESSIONID && cookie.array && await this.probe()) {
            return firstResult
        }

        if (!await this.relogin()) {
            return firstResult
        }

        return operation(this.client)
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
            lastLoginError: this.lastLoginError || null
        }
    }
}

module.exports = {
    SessionManager,
    isSessionInvalid
}
