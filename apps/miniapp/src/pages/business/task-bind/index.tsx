import { JournalHeader } from '../../../components/business/task-sprite/journal-header'
import { useCopyFeedback } from '../../../components/business/task-sprite/use-copy-feedback'
import { useEffect, useRef, useState } from 'react'
import Taro, { useDidShow } from '@tarojs/taro'
import { Button, Input, Text, View } from '@tarojs/components'
import type { SpriteDevice } from '@template/contracts'
import { TASK_PRIVACY_PATH } from '../../../core/navigation/routes'
import { apiRequest } from '../../../core/api/client'
import { claimLicense, connect, getLicenseStatus, getWorkspaceVersion, issueLicense, useSprite } from '../../../components/business/task-sprite/runtime'
import { PetCustomizer } from '../../../components/business/task-sprite/pet-customizer'
import { ReportEmailSettings } from '../../../components/business/task-sprite/report-email-settings'
import { InlineSignIn } from '../../../components/business/task-sprite/inline-sign-in'
import { Mascot, Icon } from '../../../components/business/task-sprite/visuals'
import '../../../components/business/task-sprite/style.css'
import '../../../components/business/task-sprite/journal.css'
import './index.css'

function displayDate(value: string) {
  const date = new Date(value)
  return [date.getFullYear(), date.getMonth()+1, date.getDate()].map(part=>String(part).padStart(2,'0')).join('.')
}

export default function TaskBind(): JSX.Element {
  const { identity, authenticated, account, license } = useSprite()
  const claiming = useRef(false)
  const [code, setCode] = useState('')
  const [receipt, setReceipt] = useState<{ code: string; accountId: string } | null>(null)
  const [changingLicense, setChangingLicense] = useState(false)
  const expired = !!license && Date.parse(license.expiresAt) <= Date.now()
  const showActivation = !license || expired || changingLicense
  const [devices, setDevices] = useState<SpriteDevice[]>([])
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const issuedCode = authenticated && identity === 'ready' && receipt?.accountId === license?.accountId ? receipt?.code : undefined
  const clipboard = useCopyFeedback(issuedCode ?? '')
  const manual = clipboard.status === 'manual'
  const ready = identity === 'ready' && authenticated
  useEffect(() => { setDevices([]); if (!authenticated) setReceipt(null) }, [account, authenticated])
  async function loadDevices() {
    const version = getWorkspaceVersion()
    if (!getLicenseStatus()) { setDevices([]); return }
    try {
      const rows = await apiRequest<SpriteDevice[]>({ url:'/task-sprite/devices' })
      if (version === getWorkspaceVersion()) setDevices(rows)
    } catch { if (version === getWorkspaceVersion()) setMessage('设备列表未获取成功，请检查授权和网络。') }
  }
  async function refresh(recheck = true) {
    setBusy(true); setMessage('')
    try {
      if (recheck || identity !== 'ready' || !authenticated || !license || showActivation) await connect()
      await loadDevices()
    } finally { setBusy(false) }
  }
  useDidShow(() => void refresh(false))
  async function receiveCode() {
    if (identity !== 'ready' || !authenticated || busy || claiming.current) return
    claiming.current = true
    setBusy(true); setMessage('')
    try {
      const result = await issueLicense()
      if (result.code) setReceipt({ code: result.code, accountId: result.license.accountId })
      else setMessage('请使用原来保存的授权码。此授权的完整码无法在小程序查看。')
      if (!license) await loadDevices()
    } catch (error) {
      if (error instanceof Error && error.message === 'SESSION_CHANGED') return
      setMessage(error instanceof Error && error.message === 'HTTP_429'
        ? '尝试次数较多，请稍后重试。' : '授权码未获取成功，请检查网络后重试。')
    } finally { claiming.current = false; setBusy(false) }
  }
  async function activate() {
    if (identity !== 'ready' || busy || claiming.current) return
    claiming.current = true
    setBusy(true); setMessage('')
    try {
      await claimLicense(code)
      setCode(''); setChangingLicense(false); setDevices([])
      setMessage('授权已激活，手机与桌宠共用同一工作区。')
      await loadDevices()
    } catch (error) {
      const detail = error instanceof Error ? error.message : ''
      setMessage(detail.startsWith('请输入') ? detail : detail === 'HTTP_429' ? '尝试次数较多，请稍后重试。' : '授权未完成，请检查授权码、有效期和网络后重试。')
    } finally { claiming.current = false; setBusy(false) }
  }
  return <View className='sprite-page journal-page sprite-binding-page'>
    <JournalHeader kind='devices'>
      <View className='journal-header-copy'>
        <Text className='journal-headline'>{ready && expired?'授权已到期':ready && license?'已关联授权':'连接桌宠'}</Text>
        <Text className='journal-date'>{!ready?'登录后管理设备':expired?'请更换授权码':license?'手机与电脑共享任务':'手机与电脑使用同一码'}</Text>
        <Mascot kind='link' width={166}/>
      </View>
    </JournalHeader>
    {identity !== 'ready' ? <InlineSignIn onSuccess={refresh}/> : null}
    {license ? <View className='sprite-license-summary'>
      <View className='license-heading'>
        <Text className='sprite-subtitle'>当前授权</Text>
        {ready && !showActivation ? <Button className='sprite-link' disabled={busy} onClick={()=>{setReceipt(null);setChangingLicense(true);setMessage('')}}>更换授权码</Button> : null}
      </View>
      <View className='license-field'><Text>授权码尾号</Text><Text>{license.codeHint}</Text></View>
      <View className='license-field'><Text>有效期至</Text><Text>{displayDate(license.expiresAt)}{expired?' · 已到期':''}</Text></View>
      {issuedCode && !changingLicense ? <View className='license-receipt'>
        <Text className='license-code' selectable userSelect>{issuedCode}</Text>
        <Text className={clipboard.status==='failed'||manual?'sprite-message':'sprite-muted'}>
          {manual?'请长按上方授权码，选择「全选」后复制。':clipboard.status==='failed'?'复制未成功，请长按上方授权码全选并复制。':'请粘贴到电脑端桌宠设置中，勿分享给他人。'}
        </Text>
        <View className='license-actions'>
          {!manual?<Button className='sprite-primary sprite-license-copy' disabled={clipboard.status==='pending'} loading={clipboard.status==='pending'} onClick={clipboard.copy}>{clipboard.status==='copied'?'已复制授权码':clipboard.status==='failed'?'重试复制':'复制授权码'}</Button>:<Text className='sprite-muted'>请勿将授权码分享给他人。</Text>}
          <Button className='sprite-link' onClick={()=>setReceipt(null)}>收起</Button>
        </View>
      </View> : ready && !changingLicense ? <Button className='sprite-secondary license-reveal' disabled={busy} loading={busy && claiming.current} onClick={receiveCode}>查看完整授权码</Button> : null}
    </View> : null}
    {ready && showActivation ? <View className='license-activation'>
      {!license ? <>
        <Text className='sprite-subtitle'>首次使用</Text>
        <Text className='sprite-muted'>领取后自动关联此微信，电脑端输入同一授权码即可同步。</Text>
        <Button className='sprite-primary sprite-save' disabled={busy} onClick={receiveCode}>领取授权码</Button>
      </> : null}
      <Text className='sprite-subtitle'>{license ? '输入新授权码' : '已有授权码？'}</Text>
      <Input className='sprite-input sprite-license-input' value={code} maxlength={80} password placeholder='粘贴完整的 TS 授权码' onInput={event => setCode(event.detail.value)} />
      <Text className='sprite-muted'>{license?'更换后将切换工作区，原来的本机任务缓存会保留。':'已在电脑上激活？使用同一码即可关联任务。'}</Text>
      <Button className={license?'sprite-primary sprite-save':'sprite-secondary sprite-save'} disabled={!authenticated || busy || !code.trim()} loading={busy && claiming.current} onClick={activate}>激活授权</Button>
      {license && changingLicense ? <Button className='sprite-link' disabled={busy} onClick={()=>{setChangingLicense(false);setCode('');setMessage('')}}>取消更换</Button> : null}
    </View> : null}
    {message ? <Text className='sprite-message'>{message}</Text> : null}
    {ready && (license || devices.length) ? <View className='license-devices'>
      <View className='license-heading'>
        <Text className='sprite-subtitle'>已激活电脑</Text>
        <Button className='sprite-link' disabled={!license || busy} onClick={() => void refresh()}><Icon name='sync' color='green' size={16}/>刷新列表</Button>
      </View>
      {devices.map(device => <View key={device.id} className='sprite-bound-device'><Icon name='computer' color='green' size={24}/><View><Text className='sprite-task-title'>{device.name}</Text><Text className='sprite-muted'>激活于 {displayDate(device.createdAt)} · {displayDate(device.expiresAt)} 到期</Text></View><Button className='sprite-link sprite-danger' disabled={identity !== 'ready' || busy} onClick={() => void (async () => {
        const version = getWorkspaceVersion()
        const choice = await Taro.showModal({title:'停用这台电脑？',content:'此电脑将停止云同步并释放设备名额；本地任务和工作区云端任务仍保留。',confirmText:'停用'})
        if (!choice.confirm || version !== getWorkspaceVersion()) return
        setBusy(true)
        try { await apiRequest({url:`/task-sprite/devices/${device.id}`,method:'DELETE'}); await connect(); await loadDevices() }
        catch { setMessage('停用未成功，请重试。') }
        finally { setBusy(false) }
      })()}>停用</Button></View>)}
      {!devices.length ? <Text className='sprite-muted'>{busy?'正在读取设备…':'暂无可显示的已激活电脑。'}</Text> : null}
      {license ? <Text className='sprite-muted'>已使用 {license.devicesUsed} / {license.deviceLimit} 台，小程序不占名额。</Text> : null}
    </View> : null}
    {account && authenticated && !showActivation ? <>
      <PetCustomizer key={account} account={account}/>
      <ReportEmailSettings key={`report-email-${account}`} account={account}/>
    </> : null}
    {ready?<Button className='license-setting-row' onClick={()=>void Taro.navigateTo({url:TASK_PRIVACY_PATH})}><Text>服务协议与隐私说明</Text></Button>:null}
    <Text className='sprite-footer-credit'>Powered by TBTParent</Text>
  </View>
}
