import { PublicFooter, PublicHeader } from '../../components/PublicChrome'
import { useEffect, useRef } from 'react'
import {
  ArrowRight,
  BarChart3,
  Check,
  ClipboardCheck,
  FileText,
  Package,
  Receipt,
  ShoppingCart,
  Split,
  SquarePen,
  Truck,
  Undo2,
  Users,
  Wallet,
} from 'lucide-react'
import { usePublicPageMeta } from '../../lib/pageMeta'
import { appPath } from '../../lib/routing'
import { builtByStatement, siteConfig } from '../../lib/siteConfig'
import { InstallPrompt } from '../pwa/PwaStatus'
import { LandingShowcase } from './LandingShowcase'
import { PromoterProgramSection } from './PromoterTerms'

export function Landing({ onStart, navigate }: { onStart: () => void; navigate: (path: string) => void }) {
  const sceneRef = useRef<HTMLDivElement>(null)
  // The hero scene leans toward the pointer a little (cards drift at different depths). Skipped on touch screens and
  // for people who prefer reduced motion.
  useEffect(() => {
    const scene = sceneRef.current
    if (!scene || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return
    let frame = 0
    const move = (event: PointerEvent) => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const box = scene.getBoundingClientRect()
        const x = Math.max(-1, Math.min(1, ((event.clientX - box.left) / box.width - 0.5) * 2))
        const y = Math.max(-1, Math.min(1, ((event.clientY - box.top) / box.height - 0.5) * 2))
        scene.style.setProperty('--mx', x.toFixed(3))
        scene.style.setProperty('--my', y.toFixed(3))
      })
    }
    const leave = () => {
      scene.style.setProperty('--mx', '0')
      scene.style.setProperty('--my', '0')
    }
    window.addEventListener('pointermove', move, { passive: true })
    document.addEventListener('pointerleave', leave)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', move)
      document.removeEventListener('pointerleave', leave)
    }
  }, [])
  // sections ease in as they scroll into view (skipped for people who prefer reduced motion)
  useEffect(() => {
    const targets = [...document.querySelectorAll('.landing section')]
    if (!('IntersectionObserver' in window) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    targets.forEach((target) => target.classList.add('reveal'))
    const observer = new IntersectionObserver(
      (entries) =>
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('in')
            observer.unobserve(entry.target)
          }
        }),
      { threshold: 0.12 },
    )
    targets.forEach((target) => observer.observe(target))
    return () => observer.disconnect()
  }, [])
  usePublicPageMeta('/')
  return (
    <div className="landing">
      <PublicHeader navigate={navigate} promotersHref="#promoters" />
      <main className="landing-main">
        <section className="landing-hero">
          <div className="hero-copy">
            <span className="hero-kicker">The calm operating system for your business</span>
            <h1>
              Run your business
              <br />
              <em>from one clear place.</em>
            </h1>
            <p>Sales, stock, customers and expenses, connected around the way Nigerian businesses actually work.</p>
            <div className="hero-actions">
              <button className="primary hero-button" onClick={onStart}>
                Start free trial <ArrowRight size={17} />
              </button>
              <span className="hero-note">7-day free trial · No card needed</span>
            </div>
          </div>
          <div className="hero-visual" ref={sceneRef}>
            <div className="hero-scene" aria-hidden="true">
              <span className="scene-glow scene-glow-a" />
              <span className="scene-glow scene-glow-b" />
              <span className="scene-dots" />
              <span className="scene-ring scene-ring-a" />
              <span className="scene-ring scene-ring-b" />
              <div className="hero-console">
                <div className="console-top">
                  <span className="console-lights">
                    <i />
                    <i />
                    <i />
                  </span>
                  <span className="console-path">zerøbyte / workspace</span>
                  <span className="live-dot">
                    <b /> secure
                  </span>
                </div>
                <div className="console-total">
                  <small>Your business data</small>
                  <strong>Connected records</strong>
                  <span>Nothing invented before you sign in</span>
                </div>
                <div className="console-chart">
                  <svg viewBox="0 0 300 70" preserveAspectRatio="none" className="console-line">
                    <path d="M0 58 C30 52 46 28 80 34 S130 60 164 40 S224 6 252 18 S288 12 300 6" pathLength="1" />
                  </svg>
                  <div className="console-bars">
                    <i style={{ height: '34%' }} />
                    <i style={{ height: '54%' }} />
                    <i style={{ height: '43%' }} />
                    <i style={{ height: '72%' }} />
                    <i style={{ height: '62%' }} />
                    <i style={{ height: '88%' }} />
                  </div>
                </div>
                <div className="console-foot">
                  <span>
                    <Package size={13} /> Stock & sales
                  </span>
                  <span>
                    <Users size={13} /> Your team
                  </span>
                </div>
              </div>
              <div className="float-card float-sale">
                <span className="float-icon">
                  <ShoppingCart size={16} />
                </span>
                <div>
                  <strong>Sale recorded</strong>
                  <small>Stock updates itself</small>
                </div>
              </div>
              <div className="float-card float-stock">
                <span className="float-icon warn">
                  <Package size={16} />
                </span>
                <div>
                  <strong>Running low</strong>
                  <small>Reorder alert in the app</small>
                </div>
              </div>
              <div className="float-card float-receipt">
                <span className="float-icon">
                  <Receipt size={16} />
                </span>
                <div>
                  <strong>Receipt ready</strong>
                  <small>Share or print</small>
                </div>
                <span className="float-check">
                  <Check size={12} />
                </span>
              </div>
              <span className="scene-coin coin-a">
                <b>₦</b>
              </span>
              <span className="scene-coin coin-b">
                <b>₦</b>
              </span>
              <span className="scene-coin coin-c">
                <b>₦</b>
              </span>
            </div>
          </div>
        </section>
        <section className="landing-proof">
          <div>
            <strong>One workspace.</strong>
            <span>Less switching, more knowing.</span>
          </div>
          <div>
            <strong>Real records.</strong>
            <span>Nothing invented for your dashboard.</span>
          </div>
          <div>
            <strong>Made for naira.</strong>
            <span>Prices and expenses in the language of home.</span>
          </div>
        </section>
        <section className="landing-features">
          <div>
            <span className="section-label">Everything in view</span>
            <h2>
              Small business deserves
              <br />
              serious software.
            </h2>
            <p className="landing-detail">
              The daily tools you need, connected around one reliable record of the business. Your records stay yours:
              download all of them whenever you want.
            </p>
          </div>
          <div className="feature-list">
            <div>
              <Package />
              <strong>Inventory without guesswork</strong>
              <p>
                Know what you have, what is low and what needs restocking. Import your whole product list from a
                spreadsheet and count your shelves whenever you like.
              </p>
            </div>
            <div>
              <ShoppingCart />
              <strong>Sales that update stock</strong>
              <p>Complete a sale once. Your records and inventory stay aligned.</p>
            </div>
            <div>
              <Users />
              <strong>Customers and team</strong>
              <p>Keep customer details, staff access, branches, and roles organized.</p>
            </div>
            <div>
              <Wallet />
              <strong>Expenses in context</strong>
              <p>Record operating costs and see them alongside the work they support.</p>
            </div>
            <div>
              <Receipt />
              <strong>Receipts ready to share</strong>
              <p>Find completed sales quickly, share a receipt or print it on a page or a roll printer.</p>
            </div>
            <div>
              <BarChart3 />
              <strong>Reports you can trust</strong>
              <p>
                Read your sales day by day, month by month and year by year, and see your best sellers and what sits
                unsold.
              </p>
            </div>
          </div>
        </section>
        <section className="landing-features">
          <div>
            <span className="section-label">In more detail</span>
            <h2>
              The everyday detail,
              <br />
              built in.
            </h2>
            <p className="landing-detail">
              Invoices, refunds, stock counts and supplier orders usually live in notebooks and memory. Here they have a
              proper place, connected to the same records as everything else.
            </p>
          </div>
          <div className="feature-list">
            <div>
              <FileText />
              <strong>Invoices that look professional</strong>
              <p>
                Add VAT and a discount, record part payments as they come in, download the invoice as a PDF, or share a
                private link with the customer.
              </p>
            </div>
            <div>
              <Split />
              <strong>Split payments, recorded properly</strong>
              <p>One sale paid two ways — part cash, part transfer — stays one sale, with every method recorded.</p>
            </div>
            <div>
              <Undo2 />
              <strong>Refunds that keep totals honest</strong>
              <p>Refund a sale and it is listed separately, so your daily and monthly totals never lie.</p>
            </div>
            <div>
              <SquarePen />
              <strong>Expenses you can correct</strong>
              <p>Entered a cost wrong? Edit it. Your profit stays honest because your expenses are right.</p>
            </div>
            <div>
              <ClipboardCheck />
              <strong>Stock counts that catch losses</strong>
              <p>
                Count your shelves, compare with the system, and see exactly what went missing — and what it is worth.
              </p>
            </div>
            <div>
              <Truck />
              <strong>Orders from your suppliers</strong>
              <p>
                Order stock from a supplier and receive it into inventory when it arrives, with a traceable history.
              </p>
            </div>
          </div>
        </section>
        <LandingShowcase />
        <section className="landing-how">
          <div>
            <span className="section-label">How it works</span>
            <h2>
              From first setup
              <br />
              to daily clarity.
            </h2>
            <p className="landing-detail">
              Zerøbyte follows the rhythm of a real business, so every action leaves the next person with a clearer
              view.
            </p>
            <button className="secondary landing-how-button" onClick={onStart}>
              Create your workspace <ArrowRight size={15} />
            </button>
          </div>
          <div className="how-steps">
            <div>
              <span>01</span>
              <div>
                <strong>Set up your workspace</strong>
                <p>
                  Add your business, branches, team permissions and your products, one by one or all at once from a
                  spreadsheet.
                </p>
              </div>
            </div>
            <div>
              <span>02</span>
              <div>
                <strong>Record the work</strong>
                <p>
                  Capture sales, stock intake, customers, expenses and receipts as they happen, and count your stock now
                  and then to catch what went missing.
                </p>
              </div>
            </div>
            <div>
              <span>03</span>
              <div>
                <strong>Understand what changed</strong>
                <p>
                  Review the day, the month and the year, spot your best sellers and slow movers, and plan the next
                  move.
                </p>
              </div>
            </div>
          </div>
        </section>
        <PromoterProgramSection
          onApply={() => navigate('/promoters')}
          onHaveAccount={() => {
            window.sessionStorage.setItem('zb-auth-tab', 'promoter')
            navigate('/auth')
          }}
        />
        <section className="landing-data">
          <div>
            <span className="section-label">Clear by default</span>
            <h2>You stay in control of the records.</h2>
            <p>
              We collect only what the workspace needs to sign you in, organise your business records and keep actions
              auditable. Card details are entered on Paystack's secure page and are never seen or stored by us.
            </p>
          </div>
          <div className="data-points">
            <span>
              <Check size={16} /> Account identity and sign-in details
            </span>
            <span>
              <Check size={16} /> Business, branch, product, customer and sales records you enter
            </span>
            <span>
              <Check size={16} /> Payment records for paid plans (reference, amount, status), never card details
            </span>
            <span>
              <Check size={16} /> Security, audit and attendance timestamps
            </span>
          </div>
        </section>
        <section className="landing-about" aria-labelledby="built-by-title">
          <span className="section-label">Who we are</span>
          <h2 id="built-by-title">Built by {siteConfig.builderName}</h2>
          <p>
            {builtByStatement} <a href={appPath('/about')}>Read more about us</a>.
          </p>
        </section>
        <InstallPrompt />
      </main>
      <PublicFooter onStart={onStart} navigate={navigate} />
    </div>
  )
}
