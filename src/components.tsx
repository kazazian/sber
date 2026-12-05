import type { ReactNode } from 'react'

export function WalkthroughToggle() {
  return <summary className="walkthrough-toggle">Сценарий с двумя вкладами</summary>
}

export function Walkthrough() {
  return <ol className="walkthrough">
    <li>Откройте вклад на <strong>5 000 ₽</strong> на 90 дней.</li>
    <li>Через 15 демодней откройте второй на <strong>3 000 ₽</strong>, тоже на 90 дней.</li>
    <li>Ещё через 5 дней верните второй. Первый продолжит работать до своей даты.</li>
  </ol>
}

export function Aside() {
  return <aside className="intro" aria-label="О продукте">
    <div className="intro-copy">
      <h2>Вклад по частям</h2>
      <p className="intro-description">Одна цель, несколько срочных вкладов.</p>
    </div>
    <div className="mechanics">
      <div className="mechanics-item"><strong>У каждого вклада свои ставка и срок</strong></div>
      <div className="mechanics-item"><strong>Вклад можно вернуть отдельно</strong></div>
    </div>
    <details className="intro-demo"><WalkthroughToggle/><Walkthrough/></details>
  </aside>
}

export function Rows({ items }: { items: { label: string; value: ReactNode }[] }) {
  return <dl className="rows">{items.map(item => <div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>
}

export function FieldError({ id, text }: { id: string; text?: string }) {
  return text ? <p className="field-error" id={id} role="alert">{text}</p> : null
}
