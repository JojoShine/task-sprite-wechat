export const DEFAULT_LIBRARY_MAX_FILE_BYTES = 5 * 1024 * 1024
export const DEFAULT_LIBRARY_MAX_TOTAL_BYTES = 50 * 1024 * 1024

export type LibraryStorageMode = 'default' | 'custom_oss'

export interface LibraryStorageQuotaSummary {
  usedBytes: number
  maxTotalBytes: number
  maxFileBytes: number
  remainingBytes: number
}

export type LibraryCustomOssConfigView = {
  region: string
  bucket: string
  endpoint: string
  keyPrefix: string
  accessKeyIdMasked: string
  hasAccessKeySecret: boolean
} | null

export interface LibraryStorageConfigResponse {
  mode: LibraryStorageMode
  defaultStorageBackend: 'oss' | 'local'
  defaultQuota: LibraryStorageQuotaSummary
  customUsageBytes: number
  customOss: LibraryCustomOssConfigView
  updatedAt: string | null
}

export interface UpdateLibraryStorageConfigRequest {
  mode: LibraryStorageMode
  customOss?: {
    region: string
    bucket: string
    endpoint?: string
    keyPrefix?: string
    accessKeyId?: string
    accessKeySecret?: string
  }
}

export interface TestLibraryStorageConfigRequest {
  useSaved?: boolean
  region?: string
  bucket?: string
  endpoint?: string
  keyPrefix?: string
  accessKeyId?: string
  accessKeySecret?: string
}

export interface TestLibraryStorageConfigResponse {
  ok: boolean
  message: string
}

export type LibraryArtifactKind =
  | 'docx'
  | 'xlsx'
  | 'pptx'
  | 'pdf'
  | 'image'
  | 'markdown'
  | 'html'
  | 'other'

export type LibraryUploadStatus = 'uploading' | 'ready' | 'aborted'

export type LibraryPreviewStatus = 'none' | 'pending' | 'processing' | 'ready' | 'failed'

export type LibraryUploadMode = 'single' | 'html_zip' | 'html_files'

export type LibraryDeliveryScopeType = 'single' | 'selection' | 'project'

export type LibraryDeliveryStatus = 'active' | 'revoked'

export interface LibraryTag {
  id: string
  name: string
  createdAt: string
  updatedAt: string
}

export interface CreateLibraryTagRequest {
  name: string
}

export interface UpdateLibraryTagRequest {
  name: string
}

export interface LibraryExcelMergeRange {
  startRow: number
  startCol: number
  endRow: number
  endCol: number
  ref: string
}

export interface LibraryExcelSheetPreview {
  name: string
  rowCount: number
  colCount: number
  truncatedRows: boolean
  truncatedCols: boolean
  rows: Array<Array<string | number | boolean | null>>
  merges: LibraryExcelMergeRange[]
}

export interface LibraryExcelPreview {
  sheets: LibraryExcelSheetPreview[]
  sheetCount: number
  maxRowsPerSheet: number
  maxColsPerSheet: number
}

export interface LibraryVersionSummary {
  id: string
  artifactId: string
  versionNumber: number
  fileName: string
  mimeType: string
  kind: LibraryArtifactKind
  sizeBytes: number
  sha256: string
  uploadStatus: LibraryUploadStatus
  previewStatus: LibraryPreviewStatus
  previewMimeType: string | null
  previewMeta: Record<string, unknown> | null
  previewError: string | null
  htmlEntryPath: string | null
  restoredFromVersionId: string | null
  note: string | null
  createdAt: string
}

export interface LibraryArtifactSummary {
  id: string
  title: string
  description: string | null
  projectTag: string | null
  taskId: string | null
  currentVersionId: string | null
  currentVersionNumber: number
  currentVersion: LibraryVersionSummary | null
  tags: LibraryTag[]
  deletedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface LibraryArtifactDetail extends LibraryArtifactSummary {
  versions: LibraryVersionSummary[]
}

export interface LibraryArtifactsListQuery {
  projectTag?: string
  tagId?: string
  taskId?: string
  q?: string
  includeDeleted?: boolean
}

export interface LibraryArtifactsListResponse {
  artifacts: LibraryArtifactSummary[]
}

export interface UpdateLibraryArtifactRequest {
  title?: string
  description?: string | null
  projectTag?: string | null
  taskId?: string | null
  tagIds?: string[]
}

export interface InitLibraryUploadAsset {
  path: string
  mimeType?: string
  sizeBytes?: number
}

export interface InitLibraryUploadRequest {
  /** Omit to create a new artifact (v1); provide to upload a new version for an existing artifact. */
  artifactId?: string
  title?: string
  description?: string | null
  projectTag?: string | null
  taskId?: string | null
  tagIds?: string[]
  fileName: string
  mimeType?: string
  kind?: LibraryArtifactKind
  sizeBytes?: number
  uploadMode?: LibraryUploadMode
  htmlEntryPath?: string
  assets?: InitLibraryUploadAsset[]
  note?: string | null
}

export interface LibraryDirectUploadTarget {
  method: 'PUT' | 'POST'
  url: string
  fields?: Record<string, string>
  headers?: Record<string, string>
}

export interface InitLibraryUploadResponse {
  artifactId: string
  versionId: string
  versionNumber: number
  kind: LibraryArtifactKind
  uploadMode: LibraryUploadMode
  storageMode: 'local' | 'oss'
  uploadExpiresAt: string
  contentUpload: LibraryDirectUploadTarget
  assetUploadBaseUrl: string | null
}

export interface CompleteLibraryUploadRequest {
  sha256?: string
  htmlEntryPath?: string
}

export interface CompleteLibraryUploadResponse {
  artifact: LibraryArtifactSummary
  version: LibraryVersionSummary
}

export interface RestoreLibraryVersionRequest {
  note?: string | null
}

export interface RestoreLibraryVersionResponse {
  artifact: LibraryArtifactSummary
  version: LibraryVersionSummary
}

export interface LibraryPreviewJsonResponse {
  kind: LibraryArtifactKind
  versionId: string
  previewStatus: LibraryPreviewStatus
  mimeType: string | null
  previewError: string | null
  previewMeta: Record<string, unknown> | null
  /** Present for markdown preview */
  content?: string
  /** Present for Excel preview */
  workbook?: LibraryExcelPreview
  /** Present for isolated HTML sandbox preview */
  previewUrl?: string
  entryPath?: string
  expiresAt?: string
  /** Present for binary preview metadata queries (?meta=1) */
  contentUrl?: string
}

export interface CreateLibraryDeliveryItemInput {
  artifactId: string
  versionId?: string
}

export interface CreateLibraryDeliveryRequest {
  title: string
  note?: string | null
  scopeType: LibraryDeliveryScopeType
  projectTag?: string | null
  items?: CreateLibraryDeliveryItemInput[]
}

export interface LibraryDeliveryItemSummary {
  id: string
  sortOrder: number
  artifactId: string
  versionId: string
  title: string
  description: string | null
  projectTag: string | null
  fileName: string
  kind: LibraryArtifactKind
  mimeType: string
  sizeBytes: number
  versionNumber: number
  previewStatus: LibraryPreviewStatus
  previewError: string | null
  htmlEntryPath: string | null
}

export interface LibraryDeliverySummary {
  id: string
  token: string
  title: string
  note: string | null
  scopeType: LibraryDeliveryScopeType
  projectTag: string | null
  status: LibraryDeliveryStatus
  revokedAt: string | null
  createdAt: string
  updatedAt: string
  publicPath: string
  items: LibraryDeliveryItemSummary[]
}

export interface LibraryDeliveriesListResponse {
  deliveries: LibraryDeliverySummary[]
}

export interface PublicLibraryDeliveryItem {
  id: string
  sortOrder: number
  title: string
  description: string | null
  projectTag: string | null
  fileName: string
  kind: LibraryArtifactKind
  mimeType: string
  sizeBytes: number
  versionNumber: number
  previewStatus: LibraryPreviewStatus
  previewError: string | null
  htmlEntryPath: string | null
  originalUrl: string
  previewUrl: string
  bundleEntryUrl: string | null
}

export interface PublicLibraryDeliveryResponse {
  title: string
  note: string | null
  scopeType: LibraryDeliveryScopeType
  projectTag: string | null
  createdAt: string
  items: PublicLibraryDeliveryItem[]
}
