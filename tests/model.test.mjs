import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  START_DAY, STORAGE_KEY, advance, clearDemo, earlyPreview, fittingTariffs, fund, initialState,
  interest, isState, load, parseDay, parseMoney, persist, quote, returnEarly, saveGoal, totals, transferReady,
} from '../src/model.ts'

const goal = { name: 'Ноутбук', preset: 'Ноутбук', target: 6_000_000, targetDay: START_DAY + 180 }
const start = () => ({ ...saveGoal(initialState(), goal), identified: true })
const invariant = state => assert.equal(state.wallet + state.ready + totals(state).principal, 10_000_000 + state.paid)
const open = (state, id, amount, term = 90) => fund(state, id, quote(state, amount, term))

function storage() {
  const values = new Map()
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  }
}

test('точные проценты из контрольных примеров', () => {
  assert.equal(interest(500_000, 0.09, 90), 11_096)
  assert.equal(interest(300_000, 0.09, 90), 6_658)
  assert.equal(interest(300_000, 0.0001, 5), 0)
  assert.equal(interest(300_000, 0.09, 5), 370)
})

test('дни 0, 15, 20 и 90, возврат одного договора и однократное погашение', () => {
  let state = open(start(), 'first', 500_000)
  const first = state.deposits[0]
  assert.equal(state.wallet, 9_500_000)
  assert.equal(totals(state).future, 11_096)
  assert.equal(totals(state).current, 500_000)
  invariant(state)

  state = open(advance(state, START_DAY + 15), 'second', 300_000)
  assert.equal(totals(state).current, 800_000)
  assert.equal(totals(state).future, 17_754)
  invariant(state)
  state = advance(state, START_DAY + 20)
  assert.deepEqual(earlyPreview(state.deposits[1], state.day), { days: 5, paid: 0, refund: 300_000, original: 370, fullTerm: 6_658 })
  state = returnEarly(state, 'second')
  assert.deepEqual(state.deposits[0], first)
  assert.equal(state.deposits[1].status, 'closed')
  assert.equal(state.wallet, 9_500_000)
  assert.equal(state.paid, 0)
  assert.equal(returnEarly(state, 'second'), state)
  invariant(state)

  state = advance(state, START_DAY + 90)
  assert.equal(state.ready, 511_096)
  assert.equal(state.wallet, 9_500_000)
  assert.equal(state.paid, 11_096)
  assert.equal(state.deposits[0].status, 'matured')
  assert.equal(state.operations[3].day, START_DAY + 90)
  assert.equal(advance(state, state.day), state)
  assert.equal(returnEarly(state, 'first'), state)
  assert.equal(isState(state), true)
  invariant(state)

  const store = storage()
  assert.equal(persist(() => store, state), true)
  assert.deepEqual(load(() => store).state, state)
  const moved = transferReady(state, 11_096)
  assert.equal(moved.ready, 500_000)
  assert.equal(moved.paid, state.paid)
  assert.equal(totals(moved).current, 500_000)
  invariant(moved)
})

test('двойное подтверждение и лимит, новая ставка выбирается отдельно', () => {
  let state = start()
  const accepted = quote(state, 100_000, 30)
  state = fund(state, 'd-0', accepted)
  assert.equal(fund(state, 'd-0', accepted), state)
  for (let index = 1; index < 12; index++) state = open(state, 'd-' + index, 100_000, index === 1 ? 180 : 90)
  assert.equal(quote(state, 100_000, 30), null)
  assert.equal(state.events.filter(event => event.name === 'first_deposit_funded').length, 1)
  assert.equal(state.events.filter(event => event.name === 'repeat_deposit_funded').length, 11)
  assert.equal(state.deposits[0].annualRate, 0.08)
  assert.equal(state.deposits[1].annualRate, 0.10)
  assert.equal(isState(state), true)
  invariant(state)
})

test('невалидный ввод, недостаток средств и дата цели раньше срока', () => {
  for (const raw of ['', '-2000', '700abc', '1e5', '1000,123', 'Infinity', 'NaN']) assert.equal(parseMoney(raw), null)
  assert.equal(parseMoney('1000,05'), 100_005)
  assert.equal(parseMoney('1000.5'), 100_050)
  assert.equal(parseDay('2027-02-29'), null)
  let state = start()
  assert.equal(quote(state, 99_999, 30), null)
  assert.equal(quote(state, state.wallet + 1, 30), null)
  assert.equal(fittingTariffs(state).at(-1).days, 180)
  state = open(state, 'first', 500_000)
  const changed = saveGoal(state, { ...goal, name: 'Новый ноутбук', targetDay: START_DAY + 29 })
  assert.deepEqual(fittingTariffs(changed), [])
  assert.deepEqual(changed.deposits, state.deposits)
  assert.equal(changed.wallet, state.wallet)
})

test('скачок через несколько сроков и переходы достижения цели', () => {
  let state = saveGoal(start(), { ...goal, target: 601_000 })
  state = open(state, 'long', 500_000)
  state = open(advance(state, START_DAY + 5), 'short', 100_000, 30)
  assert.equal(state.events.filter(event => event.name === 'goal_reached').length, 0)
  state = advance(state, START_DAY + 100)
  assert.deepEqual(state.operations.filter(operation => operation.type === 'matured').map(operation => operation.day), [START_DAY + 35, START_DAY + 90])
  assert.equal(state.events.filter(event => event.name === 'goal_reached').length, 1)
  state = transferReady(state, state.ready)
  state = open(state, 'new', 700_000, 30)
  assert.equal(state.events.filter(event => event.name === 'goal_reached').length, 2)
  assert.equal(state.events.filter(event => event.name === 'first_deposit_funded').length, 1)
  invariant(state)
})

test('просроченный активный договор сначала погашается по исходной ставке', () => {
  const state = { ...open(start(), 'first', 500_000), day: START_DAY + 100 }
  assert.equal(isState(state), true)
  const store = storage()
  persist(() => store, state)
  const settled = load(() => store).state
  assert.deepEqual(returnEarly(state, 'first'), settled)
  assert.equal(settled.ready, 511_096)
  assert.equal(settled.operations.at(-1).day, START_DAY + 90)
  invariant(settled)
})

test('при ненулевых процентах досрочного возврата инвариант сохраняется', () => {
  const opened = open(start(), 'big', 10_000_000, 180)
  const settled = returnEarly(advance(opened, START_DAY + 20), 'big')
  assert.equal(settled.paid, 55)
  assert.equal(settled.wallet, 10_000_055)
  assert.equal(settled.ready, 0)
  assert.equal(totals(settled).current, 0)
  assert.equal(isState(settled), true)
  invariant(settled)
})

test('повреждённые записи, чужие ключи и недоступное хранилище', () => {
  const store = storage()
  store.setItem('another-app', 'keep')
  for (const saved of ['{', '{"version":2}', JSON.stringify({ ...initialState(), wallet: 25 }), JSON.stringify({ ...start(), deposits: [{ id: 'broken' }] })]) {
    store.setItem(STORAGE_KEY, saved)
    assert.deepEqual(load(() => store), { state: initialState(), warning: 'recovered' })
    assert.equal(store.getItem(STORAGE_KEY), null)
  }
  persist(() => store, start())
  assert.equal(clearDemo(() => store), true)
  assert.equal(store.getItem(STORAGE_KEY), null)
  assert.equal(store.getItem('another-app'), 'keep')
  const blocked = () => { throw new Error('Storage disabled') }
  assert.deepEqual(load(blocked), { state: initialState(), warning: 'unavailable' })
  assert.equal(persist(blocked, start()), false)
  assert.equal(clearDemo(blocked), false)
})
