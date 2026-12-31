if (require('node:worker_threads').isMainThread)
    return module.exports = { hidden: true }

const minGap = 1000
const maxGap = 3000

let lastAction = Promise.resolve()

/** Runs feasts, sales, purchases and similar actions from every plugin one at a time with a gap between them. */
function paced(action) {
    const current = lastAction.then(action)
    lastAction = current.catch(() => { }).then(() =>
        new Promise(resolve => setTimeout(resolve, minGap + Math.random() * (maxGap - minGap))))
    return current
}

module.exports = { paced }
