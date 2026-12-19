const test = require('node:test')
const assert = require('node:assert/strict')

const { CourseWorker } = require('../lib/course-worker')

function createWorker(target, client, options = {}) {
    let now = options.startTime || 1000
    return new CourseWorker({
        target: {
            courseCode: 'C001',
            cttId: '1001',
            swapFromId: '',
            ...target
        },
        session: {
            call: operation => operation(client)
        },
        intervalMs: 3000,
        checkIfFull: options.checkIfFull !== false,
        logger: { info() {}, warn() {}, error() {}, debug() {} },
        now: () => now++,
        ...options
    })
}

function lesson(cttId, overrides = {}) {
    return {
        cttId,
        classNo: `class-${cttId}`,
        crName: 'Test Course',
        techName: 'Teacher',
        maxCnt: 30,
        applyCnt: 30,
        enrollCnt: 20,
        ...overrides
    }
}

test('a full course is skipped without submitting a selection', async () => {
    const calls = []
    const client = {
        async getAccData() {
            calls.push('getAccData')
            return { aaData: [lesson('1001', { enrollCnt: 30 })] }
        },
        async submitCourse() {
            calls.push('submitCourse')
            return { success: true }
        }
    }
    const worker = createWorker({}, client)
    const outcome = await worker.runOnce()

    assert.equal(worker.state.status, 'waiting_full')
    assert.equal(outcome.stop, undefined)
    assert.deepEqual(calls, ['getAccData'])
})

test('worker accepts the 100ms polling interval minimum', () => {
    const worker = createWorker({}, {}, { intervalMs: 100 })
    assert.equal(worker.intervalMs, 100)
})

test('unavailable course data backs off instead of hammering the API', async () => {
    const client = {
        async getAccData() {
            return { DLSF_SUCCESS: false }
        }
    }
    const worker = createWorker({}, client)

    const first = await worker.runOnce()
    const second = await worker.runOnce()

    assert.equal(first.delayMs, 3000)
    assert.equal(second.delayMs, 6000)
    assert.equal(worker.state.consecutiveErrors, 2)
})

test('an available course is submitted and marked successful', async () => {
    const submitted = []
    const client = {
        async getAccData() {
            return { aaData: [lesson('1001')] }
        },
        async submitCourse(cttId) {
            submitted.push(cttId)
            return { success: true, msg: '选课成功' }
        }
    }
    const worker = createWorker({}, client)
    const outcome = await worker.runOnce()

    assert.deepEqual(submitted, ['1001'])
    assert.equal(worker.state.status, 'success')
    assert.equal(outcome.stop, true)
})

test('normal mode accepts another teacher of the same course after a repeat response', async () => {
    const client = {
        async getAccData() {
            return { aaData: [lesson('1001')] }
        },
        async submitCourse() {
            return { msg: '已经选了该课程' }
        },
        async getSelectedCourses() {
            return {
                enrollCourses: [
                    { jxbdm: '9999', courseCode: 'C001' }
                ]
            }
        }
    }
    const worker = createWorker({}, client)
    const outcome = await worker.runOnce()

    assert.equal(worker.state.status, 'success')
    assert.equal(outcome.stop, true)
})

test('captcha responses pause the target instead of hammering the API', async () => {
    const client = {
        async getAccData() {
            return { aaData: [lesson('1001')] }
        },
        async submitCourse() {
            return { msg: 'F' }
        }
    }
    const worker = createWorker({}, client)
    const outcome = await worker.runOnce()

    assert.equal(worker.state.status, 'paused_captcha')
    assert.equal(outcome.stop, true)
})

test('captcha while cancelling the old class pauses before selecting the target', async () => {
    let submitted = false
    const client = {
        async getAccData() {
            return { aaData: [lesson('1001'), lesson('0999')] }
        },
        async getSelectedCourses() {
            return { enrollCourses: [{ jxbdm: '0999', courseCode: 'C001' }] }
        },
        async cancelCourse() {
            return { msg: 'F' }
        },
        async submitCourse() {
            submitted = true
            return { success: true }
        }
    }
    const worker = createWorker({ swapFromId: '0999' }, client)
    const outcome = await worker.runOnce()

    assert.equal(submitted, false)
    assert.equal(worker.state.status, 'paused_captcha')
    assert.equal(outcome.stop, true)
})

test('a failed swap restores the original course before retrying', async () => {
    const submitted = []
    const canceled = []
    const lessons = [
        lesson('1001'),
        lesson('0999')
    ]
    const client = {
        async getAccData() {
            return { aaData: lessons }
        },
        async getSelectedCourses() {
            return { enrollCourses: [{ jxbdm: '0999', courseCode: 'C001' }] }
        },
        async cancelCourse(courseCode, classNo) {
            canceled.push({ courseCode, classNo })
            return { success: true, msg: '退课成功' }
        },
        async submitCourse(cttId) {
            submitted.push(cttId)
            if (cttId === '1001') {
                return { success: false, msg: '目标教学班已满' }
            }
            return { success: true, msg: '选课成功' }
        }
    }
    const worker = createWorker({ swapFromId: '0999' }, client)
    const outcome = await worker.runOnce()

    assert.deepEqual(canceled, [{ courseCode: 'C001', classNo: 'class-0999' }])
    assert.deepEqual(submitted, ['1001', '0999'])
    assert.equal(worker.state.status, 'retry')
    assert.match(worker.state.lastMessage, /original course restored/)
    assert.equal(outcome.stop, undefined)
})

test('a successful swap cancels the old class and keeps the target class', async () => {
    const events = []
    const lessons = [lesson('1001'), lesson('0999')]
    const client = {
        async getAccData() {
            return { aaData: lessons }
        },
        async getSelectedCourses() {
            return { enrollCourses: [{ jxbdm: '0999', courseCode: 'C001' }] }
        },
        async cancelCourse() {
            events.push('cancel')
            return { success: true, msg: '退课成功' }
        },
        async submitCourse(cttId) {
            events.push(`submit:${cttId}`)
            return { success: true, msg: '选课成功' }
        }
    }
    const worker = createWorker({ swapFromId: '0999' }, client)
    const outcome = await worker.runOnce()

    assert.deepEqual(events, ['cancel', 'submit:1001'])
    assert.equal(worker.state.status, 'success')
    assert.equal(outcome.stop, true)
})

test('captcha during rollback restores as much as possible and pauses the target', async () => {
    const submitted = []
    const client = {
        async getAccData() {
            return { aaData: [lesson('1001'), lesson('0999')] }
        },
        async getSelectedCourses() {
            return { enrollCourses: [{ jxbdm: '0999', courseCode: 'C001' }] }
        },
        async cancelCourse() {
            return { success: true, msg: '退课成功' }
        },
        async submitCourse(cttId) {
            submitted.push(cttId)
            if (cttId === '1001') {
                return { success: false, msg: '目标教学班已满' }
            }
            return { msg: 'F' }
        }
    }
    const worker = createWorker({ swapFromId: '0999' }, client)
    const outcome = await worker.runOnce()

    assert.deepEqual(submitted, ['1001', '0999'])
    assert.equal(worker.state.status, 'paused_captcha')
    assert.equal(outcome.stop, true)
})
