const axios = require('axios')
const forge = require('node-forge')

const DEFAULT_JWGL_BASE_URL = 'https://jwgl.dhu.edu.cn'
const DEFAULT_CAS_BASE_URL = 'https://cas.dhu.edu.cn'
const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'

function getHeader(headers, name) {
    if (!headers) {
        return undefined
    }
    if (typeof headers.get === 'function') {
        const value = headers.get(name)
        if (value !== undefined && value !== null) {
            return value
        }
    }
    const target = name.toLowerCase()
    for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() === target) {
            return value
        }
    }
    return undefined
}

function parseJsonBody(data) {
    if (data && typeof data === 'object' && !Buffer.isBuffer(data)) {
        return data
    }
    if (Buffer.isBuffer(data)) {
        data = data.toString('utf8')
    }
    if (typeof data !== 'string') {
        return null
    }
    const trimmed = data.trim()
    if (!trimmed) {
        return null
    }
    try {
        return JSON.parse(trimmed)
    } catch (error) {
        return null
    }
}

function mergeSetCookies(jar, headers) {
    let setCookie = getHeader(headers, 'set-cookie')
    if (!setCookie) {
        return jar
    }
    if (!Array.isArray(setCookie)) {
        setCookie = [setCookie]
    }
    for (const entry of setCookie) {
        if (typeof entry !== 'string') {
            continue
        }
        const pair = entry.split(';', 1)[0]
        const separator = pair.indexOf('=')
        if (separator <= 0) {
            continue
        }
        const name = pair.slice(0, separator).trim()
        const value = pair.slice(separator + 1).trim()
        if (name) {
            jar.set(name, value)
        }
    }
    return jar
}

function cookieHeader(jar) {
    return Array.from(jar.entries())
        .filter(([name, value]) => name && value !== undefined && value !== null)
        .map(([name, value]) => `${name}=${value}`)
        .join('; ')
}

function isRedirect(response) {
    return response && response.status >= 300 && response.status < 400
}

class JwglClient {
    constructor(options = {}) {
        this.http = options.http || axios
        this.jwglBaseUrl = (options.jwglBaseUrl || DEFAULT_JWGL_BASE_URL).replace(/\/+$/, '')
        this.casBaseUrl = (options.casBaseUrl || DEFAULT_CAS_BASE_URL).replace(/\/+$/, '')
        this.logger = options.logger || console
        this.timeoutMs = options.timeoutMs || 15000
        this.userAgent = options.userAgent || DEFAULT_USER_AGENT
        this.cookie = {
            JSESSIONID: options.cookie?.JSESSIONID || '',
            array: options.cookie?.array || ''
        }
    }

    setCookie(cookie) {
        this.cookie = {
            JSESSIONID: cookie?.JSESSIONID || '',
            array: cookie?.array || ''
        }
    }

    getCookie() {
        return { ...this.cookie }
    }

    _request(config) {
        return this.http.request({
            timeout: this.timeoutMs,
            validateStatus: () => true,
            ...config
        })
    }

    _jwglHeaders(extra = {}) {
        return {
            'Cookie': `JSESSIONID=${this.cookie.JSESSIONID};newjwgl=${this.cookie.array};`,
            'User-Agent': this.userAgent,
            'Host': new URL(this.jwglBaseUrl).host,
            ...extra
        }
    }

    async _api(method, pathname, options = {}) {
        const headers = this._jwglHeaders(options.headers)
        let data
        if (options.form) {
            data = new URLSearchParams(options.form).toString()
            headers['Content-Type'] = headers['Content-Type'] || 'application/x-www-form-urlencoded;charset=UTF-8'
        } else if (options.json !== undefined) {
            data = options.json
        }

        const response = await this._request({
            method,
            url: `${this.jwglBaseUrl}${pathname}`,
            params: options.query,
            headers,
            signal: options.signal,
            data
        })
        const parsed = parseJsonBody(response.data)
        if (!parsed || typeof parsed !== 'object') {
            this.logger.debug?.(`JWGL ${method} ${pathname} returned non-JSON (HTTP ${response.status})`)
            return { DLSF_SUCCESS: false }
        }
        return parsed
    }

    async login(username, password, options = {}) {
        if (!username || !password) {
            return { DLSF_SUCCESS: false, message: 'Username or password is empty' }
        }

        const signal = options.signal
        const app = 'gateway'
        const policyResponse = await this._request({
            method: 'GET',
            url: `${this.casBaseUrl}/esc-sso/authn/policy`,
            params: { _: Date.now(), app },
            signal
        })
        const policy = parseJsonBody(policyResponse.data)
        const keyData = policy?.data?.param
        if (!keyData?.publicKey || !keyData?.publicKeyId) {
            return { DLSF_SUCCESS: false, message: 'CAS did not return a valid public key' }
        }

        const wrappedKey = keyData.publicKey.match(/.{1,64}/g).join('\n')
        const pem = `-----BEGIN PUBLIC KEY-----\n${wrappedKey}\n-----END PUBLIC KEY-----`
        let encryptedBase64
        try {
            const publicKey = forge.pki.publicKeyFromPem(pem)
            const encryptedBytes = publicKey.encrypt(password, 'RSAES-PKCS1-V1_5')
            encryptedBase64 = forge.util.encode64(encryptedBytes)
        } catch (error) {
            this.logger.error?.('Failed to encrypt the CAS password')
            return { DLSF_SUCCESS: false, message: 'Failed to encrypt password' }
        }

        const loginResponse = await this._request({
            method: 'POST',
            url: `${this.casBaseUrl}/esc-sso/authn/login`,
            params: { _: Date.now() },
            headers: {
                'User-Agent': this.userAgent,
                'Content-Type': 'application/json'
            },
            signal,
            data: {
                authType: 'webLocalAuth',
                dataField: {
                    username,
                    password: encryptedBase64,
                    publicKeyId: keyData.publicKeyId
                },
                extendField: { app }
            }
        })
        const loginResult = parseJsonBody(loginResponse.data)
        if (loginResult?.code === 'IAM031006') {
            return { DLSF_SUCCESS: false, message: 'Invalid username or password' }
        }
        if (!loginResult || (loginResponse.status >= 400)) {
            return { DLSF_SUCCESS: false, message: `CAS login failed with HTTP ${loginResponse.status}` }
        }

        const jar = new Map()
        mergeSetCookies(jar, loginResponse.headers)

        const redirectResponse = await this._request({
            method: 'GET',
            url: `${this.casBaseUrl}/esc-sso/login`,
            params: {
                service: `${this.jwglBaseUrl}/dhu/casLogin`
            },
            headers: {
                'User-Agent': this.userAgent,
                'Cookie': cookieHeader(jar)
            },
            signal,
            maxRedirects: 0
        })
        mergeSetCookies(jar, redirectResponse.headers)

        const location = getHeader(redirectResponse.headers, 'location')
        if (!isRedirect(redirectResponse) || !location) {
            return { DLSF_SUCCESS: false, message: 'CAS login did not return a redirect ticket' }
        }

        const absoluteLocation = new URL(location, this.casBaseUrl).toString()
        const ticketResponse = await this._request({
            method: 'GET',
            url: absoluteLocation,
            headers: {
                'User-Agent': this.userAgent,
                'Cookie': cookieHeader(jar)
            },
            signal,
            maxRedirects: 0
        })
        const finalCookies = new Map()
        mergeSetCookies(finalCookies, ticketResponse.headers)

        const jsessionid = finalCookies.get('JSESSIONID') || jar.get('JSESSIONID')
        const array = finalCookies.get('newjwgl') || finalCookies.get('array') || jar.get('newjwgl') || jar.get('array')
        if (!jsessionid || !array) {
            return { DLSF_SUCCESS: false, message: 'CAS login succeeded but JWGL cookies were missing' }
        }

        this.setCookie({ JSESSIONID: jsessionid, array })
        return {
            DLSF_SUCCESS: true,
            JSESSIONID: jsessionid,
            array
        }
    }

    getStudentInfo(extraQuery = {}, options = {}) {
        return this._api('POST', '/dhu/studentui/initstudinfo', {
            query: extraQuery,
            signal: options.signal
        })
    }

    getAccData(courseCode, options = {}) {
        return this._api('POST', '/dhu/selectcourse/initACC', {
            query: { courseCode },
            signal: options.signal
        })
    }

    submitCourse(cttId, options = {}) {
        return this._api('POST', '/dhu/selectcourse/scSubmit', {
            query: { cttId },
            signal: options.signal
        })
    }

    cancelCourse(courseCode, classNo, cancelType = '1', options = {}) {
        return this._api('POST', '/dhu/selectcourse/cancelSC', {
            form: {
                courseCode,
                classNo,
                cancelType
            },
            headers: {
                'X-Requested-With': 'XMLHttpRequest',
                'Origin': this.jwglBaseUrl,
                'Referer': `${this.jwglBaseUrl}/dhu/selectcourse/toSSC`
            },
            signal: options.signal
        })
    }

    getSemesters(options = {}) {
        return this._api('POST', '/dhu/common/semesterSS', {
            query: { ordered: 'true', sortType: 'desc' },
            signal: options.signal
        })
    }

    getCourseTable(studentCode, yearTermId, yearTermName, options = {}) {
        return this._api('POST', '/dhu/StudentCourseTable/getData', {
            query: { studentCode, yearTermId, yearTermName },
            signal: options.signal
        })
    }

    getPublicCourseList(termId, options = {}) {
        return this._api('POST', '/dhu/PublicQuery/getSelectCourseTermList', {
            query: { termId, iDisplayStart: 0, iDisplayLength: 10000 },
            signal: options.signal
        })
    }

    getSelectedCourses(options = {}) {
        return this._api('POST', '/dhu/selectcourse/initSelCourses', {
            signal: options.signal
        })
    }
}

module.exports = {
    JwglClient,
    cookieHeader,
    mergeSetCookies,
    parseJsonBody
}
