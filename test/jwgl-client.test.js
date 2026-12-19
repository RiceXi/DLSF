const test = require('node:test')
const assert = require('node:assert/strict')
const forge = require('node-forge')

const { JwglClient } = require('../lib/jwgl-client')

const quietLogger = {
    debug() {},
    info() {},
    warn() {},
    error() {}
}

class FakeHttp {
    constructor(responses) {
        this.responses = responses.slice()
        this.requests = []
    }

    async request(config) {
        this.requests.push(config)
        const next = this.responses.shift()
        if (!next) {
            throw new Error(`Unexpected request: ${config.method} ${config.url}`)
        }
        if (next instanceof Error) {
            throw next
        }
        return {
            status: 200,
            headers: {},
            data: '',
            ...next
        }
    }
}

test('course API requests include the selected session and parse JSON', async () => {
    const http = new FakeHttp([
        {
            data: JSON.stringify({
                success: true,
                aaData: [{ cttId: '1001', maxCnt: 30, enrollCnt: 12 }]
            })
        }
    ])
    const client = new JwglClient({
        http,
        logger: quietLogger,
        timeoutMs: 5000,
        cookie: { JSESSIONID: 'j-session', array: 'cookie-array' }
    })

    const result = await client.getAccData('C001')
    assert.equal(result.success, true)
    assert.equal(result.aaData[0].cttId, '1001')
    assert.equal(http.requests.length, 1)
    assert.equal(http.requests[0].method, 'POST')
    assert.match(http.requests[0].url, /\/dhu\/selectcourse\/initACC$/)
    assert.deepEqual(http.requests[0].params, { courseCode: 'C001' })
    assert.equal(http.requests[0].headers.Cookie, 'JSESSIONID=j-session;newjwgl=cookie-array;')
    assert.equal(http.requests[0].timeout, 5000)
})

test('non-JSON JWGL responses are reported as session-invalid', async () => {
    const http = new FakeHttp([{ status: 200, data: '<html>login</html>' }])
    const client = new JwglClient({ http, logger: quietLogger })
    const result = await client.getSelectedCourses()
    assert.deepEqual(result, { DLSF_SUCCESS: false })
})

test('CAS login encrypts the password and extracts both JWGL cookies', async () => {
    const keys = forge.pki.rsa.generateKeyPair(1024)
    const publicPem = forge.pki.publicKeyToPem(keys.publicKey)
    const publicKey = publicPem
        .replace('-----BEGIN PUBLIC KEY-----', '')
        .replace('-----END PUBLIC KEY-----', '')
        .replace(/\s+/g, '')

    const http = new FakeHttp([
        {
            data: {
                data: {
                    param: {
                        publicKey,
                        publicKeyId: 'key-1'
                    }
                }
            }
        },
        {
            data: { code: '0' },
            headers: { 'set-cookie': ['CAS_SESSION=cas; Path=/'] }
        },
        {
            status: 302,
            headers: { location: 'https://jwgl.dhu.edu.cn/dhu/casLogin?ticket=t1' }
        },
        {
            status: 302,
            headers: {
                'set-cookie': [
                    'JSESSIONID=jwgl-session; Path=/',
                    'newjwgl=array-value; Path=/'
                ]
            }
        }
    ])
    const client = new JwglClient({ http, logger: quietLogger })
    const result = await client.login('student', 'plain-password')

    assert.equal(result.DLSF_SUCCESS, true)
    assert.equal(result.JSESSIONID, 'jwgl-session')
    assert.equal(result.array, 'array-value')
    assert.equal(client.getCookie().JSESSIONID, 'jwgl-session')
    assert.equal(http.requests.length, 4)
    assert.equal(http.requests[0].method, 'GET')
    assert.match(http.requests[0].url, /\/esc-sso\/authn\/policy$/)
    assert.equal(http.requests[1].data.dataField.username, 'student')
    assert.notEqual(http.requests[1].data.dataField.password, 'plain-password')
    assert.equal(http.requests[3].maxRedirects, 0)
})

test('CAS login reports invalid credentials without following redirects', async () => {
    const keys = forge.pki.rsa.generateKeyPair(1024)
    const publicKey = forge.pki.publicKeyToPem(keys.publicKey)
        .replace('-----BEGIN PUBLIC KEY-----', '')
        .replace('-----END PUBLIC KEY-----', '')
        .replace(/\s+/g, '')
    const http = new FakeHttp([
        { data: { data: { param: { publicKey, publicKeyId: 'key-1' } } } },
        { data: { code: 'IAM031006' } }
    ])
    const client = new JwglClient({ http, logger: quietLogger })
    const result = await client.login('student', 'wrong-password')

    assert.equal(result.DLSF_SUCCESS, false)
    assert.equal(result.message, 'Invalid username or password')
    assert.equal(http.requests.length, 2)
})
