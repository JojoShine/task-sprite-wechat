import Taro from '@tarojs/taro'
import { apiRequest } from '../api/client'
import { createImageUploader, imageContentType, MAX_IMAGE_BYTES } from './upload'

const uploader = createImageUploader({
  chooseMedia: () => Taro.chooseMedia({ count: 1, mediaType: ['image'] }),
  uploadFile: (options) => Taro.uploadFile(options),
  request: apiRequest
})

export const uploadImage = uploader.uploadImage
export const selectAndUploadImage = uploader.selectAndUploadImage

export async function uploadAvatar(filePath: string) {
  const [file, image] = await Promise.all([Taro.getFileInfo({ filePath }), Taro.getImageInfo({ src: filePath })])
  const contentType = image.type ? imageContentType(`avatar.${image.type}`) : imageContentType(filePath)
  if (!('size' in file) || typeof file.size !== 'number') throw new Error('无法读取图片大小')
  return uploadImage(filePath, file.size, contentType)
}

export class PetPhotoError extends Error {
  constructor(readonly stage: 'select' | 'privacy' | 'undeclared' | 'permission' | 'prepare' | 'upload', readonly code?: number) {
    super(stage)
  }
}

function pickerError(error: unknown) {
  const value = error as { errMsg?: unknown; errno?: unknown; errCode?: unknown } | null
  const description = String(value?.errMsg ?? '').toLowerCase()
  const rawCode = value?.errno ?? value?.errCode
  const code = typeof rawCode === 'number' ? rawCode : undefined
  if (code === 112 || description.includes('scope is not declared')) return new PetPhotoError('undeclared', code)
  if (description.includes('privacy permission') || description.includes('privacy authorization')) return new PetPhotoError('privacy', code)
  if (description.includes('cancel')) return null
  if (/auth(?:orize)? (?:deny|denied|no response)|permission|access denied/.test(description)) return new PetPhotoError('permission', code)
  return new PetPhotoError('select', code)
}

export async function selectAndUploadPetPhoto() {
  let filePath: string | undefined
  try {
    if (typeof Taro.getPrivacySetting === 'function' && Taro.canIUse('getPrivacySetting')) {
      const needsConsent = await new Promise<boolean>(resolve => {
        Taro.getPrivacySetting({ success: result => resolve(result.needAuthorization), fail: () => resolve(false) })
      })
      if (needsConsent) throw new PetPhotoError('privacy')
    }
    const sourceType = ['album', 'camera'] as const
    if (Taro.canIUse('chooseMedia')) {
      const result = await Taro.chooseMedia({ count: 1, mediaType: ['image'], sizeType: ['compressed'], sourceType: [...sourceType] })
      filePath = result.tempFiles?.[0]?.tempFilePath
    } else {
      const result = await Taro.chooseImage({ count: 1, sizeType: ['compressed'], sourceType: [...sourceType] })
      filePath = result.tempFilePaths?.[0]
    }
  } catch (error) {
    const failure = error instanceof PetPhotoError ? error : pickerError(error)
    if (!failure) return null
    throw failure
  }
  if (!filePath) return null

  async function inspect(path: string) {
    const [image, file] = await Promise.all([Taro.getImageInfo({ src: path }), Taro.getFileInfo({ filePath: path })])
    if (!('size' in file) || typeof file.size !== 'number' || file.size < 1 || file.size > MAX_IMAGE_BYTES) throw new PetPhotoError('prepare')
    return { size: file.size, type: image.type ? imageContentType(`photo.${image.type}`) : imageContentType(path) }
  }

  let photo
  try {
    try { photo = await inspect(filePath) }
    catch {
      const compressed = await Taro.compressImage({ src: filePath, quality: 75 })
      filePath = compressed.tempFilePath
      photo = await inspect(filePath)
    }
  } catch {
    throw new PetPhotoError('prepare')
  }
  try {
    return await uploadImage(filePath, photo.size, photo.type)
  } catch (error) {
    if (error instanceof Error && ['HTTP_429', 'AUTH_REQUIRED', 'HTTP_401', 'HTTP_403'].includes(error.message)) throw error
    throw new PetPhotoError('upload')
  }
}
