import type { PrismaClient } from '../../../generated/prisma/client.js'

export const petOrder = [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] as const
export type PetSchedule = { petImageId: string | null; petRotationAt: Date | null }
const day = (timestamp: number) => Math.floor((timestamp + 8 * 3600_000) / 86_400_000)

export function dailyPetId(schedule: PetSchedule, ids: string[], now = Date.now()): string | null {
  if (!schedule.petRotationAt) return schedule.petImageId
  if (!ids.length) return null
  const start = Math.max(0, ids.indexOf(schedule.petImageId ?? ''))
  const elapsed = Math.max(0, day(now) - day(schedule.petRotationAt.getTime()))
  return ids[(start + elapsed) % ids.length]
}

export async function activePetId(db: Pick<PrismaClient, 'taskSpritePet'>, accountId: string, schedule: PetSchedule) {
  if (!schedule.petRotationAt) return schedule.petImageId
  const pets = await db.taskSpritePet.findMany({
    where: { accountId, status: 'applied' }, orderBy: [...petOrder], select: { id: true }
  })
  return dailyPetId(schedule, pets.map(pet => pet.id))
}
