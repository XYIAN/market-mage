import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { CookieBanner } from '@/components/layout/CookieBanner'
import { useLocalStorageItem } from '@/hooks/useLocalStorageItem'

// The banner is in LayoutShell on every page. If the server HTML contained
// it, a visitor who already accepted would see it until hydration, and a
// click on it before hydration would do nothing.
describe('CookieBanner server render', () => {
  it('renders nothing on the server', () => {
    expect(renderToString(createElement(CookieBanner))).toBe('')
  })

  it('reads a stored item as unknown (undefined), not missing (null), on the server', () => {
    let seen: string | null | undefined = 'not rendered'
    function Probe() {
      seen = useLocalStorageItem('market-mage-cookie-consent')
      return null
    }
    renderToString(createElement(Probe))
    expect(seen).toBeUndefined()
  })
})
