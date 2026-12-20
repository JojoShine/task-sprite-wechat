import { useEffect, useRef, useState } from 'react'
import Taro from '@tarojs/taro'

export function useCopyFeedback(text: string) {
  const [status, setStatus] = useState<'idle'|'pending'|'copied'|'failed'|'manual'>('idle')
  const attempt = useRef(0)
  useEffect(() => {
    setStatus('idle')
    return () => { attempt.current++ }
  }, [text])
  useEffect(() => {
    if (status !== 'copied') return
    const timer = setTimeout(() => setStatus('idle'), 2500)
    return () => clearTimeout(timer)
  }, [status])

  async function copy() {
    if (!text.trim() || status === 'pending') return
    const current = ++attempt.current
    setStatus('pending')
    try {
      await Taro.setClipboardData({ data: text })
      if (current === attempt.current) setStatus('copied')
    } catch (error) {
      if (current !== attempt.current) return
      const message = error && typeof error === 'object' && 'errMsg' in error ? String(error.errMsg) : ''
      setStatus(message.includes('not declared in the privacy agreement') ? 'manual' : 'failed')
    }
  }
  return { status, copy, dismiss: () => setStatus('idle') }
}
