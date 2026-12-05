import { useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { CALCULATION_NOTE, EARLY_RATE, MAX_ACTIVE, MAX_GOAL, MIN_DEPOSIT } from './config.ts'
import {
  activeDeposits, advance, atMaturity, clearDemo, dateLabel, daysLabel, earlyPreview, fittingTariffs, fund, GOAL_PRESETS,
  initialState, isoDay, LAST_DAY, load, log, money, parseDay, parseMoney, persist, quote, rateLabel, returnEarly,
  saveGoal, totals, transferReady,
} from './model.ts'
import type { Deposit, Goal, LoadResult, Preset, State } from './model.ts'
import { Aside, FieldError, Rows, Walkthrough, WalkthroughToggle } from './components.tsx'

type Screen = 'select' | 'goal' | 'edit' | 'calculator' | 'terms' | 'confirm' | 'funded' | 'return' | 'returned' | 'transfer' | 'reset'
type Draft = { amount: string; term: number | null }
type Quote = NonNullable<ReturnType<typeof quote>>
type GoalFields = { preset: Preset; name: string; target: string; date: string }

const getStore = () => window.localStorage
const goalDefaults = (state: State): GoalFields => state.goal ? {
  preset: state.goal.preset, name: state.goal.name, target: String(state.goal.target / 100).replace('.', ','),
  date: isoDay(state.goal.targetDay),
} : { preset: 'Ноутбук', name: 'Ноутбук', target: '60000', date: isoDay(Math.min(LAST_DAY, state.day + 180)) }

const titles: Record<Screen, string> = {
  select: 'На что будем копить?', goal: 'Моя цель', edit: 'Изменить цель',
  calculator: 'Новый вклад', terms: 'Условия вклада',
  confirm: 'Подтвердите перевод', funded: 'Вклад открыт', return: 'Возврат части',
  returned: 'Часть возвращена', transfer: 'Вывод готовых денег', reset: 'Сбросить демонстрацию?',
}
const steps: Partial<Record<Screen, [number, string]>> = {
  select: [1, 'Цель'], calculator: [2, 'Расчёт'], terms: [3, 'Условия'],
  confirm: [4, 'Перевод'],
}

export function App() {
  const [boot] = useState(() => load(getStore))
  const [state, setState] = useState(boot.state)
  const current = useRef(boot.state)
  const [warning, setWarning] = useState<LoadResult['warning']>(boot.warning)
  const [screen, setScreen] = useState<Screen>(boot.state.goal ? 'goal' : 'select')
  const activeScreen = useRef(screen)
  const [fields, setFields] = useState(() => goalDefaults(boot.state))
  const [goalSubmitted, setGoalSubmitted] = useState(false)
  const [editFrom, setEditFrom] = useState<'goal' | 'calculator'>('goal')
  const [draft, setDraft] = useState<Draft>({ amount: boot.state.deposits.length ? '' : '5000', term: null })
  const [amountTouched, setAmountTouched] = useState(false)
  const [agreed, setAgreed] = useState(false)
  const [checkout, setCheckout] = useState<{ id: string; offer: Quote } | null>(null)
  const [chosenId, setChosenId] = useState<string | null>(null)
  const [transactionError, setTransactionError] = useState('')
  const [transferAmount, setTransferAmount] = useState('')
  const [transferTouched, setTransferTouched] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const dateInput = useRef<HTMLInputElement>(null)
  const mounted = useRef(false)

  useLayoutEffect(() => {
    if (!persist(getStore, current.current)) setWarning('unavailable')
  }, [])

  useLayoutEffect(() => {
    if (mounted.current) {
      window.scrollTo(0, 0)
      heading.current?.focus({ preventScroll: true })
    }
    mounted.current = true
  }, [screen])

  function go(next: Screen) {
    activeScreen.current = next
    setTransactionError('')
    setScreen(next)
  }

  function commit(update: (previous: State) => State) {
    const next = update(current.current)
    if (next !== current.current) {
      current.current = next
      setState(next)
      if (!persist(getStore, next)) setWarning('unavailable')
      else setWarning(value => value === 'unavailable' ? null : value)
    }
    return next
  }

  function openEdit(from: 'goal' | 'calculator') {
    setFields(goalDefaults(current.current))
    setGoalSubmitted(false)
    setEditFrom(from)
    go('edit')
  }

  const goal = state.goal
  const summary = totals(state)
  const chosen = state.deposits.find(deposit => deposit.id === chosenId)
  const returned = chosen && state.operations.find(operation => operation.depositId === chosen.id && operation.type === 'early_return')
  const availableTerms = fittingTariffs(state)
  const term = availableTerms.find(tariff => tariff.days === draft.term) ?? availableTerms.at(-1)
  const amount = parseMoney(draft.amount)
  const amountError = getAmountError(draft.amount, amount, MIN_DEPOSIT, state.wallet)
  const offer = !amountError && amount !== null && term ? quote(state, amount, term.days) : null
  const limitReached = summary.active.length >= MAX_ACTIVE
  const target = parseMoney(fields.target)
  const targetDay = parseDay(fields.date)
  const nameError = !fields.name.trim() ? 'Введите название цели.' : fields.name.length > 40 ? 'До 40 символов.' : ''
  const targetError = getAmountError(fields.target, target, MIN_DEPOSIT, MAX_GOAL, true)
  const dateError = targetDay === null || targetDay <= state.day || targetDay > LAST_DAY ? 'Укажите дату позже учебной даты.' : ''
  const hasLateDeposits = targetDay !== null && summary.active.some(deposit => deposit.maturityDay > targetDay)
  const transferValue = parseMoney(transferAmount)
  const transferError = getAmountError(transferAmount, transferValue, 1, state.ready)

  function submitGoal(event: FormEvent) {
    event.preventDefault()
    setGoalSubmitted(true)
    if (nameError || targetError || dateError || target === null || targetDay === null) return
    const next: Goal = { preset: fields.preset, name: fields.name.trim(), target, targetDay }
    commit(previous => {
      const existing = previous.goal
      if (existing && existing.name === next.name && existing.preset === next.preset &&
        existing.target === next.target && existing.targetDay === next.targetDay) return previous
      return saveGoal(previous, next)
    })
    go(screen === 'edit' ? editFrom : 'calculator')
  }

  function submitCalculation(event: FormEvent) {
    event.preventDefault()
    setAmountTouched(true)
    if (!offer || activeScreen.current !== 'calculator') return
    setCheckout({ id: crypto.randomUUID(), offer })
    setAgreed(false)
    commit(previous => log(previous, 'calculator_completed'))
    go('terms')
  }

  function acceptTerms() {
    if (!agreed || !checkout || activeScreen.current !== 'terms') return
    commit(previous => log(previous, 'terms_accepted'))
    go('confirm')
  }

  function confirmFunding() {
    if (!checkout || activeScreen.current !== 'confirm') return
    const next = commit(previous => fund(previous, checkout.id, checkout.offer))
    if (next.deposits.some(deposit => deposit.id === checkout.id)) {
      setChosenId(checkout.id)
      setDraft({ amount: '', term: null })
      setAmountTouched(false)
      setAgreed(false)
      go('funded')
    } else {
      setTransactionError('Условия изменились. Вернитесь к расчёту и проверьте сумму и дату.')
    }
  }

  function previewReturn(deposit: Deposit) {
    setChosenId(deposit.id)
    commit(previous => log(previous, 'withdrawal_previewed', deposit.id))
    go('return')
  }

  function confirmReturn() {
    if (!chosen || activeScreen.current !== 'return') return
    const next = commit(previous => returnEarly(previous, chosen.id))
    go(next.deposits.find(deposit => deposit.id === chosen.id)?.status === 'closed' ? 'returned' : 'goal')
  }

  function reset() {
    if (activeScreen.current !== 'reset') return
    const next = initialState()
    current.current = next
    setState(next)
    setWarning(clearDemo(getStore) ? null : 'unavailable')
    setFields(goalDefaults(next))
    setGoalSubmitted(false)
    setDraft({ amount: '5000', term: null })
    setAmountTouched(false)
    setCheckout(null)
    setAgreed(false)
    setChosenId(null)
    go('select')
  }

  function back() {
    switch (screen) {
      case 'calculator': return go('goal')
      case 'edit': return go(editFrom)
      case 'terms': return go('calculator')
      case 'confirm': return go('terms')
      default: return go('goal')
    }
  }

  let body: ReactNode
  switch (screen) {
    case 'select':
    case 'edit':
      body = <form onSubmit={submitGoal} noValidate className={screen === 'select' ? 'flow flow-columns goal-form goal-form-start' : 'flow flow-columns goal-form'}>
        <div className="flow-column">
          <fieldset className="presets" aria-label="Варианты цели">
            {GOAL_PRESETS.map(preset => <label key={preset} className="preset">
              <input type="radio" name="preset" checked={fields.preset === preset} onChange={() => setFields({ ...fields, preset, name: preset === 'Своя цель' ? '' : preset })}/>
              <span className="preset-tile">{preset}</span>
            </label>)}
          </fieldset>
          <div className="goal-fields">
            <div className="field goal-name-field"><label htmlFor="goal-name">Название цели</label>
              <input id="goal-name" value={fields.name} maxLength={40} required onChange={event => setFields({ ...fields, name: event.target.value })} aria-invalid={goalSubmitted && !!nameError} aria-describedby={goalSubmitted && nameError ? 'name-error' : undefined}/>
              <FieldError id="name-error" text={goalSubmitted ? nameError : ''}/>
            </div>
            <div className="field"><label htmlFor="goal-target">Сумма цели</label>
              <div className="input-wrap"><input id="goal-target" inputMode="decimal" value={fields.target} required onChange={event => setFields({ ...fields, target: event.target.value })} aria-invalid={goalSubmitted && !!targetError} aria-describedby={goalSubmitted && targetError ? 'target-error' : undefined}/><span aria-hidden="true">₽</span></div>
              <FieldError id="target-error" text={goalSubmitted ? targetError : ''}/>
            </div>
            <div className="field"><label htmlFor="goal-date">К какой дате</label>
              <div className="date-field">
                <input ref={dateInput} type="date" id="goal-date" min={isoDay(Math.min(LAST_DAY, state.day + 1))} max={isoDay(LAST_DAY)} value={fields.date} required onChange={event => setFields({ ...fields, date: event.target.value })} aria-invalid={goalSubmitted && !!dateError} aria-describedby={goalSubmitted && dateError ? 'date-error' : undefined}/>
                <button type="button" className="calendar-button" onClick={() => {
                  const input = dateInput.current
                  input?.focus()
                  try {
                    input?.showPicker?.()
                  } catch {
                    // Дату можно ввести в поле, если браузер заблокировал открытие календаря.
                  }
                }}>Календарь</button>
              </div>
              <FieldError id="date-error" text={goalSubmitted ? dateError : ''}/>
            </div>
          </div>
        {screen === 'edit' && hasLateDeposits && <p className="notice notice-caution" role="status">Некоторые вклады закончатся позже новой даты цели. Сроки вкладов сохранятся.</p>}
          <button className="button primary">{screen === 'select' ? 'Рассчитать первый вклад' : 'Сохранить цель'}</button>
        </div>
        {screen === 'select' && <Aside/>}
        {screen === 'select' && <details className="panel disclosure mobile-walkthrough">
          <WalkthroughToggle/>
          <div className="detail-content"><Walkthrough/></div>
        </details>}
      </form>
      break
    case 'calculator':
      body = <form onSubmit={submitCalculation} noValidate className="flow flow-columns">
        <div className="flow-column">
          <p className="lead">«{goal?.name}» · до {goal && dateLabel(goal.targetDay)}</p>
          <div className="field">
            <label htmlFor="deposit-amount">Сколько отложим сейчас?</label>
            <div className="input-wrap"><input id="deposit-amount" className="amount-input" inputMode="decimal" placeholder="Например, 3000" required value={draft.amount}
              onChange={event => setDraft({ ...draft, amount: event.target.value })}
              onBlur={() => setAmountTouched(true)} aria-invalid={amountTouched && !!amountError}
              aria-describedby={amountTouched && amountError ? 'wallet-hint amount-error' : 'wallet-hint'}/><span aria-hidden="true">₽</span></div>
            <p className="fine" id="wallet-hint">На демокарте {money(state.wallet)} · Минимум {money(MIN_DEPOSIT)}</p>
            <FieldError id="amount-error" text={amountTouched ? amountError : ''}/>
          </div>
          {limitReached && <p className="notice">Лимит — 12 активных вкладов. Дождитесь погашения или верните один вклад.</p>}
          {term && <fieldset className="term-field"><legend>Срок вклада</legend>
            <div className="tariffs">{availableTerms.map(item => <label className="tariff" key={item.days}>
              <input type="radio" name="term" checked={term.days === item.days} onChange={() => setDraft({ ...draft, term: item.days })}/>
              <span><strong>{item.days} дн.</strong><small>{rateLabel(item.annualRate)} годовых</small></span>
            </label>)}</div>
          </fieldset>}
        </div>
        <div className="flow-column">
          {!term ? <>
            <p className="notice">Для вклада нужно минимум 30 дней до цели.</p>
            <button type="button" className="button primary" onClick={() => openEdit('calculator')}>Изменить дату цели</button>
            <button type="button" className="button secondary" onClick={back}>Вернуться к цели</button>
          </> : <>
            {offer && <div className="panel quote quote-highlight" aria-live="polite">
              <p className="fine">К возврату {dateLabel(offer.maturityDay)}</p>
              <strong className="big-amount">{money(offer.principal + offer.income, true)}</strong>
              <Rows items={[{ label: 'Доход за срок', value: '+' + money(offer.income, true) }, { label: 'Условная ставка', value: rateLabel(offer.annualRate) + ' годовых' }]}/>
            </div>}
            <p className="fine">{CALCULATION_NOTE}.</p>
            <button className="button primary" disabled={limitReached}>Посмотреть условия</button>
          </>}
        </div>
      </form>
      break
    case 'terms': {
      const data = checkout!.offer
      body = <div className="flow flow-columns">
        <div className="flow-column">
          <p className="lead">Каждый взнос — отдельный договор.</p>
          <div className="panel"><Rows items={[
            { label: 'Сумма вклада', value: money(data.principal) },
            { label: 'Срок', value: daysLabel(data.termDays) },
            { label: 'Условная ставка', value: rateLabel(data.annualRate) + ' годовых' },
            { label: 'Дата выплаты', value: dateLabel(data.maturityDay) },
            { label: 'Доход к концу срока', value: '+' + money(data.income, true) },
            { label: 'К возврату в срок', value: money(data.principal + data.income, true) },
          ]}/></div>
        </div>
        <div className="flow-column">
          <div className="panel"><h2>Возврат и погашение</h2><p>Досрочно — {rateLabel(EARLY_RATE)} годовых за все дни по выбранному вкладу.</p><p>В срок — сумма с процентами поступит в «Готово к цели». Автопродления нет.</p></div>
          <label className="consent"><input type="checkbox" checked={agreed} onChange={event => setAgreed(event.target.checked)}/><span>С условиями ознакомлен</span></label>
          <p className="fine">Учебное согласие без электронной подписи.</p>
          <button className="button primary" disabled={!agreed} onClick={acceptTerms}>Продолжить</button>
        </div>
      </div>
      break
    }
    case 'confirm': {
      const data = checkout!.offer
      body = <div className="flow flow-columns">
        <div className="panel quote quote-highlight"><p className="fine">На новый вклад</p><strong className="big-amount">{money(data.principal)}</strong>
          <p className="fine">{rateLabel(data.annualRate)} годовых · до {dateLabel(data.maturityDay)}</p></div>
        <div className="flow-column">
          <div className="panel"><Rows items={[
            { label: 'На демокарте сейчас', value: money(state.wallet) },
            { label: 'Будет на демокарте', value: money(state.wallet - data.principal) },
          ]}/></div>
          {transactionError && <p className="field-error" role="alert">{transactionError}</p>}
          <button className="button primary" onClick={confirmFunding}>Подтвердить и открыть вклад</button>
        </div>
      </div>
      break
    }
    case 'funded':
    case 'returned':
      body = chosen && <div className="flow flow-columns">
        <div className="panel quote quote-highlight">
          <p className="fine">{screen === 'funded' ? 'Сумма вклада' : 'На демокарту'}</p>
          <strong className="big-amount">{money(screen === 'funded' ? chosen.principal : returned?.amount ?? 0)}</strong>
          <p>{screen === 'funded' ? 'Дата погашения — ' + dateLabel(chosen.maturityDay) : 'Проценты к выплате — ' + money(returned?.interest ?? 0, true)}</p>
        </div>
        <div className="flow-column">
          {screen === 'returned' && summary.active.length > 0 && <p className="lead">Остальные вклады продолжают работать.</p>}
          <button className="button primary" onClick={() => go('goal')}>К моей цели</button>
        </div>
      </div>
      break
    case 'return': {
      const deposit = chosen!
      const preview = earlyPreview(deposit, state.day)
      body = <div className="flow flow-columns">
        <div className="flow-column">
          <p className="lead">Прошло {daysLabel(preview.days)}</p>
          <div className="panel quote quote-highlight"><p className="fine">Сегодня на демокарту</p><strong className="big-amount">{money(preview.refund, true)}</strong>
            <Rows items={[{ label: 'Сумма вклада', value: money(deposit.principal) }, { label: 'Проценты по ' + rateLabel(deposit.contractSnapshot.earlyAnnualRate), value: money(preview.paid, true) }]}/>
          </div>
        </div>
        <div className="flow-column">
          <div className="panel"><h2>Если оставить вклад</h2><Rows items={[
            { label: 'За прошедшие дни по ' + rateLabel(deposit.annualRate), value: money(preview.original, true) },
            { label: 'За весь срок · к ' + dateLabel(deposit.maturityDay), value: money(preview.fullTerm, true) },
          ]}/></div>
          <p className="notice notice-caution">Возврат затронет только этот вклад.</p>
          <p className="fine">В демо вклад возвращается целиком. Частичный возврат — по условиям банка.</p>
          <p className="fine">{CALCULATION_NOTE}.</p>
          <button className="button primary" onClick={confirmReturn}>Вернуть эту часть</button>
          <button className="button secondary" onClick={() => go('goal')}>Оставить вклад работать</button>
        </div>
      </div>
      break
    }
    case 'transfer':
      body = <form className="flow flow-columns" noValidate onSubmit={event => {
        event.preventDefault()
        setTransferTouched(true)
        if (transferError || transferValue === null || activeScreen.current !== 'transfer') return
        commit(previous => transferReady(previous, transferValue))
        go('goal')
      }}>
        <div className="flow-column">
          <p className="lead">Доступно {money(state.ready)}. Вывод уменьшит сумму в цели.</p>
          <div className="field"><label htmlFor="transfer-amount">Сумма перевода</label>
            <div className="input-wrap"><input id="transfer-amount" inputMode="decimal" value={transferAmount} onChange={event => setTransferAmount(event.target.value)} aria-invalid={transferTouched && !!transferError} aria-describedby={transferTouched && transferError ? 'transfer-error' : undefined}/><span aria-hidden="true">₽</span></div>
            <FieldError id="transfer-error" text={transferTouched ? transferError : ''}/>
          </div>
        </div>
        <div className="flow-column">
          <button className="button primary">Подтвердить перевод</button>
          <button type="button" className="button secondary" onClick={() => go('goal')}>Отмена</button>
        </div>
      </form>
      break
    case 'reset':
      body = <div className="flow flow-columns"><p className="lead">Цель и история удалятся. На демокарте снова будет 100 000 ₽.</p>
        <div className="flow-column">
          <button className="button primary" onClick={reset}>Сбросить данные «Доли»</button>
          <button className="button secondary" onClick={() => go('goal')}>Отмена</button>
        </div>
      </div>
      break
    case 'goal':
      body = goal && <div className="flow flow-columns dashboard">
        <div className="flow-column">
          <div className="panel goal-hero">
            <div className="goal-top"><p>К {dateLabel(goal.targetDay)}</p><button className="edit-button" onClick={() => openEdit('goal')}>Изменить цель</button></div>
            <p className="fine">В цели сейчас</p>
            <strong className="big-amount">{money(summary.current)}</strong>
            <progress aria-label="Прогресс цели" value={summary.progress} max={1}/>
            <div className="goal-progress"><span>{summary.remaining ? 'Осталось ' + money(summary.remaining) : 'Сумма цели собрана'}</span><span>Цель {money(goal.target)}</span></div>
            <div className="goal-future"><span>Будущий доход по вкладам</span><strong>+{money(summary.future, true)}</strong></div>
          </div>
          {!summary.remaining && summary.active.length > 0 && <details className="panel disclosure availability">
            <summary className="availability-toggle">Когда будут доступны деньги</summary>
            <div className="detail-content">
              <p>В дату погашения сумма с процентами поступит в «Готово к цели».</p>
              <ul className="availability-list" role="list">
                {state.ready > 0 && <li><span>Доступно сейчас</span><strong>{money(state.ready)}</strong></li>}
                {[...summary.active].sort((a, b) => a.maturityDay - b.maturityDay).map(deposit => (
                  <li key={deposit.id}>
                    <span>{dateLabel(deposit.maturityDay)}</span>
                    <strong>{money(deposit.principal + atMaturity(deposit))}</strong>
                  </li>
                ))}
              </ul>
            </div>
          </details>}
          <section className="section">
            <div className="section-toolbar">
              <button className="button primary" onClick={() => go('calculator')}>Добавить к цели</button>
              <div className="section-header"><h2>Активные вклады</h2><span>{summary.active.length} из {MAX_ACTIVE}</span></div>
            </div>
            {summary.active.length ? <div className="deposit-list">{summary.active.map(deposit => <article className="panel deposit" key={deposit.id}>
              <div className="deposit-header"><h3>{money(deposit.principal)}</h3><strong className="rate">{rateLabel(deposit.annualRate)} годовых</strong></div>
              <Rows items={[{ label: 'Дата погашения', value: dateLabel(deposit.maturityDay) }, { label: 'Доход к окончанию', value: '+' + money(atMaturity(deposit), true) }]}/>
              <button className="button secondary" onClick={() => previewReturn(deposit)}>Посмотреть возврат этой части</button>
            </article>)}</div> : <div className="panel empty"><p>Пока нет активных вкладов.</p></div>}
          </section>
        </div>
        <div className="flow-column">
          <section className="panel ready-panel">
            <h2>Готово к цели</h2><strong className="medium-amount">{money(state.ready)}</strong>
            <p className="fine">Выплаты по погашенным вкладам. Без начисления процентов.</p>
            {state.ready > 0 && <button className="button secondary" onClick={() => {
              setTransferAmount(String(state.ready / 100).replace('.', ','))
              setTransferTouched(false)
              go('transfer')
            }}>Вывести на демокарту</button>}
          </section>
          <div className="panel"><Rows items={[
            { label: 'Демокарта', value: money(state.wallet) },
            { label: 'Выплаченные проценты за всё время', value: money(state.paid, true) },
          ]}/></div>
          <details className="panel disclosure">
            <summary>История операций</summary>
            <div className="detail-content">{state.operations.length ? <ul className="history">{[...state.operations].reverse().map((operation, index) => {
              const labels = { funded: 'Открыт вклад', matured: 'Погашение вклада', early_return: 'Досрочный возврат', ready_transfer: 'Вывод на демокарту' }
              return <li key={state.operations.length - index}><div><strong>{labels[operation.type]}</strong><small>{dateLabel(operation.day)}{operation.interest > 0 ? ' · доход ' + money(operation.interest, true) : ''}</small></div><b>{money(operation.amount)}</b></li>
            })}</ul> : <p>Пока нет операций.</p>}</div>
          </details>
          <details className="panel disclosure demo-panel">
            <summary>Панель демонстрации</summary>
            <div className="detail-content">
              <p>Учебная дата — <strong>{dateLabel(state.day)}</strong>.</p>
              <div className="demo-actions">
                <button className="button secondary" disabled={state.day === LAST_DAY} onClick={() => commit(previous => advance(previous, Math.min(LAST_DAY, previous.day + 5)))}>+5 дней</button>
                <button className="button secondary" disabled={state.day === LAST_DAY} onClick={() => commit(previous => advance(previous, Math.min(LAST_DAY, previous.day + 15)))}>+15 дней</button>
              </div>
              <button className="button secondary" disabled={!summary.active.length} onClick={() => commit(previous => {
                const dates = activeDeposits(previous).map(deposit => deposit.maturityDay)
                return dates.length ? advance(previous, Math.min(...dates)) : previous
              })}>К ближайшему погашению</button>
              <button className="button text-button" onClick={() => go('reset')}>Сбросить демонстрацию</button>
              <details className="demo-walkthrough"><WalkthroughToggle/><Walkthrough/></details>
            </div>
          </details>
        </div>
      </div>
      break
  }

  const step = !state.deposits.length ? steps[screen] : undefined
  const canGoBack = !['select', 'goal', 'funded', 'returned'].includes(screen)
  return <main className="app-shell">
    <header className="app-header"><span className="product-name">Доля</span><span className="demo-tag">Учебный прототип</span></header>
    <div className="app-content">
      {warning && <p className="notice storage-notice" role="status">{warning === 'unavailable' ? 'Сохранение недоступно. После перезагрузки изменения могут пропасть.' : 'Сохранённые данные повреждены. Демо начато заново.'}</p>}
      {canGoBack && <button className="back-button" onClick={back}>Назад</button>}
      <div className="view-heading">
        {step && <div className="step"><div className="step-label"><strong>Шаг {step[0]} из 4</strong><span>{step[1]}</span></div><div className="step-track" aria-hidden="true">{[1, 2, 3, 4].map(number => <span key={number} className={number <= step[0] ? 'filled' : ''}/>)}</div></div>}
        <div className="view-title">
          {screen === 'goal' && <p className="eyebrow">Моя цель</p>}
          <h1 ref={heading} tabIndex={-1}>{screen === 'goal' ? goal?.name : titles[screen]}</h1>
        </div>
      </div>
      {body}
    </div>
  </main>
}

function getAmountError(raw: string, value: number | null, min: number, max: number, goal = false) {
  if (!raw.trim()) return 'Введите сумму.'
  if (value === null) return 'Введите положительную сумму, до двух знаков после запятой.'
  if (value < min) return 'Минимальная сумма — ' + money(min) + '.'
  if (value > max) return goal ? 'Максимальная сумма цели — ' + money(max) + '.' : 'Сумма больше доступного остатка.'
  return ''
}
