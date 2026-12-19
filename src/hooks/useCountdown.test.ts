import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'

import { useCountdown } from './useCountdown'

describe('useCountdown — пауза перед повторной отправкой', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('пока не запущен — 0 секунд', () => {
    const { result } = renderHook(() => useCountdown())
    expect(result.current.seconds).toBe(0)
  })

  it('считает вниз каждую секунду и останавливается на нуле', () => {
    const { result } = renderHook(() => useCountdown())

    act(() => result.current.start(60))
    expect(result.current.seconds).toBe(60)

    act(() => void vi.advanceTimersByTime(1000))
    expect(result.current.seconds).toBe(59)

    act(() => void vi.advanceTimersByTime(58_000))
    expect(result.current.seconds).toBe(1)

    act(() => void vi.advanceTimersByTime(1000))
    expect(result.current.seconds).toBe(0)

    act(() => void vi.advanceTimersByTime(10_000))
    expect(result.current.seconds).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('повторный запуск начинает отсчёт заново, а 0 сбрасывает его', () => {
    const { result } = renderHook(() => useCountdown())

    act(() => result.current.start(30))
    act(() => void vi.advanceTimersByTime(10_000))
    expect(result.current.seconds).toBe(20)

    act(() => result.current.start(60))
    expect(result.current.seconds).toBe(60)

    act(() => result.current.start(0))
    expect(result.current.seconds).toBe(0)
  })

  it('при уходе со страницы таймер снимается', () => {
    const { result, unmount } = renderHook(() => useCountdown())
    act(() => result.current.start(30))
    expect(vi.getTimerCount()).toBe(1)

    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
