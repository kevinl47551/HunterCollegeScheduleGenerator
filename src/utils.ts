import type { SelectedCourse } from "./CourseDisplayPage";
import type { Schedule, ScheduledCourse, Section, Times } from "./hunterCatalogTypes";

export function toMinutes(t: number): number {
    return Math.floor(t / 100) * 60 + (t % 100);
}

export function hasConflicts(scheduleHash: Record<number, Times[]>, newSections: Section[]): boolean {
     return newSections.some(section => 
        section.times.some(time => 
            time.day.some(day =>
                scheduleHash[day].some(existingTimes => 
                    existingTimes.start < time.end &&
                    time.start < existingTimes.end
                )
            )
        )
    )
}

function recLabConflicts(rec: Times, lab: Times) {
    const dayOverlap: boolean = rec.day.some(d => lab.day.includes(d))
    return dayOverlap && (rec.start < lab.end && lab.start < rec.end);
}

// Index of the rec and lab taken with a lecture; NONE when the lecture has none.
const NONE = -1;

interface RecLabIndex {
    rec: number;
    lab: number;
}

// Every rec/lab pairing for one lecture, as indexes into its recs and labs lists.
// Each lab is its own option, and a rec/lab pair that conflicts is left out.
function generateRecLabCombo(recs: Section[], labs: Section[]): RecLabIndex[] {
    // no recs or labs
    if (recs.length === 0 && labs.length === 0) return [{ rec: NONE, lab: NONE }];

    // only recs
    if (labs.length === 0) return recs.map((_, rec) => ({ rec, lab: NONE }));

    // only labs
    if (recs.length === 0) return labs.map((_, lab) => ({ rec: NONE, lab }));

    // recs and labs
    const combos: RecLabIndex[] = [];
    recs.forEach((recSec, rec) => {
        labs.forEach((labSec, lab) => {
            if (!recLabConflicts(recSec.times[0], labSec.times[0])) combos.push({ rec, lab });
        })
    })
    return combos;
}

interface ScheduledCourseIndex {
    course: number;
    lec: number;
    rec: number;
    lab: number;
}

// The sections one index entry points at: its lecture, plus its rec and lab if it has them.
function sectionsOf(courses: SelectedCourse[], index: ScheduledCourseIndex): Section[] {
    const list = courses[index.course].sections!;
    const lecture = list.lectures[index.lec];
    const key = lecture.customFields.associatedClass;

    const sections = [lecture];
    if (index.rec !== NONE) sections.push(list.recs[key][index.rec]);
    if (index.lab !== NONE) sections.push(list.labs[key][index.lab]);
    return sections;
}

function buildSchedule(courses: SelectedCourse[], current: ScheduledCourseIndex[]): Schedule {
    return {
        courses: current.map((index): ScheduledCourse => ({
            course: courses[index.course].course,
            sections: sectionsOf(courses, index),
        })),
    };
}

export function generateSchedules(
    courses: SelectedCourse[],
    coursesPerSem: number,
): Schedule[] {
    const schedules: Schedule[] = [];

    function recurse(
        schedules: Schedule[],
        current: ScheduledCourseIndex[],
        idx: number,
    ) {
        if (current.length >= coursesPerSem) { // complete schedule
            schedules.push(buildSchedule(courses, current))
            return;
        }
        if (idx >= courses.length) return; // if somehow not enough courses left

        if (
            courses[idx].priority !== 10 &&                                   // option to skip if not 10
            (coursesPerSem - current.length <= courses.length - (idx + 1))    // enough courses left after skipping
        ) {
            recurse(schedules, current, idx + 1);
        }

        // choose to not skip
        const currentSections = courses[idx].sections;

        // schedule hash for better conflict checks
        const scheduleHash: Record<number, Times[]> = {1: [], 2: [], 3: [], 4: [], 5: [], 6: [], 7: []};
        current.forEach(index => {
            sectionsOf(courses, index).forEach(sec => {
                sec.times.forEach(time => {
                    time.day.forEach(day => {
                        scheduleHash[day].push(time)
                    })
                })
            })
        })

        // loops through possible lectures
        currentSections?.lectures.forEach((lecture, lec) => {
            const recs = currentSections.recs[lecture.customFields.associatedClass] ?? []
            const labs = currentSections.labs[lecture.customFields.associatedClass] ?? []

            // recurse possible scheduledCourses
            generateRecLabCombo(recs, labs).forEach(({ rec, lab }) => {
                const index: ScheduledCourseIndex = { course: idx, lec, rec, lab };
                if (hasConflicts(scheduleHash, sectionsOf(courses, index))) return;

                recurse(schedules, [...current, index], idx + 1);
            })
        });
    }

    recurse(schedules, [], 0)
    return schedules;
}


// How much one extra day on campus counts against a schedule, in the same units as
// getGaps (minutes). At 120, coming in one more day is as bad as two more hours of gaps.
export const DAY_PENALTY = 120;

// Number of different days a schedule has classes on.
export function getDaysUsed(schedule: Schedule): number {
    const days = new Set<number>();
    for (const { sections } of schedule.courses) {
        for (const section of sections) {
            for (const time of section.times) {
                for (const day of time.day) days.add(day);
            }
        }
    }
    return days.size;
}

// Penalty for a schedule spread over more days: DAY_PENALTY minutes for each day it
// uses. Add it to getGaps to rank schedules that fit into fewer days higher.
export function getSpreadPenalty(schedule: Schedule, perDay: number = DAY_PENALTY): number {
    return getDaysUsed(schedule) * perDay;
}

// Sum of the priorities of the courses in a schedule, looked up by course id.
export function getTotalPriority(schedule: Schedule, priorities: Record<string, number>): number {
    return schedule.courses.reduce((sum, { course }) => sum + (priorities[course.id] ?? 0), 0);
}

// Orders by total priority, highest first. Meant to be applied after ordering by gaps
// (and the spread penalty): the sort is stable, so schedules with the same total keep
// that earlier order among themselves.
export function orderByPriority<T>(items: T[], priorityOf: (item: T) => number): T[] {
    return [...items].sort((a, b) => priorityOf(b) - priorityOf(a));
}

// Total minutes of free time between classes, summed over every day. Time before the
// first class and after the last class of a day doesn't count.
export function getGaps(schedule: Schedule): number {
    // Meetings grouped by day as [start, end] in minutes. Days are 0–7, so 8 slots
    // cover both 0-based and 1-based numbering.
    const days: [number, number][][] = Array.from({ length: 8 }, () => []);
    for (const { sections } of schedule.courses) {
        for (const section of sections) {
            for (const time of section.times) {
                const start = toMinutes(time.start);
                const end = toMinutes(time.end);
                for (const day of time.day) days[day].push([start, end]);
            }
        }
    }

    let total = 0;
    for (const meetings of days) {
        if (meetings.length < 2) continue;
        meetings.sort((a, b) => a[0] - b[0]);
        // Latest end so far, so a meeting that overlaps or sits inside another adds no gap.
        let lastEnd = meetings[0][1];
        for (let i = 1; i < meetings.length; i++) {
            const [start, end] = meetings[i];
            if (start > lastEnd) total += start - lastEnd;
            if (end > lastEnd) lastEnd = end;
        }
    }
    return total;
}