import { describe, expect, it } from 'vitest'
import { buildLibrarySandboxCsp, HTML_SANDBOX_CSP } from './library-types.js'

describe('desktop library HTML sandbox policy', () => {
  it('allows nested pages and static resources only within the current preview bundle', () => {
    const url = 'https://preview.example.com/task-sprite/api/'
    const scope = url + 'task-sprite/library/preview-sandbox/signed.token/bundle/'
    const policy = buildLibrarySandboxCsp('signed.token', url)

    expect(policy).toContain('sandbox allow-scripts allow-forms allow-modals;')
    expect(policy).not.toContain('allow-same-origin')
    expect(policy).toContain(`frame-src ${scope};`)
    expect(policy).toContain(`style-src ${scope} 'unsafe-inline'`)
    expect(policy).toContain(`script-src ${scope} 'unsafe-inline'`)
    expect(policy).toContain(`img-src ${scope} data: blob:`)
    expect(policy).toContain(`font-src ${scope} data: blob:`)
    expect(policy).toContain("connect-src 'none';")
    expect(policy).toContain("object-src 'none';")
  })

  it('retains the restricted policy for missing or invalid configuration or tokens', () => {
    for (const base of [undefined, 'file:///tmp', 'https://example.com/a?bad=src',
      'https://admin@example.com', 'https://example.com/a;b', 'https://example.com/a%2Fb']) {
      expect(buildLibrarySandboxCsp('signed.token', base)).toBe(HTML_SANDBOX_CSP)
    }
    expect(buildLibrarySandboxCsp('broken;token', 'https://example.com')).toBe(HTML_SANDBOX_CSP)
  })
})
