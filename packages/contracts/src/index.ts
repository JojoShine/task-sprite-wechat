export type ApiStatus = 'ok'
export type { AuthTokens } from './auth.js'
export type { UserProfile } from './user.js'
export type { UploadAuthorization, ReadyFile, FileReadUrl } from './file.js'
export type { TelemetryEvent } from './telemetry.js'
export type { PaymentStatus, RefundStatus, PaymentView, RefundView, PaymentLaunchParams, DemoOrderView, DemoPurchaseResult } from './payment.js'
export type { WebviewAppSummary, WebviewTicketResult, WebviewExchangeResult, WebviewProfile } from './webview.js'
export type { SpriteDraft, SpriteFollowUp, SpriteTaskActivity, SpriteTask, SpriteMutation, SpriteChange, SpriteMutationResult, SpriteSyncRequest, SpriteSyncResponse, SpritePetPoses, SpriteLicenseStatus, SpriteLicenseReceipt, SpriteLicenseActivation, SpriteDevice, SpriteReportPeriodType, SpriteReportEmailSettings, UpdateSpriteReportEmailRequest } from './business/task-sprite.js'
export {
  DEFAULT_LIBRARY_MAX_FILE_BYTES,
  DEFAULT_LIBRARY_MAX_TOTAL_BYTES
} from './business/task-sprite-library.js'
export type {
  LibraryStorageMode,
  LibraryStorageQuotaSummary,
  LibraryCustomOssConfigView,
  LibraryStorageConfigResponse,
  UpdateLibraryStorageConfigRequest,
  TestLibraryStorageConfigRequest,
  TestLibraryStorageConfigResponse,
  LibraryArtifactKind,
  LibraryUploadStatus,
  LibraryPreviewStatus,
  LibraryUploadMode,
  LibraryDeliveryScopeType,
  LibraryDeliveryStatus,
  LibraryTag,
  CreateLibraryTagRequest,
  UpdateLibraryTagRequest,
  LibraryExcelMergeRange,
  LibraryExcelSheetPreview,
  LibraryExcelPreview,
  LibraryVersionSummary,
  LibraryArtifactSummary,
  LibraryArtifactDetail,
  LibraryArtifactsListQuery,
  LibraryArtifactsListResponse,
  UpdateLibraryArtifactRequest,
  InitLibraryUploadAsset,
  InitLibraryUploadRequest,
  LibraryDirectUploadTarget,
  InitLibraryUploadResponse,
  CompleteLibraryUploadRequest,
  CompleteLibraryUploadResponse,
  RestoreLibraryVersionRequest,
  RestoreLibraryVersionResponse,
  LibraryPreviewJsonResponse,
  CreateLibraryDeliveryItemInput,
  CreateLibraryDeliveryRequest,
  LibraryDeliveryItemSummary,
  LibraryDeliverySummary,
  LibraryDeliveriesListResponse,
  PublicLibraryDeliveryItem,
  PublicLibraryDeliveryResponse
} from './business/task-sprite-library.js'

export { weekSlots, deadlineLabel } from "./business/task-deadlines.js"

export interface SharedReport {
  title: string
  content: string
  completed: number | null
  seconds: number | null
  expiresAt: string | null
}
export type ReportShareRequest = Omit<SharedReport, 'expiresAt'> & { days: 1 | 7 | 30 | null }
export type ReportShareRecord = Pick<SharedReport, 'title' | 'expiresAt'> & { id: string; createdAt: string }
