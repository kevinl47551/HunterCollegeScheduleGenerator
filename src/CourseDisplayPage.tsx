import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'

import './CourseDisplayPage.css'
import { fetchCourses, fetchSections, getCatalogConfig } from './hunterCatalogApi'
import type { CatalogConfig, Course, Professor, Section, SectionList, Term, Times } from './hunterCatalogTypes'

// What the schedule generator takes, one per added course. `sections` holds only the
// sections the user is keeping, all from the selected term; it is null until they load.
export interface SelectedCourse {
  priority: number;
  course: Course;
  sections: SectionList | null;
}

// Which list of a SectionList a section lives in. `recs` and `labs` are grouped by
// the section's customFields.associatedClass, so the group comes from the section itself.
type SectionListName = 'lectures' | 'recs' | 'labs'

// A section the user removed, and which list to put it back into.
interface RemovedSection {
  section: Section
  from: SectionListName
}

const sameSection = (a: Section, b: Section) => a.sectionNumber === b.sectionNumber

// Copy of `list` without `section`. A group left empty is kept (as []), so it still shows
// that the lecture needs a lab or recitation even though the user removed them all.
function withoutSection(list: SectionList, from: SectionListName, section: Section): SectionList {
  if (from === 'lectures') {
    return { ...list, lectures: list.lectures.filter(s => !sameSection(s, section)) }
  }
  const key = section.customFields.associatedClass
  const groups = list[from]
  return { ...list, [from]: { ...groups, [key]: (groups[key] ?? []).filter(s => !sameSection(s, section)) } }
}

// Copy of `list` with `section` added back to the end of its list (and group).
function withSection(list: SectionList, from: SectionListName, section: Section): SectionList {
  if (from === 'lectures') return { ...list, lectures: [...list.lectures, section] }
  const key = section.customFields.associatedClass
  const groups = list[from]
  return { ...list, [from]: { ...groups, [key]: [...(groups[key] ?? []), section] } }
}

// All sections in a grouped list, ordered by group.
const flatten = (groups: Record<string, Section[]>) =>
  Object.keys(groups)
    .sort()
    .flatMap(k => groups[k])

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const sectionKey = (term: Term, course: Course) => `${term.id}|${course.id}`

const MIN_PER_SEMESTER = 3
const MAX_PER_SEMESTER = 7
const MIN_PRIORITY = 1
const MAX_PRIORITY = 10
const DEFAULT_PRIORITY = 5

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))

// Copy of `obj` without `key`.
function omit<T>(obj: Record<string, T>, key: string): Record<string, T> {
  const next = { ...obj }
  delete next[key]
  return next
}

// 930 -> "9:30 AM", 1550 -> "3:50 PM"
function formatTime(t: number): string {
  const h = Math.floor(t / 100)
  const m = t % 100
  const suffix = h >= 12 ? 'PM' : 'AM'
  return `${h % 12 || 12}:${m.toString().padStart(2, '0')} ${suffix}`
}

function meetingsOf(section: Section): Times[] {
  return section.times ?? []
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
  sections: SectionList | null
  error: string | undefined
  removed: RemovedSection[]
  onRemove: (section: Section, from: SectionListName) => void
  onRestore: (section: Section) => void
}

function SectionsDropdown({ sections, error, removed, onRemove, onRestore }: SectionsDropdownProps) {
  if (error) return <p className="error">Could not load sections: {error}</p>
  if (!sections) return <p className="muted">Loading sections…</p>

  const { lectures, professor } = sections
  const recs = flatten(sections.recs)
  const labs = flatten(sections.labs)
  if (lectures.length === 0 && recs.length === 0 && labs.length === 0 && removed.length === 0) {
    return <p className="muted">No active sections this term.</p>
  }
  const row = (from: SectionListName) => (s: Section) => (
    <SectionRow
      key={s.sectionNumber}
      section={s}
      professors={professor}
      removed={false}
      onToggle={() => onRemove(s, from)}
    />
  )
  const removedRow = ({ section: s }: RemovedSection) => (
    <SectionRow
      key={s.sectionNumber}
      section={s}
      professors={professor}
      removed
      onToggle={() => onRestore(s)}
    />
  )
  return (
    <div className="sections">
      {lectures.length > 0 && (
        <>
          <h4>Lectures</h4>
          <ul className="course-list">
            {lectures.map(row('lectures'))}
          </ul>
        </>
      )}
      {recs.length > 0 && (
        <>
          <h4>Recitations</h4>
          <ul className="course-list">
            {recs.map(row('recs'))}
          </ul>
        </>
      )}
      {labs.length > 0 && (
        <>
          <h4>Labs</h4>
          <ul className="course-list">
            {labs.map(row('labs'))}
          </ul>
        </>
      )}
      {removed.length > 0 && (
        <>
          <h4>Removed</h4>
          <ul className="course-list">
            {removed.map(removedRow)}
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

  // The generator's input. Everything else about added courses is UI state, keyed by course id.
  const [selected, setSelected] = useState<SelectedCourse[]>([])
  const [removedSections, setRemovedSections] = useState<Record<string, RemovedSection[]>>({})
  const [sectionErrors, setSectionErrors] = useState<Record<string, string>>({})
  const [expanded, setExpanded] = useState<Set<string>>(new Set())

  const [perSemester, setPerSemester] = useState(MIN_PER_SEMESTER)
  const [priorityError, setPriorityError] = useState<string | null>(null)

  // Ignore responses from searches that were superseded by a newer one.
  const latestSearch = useRef(0)
  // Section fetches already started for the selected term, keyed by term + course,
  // so none repeat. Cleared when the term changes.
  const requested = useRef(new Set<string>())
  // The selected term, readable from async callbacks so that responses for a term
  // the user has since switched away from are dropped.
  const currentTermId = useRef('')

  useEffect(() => {
    getCatalogConfig()
      .then(cfg => {
        setConfig(cfg)
        if (cfg.terms.length > 0) {
          currentTermId.current = cfg.terms[0].id
          setTermId(cfg.terms[0].id)
        }
      })
      .catch((err: unknown) => setConfigError(String(err)))
  }, [])

  const term = config?.terms.find(t => t.id === termId)

  function loadSections(cfg: CatalogConfig, course: Course, t: Term) {
    const key = sectionKey(t, course)
    if (requested.current.has(key)) return
    requested.current.add(key)

    const isCurrent = () => currentTermId.current === t.id

    setSectionErrors(prev => omit(prev, course.id))
    fetchSections(cfg, course, t)
      .then(data => {
        if (!isCurrent()) return
        updateSections(course.id, () => data)
      })
      .catch((err: unknown) => {
        if (!isCurrent()) return
        requested.current.delete(key) // allow a retry later
        setSectionErrors(prev => ({ ...prev, [course.id]: String(err) }))
      })
  }

  // Replace one course's section list. Does nothing if the course was removed meanwhile.
  function updateSections(courseId: string, update: (prev: SectionList | null) => SectionList | null) {
    setSelected(prev =>
      prev.map(s => (s.course.id === courseId ? { ...s, sections: update(s.sections) } : s)),
    )
  }

  function removeSection(courseId: string, section: Section, from: SectionListName) {
    updateSections(courseId, prev => prev && withoutSection(prev, from, section))
    setRemovedSections(prev => ({
      ...prev,
      [courseId]: [...(prev[courseId] ?? []), { section, from }],
    }))
  }

  function restoreSection(courseId: string, section: Section) {
    const entry = removedSections[courseId]?.find(r => sameSection(r.section, section))
    if (!entry) return
    updateSections(courseId, prev => prev && withSection(prev, entry.from, section))
    setRemovedSections(prev => ({
      ...prev,
      [courseId]: (prev[courseId] ?? []).filter(r => !sameSection(r.section, section)),
    }))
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
    setSelected(prev => [...prev, { priority: DEFAULT_PRIORITY, course, sections: null }])
    if (config && term) loadSections(config, course, term)
  }

  function removeCourse(id: string) {
    setSelected(prev => prev.filter(s => s.course.id !== id))
    setExpanded(prev => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
    setRemovedSections(prev => omit(prev, id))
    setSectionErrors(prev => omit(prev, id))
    // Its sections go away with the entry, so let them be fetched again if it's re-added.
    for (const key of [...requested.current]) {
      if (key.endsWith(`|${id}`)) requested.current.delete(key)
    }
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
    if (newTermId === currentTermId.current) return
    currentTermId.current = newTermId
    setTermId(newTermId)

    // Every section must come from the selected term, so start every course over.
    requested.current.clear()
    setSelected(prev => prev.map(s => ({ ...s, sections: null })))
    setRemovedSections({})
    setSectionErrors({})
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
                      sections={entry.sections}
                      error={sectionErrors[course.id]}
                      removed={removedSections[course.id] ?? []}
                      onRemove={(s, from) => removeSection(course.id, s, from)}
                      onRestore={s => restoreSection(course.id, s)}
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
