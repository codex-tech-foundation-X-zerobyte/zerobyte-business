import { describe, expect, it } from 'vitest'
import brand from './brand.json'
import policies from '../features/public/policies.json'
import seo from './seoPages.json'
import { builtByStatement, siteConfig } from './siteConfig'

// The builder's name appears on the landing page, the legal pages, the footers, the search-engine tags and the build
// script. They all read brand.json; these checks make sure nobody can quietly change one and leave the others behind.
describe('who builds Zerøbyte Business', () => {
  it('uses one source for the name', () => {
    expect(brand.builder.name).toBe('Sephry Tech')
    expect(brand.builder.legalName).toBe('Sephry Tech Corp')
    expect(siteConfig.builderName).toBe(brand.builder.name)
    expect(siteConfig.companyName).toBe(brand.builder.legalName)
  })
  it('says it the same way everywhere', () => {
    expect(builtByStatement).toBe('Zerøbyte Business is built by Sephry Tech.')
  })
  it('has an About page for people and search engines', () => {
    const about = policies.about
    expect(about.title).toContain('Sephry Tech')
    expect(about.intro).toBe(builtByStatement)
    const page = seo.indexable['/about' as keyof typeof seo.indexable] as {
      title: string
      description: string
      intro: string
    }
    expect(page.title).toContain('Sephry Tech')
    expect(page.description).toContain('Sephry Tech')
    expect(page.intro).toBe(builtByStatement)
  })
  it('has a Copyright page for people and search engines', () => {
    const copyright = policies.copyright
    expect(copyright.title).toBe('Copyright')
    expect(copyright.intro).toContain('{{company}}')
    const page = seo.indexable['/copyright' as keyof typeof seo.indexable] as {
      title: string
      description: string
      intro: string
    }
    expect(page.title).toContain('Copyright')
    expect(page.description).toContain('Sephry Tech Corp')
  })
  it('names Codex Tech Foundation nowhere public', () => {
    expect(JSON.stringify(policies)).not.toContain('Codex Tech Foundation')
    expect(JSON.stringify(seo)).not.toContain('Codex Tech Foundation')
    expect(JSON.stringify(brand)).not.toContain('Codex Tech Foundation')
  })
  it('only accepts a safe https address for the builder website', () => {
    expect(siteConfig.builderUrl === '' || siteConfig.builderUrl.startsWith('https://')).toBe(true)
  })
})
