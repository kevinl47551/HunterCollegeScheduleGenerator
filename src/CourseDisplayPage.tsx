import { Fragment, useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'

import './CourseDisplayPage.css'
import { fetchCourses, fetchSections, getCatalogConfig } from './hunterCatalogApi'
import type { CatalogConfig, Course, Professor, Schedule, Section, SectionList, Term, Times } from './hunterCatalogTypes'
import {
  DAY_PENALTY,
  generateSchedules,
  getDaysUsed,
  getGaps,
  getTotalPriority,
  orderByPriority,
  toMinutes,
} from './utils'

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
// Highest minutes-per-day penalty the user can enter (a whole day).
const MAX_DAY_PENALTY = 24 * 60
// Starting value of the earliest-start filter's time input.
const DEFAULT_EARLIEST = '09:00'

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

const sectionLabel = (section: Section) => `${section.sectionType} ${section.sectionNumber}`

// A section's type and number, professors and meeting times.
function SectionInfo({ section, professors }: { section: Section; professors: Record<string, Professor> }) {
  const meetings = meetingsOf(section)
  return (
    <div className="section-info">
      <strong>{sectionLabel(section)}</strong>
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
  )
}

// "09:30" (from a time input) -> 930, the hhmm format meeting times use. null if empty.
function parseTimeInput(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})/.exec(value)
  return match ? Number(match[1]) * 100 + Number(match[2]) : null
}

// Sections to leave out because they start too early, by section number, with the
// reason. A section is too early if any of its meetings starts before `cutoff` (hhmm).
// A lecture whose recitations (or labs) are all too early is left out too, since it
// can't be taken without one.
function earlySections(list: SectionList, cutoff: number): Map<string, string> {
  const time = formatTime(cutoff)
  const skipped = new Map<string, string>()
  for (const s of [...list.lectures, ...flatten(list.recs), ...flatten(list.labs)]) {
    if (meetingsOf(s).some(t => t.start < cutoff)) skipped.set(s.sectionNumber, `starts before ${time}`)
  }
  for (const lecture of list.lectures) {
    if (skipped.has(lecture.sectionNumber)) continue
    const key = lecture.customFields.associatedClass
    const needs: [Section[] | undefined, string][] = [
      [list.recs[key], 'recitations'],
      [list.labs[key], 'labs'],
    ]
    for (const [group, name] of needs) {
      if (group && group.length > 0 && group.every(s => skipped.has(s.sectionNumber))) {
        skipped.set(lecture.sectionNumber, `all its ${name} start before ${time}`)
      }
    }
  }
  return skipped
}

// Copy of `list` without the sections in `skipped`. Emptied rec/lab groups are kept.
function withoutSkipped(list: SectionList, skipped: Map<string, string>): SectionList {
  const keep = (s: Section) => !skipped.has(s.sectionNumber)
  const filterGroups = (groups: Record<string, Section[]>) =>
    Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.filter(keep)]))
  return {
    ...list,
    lectures: list.lectures.filter(keep),
    recs: filterGroups(list.recs),
    labs: filterGroups(list.labs),
  }
}

interface SectionRowProps {
  section: Section
  professors: Record<string, Professor>
  removed: boolean
  // Why the earliest-start filter leaves this section out, if it does.
  skipped?: string
  onToggle: () => void
}

function SectionRow({ section, professors, removed, skipped, onToggle }: SectionRowProps) {
  const label = sectionLabel(section)
  const className = ['section-row', removed && 'removed', skipped && 'skipped'].filter(Boolean).join(' ')
  return (
    <li className={className}>
      <div>
        <SectionInfo section={section} professors={professors} />
        {skipped && <div className="skip-note">Skipped: {skipped}</div>}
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
  // Earliest start (hhmm) when that filter is on, else null.
  cutoff: number | null
  onRemove: (section: Section, from: SectionListName) => void
  onRestore: (section: Section) => void
}

function SectionsDropdown({ sections, error, removed, cutoff, onRemove, onRestore }: SectionsDropdownProps) {
  if (error) return <p className="error">Could not load sections: {error}</p>
  if (!sections) return <p className="muted">Loading sections…</p>

  const { lectures, professor } = sections
  const recs = flatten(sections.recs)
  const labs = flatten(sections.labs)
  if (lectures.length === 0 && recs.length === 0 && labs.length === 0 && removed.length === 0) {
    return <p className="muted">No active sections this term.</p>
  }
  const skipped = cutoff === null ? new Map<string, string>() : earlySections(sections, cutoff)
  const row = (from: SectionListName) => (s: Section) => (
    <SectionRow
      key={s.sectionNumber}
      section={s}
      professors={professor}
      removed={false}
      skipped={skipped.get(s.sectionNumber)}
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

// A generated schedule with what it's ranked by: its total minutes of gaps, the number
// of days it uses (for the spread penalty), and the sum of its courses' priorities.
interface RankedSchedule {
  // Position in generated order. Stays with the schedule when it's re-sorted, so a card
  // keeps its open/closed state.
  id: number
  schedule: Schedule
  gaps: number
  days: number
  priority: number
}

// How many schedules to show at first, and how many more each "Show more" adds.
const SCHEDULES_PAGE = 25

// Days shown in the week grid: Monday (1) to Saturday (6), as indexes into DAYS.
const GRID_DAYS = [1, 2, 3, 4, 5, 6]
// Height of one hour in the week grid, in pixels.
const HOUR_HEIGHT = 44
// Number of course colors (.course-color-0 … -6 in the CSS); MAX_PER_SEMESTER fits.
const COURSE_COLORS = 7

// Whole hours (in minutes) the week grid spans, so every schedule shares one time axis.
function gridRange(schedules: RankedSchedule[]): { start: number; end: number } {
  let start = Infinity
  let end = -Infinity
  for (const { schedule } of schedules) {
    for (const { sections } of schedule.courses) {
      for (const section of sections) {
        for (const t of meetingsOf(section)) {
          start = Math.min(start, toMinutes(t.start))
          end = Math.max(end, toMinutes(t.end))
        }
      }
    }
  }
  if (start > end) return { start: 9 * 60, end: 17 * 60 } // no meeting times at all
  return { start: Math.floor(start / 60) * 60, end: Math.ceil(end / 60) * 60 }
}

// 13 -> "1 PM"
const formatHour = (h: number) => `${h % 12 || 12} ${h >= 12 ? 'PM' : 'AM'}`

interface WeekGridProps {
  schedule: Schedule
  range: { start: number; end: number }
  colorOf: (courseId: string) => number
}

// Monday–Saturday timetable with one block per meeting, colored by course.
function WeekGrid({ schedule, range, colorOf }: WeekGridProps) {
  const height = ((range.end - range.start) / 60) * HOUR_HEIGHT
  const top = (minutes: number) => ((minutes - range.start) / 60) * HOUR_HEIGHT
  const hours: number[] = []
  for (let m = range.start; m < range.end; m += 60) hours.push(m / 60)

  return (
    <div className="week-grid" role="img" aria-label="Weekly timetable">
      <div className="week-corner" />
      {GRID_DAYS.map(d => (
        <div key={d} className="week-day-name">
          {DAYS[d]}
        </div>
      ))}

      <div className="week-times" style={{ height }}>
        {hours.map(h => (
          <span key={h} style={{ top: top(h * 60) }}>
            {formatHour(h)}
          </span>
        ))}
      </div>
      {GRID_DAYS.map(d => (
        <div
          key={d}
          className="week-day"
          style={{ height, backgroundSize: `100% ${HOUR_HEIGHT}px` }}
        >
          {schedule.courses.flatMap(({ course, sections }) =>
            sections.flatMap(section =>
              meetingsOf(section)
                .filter(t => (t.day ?? []).includes(d))
                .map((t, i) => {
                  const start = toMinutes(t.start)
                  const end = toMinutes(t.end)
                  const time = `${formatTime(t.start)}–${formatTime(t.end)}`
                  return (
                    <div
                      key={`${section.sectionNumber}-${i}`}
                      className={`week-block course-color-${colorOf(course.id)}`}
                      style={{ top: top(start), height: top(end) - top(start) }}
                      title={`${course.courseName}\n${sectionLabel(section)}\n${DAYS[d]} ${time}${t.classroom ? `\n${t.classroom}` : ''}`}
                    >
                      <strong>{course.courseName}</strong>
                      <span>
                        {section.sectionType} · {time}
                      </span>
                    </div>
                  )
                }),
            ),
          )}
        </div>
      ))}
    </div>
  )
}

interface SchedulesViewProps {
  schedules: RankedSchedule[]
  // Professor names by course id, from each course's section list.
  professors: Record<string, Record<string, Professor>>
  // Color slot by course id, fixed when the schedules were generated so a course
  // keeps its color in every schedule.
  colors: Record<string, number>
  // How `schedules` is ordered: with the spread-out penalty, and by total priority
  // first. When by priority, schedules are shown in a collapsible group per total.
  penalizeSpread: boolean
  // Minutes each day on campus counts as, when penalizeSpread is on.
  dayPenalty: number
  byPriority: boolean
  onBack: () => void
}

interface ScheduleCardProps {
  ranked: RankedSchedule
  number: number
  range: { start: number; end: number }
  professors: Record<string, Record<string, Professor>>
  colorOf: (courseId: string) => number
}

function ScheduleCard({ ranked, number, range, professors, colorOf }: ScheduleCardProps) {
  const { schedule, gaps, days, priority } = ranked
  const [open, setOpen] = useState(true)
  return (
    <li className="schedule-card">
      <h3>
        <button
          type="button"
          className="toggle"
          onClick={() => setOpen(o => !o)}
          aria-expanded={open}
        >
          {open ? '▾' : '▸'} Schedule {number}{' '}
          <span className="muted">
            · {gaps} min of gaps · {days} day{days === 1 ? '' : 's'} · priority {priority}
          </span>
        </button>
      </h3>
      {open && (
      <div className="schedule-body">
        <ul className="course-list schedule-info">
          {schedule.courses.map(({ course, sections }) => (
            <li key={course.id} className="schedule-course">
              <span className={`swatch course-color-${colorOf(course.id)}`} aria-hidden />
              <strong>{course.courseName}</strong>
              <ul className="course-list sections">
                {sections.map(s => (
                  <li key={s.sectionNumber} className="section-row">
                    <SectionInfo section={s} professors={professors[course.id] ?? {}} />
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
        <WeekGrid schedule={schedule} range={range} colorOf={colorOf} />
      </div>
      )}
    </li>
  )
}

interface ScheduleGroupProps {
  // Heading of a collapsible group; null for a plain list with no heading.
  title: string | null
  defaultOpen: boolean
  schedules: RankedSchedule[]
  // Number of the group's first schedule, so numbering runs on across groups.
  firstNumber: number
  card: (ranked: RankedSchedule, number: number) => ReactNode
}

// A list of schedules with its own "Show more" paging, optionally under a heading that
// collapses it. A collapsed group renders none of its cards.
function ScheduleGroup({ title, defaultOpen, schedules, firstNumber, card }: ScheduleGroupProps) {
  const [open, setOpen] = useState(defaultOpen)
  const [shown, setShown] = useState(SCHEDULES_PAGE)
  const isOpen = title === null || open

  return (
    <section className="schedule-group">
      {title !== null && (
        <button
          type="button"
          className="toggle group-toggle"
          onClick={() => setOpen(o => !o)}
          aria-expanded={open}
        >
          {open ? '▾' : '▸'} {title}{' '}
          <span className="muted">
            ({schedules.length} schedule{schedules.length === 1 ? '' : 's'})
          </span>
        </button>
      )}
      {isOpen && (
        <>
          <ol className="schedule-list">
            {schedules.slice(0, shown).map((r, i) => (
              <Fragment key={r.id}>{card(r, firstNumber + i)}</Fragment>
            ))}
          </ol>
          {shown < schedules.length && (
            <button type="button" onClick={() => setShown(n => n + SCHEDULES_PAGE)}>
              Show more ({schedules.length - shown} left)
            </button>
          )}
        </>
      )}
    </section>
  )
}

function SchedulesView({
  schedules,
  professors,
  colors,
  penalizeSpread,
  dayPenalty,
  byPriority,
  onBack,
}: SchedulesViewProps) {
  const range = gridRange(schedules)
  const colorOf = (courseId: string) => colors[courseId] ?? 0

  // One group per total priority when ordered by priority (the list is already sorted, so
  // each total is one run); otherwise a single group without a heading.
  const groups: { priority: number | null; start: number; items: RankedSchedule[] }[] = []
  if (byPriority) {
    schedules.forEach((r, i) => {
      const last = groups[groups.length - 1]
      if (last && last.priority === r.priority) last.items.push(r)
      else groups.push({ priority: r.priority, start: i, items: [r] })
    })
  } else {
    groups.push({ priority: null, start: 0, items: schedules })
  }

  const order = [
    byPriority && 'highest total priority',
    'least time between classes',
  ].filter(Boolean).join(', then ')
  const penaltyNote = penalizeSpread ? `, with each day on campus counting as ${dayPenalty} min` : ''

  return (
    <>
      <div className="schedules-header">
        <h2>Schedules ({schedules.length})</h2>
        <button type="button" onClick={onBack}>
          Back to search
        </button>
      </div>

      {schedules.length === 0 ? (
        <p className="muted">
          No schedules found. Try adding more courses, lowering the number of courses this
          semester, or adding back removed sections.
        </p>
      ) : (
        <p className="muted">
          Ordered by {order}{penaltyNote}.
        </p>
      )}

      {groups.map((g, gi) => (
        <ScheduleGroup
          key={g.priority === null ? 'all' : `priority-${g.priority}`}
          title={g.priority === null ? null : `Total priority ${g.priority}`}
          defaultOpen={gi === 0}
          schedules={g.items}
          firstNumber={g.start + 1}
          card={(r, number) => (
            <ScheduleCard
              ranked={r}
              number={number}
              range={range}
              professors={professors}
              colorOf={colorOf}
            />
          )}
        />
      ))}
    </>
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

  // Generated schedules in generated order (sortedSchedules ranks them); null while
  // the search view is showing.
  const [schedules, setSchedules] = useState<RankedSchedule[] | null>(null)
  const [scheduleProfessors, setScheduleProfessors] = useState<Record<string, Record<string, Professor>>>({})
  const [scheduleColors, setScheduleColors] = useState<Record<string, number>>({})
  // Leave out sections that start before a set time. Kept apart from the user's own
  // removals, so turning it off brings every skipped section back.
  const [earliestOn, setEarliestOn] = useState(false)
  const [earliestTime, setEarliestTime] = useState(DEFAULT_EARLIEST)
  // Rank schedules spread over more days lower. Applies to shown schedules right away.
  const [penalizeSpread, setPenalizeSpread] = useState(false)
  const [dayPenalty, setDayPenalty] = useState(DAY_PENALTY)
  // Order by total priority first, grouped by total. Also applies right away.
  const [byPriority, setByPriority] = useState(false)
  // Bumped on every generate, so the schedules view starts over (back at the first page).
  const [generation, setGeneration] = useState(0)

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

  // Generating before every course's sections load would quietly leave those courses out.
  const sectionsLoading = selected.some(s => s.sections === null)

  // Earliest allowed start (hhmm) while that filter is on, else null.
  const cutoff = earliestOn ? parseTimeInput(earliestTime) : null

  // Lower is better: gap minutes, plus dayPenalty minutes per day when that's turned on.
  const score = (r: RankedSchedule) => r.gaps + (penalizeSpread ? r.days * dayPenalty : 0)
  const byScore = schedules && [...schedules].sort((a, b) => score(a) - score(b))
  // Applied after the gaps/penalty order, which it keeps within each priority total.
  const sortedSchedules = byScore && (byPriority ? orderByPriority(byScore, r => r.priority) : byScore)

  function changeDayPenalty(raw: number) {
    if (Number.isNaN(raw)) return // empty or partly typed: keep the last value
    setDayPenalty(clamp(Math.round(raw), 0, MAX_DAY_PENALTY))
  }

  function handleGenerate() {
    // Work out each schedule's gaps and days once, rather than again on every sort.
    // They're stored in generated order; sortedSchedules puts them in ranked order.
    // Priorities are taken as they are now, so editing one later doesn't change these totals.
    const priorities: Record<string, number> = {}
    for (const s of selected) priorities[s.course.id] = s.priority
    const input =
      cutoff === null
        ? selected
        : selected.map(s => ({
            ...s,
            sections: s.sections && withoutSkipped(s.sections, earlySections(s.sections, cutoff)),
          }))
    const ranked = generateSchedules(input, perSemester).map((schedule, id) => ({
      id,
      schedule,
      gaps: getGaps(schedule),
      days: getDaysUsed(schedule),
      priority: getTotalPriority(schedule, priorities),
    }))

    // Keep the professor names the schedules were made with, in case sections change later.
    const professors: Record<string, Record<string, Professor>> = {}
    for (const s of selected) professors[s.course.id] = s.sections?.professor ?? {}

    // Each course's color comes from its place in the list, so it's the same in every schedule.
    const colors: Record<string, number> = {}
    selected.forEach((s, i) => (colors[s.course.id] = i % COURSE_COLORS))

    setScheduleProfessors(professors)
    setScheduleColors(colors)
    setSchedules(ranked)
    setGeneration(g => g + 1)

    // Clear the search results, which the schedules replace.
    setResults([])
    setTotal(0)
    setSearched(false)
    setSearchError(null)
  }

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

        <label className="term-select">
          <input
            type="checkbox"
            checked={earliestOn}
            onChange={e => setEarliestOn(e.target.checked)}
          />{' '}
          No classes before{' '}
          <input
            type="time"
            value={earliestTime}
            onChange={e => {
              if (e.target.value) setEarliestTime(e.target.value) // ignore a cleared field
            }}
            aria-label="Earliest class start time"
          />
        </label>

        <label className="term-select">
          <input
            type="checkbox"
            checked={penalizeSpread}
            onChange={e => setPenalizeSpread(e.target.checked)}
          />{' '}
          Prefer fewer days on campus
        </label>

        <label className="term-select indented">
          Each day counts as{' '}
          <input
            type="number"
            className="number-input"
            min={0}
            max={MAX_DAY_PENALTY}
            step={15}
            value={dayPenalty}
            onChange={e => changeDayPenalty(e.target.valueAsNumber)}
            disabled={!penalizeSpread}
            aria-label="Minutes each day on campus counts as"
          />{' '}
          min of gaps
        </label>

        <label className="term-select">
          <input
            type="checkbox"
            checked={byPriority}
            onChange={e => setByPriority(e.target.checked)}
          />{' '}
          Order by priority
        </label>

        <button
          type="button"
          className="generate-button"
          onClick={handleGenerate}
          disabled={selected.length === 0 || sectionsLoading}
        >
          {sectionsLoading ? 'Loading sections…' : 'Generate schedules'}
        </button>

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
                      cutoff={cutoff}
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
        {schedules ? (
          <SchedulesView
            key={generation}
            schedules={sortedSchedules ?? []}
            professors={scheduleProfessors}
            colors={scheduleColors}
            penalizeSpread={penalizeSpread}
            dayPenalty={dayPenalty}
            byPriority={byPriority}
            onBack={() => setSchedules(null)}
          />
        ) : (
        <>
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
        </>
        )}
      </main>
    </div>
  )
}

export default CourseDisplayPage
