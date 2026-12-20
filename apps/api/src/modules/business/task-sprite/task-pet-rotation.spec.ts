import { dailyPetId } from './task-pet-rotation.js'

it('changes at midnight in Beijing, wraps around and keeps fixed mode fixed', () => {
  const schedule = { petImageId: 'second', petRotationAt: new Date('2026-11-20T07:00:00Z') }
  const ids = ['first', 'second', 'third']
  expect(dailyPetId(schedule, ids, Date.parse('2026-11-20T15:59:59Z'))).toBe('second')
  expect(dailyPetId(schedule, ids, Date.parse('2026-11-20T16:00:00Z'))).toBe('third')
  expect(dailyPetId(schedule, ids, Date.parse('2026-11-21T16:00:00Z'))).toBe('first')
  expect(dailyPetId({ ...schedule, petRotationAt: null }, ids, Date.parse('2026-11-21T16:00:00Z'))).toBe('second')
})
