import {deviceDisplayName} from './device-name.js'
it('uses the same stable four-digit installation number with platform-specific names',()=>{
 expect(deviceDisplayName('Task Sprite Mac','0000002a-1234-4123-8123-123456789abc')).toBe('Mac · 0042')
 expect(deviceDisplayName('Windows','0000002a-1234-4123-8123-123456789abc')).toBe('Windows · 0042')
})
