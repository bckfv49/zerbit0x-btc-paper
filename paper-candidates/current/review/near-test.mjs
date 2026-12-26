import assert from 'node:assert/strict'
import {atOpen, nearSignal} from '../opt/zerbit-replica-near/near.mjs'

const start = 1797525600
const close = (sec, c) => ({t: (start + sec) * 1000, c})
const history = Array.from({length: 60}, (_, i) => close(i - 59, 100000))
const ref = atOpen(start, history)
assert.deepEqual(ref, {start, price: 100000})
assert.equal(atOpen(start, history.slice(1)), undefined)
assert.equal(atOpen(start, [...history.slice(0, -1), history[58]]), undefined)
let calls = 0
function original(leg, sec, ticks, prior) {
  calls++
  assert.equal(leg, 'big')
  assert.equal(sec, 40)
  assert.equal(ticks.length, 7)
  return prior
}
const ticks = Array.from({length: 7}, (_, i) => close(34 + i, 100000))
const check = (price, sec = 40) => nearSignal(original, 'big', 40,
  [...ticks.slice(0, -1), close(sec, price)], 'ok', ref)
assert.equal(check(100025), 'ok')
assert.equal(check(99975), 'ok')
assert.equal(check(99974.99), undefined)
assert.equal(check(100025.01), undefined)
assert.equal(check(100000, 41), undefined)
assert.equal(calls, 2)
console.log('Replica Near boundaries and missing closes verified')
