const test = require('node:test')
const assert = require('node:assert/strict')

const { LogBuffer, formatLogData } = require('../lib/log-buffer')

test('LogBuffer returns only entries newer than the requested id', () => {
    const buffer = new LogBuffer(3)
    const baseTime = new Date('2026-01-01T00:00:00.000Z')
    for (let i = 0; i < 5; i++) {
        buffer.push({
            startTime: new Date(baseTime.getTime() + i * 1000),
            level: { levelStr: 'INFO' },
            categoryName: 'main',
            data: [`message-${i}`]
        })
    }

    assert.equal(buffer.latestId(), 5)
    assert.deepEqual(buffer.since(0).map(entry => entry.id), [3, 4, 5])
    assert.deepEqual(buffer.since(3).map(entry => entry.id), [4, 5])
    assert.equal(buffer.since(4)[0].message, 'message-4')
})

test('formatLogData serializes strings, objects, and errors safely', () => {
    const error = new Error('network failed')
    const message = formatLogData(['request', { ok: false }, error])
    assert.match(message, /request/)
    assert.match(message, /"ok":false/)
    assert.match(message, /network failed/)
})
