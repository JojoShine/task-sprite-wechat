export interface SpriteTaskActivity { id: string; action: 'started' | 'paused' | 'resumed' | 'completed' | 'reopened'; at: string }
export interface SpriteFollowUp { id:string; content:string; createdAt:string }
export interface SpriteTask {
  id: string
  title: string
  description: string
  category?: 'work' | 'life' | null
  projectTag?: string | null
  priority: 'high' | 'med' | 'low'
  status: 'todo' | 'completed'
  dueDate: string | null
  dueTime: '12:00' | '17:00' | null
  createdAt: string
  updatedAt: string
  startedAt: string | null
  completedAt: string | null
  inProgress: boolean
  executionState?: 'idle' | 'working' | 'waiting'
  followUps?: SpriteFollowUp[]
  activityLog?: SpriteTaskActivity[]
}
export interface SpriteMutation { mutationId: string; taskId: string; baseRevision: number; deleted: boolean; task: SpriteTask | null }
export interface SpriteChange { taskId: string; revision: number; deleted: boolean; task: SpriteTask | null }
export type SpriteMutationResult = { mutationId: string; taskId: string; status: 'accepted'; revision: number } | { mutationId: string; taskId: string; status: 'conflict'; reason: 'revision_changed' | 'another_task_in_progress'; remote: SpriteChange; activeTask?: SpriteChange }
export interface SpriteSyncRequest { cursor: number; mutations: SpriteMutation[]; petImageId?: string }
export type SpritePetPoses = Partial<Record<"working" | "reminder" | "celebrate" | "rest", string>>
export interface SpriteSyncResponse { results: SpriteMutationResult[]; changes: SpriteChange[]; cursor: number; hasMore: boolean; petImage?: { id: string; png: string; poses?: SpritePetPoses } }
export interface SpriteLicenseStatus { accountId: string; codeHint: string; expiresAt: string; deviceLimit: number; devicesUsed: number }
export interface SpriteLicenseReceipt { code: string | null; license: SpriteLicenseStatus }
export interface SpriteLicenseActivation { accountId: string; deviceToken: string; license: SpriteLicenseStatus }
export interface SpriteDevice { id: string; name: string; createdAt: string; expiresAt: string }
export type SpriteReportPeriodType = 'weekly' | 'monthly' | 'yearly'
export interface SpriteReportEmailSettings { reportEmail: string | null; updatedAt: string | null }
export interface UpdateSpriteReportEmailRequest { reportEmail: string | null }

export interface SpriteDraft { content: string; priority: "high"|"med"|"low"; category: "work"|"life"|null; projectTag?: string|null; dueDate: string|null; dueTime: "12:00"|"17:00"|null }
