import { describe, expect, it } from 'vitest'
import { makePanelWebsite, parsePanelWebsite } from '../../src/shared/superPanelWebsite'

describe('super panel websites', () => {
  it.each([
    ['  EXAMPLE.org/a?q=1#top  ', 'https://example.org/a?q=1#top'],
    ['http://localhost:8080/app', 'http://localhost:8080/app'],
    ['127.0.0.1:8080', 'https://127.0.0.1:8080/'],
    ['例子.测试', 'https://xn--fsqu00a.xn--0zwm56d/']
  ])('keeps the web address for %s', (input, href) => {
    expect(parsePanelWebsite(input)?.href).toBe(href)
  })

  it.each([
    '',
    'two words',
    'javascript:alert(1)',
    'file:///C:/demo',
    'data:text/html,x',
    'mailto:person@example.org',
    'https://user:pass@example.org',
    'https:///example.org',
    'C:\\Documents\\Test',
    '//example.org',
    'https://example.org:65536'
  ])('rejects %s', (input) => {
    expect(parsePanelWebsite(input)).toBeNull()
  })

  it('uses a local icon, preserves the URL and falls back to the host for an empty name', () => {
    const url = new URL('https://example.org/gallery')
    expect(makePanelWebsite(url, '  ').name).toBe('example.org')
    expect(makePanelWebsite(url, '  相册  ')).toMatchObject({
      name: '相册',
      type: 'panel-website',
      path: url.href,
      icon: expect.stringMatching(/^data:image\//)
    })
  })
})
