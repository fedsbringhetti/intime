import { describe, expect, it } from 'vitest'
import { NAVIGATION_DENYLIST } from './swRoutes'

const denied = (path: string) => NAVIGATION_DENYLIST.some((r) => r.test(path))

describe('service worker navigation denylist', () => {
  it('leaves the API and /accesso to the network', () => {
    expect(denied('/api/stops')).toBe(true)
    expect(denied('/accesso')).toBe(true)
  })
  it('serves app screens from the cache', () => {
    expect(denied('/')).toBe(false)
    expect(denied('/fermata/39')).toBe(false)
    expect(denied('/accessori')).toBe(false)
  })
})
