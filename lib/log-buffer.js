function formatLogValue(value) {
    if (value instanceof Error) {
        return value.stack || value.message || String(value)
    }
    if (typeof value === 'string') {
        return value
    }
    if (value === undefined) {
        return 'undefined'
    }
    try {
        return JSON.stringify(value)
    } catch (error) {
        return String(value)
    }
}

function formatLogData(data) {
    if (!Array.isArray(data)) {
        data = [data]
    }
    return data.map(formatLogValue).join(' ').slice(0, 4000)
}

class LogBuffer {
    constructor(limit = 500) {
        this.limit = Math.max(1, limit)
        this.entries = []
        this.nextId = 1
    }

    push(loggingEvent) {
        const timestamp = loggingEvent?.startTime instanceof Date
            ? loggingEvent.startTime
            : new Date(loggingEvent?.startTime || Date.now())
        const entry = {
            id: this.nextId++,
            timestamp: timestamp.toISOString(),
            level: String(loggingEvent?.level?.levelStr || loggingEvent?.level || 'INFO').toUpperCase(),
            category: String(loggingEvent?.categoryName || 'default'),
            message: formatLogData(loggingEvent?.data || [])
        }
        this.entries.push(entry)
        if (this.entries.length > this.limit) {
            this.entries.splice(0, this.entries.length - this.limit)
        }
        return entry
    }

    since(afterId = 0, limit = this.limit) {
        const safeLimit = Math.max(1, Math.min(Number(limit) || this.limit, this.limit))
        return this.entries
            .filter(entry => entry.id > afterId)
            .slice(-safeLimit)
    }

    latestId() {
        return this.nextId - 1
    }
}

module.exports = {
    LogBuffer,
    formatLogData
}
