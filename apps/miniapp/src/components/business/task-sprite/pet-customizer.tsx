import { useEffect, useRef, useState } from 'react'
import Taro, { useDidHide, useDidShow } from '@tarojs/taro'
import { Button, Image, Input, Text, View } from '@tarojs/components'
import { apiRequest } from '../../../core/api/client'
import { PetPhotoError, selectAndUploadPetPhoto } from '../../../core/files/runtime'
import type { SpritePetPoses } from '@template/contracts'
import { getWorkspaceVersion } from './runtime'
import './pet-customizer.css'

interface PetAppearance { image: string; poses?: SpritePetPoses | null }
interface PetQuota { remaining: number; limit: number }
interface PetState {
  available: boolean
  id: string | null
  image: string | null
  name?: string | null
  poses?: SpritePetPoses | null
  pendingId: string | null
  quota?: PetQuota
  rotation?: 'fixed' | 'daily'
  library?: { id: string; image: string; hasPoses: boolean; name?: string | null }[]
}
const actionLabels = { working: '工作', reminder: '提醒', celebrate: '庆祝', rest: '休息' } as const

function AppearancePreview({ image, poses, label, draft = false }: PetAppearance & { label: string; draft?: boolean }) {
  const [selected, setSelected] = useState<keyof SpritePetPoses | null>(null)
  const [showPoses, setShowPoses] = useState(draft)
  const available = (Object.keys(actionLabels) as (keyof SpritePetPoses)[]).filter(name => poses?.[name])
  const active = selected && poses?.[selected] ? selected : null
  return <View className='sprite-custom-pet-appearance'>
    <View className='sprite-custom-pet-preview'>
      <PetPreview png={active ? poses![active]! : image} label={active ? actionLabels[active] : label} />
      <View><Text className='sprite-task-title'>{label}</Text><Text className='sprite-muted'>
        {draft ? (available.length ? '保存后会更新这只宠物的动作。' : '保存后可从宠物库切换。')
          : available.length ? `${available.length} 张专属动作图` : '尚未生成专属动作'}
      </Text></View>
    </View>
    {!draft && available.length ? <Button className='sprite-link' aria-expanded={showPoses} onClick={() => {
      if (showPoses) setSelected(null)
      setShowPoses(!showPoses)
    }}>{showPoses ? '收起动作预览' : '预览动作'}</Button> : null}
    {showPoses && available.length ? <View className='sprite-custom-pet-poses'>
      <Button className={!active ? 'sprite-primary' : 'sprite-secondary'} onClick={() => setSelected(null)}>待机</Button>
      {available.map(name => <Button key={name} className={active === name ? 'sprite-primary' : 'sprite-secondary'}
        onClick={() => setSelected(name)}>{actionLabels[name]}</Button>)}
    </View> : null}
  </View>
}

function PetPreview({ png, label }: { png: string; label: string }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    const fs = Taro.getFileSystemManager()
    const path = `${Taro.env.USER_DATA_PATH}/task-pet-${Date.now()}-${Math.random().toString(36).slice(2)}.png`
    try {
      fs.writeFileSync(path, png, 'base64')
      setSrc(path)
    } catch {
      setSrc('')
    }
    return () => { try { fs.unlinkSync(path) } catch {} }
  }, [png])
  return src ? <Image className='sprite-custom-pet-image' src={src} mode='aspectFit' aria-label={label} /> : null
}

export function PetCustomizer({ account }: { account: string }) {
  const [current, setCurrent] = useState<PetState | null>(null)
  const [job, setJob] = useState<string | null>(null)
  const [preview, setPreview] = useState<PetAppearance | null>(null)
  const [draftName, setDraftName] = useState<{ id: string; name: string } | null>(null)
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [shown, setShown] = useState(true)
  const [message, setMessage] = useState('')
  const [photoAccess, setPhotoAccess] = useState<'privacy' | 'permission' | null>(null)
  const [expanded, setExpanded] = useState(false)
  const inAction = useRef(false)
  const actionVersion = useRef(0)
  const header = { 'X-Task-Sprite-Account': account }
  useDidShow(() => setShown(true))
  useDidHide(() => setShown(false))

  useEffect(() => {
    if (!shown) return
    const version = getWorkspaceVersion()
    let cancelled = false
    const requestVersion = actionVersion.current
    apiRequest<PetState>({ url: '/task-sprite/pet', header: { 'X-Task-Sprite-Account': account } }).then(value => {
      if (cancelled || requestVersion !== actionVersion.current || version !== getWorkspaceVersion()) return
      setCurrent(value)
      setJob(value.pendingId)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [account, shown])

  useEffect(() => {
    if (!job || !shown || preview) return
    const version = getWorkspaceVersion()
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    let checks = 0
    const poll = async () => {
      const result = await apiRequest<{ status: string; image: string | null; poses?: SpritePetPoses | null }>({
        url: `/task-sprite/pet/generation/${job}`, header: { 'X-Task-Sprite-Account': account }
      }).catch(() => null)
      if (cancelled || version !== getWorkspaceVersion()) return
      if (result?.status === 'ready' && result.image) { setPreview({ image: result.image, poses: result.poses }); return }
      if (result?.status === 'failed' || ++checks >= 60) {
        setMessage('这次生成未完成，请稍后重试。')
        setJob(null)
        return
      }
      timer = setTimeout(() => void poll(), 3000)
    }
    timer = setTimeout(() => void poll(), 1000)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [account, job, preview, shown])

  async function generate(kind: "photo" | "actions", petId?: string) {
    if (inAction.current || !current?.available || (job && !preview)) return
    const version = getWorkspaceVersion()
    inAction.current = true
    actionVersion.current++
    setBusy(true)
    setMessage('')
    setPhotoAccess(null)
    try {
      let data: { fileId: string } | { petId: string }
      if (kind === "actions") {
        if (!petId) return
        data = { petId }
      } else {
        const file = await selectAndUploadPetPhoto()
        if (!file || version !== getWorkspaceVersion()) return
        data = { fileId: file.id }
      }
      const result = await apiRequest<{ id: string; quota?: PetQuota }>({ url: '/task-sprite/pet/generate', method: 'POST', header, data })
      if (version !== getWorkspaceVersion()) return
      setPreview(null)
      setJob(result.id)
      const quota = result.quota
      if (quota) setCurrent(previous => previous ? { ...previous, quota } : previous)
    } catch (e) {
      if (version !== getWorkspaceVersion()) return
      const code = e instanceof Error ? e.message : ''
      if (e instanceof PetPhotoError) {
        const messages = {
          select: e.code ? `微信暂时无法打开选图（错误 ${e.code}），请退出小程序后重试。` : '微信暂时无法打开选图，请退出小程序后重试。',
          privacy: '请先同意微信隐私保护指引，再选择照片。',
          undeclared: '小程序尚未在微信公众平台声明选图权限，请联系管理员。',
          permission: '微信未获相册或相机权限，请在权限设置中允许后重试。',
          prepare: '无法读取这张照片。请换一张 JPG、PNG 或 WebP 图片。',
          upload: '照片未上传成功，请检查网络后重试。'
        }
        setMessage(messages[e.stage])
        if (e.stage === 'privacy' || e.stage === 'permission') setPhotoAccess(e.stage)
      } else if (code === 'HTTP_403') {
        const value = await apiRequest<PetState>({ url: '/task-sprite/pet', header }).catch(() => null)
        if (version !== getWorkspaceVersion()) return
        const quota = value?.quota
        if (quota) setCurrent(previous => previous ? { ...previous, quota } : previous)
        setMessage(quota?.remaining === 0 ? '生成次数已用完，提交满 24 小时后会逐次恢复。' : '暂时无法提交生成，请稍后再试。')
      } else {
        setMessage(code === 'HTTP_429' ? '请求过于频繁，请稍后再试。'
          : code === 'HTTP_409' ? '这个工作区正在生成桌宠，请稍后再试。'
          : code === 'AUTH_REQUIRED' || code === 'HTTP_401' ? '登录已过期，请重新登录。'
          : '未能提交生成，请稍后重试。')
      }
    } finally {
      inAction.current = false
      setBusy(false)
    }
  }

  async function changeSelection(action: 'fixed' | 'save' | 'rotate', id: string | null = null) {
    if (inAction.current) return
    const version = getWorkspaceVersion()
    const finishingDraft = Boolean(id && id === job && preview)
    const name = finishingDraft && !preview?.poses && draftName?.id === job ? draftName.name.trim() : ''
    inAction.current = true
    actionVersion.current++
    setBusy(true)
    setMessage('')
    try {
      const rotating = action === 'rotate'
      const value = await apiRequest<PetState>({
        url: rotating ? '/task-sprite/pet/rotate' : '/task-sprite/pet/select',
        method: 'POST', header, data: rotating ? {} : { id, saveOnly: action === 'save', ...(name ? { name } : {}) }
      })
      if (version !== getWorkspaceVersion()) return
      setCurrent(value)
      if (finishingDraft) { setPreview(null); setJob(null); setDraftName(null) }
      setMessage(rotating ? '已开启每日轮换。' : action === 'save' ? '已保存到宠物库。'
        : id ? '已设为固定桌宠，电脑同步后生效。' : '已恢复电脑上的内置形象。')
    } catch {
      if (version === getWorkspaceVersion()) setMessage('未能保存，请稍后重试。')
    } finally {
      inAction.current = false
      setBusy(false)
    }
  }

  async function renamePet() {
    const name = renaming?.name.trim()
    if (inAction.current || !renaming || !name) return
    const version = getWorkspaceVersion()
    inAction.current = true
    actionVersion.current++
    setBusy(true)
    setMessage('')
    try {
      const value = await apiRequest<PetState>({
        url: `/task-sprite/pet/${renaming.id}/name`, method: 'PATCH', header, data: { name }
      })
      if (version !== getWorkspaceVersion()) return
      setCurrent(value)
      setRenaming(null)
      setMessage('桌宠名称已更新。')
    } catch {
      if (version === getWorkspaceVersion()) setMessage('改名未完成，请重试。')
    } finally {
      inAction.current = false
      setBusy(false)
    }
  }

  async function removePet(id: string, draft = false) {
    if (inAction.current) return
    const version = getWorkspaceVersion()
    inAction.current = true
    try {
      if (!draft) {
        const result = await Taro.showModal({
          title: '删除这只桌宠？',
          content: '形象和专属动作会从宠物库中移除，并同步到电脑。',
          confirmText: '删除',
          confirmColor: '#b65f49'
        })
        if (!result.confirm || version !== getWorkspaceVersion()) return
      }
      actionVersion.current++
      setBusy(true)
      setMessage('')
      const path = draft ? '/task-sprite/pet/generation' : '/task-sprite/pet'
      const value = await apiRequest<PetState>({ url: `${path}/${id}`, method: 'DELETE', header })
      if (version !== getWorkspaceVersion()) return
      setCurrent(value)
      if (job && value.pendingId !== job) { setPreview(null); setJob(null); setDraftName(null) }
      if (renaming?.id === id) setRenaming(null)
      setMessage(draft ? '已放弃这次预览。' : '已从宠物库移除。')
    } catch {
      if (version === getWorkspaceVersion()) setMessage(draft ? '暂时无法放弃预览，请重试。' : '删除未完成，请重试。')
    } finally {
      inAction.current = false
      setBusy(false)
    }
  }

  if (!current || (!current.available && !current.image && !current.library?.length)) return null
  const generating = Boolean(job && !preview)
  const library = current.library ?? []
  const rotating = current.rotation === 'daily'
  return <View className='license-setting'>
    <Button className={'license-setting-row'+(expanded?' is-open':'')} aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
      <Text>自定义桌宠</Text><Text className='sprite-muted'>{generating?'生成中':preview?'有新预览':rotating?'每日轮换':current.name || (current.id?'自定义形象':'内置形象')}</Text>
    </Button>
    <View className='sprite-custom-pet' style={{display:expanded?'flex':'none'}}>
    {current.available && current.quota ? <Text className='sprite-muted' aria-live='polite'>
      还可生成 {current.quota.remaining} 次 · 每 24 小时共 {current.quota.limit} 次
    </Text> : null}
    {current.available ? <View className='sprite-custom-pet-actions'>
      <Button className={preview ? 'sprite-secondary' : 'sprite-primary'} disabled={generating || busy} loading={busy && !preview} onClick={() => void generate("photo")}>
        {preview ? '换张照片' : '上传宠物照片'}
      </Button>
    </View> : null}
    {!preview && !current.image && !generating && !library.length
      ? <Text className='sprite-muted'>选一张宠物照片，生成后可保存到宠物库。</Text> : null}
    {generating ? <Text className='sprite-muted'>正在生成，可以先离开这个页面。</Text> : null}
    {message ? <Text className='sprite-muted'>{message}</Text> : null}
    {photoAccess === 'privacy' ? <View className='sprite-custom-pet-actions'>
      <Button className='sprite-link' onClick={() => Taro.openPrivacyContract({ fail: () => setMessage('暂时无法打开微信隐私保护指引。') })}>查看隐私保护指引</Button>
      <Button className='sprite-secondary' disabled={busy} openType='agreePrivacyAuthorization'
        onAgreePrivacyAuthorization={() => void generate('photo')}>同意并选择照片</Button>
    </View> : null}
    {photoAccess === 'permission' ? <Button className='sprite-link' onClick={() => void Taro.openSetting().catch(() => {})}>打开权限设置</Button> : null}
    {preview && job ? <View className='sprite-custom-pet-result'>
      <AppearancePreview key={job} {...preview} draft label={preview.poses ? '待保存的动作' : '待保存的新形象'} />
      {!preview.poses ? <View>
        <Text className='sprite-muted'>桌宠名称（选填）</Text>
        <Input className='sprite-input' ariaLabel='桌宠名称' placeholder='给桌宠取个名字' maxlength={24}
          disabled={busy} value={draftName?.id === job ? draftName.name : ''}
          onInput={event => setDraftName({ id: job, name: event.detail.value })} />
      </View> : null}
      <View className='sprite-custom-pet-actions'>
        <Button className='sprite-primary' disabled={busy} onClick={() => void changeSelection('save', job)}>
          {preview.poses ? '保存动作' : '保存到宠物库'}
        </Button>
        {!preview.poses && <Button className='sprite-secondary' disabled={busy} onClick={() => void changeSelection('fixed', job)}>保存并在桌面使用</Button>}
        <Button className='sprite-link' disabled={busy} onClick={() => void removePet(job, true)}>放弃预览</Button>
      </View>
    </View> : current.image ? <View className='sprite-custom-pet-result'>
      <AppearancePreview key={current.id} image={current.image} poses={current.poses}
        label={current.name || (rotating ? '今天轮到的桌宠' : '桌面已选形象')} />
    </View> : null}
    {library.length ? <View className='sprite-pet-library'>
      <View className='sprite-heading'>
        <Text className='sprite-subtitle'>宠物库 · {library.length}</Text>
        <Text className='sprite-muted'>{rotating ? '每日轮换' : current.id ? '固定展示' : '内置形象'}</Text>
      </View>
      {library.length >= 2 && !rotating ? <Button className='sprite-secondary'
        disabled={busy} onClick={() => void changeSelection('rotate')}>开启每日轮换</Button> : null}
      {library.length >= 2 ? <Text className='sprite-muted'>北京时间每天零点按保存顺序换一只。选「固定」可随时停在一只。</Text> : null}
      {library.map((pet, index) => <View className='sprite-pet-library-row' key={pet.id}>
        <PetPreview png={pet.image} label={pet.name || `宠物 ${index + 1}`} />
        <View className='sprite-pet-library-meta'>
          <Text className='sprite-task-title'>{pet.name || `宠物 ${index + 1}`}{pet.id === current.id ? (rotating ? ' · 今日' : ' · 当前') : ''}</Text>
          <Text className='sprite-muted'>{pet.hasPoses ? '有专属动作' : '静态形象'}</Text>
          <View className='sprite-custom-pet-actions'>
            {rotating || pet.id !== current.id ? <Button className='sprite-link' disabled={busy}
              onClick={() => void changeSelection('fixed', pet.id)}>设为固定</Button> : null}
            {current.available ? <Button className='sprite-link' disabled={busy || Boolean(job)}
              onClick={() => void generate('actions', pet.id)}>{pet.hasPoses ? '重新生成动作' : '生成专属动作'}</Button> : null}
            <Button className='sprite-link' disabled={busy} onClick={() => setRenaming({ id: pet.id, name: pet.name || '' })}>改名</Button>
            <Button className='sprite-link sprite-danger' disabled={busy} ariaLabel={`删除宠物 ${index + 1}`}
              onClick={() => void removePet(pet.id)}>删除</Button>
          </View>
          {renaming?.id === pet.id ? <View className='sprite-custom-pet-name'>
            <Input className='sprite-input' ariaLabel='新名称' maxlength={24} value={renaming.name} disabled={busy}
              placeholder='输入新名称' onInput={event => setRenaming({ id: pet.id, name: event.detail.value })} />
            <View className='sprite-custom-pet-actions'>
              <Button className='sprite-secondary' disabled={busy || !renaming.name.trim()} onClick={() => void renamePet()}>保存名称</Button>
              <Button className='sprite-link' disabled={busy} onClick={() => setRenaming(null)}>取消</Button>
            </View>
          </View> : null}
        </View>
      </View>)}
      {current.id ? <Button className='sprite-link' disabled={busy} onClick={() => void changeSelection('fixed')}>恢复内置形象</Button> : null}
    </View> : null}
    </View>
  </View>
}
