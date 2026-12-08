import { Plus } from 'lucide-react'
import { useCallback, useState } from 'react'
import { EmptyInline, FormDisclosure, LoadMoreBar, PageIntro, TableSkeleton } from '../../components/ui'
import { usePagedList } from '../../lib/paging'
import { groupByDate } from '../../lib/recordPeriods'
import { DayGroups } from '../records/periods'
import { periodMap, useRecordPeriods } from '../records/recordHooks'
import { supabase } from '../../lib/supabase'

export function Expenses({ orgId }: { orgId: string }) {
  type ExpenseRow = {
    id: string
    title: string
    category: string
    amount: number
    expense_date: string
    payment_method: string | null
    description: string | null
  }
  const list = usePagedList<ExpenseRow>({
    deps: [orgId],
    fetchPage: async ({ from, to }, _term, first) =>
      supabase
        ? supabase
            .from('expenses')
            .select('id,title,category,amount,expense_date,payment_method,description', {
              count: first ? 'estimated' : undefined,
            })
            .eq('organization_id', orgId)
            .order('expense_date', { ascending: false })
            .order('id')
            .range(from, to)
        : { data: [], error: null },
  })
  const rows = list.rows
  // Day totals come from the database for the whole day; if they are not available the loaded rows are added up instead.
  const dayTotals = periodMap(useRecordPeriods(orgId, 'expenses', 'day', { from: '', to: '' }, list.total).rows)
  const [form, setForm] = useState({
    title: '',
    category: 'General',
    amount: '',
    expense_date: new Date().toISOString().slice(0, 10),
    payment_method: 'cash',
    description: '',
  })
  const [error, setError] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [openSignal, setOpenSignal] = useState(0)
  const blank = {
    title: '',
    category: 'General',
    amount: '',
    expense_date: new Date().toISOString().slice(0, 10),
    payment_method: 'cash',
    description: '',
  }
  const load = useCallback(() => {
    void list.reload()
  }, [list])
  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!supabase) return
    setError('')
    const values = {
      title: form.title.trim(),
      category: form.category.trim() || 'General',
      amount: Number(form.amount),
      expense_date: form.expense_date,
      payment_method: form.payment_method,
      description: form.description.trim() || null,
    }
    const { error: result } = editingId
      ? await supabase.from('expenses').update(values).eq('id', editingId).eq('organization_id', orgId)
      : await supabase.from('expenses').insert({ organization_id: orgId, ...values })
    if (result) setError(result.message)
    else {
      setForm(editingId ? blank : { ...form, title: '', amount: '', description: '' })
      setEditingId(null)
      load()
    }
  }
  function startEdit(row: ExpenseRow) {
    setForm({
      title: row.title,
      category: row.category,
      amount: String(Number(row.amount)),
      expense_date: row.expense_date,
      payment_method: row.payment_method ?? 'cash',
      description: row.description ?? '',
    })
    setEditingId(row.id)
    setError('')
    setOpenSignal((value) => value + 1)
  }
  async function remove(row: ExpenseRow) {
    if (
      !supabase ||
      !window.confirm(`Delete "${row.title}" (₦${Number(row.amount).toLocaleString('en-NG')})? This cannot be undone.`)
    )
      return
    const { error: result } = await supabase.from('expenses').delete().eq('id', row.id).eq('organization_id', orgId)
    if (result) setError(result.message)
    else {
      if (editingId === row.id) {
        setEditingId(null)
        setForm(blank)
      }
      load()
    }
  }
  return (
    <div className="page">
      <PageIntro
        label="Expenses"
        title="See where money goes."
        description="See costs next to the work they support."
      />
      <FormDisclosure
        featured
        label="Record expense"
        heading={editingId ? 'Edit expense' : undefined}
        openSignal={openSignal}
        forceOpen={Boolean(editingId)}
        onClose={() => {
          setEditingId(null)
          setForm(blank)
        }}
      >
        <form className="panel record-form three" onSubmit={save}>
          <div>
            <label>
              Expense title
              <input
                required
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                placeholder="Shop rent"
              />
            </label>
          </div>
          <div>
            <label>
              Category
              <input
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                placeholder="Operations"
              />
            </label>
          </div>
          <div>
            <label>
              Amount
              <input
                required
                type="number"
                min="0"
                value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value })}
                placeholder="₦0.00"
              />
            </label>
          </div>
          <div>
            <label>
              Date
              <input
                required
                type="date"
                value={form.expense_date}
                onChange={(e) => setForm({ ...form, expense_date: e.target.value })}
              />
            </label>
          </div>
          <div>
            <label>
              Paid via
              <select
                value={form.payment_method}
                onChange={(e) => setForm({ ...form, payment_method: e.target.value })}
              >
                <option value="cash">Cash</option>
                <option value="card">Card</option>
                <option value="transfer">Bank transfer</option>
                <option value="mobile_money">Mobile money</option>
                <option value="other">Other</option>
              </select>
            </label>
          </div>
          <div className="form-wide">
            <label>
              Notes (optional)
              <input
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="What this was for"
              />
            </label>
          </div>
          <button className="primary">
            <Plus size={16} /> {editingId ? 'Save changes' : 'Add expense'}
          </button>
          {error && <div className="form-error">{error}</div>}
        </form>
      </FormDisclosure>
      <section className="panel table-panel">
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
                    <th>Expense</th>
                    <th>Category</th>
                    <th>Date</th>
                    <th>Paid via</th>
                    <th>Amount</th>
                    <th>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <DayGroups
                    groups={groupByDate(rows, (row) => row.expense_date)}
                    colSpan={6}
                    dayTotals={dayTotals}
                    summary={(_day, known, dayRows) => {
                      const n = known ? known.count : dayRows.length
                      const total = known ? known.total : dayRows.reduce((sum, row) => sum + Number(row.amount), 0)
                      return `${n} expense${n === 1 ? '' : 's'} · ₦${total.toLocaleString('en-NG')}`
                    }}
                    renderRow={(row) => (
                      <tr key={row.id}>
                        <td>
                          <strong>{row.title}</strong>
                          {row.description && <small className="field-help">{row.description}</small>}
                        </td>
                        <td>{row.category}</td>
                        <td>{row.expense_date}</td>
                        <td>{row.payment_method || '—'}</td>
                        <td className="amount">₦{Number(row.amount).toLocaleString('en-NG')}</td>
                        <td>
                          <button type="button" className="text-btn" onClick={() => startEdit(row)}>
                            Edit
                          </button>
                          <button type="button" className="text-btn danger-text" onClick={() => void remove(row)}>
                            Delete
                          </button>
                        </td>
                      </tr>
                    )}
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
              noun="expenses"
            />
          </>
        ) : (
          <EmptyInline
            title="No expenses yet"
            text="Record what you spend, and Reports will show your real profit."
            action="Record expense"
          />
        )}
      </section>
    </div>
  )
}
