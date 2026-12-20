import { useEffect, useRef, useState } from 'react'
import { useDidShow } from '@tarojs/taro'
import { Button, Input, Text, View } from '@tarojs/components'
import type { SpriteReportEmailSettings } from '@template/contracts'
import { apiRequest } from '../../../core/api/client'
import { getWorkspaceVersion } from './runtime'
import './report-email-settings.css'

const EMAIL_LOCAL_PATTERN = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/
const EMAIL_DOMAIN_PATTERN = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/
const EMAIL_TLD_PATTERN = /\.[a-zA-Z]{2,}$/

export function isValidReportEmailAddress(value: string): boolean {
  if (!value || value.length > 254 || /[\s\r\n\x00-\x1F\x7F]/.test(value)) return false
  const parts = value.split('@')
  if (parts.length !== 2) return false
  const [local, domain] = parts
  if (!local || local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false
  if (!EMAIL_LOCAL_PATTERN.test(local)) return false
  if (!domain || domain.length > 253 || !EMAIL_DOMAIN_PATTERN.test(domain) || !EMAIL_TLD_PATTERN.test(domain)) return false
  return true
}

export function ReportEmailSettings({ account }: { account: string }): JSX.Element {
  const [savedEmail, setSavedEmail] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [isError, setIsError] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const dirty = useRef(false)
  const saving = useRef(false)
  const requestSeq = useRef(0)

  const header = { 'X-Task-Sprite-Account': account }

  useDidShow(() => {
    setRefreshTick(value => value + 1)
  })

  useEffect(() => {
    let cancelled = false
    const version = getWorkspaceVersion()
    const seq = ++requestSeq.current
    setLoading(true)
    apiRequest<SpriteReportEmailSettings>({ url: '/task-sprite/report-email', header: { 'X-Task-Sprite-Account': account } })
      .then(result => {
        if (cancelled || seq !== requestSeq.current || version !== getWorkspaceVersion()) return
        const email = result?.reportEmail ?? null
        setSavedEmail(email)
        if (!dirty.current) setDraft(email ?? '')
      })
      .catch(() => {
        if (cancelled || seq !== requestSeq.current || version !== getWorkspaceVersion()) return
        setIsError(true)
        setMessage('汇报邮箱读取未成功，请稍后重试。')
      })
      .finally(() => {
        if (!cancelled && seq === requestSeq.current && version === getWorkspaceVersion()) {
          setLoading(false)
        }
      })
    return () => { cancelled = true }
  }, [account, refreshTick])

  async function submitEmail(nextEmail: string | null) {
    if (saving.current || loading) return
    const version = getWorkspaceVersion()
    saving.current = true
    requestSeq.current++
    setBusy(true)
    setMessage('')
    setIsError(false)
    try {
      const result = await apiRequest<SpriteReportEmailSettings>({
        url: '/task-sprite/report-email',
        method: 'PATCH',
        header,
        data: { reportEmail: nextEmail }
      })
      if (version !== getWorkspaceVersion()) return
      const persisted = result?.reportEmail ?? null
      setSavedEmail(persisted)
      setDraft(persisted ?? '')
      dirty.current = false
      setIsError(false)
      setMessage(persisted
        ? '汇报邮箱已保存，修改立即生效，将按北京时间自动发送周报、月报、年报。'
        : '已清空汇报邮箱，将停止接收自动汇报邮件。')
    } catch (error) {
      if (version !== getWorkspaceVersion()) return
      const code = error instanceof Error ? error.message : ''
      setIsError(true)
      setMessage(code === 'HTTP_400'
        ? '请输入正确的邮箱地址，例如 name@example.com。'
        : code === 'AUTH_REQUIRED' || code === 'HTTP_401'
          ? '登录已过期，请重新登录。'
          : code === 'HTTP_403'
            ? '当前授权不可用，暂时无法保存汇报邮箱。'
            : code === 'HTTP_429'
              ? '操作过于频繁，请稍后再试。'
              : '保存未完成，请检查网络后重试。')
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  async function handleSave() {
    const trimmed = draft.trim()
    if (!trimmed) {
      await submitEmail(null)
      return
    }
    if (!isValidReportEmailAddress(trimmed)) {
      setIsError(true)
      setMessage('请输入正确的邮箱地址，例如 name@example.com。')
      return
    }
    await submitEmail(trimmed.toLowerCase())
  }

  async function handleClear() {
    if (saving.current || loading) return
    if (savedEmail !== null) {
      await submitEmail(null)
      return
    }
    setDraft('')
    dirty.current = false
    setIsError(false)
    setMessage('已清空输入，当前未开启自动汇报邮件。')
  }

  return <View className='license-setting'>
    <Button className={'license-setting-row'+(expanded?' is-open':'')} aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
      <Text>汇报邮箱</Text><Text className='sprite-muted'>{loading?'读取中':isError?'请检查':savedEmail?'已设置':'未设置'}</Text>
    </Button>
    <View className='sprite-report-email' style={{display:expanded?'flex':'none'}}>
    <Text className='sprite-muted'>保存邮箱后，将按北京时间自动发送周报、月报、年报；修改邮箱立即生效；清空邮箱保存即停止接收。</Text>
    <Text className='sprite-report-email-status'>
      {loading ? '正在读取汇报邮箱…' : savedEmail ? `当前接收邮箱：${savedEmail}` : '当前未设置汇报邮箱（未开启自动发送）'}
    </Text>
    <Input
      className='sprite-input sprite-report-email-input'
      ariaLabel='汇报邮箱'
      value={draft}
      maxlength={254}
      disabled={busy || loading}
      placeholder='输入接收汇报的邮箱'
      onInput={event => {
        setDraft(event.detail.value)
        dirty.current = true
        setMessage('')
        setIsError(false)
      }}
    />
    <View className='sprite-report-email-actions'>
      <Button className='sprite-primary' disabled={busy || loading} loading={busy} onClick={() => void handleSave()}>
        保存邮箱
      </Button>
      {savedEmail || draft.trim() ? <Button className='sprite-link' disabled={busy || loading} onClick={() => void handleClear()}>
        清空并停收
      </Button> : null}
    </View>
    {message ? <Text className={isError ? 'sprite-message sprite-report-email-feedback' : 'sprite-muted sprite-report-email-feedback'}>{message}</Text> : null}
    </View>
  </View>
}
