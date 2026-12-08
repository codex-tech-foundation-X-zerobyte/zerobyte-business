import { useCallback, useEffect, useMemo, useState } from 'react'
import { EmptyInline, LoadMoreBar, PageIntro, TableSkeleton } from '../../components/ui'
import { cleanSearch, loadAllRows, usePagedList } from '../../lib/paging'
import {
  INVOICE_COLUMNS,
  type InvoiceBusiness,
  type InvoiceCustomer,
  type InvoiceItemRow,
  type InvoiceRow,
  STATUS_LABEL,
  balanceOf,
  daysLate,
} from '../../lib/invoices'
import { groupByDay } from '../../lib/recordPeriods'
import { supabase } from '../../lib/supabase'
import { useBranch } from '../workspace/branchContext'
import { DayGroups } from '../records/periods'
import { useOrgTimezone } from '../reports/useOrgTimezone'
import { InvoiceDetail } from './InvoiceDetail'
import { InvoiceForm } from './InvoiceForm'

const naira = (value: number) => `₦${value.toLocaleString('en-NG')}`
const FILTERS: ['ALL' | keyof typeof STATUS_LABEL, string][] = [
  ['ALL', 'All'],
  ['DRAFT', 'Drafts'],
  ['SENT', 'Sent'],
  ['OVERDUE', 'Overdue'],
  ['PAID', 'Paid'],
  ['CANCELED', 'Cancelled'],
]
const emptyBusiness: InvoiceBusiness = {
  name: '',
  tagline: '',
  address: '',
  phone: '',
  email: '',
  website: '',
  logo_url: '',
  currency: 'NGN',
  tax_rate: 0,
  payment_details: '',
}

export function Invoices({ orgId }: { orgId: string }) {
  const timezone = useOrgTimezone(orgId)
  const { branchId } = useBranch()
  const [filter, setFilter] = useState<'ALL' | keyof typeof STATUS_LABEL>('ALL')
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<InvoiceRow | null>(null)
  const [editing, setEditing] = useState<{ invoice: InvoiceRow; items: InvoiceItemRow[] } | null>(null)
  const [formSignal, setFormSignal] = useState(0)
  const [business, setBusiness] = useState<InvoiceBusiness>(emptyBusiness)
  const [customers, setCustomers] = useState<InvoiceCustomer[]>([])
  const [products, setProducts] = useState<{ name: string; price: number }[]>([])
  const [owed, setOwed] = useState({ outstanding: 0, overdue: 0, overdueCount: 0, openCount: 0 })

  const list = usePagedList<InvoiceRow>({
    deps: [orgId, filter],
    search,
    fetchPage: async ({ from, to }, term, first) => {
      if (!supabase) return { data: [], error: null }
      let request = supabase
        .from('invoices')
        .select(INVOICE_COLUMNS, { count: first ? 'estimated' : undefined })
        .eq('organization_id', orgId)
      if (filter !== 'ALL') request = request.eq('status', filter)
      const needle = cleanSearch(term)
      if (needle) {
        const { data: matches } = await supabase
          .from('customers')
          .select('id')
          .eq('organization_id', orgId)
          .ilike('name', `%${needle}%`)
          .limit(50)
        const ids = (matches ?? []).map((row: { id: string }) => row.id)
        request = request.or(
          [`invoice_number.ilike.*${needle}*`, ...(ids.length ? [`customer_id.in.(${ids.join(',')})`] : [])].join(','),
        )
      }
      return request.order('created_at', { ascending: false }).order('id').range(from, to) as unknown as PromiseLike<{
        data: InvoiceRow[] | null
        error: { message: string } | null
        count?: number | null
      }>
    },
  })
  const rows = list.rows

  // What is owed across ALL open invoices (not just the page on screen).
  const loadOwed = useCallback(async () => {
    if (!supabase) return
    const { data } = await supabase
      .from('invoices')
      .select('status,total,amount_paid')
      .eq('organization_id', orgId)
      .in('status', ['SENT', 'OVERDUE'])
      .limit(5000)
    const open = (data ?? []) as { status: string; total: number; amount_paid: number }[]
    const overdue = open.filter((row) => row.status === 'OVERDUE')
    setOwed({
      outstanding: open.reduce((sum, row) => sum + balanceOf(row), 0),
      overdue: overdue.reduce((sum, row) => sum + balanceOf(row), 0),
      overdueCount: overdue.length,
      openCount: open.length,
    })
  }, [orgId])

  useEffect(() => {
    if (!supabase) return
    const client = supabase
    // Anything past its due date is flagged each time the page opens (there is no background job doing it).
    void client.rpc('flag_overdue_invoices', { target_org: orgId }).then(() => {
      void list.reload()
      void loadOwed()
    })
    void client
      .from('organizations')
      .select('name,tagline,address,phone,email,website,logo_url,currency,tax_rate,payment_details')
      .eq('id', orgId)
      .single()
      .then(({ data }) => {
        if (data)
          setBusiness({
            name: data.name ?? '',
            tagline: data.tagline ?? '',
            address: data.address ?? '',
            phone: data.phone ?? '',
            email: data.email ?? '',
            website: data.website ?? '',
            logo_url: data.logo_url ?? '',
            currency: data.currency ?? 'NGN',
            tax_rate: Number(data.tax_rate ?? 0),
            payment_details: data.payment_details ?? '',
          })
      })
    void loadAllRows((from, to) =>
      client
        .from('customers')
        .select('id,name,phone,email,address')
        .eq('organization_id', orgId)
        .order('name')
        .order('id')
        .range(from, to),
    ).then(({ data }) => setCustomers((data ?? []) as InvoiceCustomer[]))
    void client
      .from('products')
      .select('name,price')
      .eq('organization_id', orgId)
      .order('name')
      .limit(1000)
      .then(({ data }) =>
        setProducts(
          ((data ?? []) as { name: string; price: number }[]).map((p) => ({ name: p.name, price: Number(p.price) })),
        ),
      )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId])

  // After any change: refresh the list and totals, and re-open the invoice with its new figures.
  const refreshAfterChange = useCallback(
    async (openId?: string) => {
      await list.reload()
      void loadOwed()
      if (!supabase) return
      const id = openId ?? selected?.id
      if (!id) return
      const { data } = await supabase
        .from('invoices')
        .select(INVOICE_COLUMNS)
        .eq('id', id)
        .eq('organization_id', orgId)
        .maybeSingle()
      setSelected((data as unknown as InvoiceRow | null) ?? null)
    },
    [list, loadOwed, orgId, selected?.id],
  )

  const groups = useMemo(() => groupByDay(rows, (row) => row.created_at, timezone), [rows, timezone])

  return (
    <div className="page">
      <PageIntro
        label="Invoices"
        title="Keep billing clear."
        description="Bill customers, send them a PDF, and track what is owed."
      />

      <div className="invoice-summary">
        <div className="panel">
          <small>Still owed to you</small>
          <strong>{naira(owed.outstanding)}</strong>
          <span className="field-help">
            {owed.openCount} open invoice{owed.openCount === 1 ? '' : 's'}
          </span>
        </div>
        <div className="panel">
          <small>Overdue</small>
          <strong className={owed.overdue > 0 ? 'danger-text' : ''}>{naira(owed.overdue)}</strong>
          <span className="field-help">
            {owed.overdueCount} overdue invoice{owed.overdueCount === 1 ? '' : 's'}
          </span>
        </div>
      </div>

      <InvoiceForm
        orgId={orgId}
        branchId={branchId}
        customers={customers}
        products={products}
        taxRate={business.tax_rate}
        editing={editing}
        openSignal={formSignal}
        onCancelEdit={() => setEditing(null)}
        onSaved={(id) => {
          setEditing(null)
          void refreshAfterChange(id)
        }}
      />

      {selected && (
        <InvoiceDetail
          orgId={orgId}
          invoice={selected}
          business={business}
          onChanged={() => void refreshAfterChange()}
          onEdit={(items) => {
            setEditing({ invoice: selected, items })
            setFormSignal((value) => value + 1)
          }}
          onClose={() => setSelected(null)}
        />
      )}

      <section className="panel table-panel">
        <div className="invoice-toolbar">
          <div className="invoice-filters" role="tablist" aria-label="Filter invoices">
            {FILTERS.map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={filter === value}
                className={`text-btn${filter === value ? ' active' : ''}`}
                onClick={() => setFilter(value)}
              >
                {label}
              </button>
            ))}
          </div>
          <input
            type="search"
            aria-label="Search invoices"
            placeholder="Search by number or customer"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        {list.error && (
          <div className="form-error" role="alert">
            {list.error}
          </div>
        )}
        {list.loading ? (
          <TableSkeleton />
        ) : rows.length ? (
          <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Invoice</th>
                    <th>Customer</th>
                    <th>Status</th>
                    <th>Due</th>
                    <th>Total</th>
                    <th>Balance</th>
                    <th>
                      <span className="sr-only">Open</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <DayGroups
                    groups={groups}
                    colSpan={7}
                    dayTotals={new Map()}
                    summary={() => ''}
                    renderRow={(row) => {
                      const late = row.status === 'OVERDUE' ? daysLate(row.due_date) : 0
                      return (
                        <tr key={row.id} className={selected?.id === row.id ? 'selected' : ''}>
                          <td>
                            <strong>{row.invoice_number}</strong>
                          </td>
                          <td>{row.customer?.name ?? '—'}</td>
                          <td>
                            <span
                              className={`status ${row.status === 'PAID' ? 'completed' : row.status === 'OVERDUE' ? 'danger-text' : 'pending'}`}
                            >
                              {STATUS_LABEL[row.status]}
                            </span>
                          </td>
                          <td className={late > 0 ? 'warning-text' : ''}>
                            {row.due_date ? new Date(`${row.due_date}T00:00:00`).toLocaleDateString('en-NG') : '—'}
                            {late > 0 && (
                              <small className="field-help">
                                {late} day{late === 1 ? '' : 's'} overdue
                              </small>
                            )}
                          </td>
                          <td className="amount">{naira(Number(row.total))}</td>
                          <td className="amount">{row.status === 'CANCELED' ? '—' : naira(balanceOf(row))}</td>
                          <td>
                            <button type="button" className="text-btn" onClick={() => setSelected(row)}>
                              Open
                            </button>
                          </td>
                        </tr>
                      )
                    }}
                  />
                </tbody>
              </table>
            </div>
            <LoadMoreBar
              shown={rows.length}
              total={list.total}
              hasMore={list.hasMore}
              loading={list.loadingMore}
              onMore={() => void list.loadMore()}
              noun="invoices"
            />
          </>
        ) : (
          <EmptyInline
            title={search || filter !== 'ALL' ? 'No invoices match' : 'No invoices yet'}
            text={
              search || filter !== 'ALL'
                ? 'Try another filter or search.'
                : 'Create an invoice for a customer who will pay you later.'
            }
            action={search || filter !== 'ALL' ? undefined : 'New invoice'}
          />
        )}
      </section>
    </div>
  )
}
