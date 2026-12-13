import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'

import './CourseDisplayPage.css'
import { fetchCourses, fetchSections, getCatalogConfig } from './hunterCatalogApi'
import type { CatalogConfig, Course, Professor, Section, SectionList, Term, Times } from './hunterCatalogTypes'

type SectionState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'done'; data: SectionList }

interface SelectedCourse {
  priority: number
  course: Course
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const sectionKey = (term: Term, course: Course) => `${term.id}|${course.id}`

const MIN_PER_SEMESTER = 3
const MAX_PER_SEMESTER = 7
const MIN_PRIORITY = 1
const MAX_PRIORITY = 10
const DEFAULT_PRIORITY = 5

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))

// 930 -> "9:30 AM", 1550 -> "3:50 PM"
function formatTime(t: number): string {
  const h = Math.floor(t / 100)
  const m = t % 100
  const suffix = h >= 12 ? 'PM' : 'AM'
  return `${h % 12 || 12}:${m.toString().padStart(2, '0')} ${suffix}`
}

// The API returns `times` as an array of meetings; accept a single object too.
function meetingsOf(section: Section): Times[] {
  const times = section.times as Times | Times[] | undefined
  if (!times) return []
  return Array.isArray(times) ? times : [times]
}

function professorNames(section: Section, professors: Record<string, Professor>): string {
  const names = (section.professors ?? [])
    .map(id => professors[id])
    .filter((p): p is Professor => p !== undefined)
    .map(p => `${p.firstName} ${p.lastName}`.trim())
  return names.length > 0 ? names.join(', ') : 'Staff'
}

interface SectionRowProps {
  section: Section
  professors: Record<string, Professor>
  removed: boolean
  onToggle: () => void
}

function SectionRow({ section, professors, removed, onToggle }: SectionRowProps) {
  const meetings = meetingsOf(section)
  const label = `${section.sectionType} ${section.sectionNumber}`
  return (
    <li className={removed ? 'section-row removed' : 'section-row'}>
      <div className="section-info">
        <strong>{label}</strong>
        <div>{professorNames(section, professors)}</div>
        {meetings.length === 0 ? (
          <div className="muted">No meeting times listed</div>
        ) : (
          meetings.map((m, i) => (
            <div key={i}>
              {(m.day ?? []).map(d => DAYS[d] ?? d).join('/')} {formatTime(m.start)}–{formatTime(m.end)}
              {m.classroom && <span className="muted"> · {m.classroom}</span>}
            </div>
          ))
        )}
      </div>
      <button
        type="button"
        className="section-toggle"
        onClick={onToggle}
        aria-label={removed ? `Add back ${label}` : `Remove ${label}`}
        title={removed ? 'Add back' : 'Remove'}
      >
        {removed ? '+' : '-'}
      </button>
    </li>
  )
}

interface SectionsDropdownProps {
  state: SectionState | undefined
  isRemoved: (section: Section) => boolean
  onToggle: (section: Section) => void
}

function SectionsDropdown({ state, isRemoved, onToggle }: SectionsDropdownProps) {
  if (!state || state.status === 'loading') return <p className="muted">Loading sections…</p>
  if (state.status === 'error') return <p className="error">Could not load sections: {state.message}</p>

  const { lectures, secondary, professor } = state.data
  if (lectures.length === 0 && secondary.length === 0) {
    return <p className="muted">No active sections this term.</p>
  }
  const row = (s: Section) => (
    <SectionRow
      key={s.sectionNumber}
      section={s}
      professors={professor}
      removed={isRemoved(s)}
      onToggle={() => onToggle(s)}
    />
  )
  return (
    <div className="sections">
      {lectures.length > 0 && (
        <>
          <h4>Lectures</h4>
          <ul className="course-list">
            {lectures.map(row)}
          </ul>
        </>
      )}
      {secondary.length > 0 && (
        <>
          <h4>Labs / recitations</h4>
          <ul className="course-list">
            {secondary.map(row)}
          </ul>
        </>
      )}
    </div>
  )
}

function CourseDisplayPage() {
  const [config, setConfig] = useState<CatalogConfig | null>(null)
  const [configError, setConfigError] = useState<string | null>(null)
  const [termId, setTermId] = useState<string>('')

  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Course[]>([])
  const [total, setTotal] = useState(0)
  const [searched, setSearched] = useState(false)
  const [loading, setLoading] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)

  const [selected, setSelected] = useState<SelectedCourse[]>([])
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [sections, setSections] = useState<Record<string, SectionState>>({})

  const [perSemester, setPerSemester] = useState(MIN_PER_SEMESTER)
  const [priorityError, setPriorityError] = useState<string | null>(null)
  // Sections the user removed, keyed by term + course + section number.
  const [removedSections, setRemovedSections] = useState<Set<string>>(new Set())

  // Ignore responses from searches that were superseded by a newer one.
  const latestSearch = useRef(0)
  // Section fetches already started, keyed by term + course, so none repeat.
  const requested = useRef(new Set<string>())

  useEffect(() => {
    getCatalogConfig()
      .then(cfg => {
        setConfig(cfg)
        if (cfg.terms.length > 0) setTermId(cfg.terms[0].id)
      })
      .catch((err: unknown) => setConfigError(String(err)))
  }, [])

  const term = config?.terms.find(t => t.id === termId)

  function loadSections(cfg: CatalogConfig, course: Course, t: Term) {
    const key = sectionKey(t, course)
    if (requested.current.has(key)) return
    requested.current.add(key)

    setSections(prev => ({ ...prev, [key]: { status: 'loading' } }))
    fetchSections(cfg, course, t)
      .then(data => setSections(prev => ({ ...prev, [key]: { status: 'done', data } })))
      .catch((err: unknown) => {
        requested.current.delete(key) // allow a retry later
        setSections(prev => ({ ...prev, [key]: { status: 'error', message: String(err) } }))
      })
  }

  async function handleSearch(e: FormEvent) {
    e.preventDefault()
    const text = query.trim()
    if (!config || !text) return

    const id = ++latestSearch.current
    setLoading(true)
    setSearchError(null)
    try {
      const list = await fetchCourses(config, text, 0)
      if (id !== latestSearch.current) return
      setResults(list.courses)
      setTotal(list.listLength)
      setSearched(true)
    } catch (err) {
      if (id !== latestSearch.current) return
      setSearchError(String(err))
    } finally {
      if (id === latestSearch.current) setLoading(false)
    }
  }

  function addCourse(course: Course) {
    if (selected.some(s => s.course.id === course.id)) return
    setSelected(prev => [...prev, { priority: DEFAULT_PRIORITY, course }])
    if (config && term) loadSections(config, course, term)
  }

  function removeCourse(id: string) {
    setSelected(prev => prev.filter(s => s.course.id !== id))
    setExpanded(prev => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
    // Forget removed sections so the course starts fresh if added again.
    setRemovedSections(prev => new Set([...prev].filter(k => !k.includes(`|${id}|`))))
    setPriorityError(null)
  }

  const tensCount = selected.filter(s => s.priority === MAX_PRIORITY).length

  function changePriority(entry: SelectedCourse, raw: number) {
    if (Number.isNaN(raw)) return
    const value = clamp(Math.round(raw), MIN_PRIORITY, MAX_PRIORITY)
    const wasTen = entry.priority === MAX_PRIORITY
    if (value === MAX_PRIORITY && !wasTen && tensCount >= perSemester) {
      setPriorityError(
        `Only ${perSemester} course${perSemester === 1 ? '' : 's'} can have priority ${MAX_PRIORITY} (one per course this semester).`,
      )
      return
    }
    setPriorityError(null)
    setSelected(prev =>
      prev.map(s => (s.course.id === entry.course.id ? { ...s, priority: value } : s)),
    )
  }

  // Can't drop below the number of 10s already assigned.
  const minPerSemester = clamp(tensCount, MIN_PER_SEMESTER, MAX_PER_SEMESTER)

  function changePerSemester(raw: number) {
    if (Number.isNaN(raw)) return
    setPerSemester(clamp(Math.round(raw), minPerSemester, MAX_PER_SEMESTER))
    setPriorityError(null)
  }

  const removedKey = (t: Term, course: Course, section: Section) =>
    `${sectionKey(t, course)}|${section.sectionNumber}`

  function toggleSection(t: Term, course: Course, section: Section) {
    const key = removedKey(t, course, section)
    setRemovedSections(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function toggleExpanded(course: Course) {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(course.id)) next.delete(course.id)
      else next.add(course.id)
      return next
    })
    // Retry here if the earlier fetch failed.
    if (config && term) loadSections(config, course, term)
  }

  function changeTerm(newTermId: string) {
    setTermId(newTermId)
    const t = config?.terms.find(x => x.id === newTermId)
    if (config && t) selected.forEach(s => loadSections(config, s.course, t))
  }

  const selectedIds = new Set(selected.map(s => s.course.id))

  return (
    <div className="course-page">
      <aside className="selected-panel">
        <h2>My courses ({selected.length})</h2>

        {config && config.terms.length > 0 && (
          <label className="term-select">
            Term{' '}
            <select value={termId} onChange={e => changeTerm(e.target.value)}>
              {config.terms.map(t => (
                <option key={t.id} value={t.id}>
                  {t.displayName}
                </option>
              ))}
            </select>
          </label>
        )}

        <label className="term-select">
          Courses this semester{' '}
          <input
            type="number"
            className="number-input"
            min={minPerSemester}
            max={MAX_PER_SEMESTER}
            value={perSemester}
            onChange={e => changePerSemester(e.target.valueAsNumber)}
          />
        </label>

        {priorityError && <p className="error small">{priorityError}</p>}

        {selected.length === 0 ? (
          <p className="muted">No courses added yet.</p>
        ) : (
          <ul className="course-list">
            {selected.map(entry => {
              const { course } = entry
              const open = expanded.has(course.id)
              return (
                <li key={course.id} className="selected-item">
                  <div className="course-item">
                    <button
                      type="button"
                      className="toggle"
                      onClick={() => toggleExpanded(course)}
                      aria-expanded={open}
                    >
                      {open ? '▾' : '▸'} {course.courseName}
                    </button>
                    <input
                      type="number"
                      className="number-input"
                      min={MIN_PRIORITY}
                      max={MAX_PRIORITY}
                      value={entry.priority}
                      onChange={e => changePriority(entry, e.target.valueAsNumber)}
                      aria-label={`Priority for ${course.courseName}`}
                      title="Priority (1–10)"
                    />
                    <button type="button" onClick={() => removeCourse(course.id)}>
                      Remove
                    </button>
                  </div>
                  {open && term && (
                    <SectionsDropdown
                      state={sections[sectionKey(term, course)]}
                      isRemoved={s => removedSections.has(removedKey(term, course, s))}
                      onToggle={s => toggleSection(term, course, s)}
                    />
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </aside>

      <main className="search-panel">
        <h2>Search courses</h2>
        {config && <p className="muted">{config.catalogName}</p>}

        <form className="search-form" onSubmit={handleSearch}>
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={config ? 'e.g. CSCI 13500 or Calculus' : 'Loading catalog…'}
            disabled={!config}
          />
          <button type="submit" disabled={!config || loading || !query.trim()}>
            {loading ? 'Searching…' : 'Search'}
          </button>
        </form>

        {configError && <p className="error">Could not load catalog: {configError}</p>}
        {searchError && <p className="error">Search failed: {searchError}</p>}

        {searched && !searchError && (
          <p className="muted">
            {results.length === 0
              ? 'No courses found.'
              : `Showing ${results.length} of ${total} result${total === 1 ? '' : 's'}`}
          </p>
        )}

        <ul className="course-list">
          {results.map(course => {
            const added = selectedIds.has(course.id)
            return (
              <li key={course.id} className="course-item">
                <div>
                  <strong>{course.courseName}</strong>
                  {course.description && <p className="description">{course.description}</p>}
                </div>
                <button type="button" onClick={() => addCourse(course)} disabled={added}>
                  {added ? 'Added' : 'Add'}
                </button>
              </li>
            )
          })}
        </ul>
      </main>
    </div>
  )
}

export default CourseDisplayPage
