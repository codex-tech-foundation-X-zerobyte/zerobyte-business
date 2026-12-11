import { Skeleton, TableSkeleton } from './ui'
import { initialDark } from '../lib/theme'

/**
 * The one spinner used everywhere (buttons keep their own small ring, see redesign.css). A bright arc chases round a
 * faint track while a small core breathes in the middle. Pure CSS, so it costs nothing and respects reduced motion.
 */
export function Loader({ label = 'Loading', size = 'md' }: { label?: string; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span className={`zb-loader zb-loader-${size}`} role="status" aria-label={label}>
      <span className="zb-loader-ring" aria-hidden="true" />
      <span className="zb-loader-core" aria-hidden="true" />
    </span>
  )
}

/** A centred loader with a short line under it, for a spot where nothing else can be drawn yet. */
export function LoadingPanel({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="zb-loading-panel" aria-busy="true">
      <Loader size="lg" label={label} />
      <span>{label}</span>
    </div>
  )
}

type PageKind = 'table' | 'sales' | 'reports' | 'settings' | 'overview'

// Which skeleton each workspace screen gets. Everything not listed here is a table of records.
const PAGE_KINDS: Record<string, PageKind> = {
  Overview: 'overview',
  Sales: 'sales',
  Records: 'reports',
  Reports: 'reports',
  Settings: 'settings',
}

function PageHead({ actions = 1 }: { actions?: number }) {
  return (
    <div className="skp-head">
      <div className="skp-titles">
        <Skeleton className="skp-title" />
        <Skeleton className="skp-sub" />
      </div>
      <div className="skp-actions">
        {Array.from({ length: actions }).map((_, item) => (
          <Skeleton key={item} className="skp-action" />
        ))}
      </div>
    </div>
  )
}

function MetricStrip({ count = 4 }: { count?: number }) {
  return (
    <div className="skp-metrics" style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}>
      {Array.from({ length: count }).map((_, item) => (
        <div key={item} className="skp-metric">
          <Skeleton className="sk-label" />
          <Skeleton className="sk-value" />
          <Skeleton className="sk-note" />
        </div>
      ))}
    </div>
  )
}

/**
 * What you see while one workspace screen's code and records arrive. Each kind is a picture of the real screen it
 * stands in for (heading, toolbar, panels, tables), so the page settles into place instead of jumping.
 */
export function PageSkeleton({ view }: { view: string }) {
  const kind = PAGE_KINDS[view] ?? 'table'
  return (
    <div className={`skp skp-${kind}`} role="status" aria-busy="true" aria-label={`Loading ${view.toLowerCase()}`}>
      {kind === 'table' && (
        <>
          <PageHead />
          <div className="skp-toolbar" aria-hidden="true">
            <Skeleton className="skp-search" />
            <Skeleton className="skp-chip" />
            <Skeleton className="skp-chip" />
          </div>
          <div className="panel">
            <TableSkeleton rows={7} columns={5} />
          </div>
        </>
      )}
      {kind === 'overview' && (
        <>
          <PageHead />
          <div className="sk-tabs" aria-hidden="true">
            {[1, 2, 3].map((item) => (
              <Skeleton key={item} className="sk-tab" />
            ))}
          </div>
          <MetricStrip />
          <div className="skp-columns" aria-hidden="true">
            <div className="skp-panel">
              <Skeleton className="sk-panel-title" />
              {[1, 2, 3, 4].map((item) => (
                <div key={item} className="skp-row">
                  <Skeleton className="skp-dot" />
                  <Skeleton className="sk-line" style={{ width: `${70 - item * 6}%` }} />
                </div>
              ))}
            </div>
            <div className="skp-panel">
              <Skeleton className="sk-panel-title" />
              {[1, 2, 3].map((item) => (
                <div key={item} className="skp-row">
                  <Skeleton className="skp-dot" />
                  <Skeleton className="sk-line" style={{ width: `${78 - item * 9}%` }} />
                </div>
              ))}
            </div>
          </div>
        </>
      )}
      {kind === 'reports' && (
        <>
          <PageHead actions={2} />
          <div className="sk-tabs" aria-hidden="true">
            {[1, 2, 3, 4].map((item) => (
              <Skeleton key={item} className="sk-tab" />
            ))}
          </div>
          <MetricStrip />
          <div className="skp-panel skp-chart" aria-hidden="true">
            <Skeleton className="sk-panel-title" />
            <div className="skp-bars">
              {[38, 62, 48, 80, 56, 90, 66, 74, 44, 84].map((height, item) => (
                <Skeleton key={item} className="skp-bar" style={{ height: `${height}%` }} />
              ))}
            </div>
          </div>
          <div className="panel">
            <TableSkeleton rows={4} columns={4} />
          </div>
        </>
      )}
      {kind === 'sales' && (
        <>
          <PageHead />
          <div className="skp-pos" aria-hidden="true">
            <div className="skp-panel">
              <Skeleton className="skp-search" />
              <div className="skp-tiles">
                {Array.from({ length: 8 }).map((_, item) => (
                  <div key={item} className="skp-tile">
                    <Skeleton className="skp-tile-name" style={{ width: `${60 + ((item * 13) % 30)}%` }} />
                    <Skeleton className="skp-tile-price" />
                  </div>
                ))}
              </div>
            </div>
            <div className="skp-panel skp-cart">
              <Skeleton className="sk-panel-title" />
              {[1, 2, 3].map((item) => (
                <div key={item} className="skp-row">
                  <Skeleton className="skp-dot" />
                  <Skeleton className="sk-line" style={{ width: `${80 - item * 12}%` }} />
                </div>
              ))}
              <Skeleton className="skp-total" />
              <Skeleton className="skp-pay" />
            </div>
          </div>
        </>
      )}
      {kind === 'settings' && (
        <>
          <PageHead actions={0} />
          <div className="sk-tabs" aria-hidden="true">
            {[1, 2, 3, 4, 5].map((item) => (
              <Skeleton key={item} className="sk-tab" />
            ))}
          </div>
          {[1, 2].map((card) => (
            <div key={card} className="skp-panel skp-form" aria-hidden="true">
              <Skeleton className="sk-panel-title" />
              <div className="skp-fields">
                {[1, 2, 3, 4].map((field) => (
                  <div key={field} className="skp-field">
                    <Skeleton className="skp-field-label" />
                    <Skeleton className="skp-input" />
                  </div>
                ))}
              </div>
              <Skeleton className="skp-save" />
            </div>
          ))}
        </>
      )}
    </div>
  )
}

/** The admin console while its first screen loads: the side menu, top bar, KPI tiles and two cards. */
export function AdminShellSkeleton() {
  const dark = initialDark('admin')
  return (
    <div
      className={`ask-shell ${dark ? 'dark' : 'light'}`}
      role="status"
      aria-busy="true"
      aria-label="Loading admin console"
    >
      <aside className="ask-side" aria-hidden="true">
        <div className="ask-brand">
          <Skeleton className="sk-logo" />
          <div className="ask-brand-text">
            <Skeleton className="ask-wordmark" />
            <Skeleton className="ask-tag" />
          </div>
        </div>
        {[6, 4, 3].map((count, group) => (
          <div key={group} className="ask-group">
            <Skeleton className="sk-group-label" />
            {Array.from({ length: count }).map((_, item) => (
              <div key={item} className="ask-nav">
                <Skeleton className="ask-nav-icon" />
                <Skeleton className="ask-nav-text" style={{ width: `${46 + ((item * 17 + group * 9) % 38)}%` }} />
              </div>
            ))}
          </div>
        ))}
      </aside>
      <div className="ask-main" aria-hidden="true">
        <div className="ask-top">
          <Skeleton className="ask-search" />
          <div className="ask-top-actions">
            <Skeleton className="ask-pill" />
            <Skeleton className="ask-pill" />
            <Skeleton className="sk-icon-btn" />
          </div>
        </div>
        <div className="ask-content">
          <AdminPageBody />
        </div>
      </div>
      <nav className="ask-bottom" aria-hidden="true">
        {[1, 2, 3, 4, 5].map((item) => (
          <Skeleton key={item} className="sk-bottom-item" />
        ))}
      </nav>
    </div>
  )
}

function AdminPageBody() {
  return (
    <>
      <div className="ask-head">
        <Skeleton className="ask-crumb" />
        <Skeleton className="ask-title" />
        <Skeleton className="ask-sub" />
      </div>
      <div className="ask-kpis">
        {[1, 2, 3, 4].map((item) => (
          <div key={item} className="ask-kpi">
            <Skeleton className="ask-kpi-label" />
            <Skeleton className="ask-kpi-value" />
            <Skeleton className="ask-kpi-note" />
          </div>
        ))}
      </div>
      <div className="ask-cards">
        <div className="ask-card">
          <Skeleton className="ask-card-title" />
          <Skeleton className="ask-card-sub" />
          <div className="skp-bars ask-chart">
            {[30, 52, 44, 70, 58, 84, 62, 76, 48, 66, 90, 72].map((height, item) => (
              <Skeleton key={item} className="skp-bar" style={{ height: `${height}%` }} />
            ))}
          </div>
        </div>
        <div className="ask-card ask-card-narrow">
          <Skeleton className="ask-card-title" />
          <Skeleton className="ask-donut" />
        </div>
      </div>
    </>
  )
}

/** Shown inside the admin page area while a section (or the list of sections you may open) loads. */
export function AdminPageSkeleton({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="ask-inline" role="status" aria-busy="true" aria-label={label}>
      <div className="ask-kpis">
        {[1, 2, 3, 4].map((item) => (
          <div key={item} className="ask-kpi">
            <Skeleton className="ask-kpi-label" />
            <Skeleton className="ask-kpi-value" />
            <Skeleton className="ask-kpi-note" />
          </div>
        ))}
      </div>
      <div className="ask-card ask-card-wide">
        <div className="ask-card-head">
          <div>
            <Skeleton className="ask-card-title" />
            <Skeleton className="ask-card-sub" />
          </div>
          <Loader size="md" label={label} />
        </div>
        <TableSkeleton rows={6} columns={5} />
      </div>
    </div>
  )
}
