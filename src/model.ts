import { DAYS_IN_YEAR, EARLY_RATE, INITIAL_WALLET, MAX_ACTIVE, MAX_GOAL, MIN_DEPOSIT, TARIFFS } from './config.ts'

const DAY_MS = 86_400_000
export const START_DAY = Date.UTC(2026, 11, 4) / DAY_MS
export const LAST_DAY = Date.UTC(9999, 11, 31) / DAY_MS
export const STORAGE_KEY = 'blizhe.dolya.demo.v1'
export const SCHEMA_VERSION = 1

export const GOAL_PRESETS = ['Ноутбук', 'Поездка', 'Образование', 'Своя цель'] as const
export type Preset = typeof GOAL_PRESETS[number]
export type Goal = { name: string; target: number; targetDay: number; preset: Preset }

export type Deposit = {
  id: string
  principal: number
  annualRate: number
  startDay: number
  termDays: number
  maturityDay: number
  status: 'active' | 'matured' | 'closed'
  contractSnapshot: { version: 1; earlyAnnualRate: number; daysInYear: 365; renewal: false }
}

type Operation = { type: 'funded' | 'matured' | 'early_return' | 'ready_transfer'; day: number; amount: number; interest: number; depositId: string | null }

export const EVENTS = [
  'goal_selected', 'calculator_completed', 'terms_accepted', 'demo_identified', 'first_deposit_funded',
  'repeat_deposit_funded', 'withdrawal_previewed', 'early_return_confirmed', 'deposit_matured', 'goal_edited', 'goal_reached',
] as const
type EventName = typeof EVENTS[number]

export type State = {
  version: 1
  day: number
  wallet: number
  ready: number
  paid: number
  goal: Goal | null
  identified: boolean
  deposits: Deposit[]
  operations: Operation[]
  events: { name: EventName; day: number; depositId?: string }[]
}

export function initialState(): State {
  return { version: SCHEMA_VERSION, day: START_DAY, wallet: INITIAL_WALLET, ready: 0, paid: 0, goal: null, identified: false, deposits: [], operations: [], events: [] }
}

export const isoDay = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10)
const dated = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
export const dateLabel = (day: number) => dated.format(day * DAY_MS).replace(/\s*г\.$/, '')
export function parseDay(raw: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null
  const day = Date.parse(raw + 'T00:00:00Z') / DAY_MS
  return Number.isInteger(day) && isoDay(day) === raw ? day : null
}

const rubles = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
const kopecks = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const percent = new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 2 })
export const money = (amount: number, exact = false) => (exact ? kopecks : rubles).format(amount / 100) + '\u00a0₽'
export const rateLabel = (rate: number) => percent.format(rate)
export const daysLabel = (days: number) => days + (days % 10 === 1 && days % 100 !== 11 ? ' день' : [2, 3, 4].includes(days % 10) && ![12, 13, 14].includes(days % 100) ? ' дня' : ' дней')

export function parseMoney(raw: string): number | null {
  const match = /^(\d+)(?:[,.](\d{1,2}))?$/.exec(raw.trim())
  if (!match) return null
  const amount = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  return Number.isSafeInteger(amount) ? amount : null
}

export function interest(principal: number, rate: number, days: number, year = DAYS_IN_YEAR) {
  const basisPoints = Math.round(rate * 10_000)
  return Math.round(principal * basisPoints * days / (year * 10_000))
}

export const atMaturity = (deposit: Deposit) => interest(deposit.principal, deposit.annualRate, deposit.termDays, deposit.contractSnapshot.daysInYear)
export const activeDeposits = (state: State) => state.deposits.filter(deposit => deposit.status === 'active')
export const fittingTariffs = (state: State) => TARIFFS.filter(tariff => state.goal && state.day + tariff.days <= state.goal.targetDay)

export function totals(state: State) {
  const active = activeDeposits(state)
  const principal = active.reduce((sum, deposit) => sum + deposit.principal, 0)
  const future = active.reduce((sum, deposit) => sum + atMaturity(deposit), 0)
  const current = principal + state.ready
  const target = state.goal?.target ?? 0
  return { active, principal, future, current, remaining: Math.max(0, target - current), progress: target ? Math.min(1, current / target) : 0 }
}

export function log(state: State, name: EventName, depositId?: string): State {
  return { ...state, events: [...state.events, { name, day: state.day, ...(depositId ? { depositId } : {}) }] }
}

const reached = (state: State) => Boolean(state.goal && totals(state).current >= state.goal.target)
function trackReached(before: State, after: State) {
  return !reached(before) && reached(after) ? log(after, 'goal_reached') : after
}

export function saveGoal(state: State, goal: Goal) {
  if (!validGoal(goal) || goal.targetDay <= state.day) return state
  return trackReached(state, log({ ...state, goal }, state.goal ? 'goal_edited' : 'goal_selected'))
}

export function quote(state: State, principal: number, termDays: number) {
  const tariff = fittingTariffs(state).find(item => item.days === termDays)
  if (!tariff || !integer(principal, MIN_DEPOSIT, state.wallet) || activeDeposits(state).length >= MAX_ACTIVE) return null
  const income = interest(principal, tariff.annualRate, tariff.days)
  return { principal, termDays: tariff.days, annualRate: tariff.annualRate, startDay: state.day, maturityDay: state.day + tariff.days, income }
}

type Quote = NonNullable<ReturnType<typeof quote>>
export function fund(state: State, id: string, accepted: Quote): State {
  const current = advance(state, state.day)
  if (current.deposits.some(deposit => deposit.id === id)) return current
  const next = quote(current, accepted.principal, accepted.termDays)
  if (!next || next.startDay !== accepted.startDay || next.annualRate !== accepted.annualRate || next.maturityDay !== accepted.maturityDay || next.income !== accepted.income) return current
  const { principal, annualRate, startDay, termDays, maturityDay } = next
  const deposit: Deposit = {
    id, principal, annualRate, startDay, termDays, maturityDay, status: 'active',
    contractSnapshot: { version: 1, earlyAnnualRate: EARLY_RATE, daysInYear: DAYS_IN_YEAR, renewal: false },
  }
  const operation: Operation = { type: 'funded', day: startDay, amount: principal, interest: 0, depositId: id }
  const verified = current.identified ? current : log({ ...current, identified: true }, 'demo_identified')
  const changed: State = {
    ...verified, wallet: current.wallet - principal, deposits: [...current.deposits, deposit],
    operations: [...current.operations, operation],
  }
  return trackReached(current, log(changed, current.deposits.length ? 'repeat_deposit_funded' : 'first_deposit_funded', id))
}

export function earlyPreview(deposit: Deposit, day: number) {
  const days = Math.min(deposit.termDays, Math.max(0, day - deposit.startDay))
  const { earlyAnnualRate, daysInYear } = deposit.contractSnapshot
  const paid = interest(deposit.principal, earlyAnnualRate, days, daysInYear)
  return { days, paid, refund: deposit.principal + paid, original: interest(deposit.principal, deposit.annualRate, days, daysInYear), fullTerm: atMaturity(deposit) }
}

function settle(state: State, deposit: Deposit, mature: boolean) {
  const interestPaid = mature ? atMaturity(deposit) : earlyPreview(deposit, state.day).paid
  const amount = deposit.principal + interestPaid
  const operation: Operation = {
    type: mature ? 'matured' : 'early_return', day: mature ? deposit.maturityDay : state.day,
    amount, interest: interestPaid, depositId: deposit.id,
  }
  const operations = [...state.operations, operation]
  if (mature) operations.sort((a, b) => a.day - b.day || Number(b.type === 'matured') - Number(a.type === 'matured'))
  const next: State = {
    ...state,
    wallet: state.wallet + (mature ? 0 : amount),
    ready: state.ready + (mature ? amount : 0),
    paid: state.paid + interestPaid,
    deposits: state.deposits.map(item => item.id === deposit.id ? { ...item, status: mature ? 'matured' : 'closed' } : item),
    operations,
  }
  return trackReached(state, log(next, mature ? 'deposit_matured' : 'early_return_confirmed', deposit.id))
}

export function advance(state: State, targetDay: number): State {
  if (!integer(targetDay, state.day, LAST_DAY)) return state
  const due = activeDeposits(state).filter(deposit => deposit.maturityDay <= targetDay)
    .sort((a, b) => a.maturityDay - b.maturityDay)
  let next = state
  for (const deposit of due) {
    next = settle({ ...next, day: deposit.maturityDay }, deposit, true)
  }
  return next.day === targetDay ? next : { ...next, day: targetDay }
}

export function returnEarly(state: State, id: string): State {
  const readyState = advance(state, state.day)
  const deposit = activeDeposits(readyState).find(item => item.id === id)
  return deposit ? settle(readyState, deposit, false) : readyState
}

export function transferReady(state: State, amount: number): State {
  if (!integer(amount, 1, state.ready)) return state
  return {
    ...state, ready: state.ready - amount, wallet: state.wallet + amount,
    operations: [...state.operations, { type: 'ready_transfer', day: state.day, amount, interest: 0, depositId: null }],
  }
}

const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
function integer(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
}

function validGoal(value: unknown): value is Goal {
  return object(value) && typeof value.name === 'string' && value.name.trim().length > 0 && value.name.length <= 40 &&
    integer(value.target, MIN_DEPOSIT, MAX_GOAL) && integer(value.targetDay, START_DAY + 1, LAST_DAY) &&
    GOAL_PRESETS.some(preset => preset === value.preset)
}

function validRate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 &&
    Math.abs(value * 10_000 - Math.round(value * 10_000)) < 0.000001
}

function validDeposit(value: unknown, day: number): value is Deposit {
  if (!object(value) || !object(value.contractSnapshot)) return false
  const snapshot = value.contractSnapshot
  return typeof value.id === 'string' && value.id.length > 0 && integer(value.principal, MIN_DEPOSIT) &&
    validRate(value.annualRate) && integer(value.startDay, START_DAY, day) && integer(value.termDays, 1, 180) &&
    integer(value.maturityDay, START_DAY + 1, LAST_DAY) && value.maturityDay === value.startDay + value.termDays &&
    (value.status === 'active' || value.status === 'matured' || value.status === 'closed') &&
    snapshot.version === 1 && snapshot.renewal === false && snapshot.daysInYear === 365 && validRate(snapshot.earlyAnnualRate)
}

function validLedger(state: State) {
  const byId = new Map(state.deposits.map(item => [item.id, item]))
  if (byId.size !== state.deposits.length || (byId.size && (!state.goal || !state.identified))) return false
  const statuses = new Map<string, Deposit['status']>()
  let wallet = INITIAL_WALLET
  let ready = 0
  let paid = 0
  let previousDay = START_DAY
  let activeCount = 0
  for (const operation of state.operations) {
    if (!object(operation) || !integer(operation.day, previousDay, state.day) || !integer(operation.amount, 1) || !integer(operation.interest)) return false
    previousDay = operation.day
    if (operation.type === 'ready_transfer') {
      if (operation.depositId !== null || operation.interest !== 0 || operation.amount > ready) return false
      ready -= operation.amount
      wallet += operation.amount
      continue
    }
    const deposit = byId.get(operation.depositId ?? '')
    if (!deposit) return false
    const status = statuses.get(deposit.id)
    if (operation.type === 'funded') {
      if (status || operation.day !== deposit.startDay || operation.amount !== deposit.principal || operation.interest !== 0 || operation.amount > wallet || activeCount >= MAX_ACTIVE) return false
      statuses.set(deposit.id, 'active')
      activeCount++
      wallet -= operation.amount
      continue
    }
    if (status !== 'active') return false
    if (operation.type === 'matured') {
      if (operation.day !== deposit.maturityDay || operation.interest !== atMaturity(deposit)) return false
      statuses.set(deposit.id, 'matured')
      ready += operation.amount
    } else if (operation.type === 'early_return') {
      if (operation.day < deposit.startDay || operation.day >= deposit.maturityDay || operation.interest !== earlyPreview(deposit, operation.day).paid) return false
      statuses.set(deposit.id, 'closed')
      wallet += operation.amount
    } else {
      return false
    }
    if (operation.amount !== deposit.principal + operation.interest) return false
    activeCount--
    paid += operation.interest
  }
  return wallet === state.wallet && ready === state.ready && paid === state.paid &&
    state.deposits.every(deposit => statuses.get(deposit.id) === deposit.status)
}

export function isState(value: unknown): value is State {
  if (!object(value) || value.version !== SCHEMA_VERSION || !integer(value.day, START_DAY, LAST_DAY) ||
    !integer(value.wallet) || !integer(value.ready) || !integer(value.paid) || typeof value.identified !== 'boolean' ||
    !(value.goal === null || validGoal(value.goal)) || !Array.isArray(value.deposits) ||
    !Array.isArray(value.events) || !Array.isArray(value.operations)) return false
  const day = value.day
  if (!value.deposits.every(item => validDeposit(item, day))) return false
  const state = value as State
  if (!state.events.every(event => object(event) && EVENTS.some(name => name === event.name) &&
    integer(event.day, START_DAY, day) && (event.depositId === undefined || state.deposits.some(item => item.id === event.depositId)))) return false
  return validLedger(state)
}

type StorageAccess = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
export type LoadResult = { state: State; warning: 'unavailable' | 'recovered' | null }
export function load(getStore: () => StorageAccess): LoadResult {
  try {
    const storage = getStore()
    const saved = storage.getItem(STORAGE_KEY)
    if (saved === null) return { state: initialState(), warning: null }
    try {
      const parsed: unknown = JSON.parse(saved)
      if (isState(parsed)) return { state: advance(parsed, parsed.day), warning: null }
    } catch {
      // Повреждённая запись восстанавливается отдельно от недоступного хранилища.
    }
    storage.removeItem(STORAGE_KEY)
    return { state: initialState(), warning: 'recovered' }
  } catch {
    return { state: initialState(), warning: 'unavailable' }
  }
}

export function persist(getStore: () => StorageAccess, state: State): boolean {
  try {
    getStore().setItem(STORAGE_KEY, JSON.stringify(state))
    return true
  } catch {
    return false
  }
}

export function clearDemo(getStore: () => StorageAccess): boolean {
  try {
    getStore().removeItem(STORAGE_KEY)
    return true
  } catch {
    return false
  }
}
