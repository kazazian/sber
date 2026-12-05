export const TARIFFS = [
  { days: 30, annualRate: 0.08 },
  { days: 90, annualRate: 0.09 },
  { days: 180, annualRate: 0.10 },
] as const

export const EARLY_RATE = 0.0001
export const MIN_DEPOSIT = 100_000
export const MAX_ACTIVE = 12
export const MAX_GOAL = 100_000_000
export const INITIAL_WALLET = 10_000_000
export const DAYS_IN_YEAR = 365
export const CALCULATION_NOTE = 'Упрощённая модель 365 дней в году, до возможных налогов'
