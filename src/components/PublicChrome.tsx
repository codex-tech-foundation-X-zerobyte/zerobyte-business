import { ArrowRight, Menu, X } from 'lucide-react'
import { useEffect, useState, type MouseEvent } from 'react'
import { openCookieSettings } from '../lib/consent'
import { appPath } from '../lib/routing'
import { siteConfig } from '../lib/siteConfig'
import { BrandMark } from './BrandMark'
import { BuiltBy } from './BuiltBy'

// The header and footer of every public page (home, guide, support, status, promoters, about, privacy, terms, cookies, copyright), so
// all of them look and read the same: one brand lockup, the same links in the same order, the same footer.

/** A normal click on an internal link moves within the app (with the page transition); modified clicks still open a new tab. */
function internalLink(navigate: ((path: string) => void) | undefined, path: string, after?: () => void) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (!navigate || event.defaultPrevented || event.button !== 0) return
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    after?.()
    navigate(path)
  }
}

export function PublicHeader({
  navigate,
  promotersHref,
}: {
  navigate: (path: string) => void
  /** The home page points this at its own Promoters section. */
  promotersHref?: string
}) {
  const [scrolled, setScrolled] = useState(false)
  const [open, setOpen] = useState(false)
  // The bar floats above the page; once you scroll it lifts further off the page (stronger shadow, frosted glass).
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 10)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
  const close = () => setOpen(false)
  const links = [
    { label: 'Promoters', href: promotersHref ?? appPath('/promoters'), path: '/promoters', anchor: Boolean(promotersHref) },
    { label: 'Guide', href: appPath('/guide'), path: '/guide', anchor: false },
    { label: 'Support', href: appPath('/support'), path: '/support', anchor: false },
  ]
  return (
    <header className={`site-header${scrolled ? ' is-scrolled' : ''}${open ? ' is-open' : ''}`}>
      <div className="site-pill">
        <a
          className="brand"
          href={appPath('/')}
          aria-label="Zerøbyte Business home"
          onClick={(event) => {
            event.preventDefault()
            close()
            navigate('/')
          }}
        >
          <BrandMark />
          <span>Zerøbyte</span>
          <small>Business</small>
        </a>
        <nav className="site-links" aria-label="Main">
          {links.map((link) => (
            <a
              key={link.label}
              className="site-link"
              href={link.href}
              onClick={link.anchor ? close : internalLink(navigate, link.path, close)}
            >
              {link.label}
            </a>
          ))}
        </nav>
        <button type="button" className="site-signin" onClick={() => navigate('/auth')}>
          Sign in <ArrowRight size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="site-menu-btn"
          aria-expanded={open}
          aria-controls="site-menu"
          aria-label={open ? 'Close menu' : 'Open menu'}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
        </button>
      </div>
      <nav id="site-menu" className="site-menu" aria-label="Menu" hidden={!open}>
        {links.map((link) => (
          <a
            key={link.label}
            href={link.href}
            onClick={link.anchor ? close : internalLink(navigate, link.path, close)}
          >
            {link.label}
          </a>
        ))}
        <button
          type="button"
          className="primary"
          onClick={() => {
            close()
            navigate('/auth')
          }}
        >
          Sign in <ArrowRight size={15} aria-hidden="true" />
        </button>
      </nav>
    </header>
  )
}

export function PublicFooter({ onStart, navigate }: { onStart: () => void; navigate?: (path: string) => void }) {
  return (
    <footer className="landing-footer">
      <div className="footer-inner">
        <div className="footer-brand">
          <span className="footer-logo">
            <BrandMark />
            <strong>{siteConfig.productName}</strong>
          </span>
          <p>Run the work. Keep the signal.</p>
          <button type="button" className="footer-cta" onClick={onStart}>
            Start free trial <ArrowRight size={15} aria-hidden="true" />
          </button>
        </div>
        <nav className="footer-col" aria-label="Product">
          <h3>Product</h3>
          <a href={appPath('/guide')} onClick={internalLink(navigate, '/guide')}>User guide</a>
          <a href={appPath('/support')} onClick={internalLink(navigate, '/support')}>Support</a>
          <a href={appPath('/status')} onClick={internalLink(navigate, '/status')}>Status</a>
          <a href={appPath('/promoters')} onClick={internalLink(navigate, '/promoters')}>Promoters</a>
          <a href={appPath('/about')} onClick={internalLink(navigate, '/about')}>About</a>
        </nav>
        <nav className="footer-col" aria-label="Legal">
          <h3>Legal</h3>
          <a href={appPath('/privacy')} onClick={internalLink(navigate, '/privacy')}>Privacy</a>
          <a href={appPath('/terms')} onClick={internalLink(navigate, '/terms')}>Terms</a>
          <a href={appPath('/cookies')} onClick={internalLink(navigate, '/cookies')}>Cookies</a>
          <a href={appPath('/copyright')} onClick={internalLink(navigate, '/copyright')}>Copyright</a>
          <button type="button" onClick={openCookieSettings}>
            Cookie settings
          </button>
        </nav>
      </div>
      <div className="footer-base">
        <small>
          © {new Date().getFullYear()} {siteConfig.companyName}. All rights reserved.
        </small>
        <small>Made for Nigerian businesses.</small>
        <BuiltBy />
      </div>
    </footer>
  )
}
