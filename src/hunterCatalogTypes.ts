export interface Term {
    id: string;            // "1269"
    displayName: string;   // "2026 Fall Term"
    startDate: string;     // "2026-08-28"
    endDate: string;       // "2026-12-21"
    year: string;          // "2026"
    public: boolean;
}

export interface CatalogConfig {
    school: string;          // "htr01"
    catalogId: string;       // "TKrb16WqUYMgUVoEqK2D"
    catalogName: string;     // "2026-2027 Undergraduate Catalog ..."
    effectiveDate: string;   // "2026-08-28"
    coursesFilters: unknown; // filter body for the POST
    terms: Term[];
}

export interface Course {
    id: string;
    courseGroupId: string;
    institutionId: string;
    courseName: string;
    description: string;
}

export interface CourseList {
    listLength: number;
    courses: Course[];
}

export interface Times {
    start: number;
    end: number;
    day: number[];
    classroom: string;
}

export interface Section {
    sectionNumber: string;
    sectionType: string;
    status: string;
    customFields: {
        associatedClass: string;
    }
    professors: string[];
    times: Times[];
}

export interface Professor {
    _id: string;
    id: string;
    firstName: string;
    lastName: string;
}

export interface SectionList {
    lectures: Section[];
    recs: Record<string, Section[]>; // for recitations
    labs: Record<string, Section[]>; // for labs
    professor: Record<string, Professor>; // keyed by the ids in Section.professors
}

// One course in a schedule, with the sections chosen for it
// (a lecture, plus a recitation and/or lab when its class has them).
export interface ScheduledCourse {
    course: Course;
    sections: Section[];
}

export interface Schedule {
    courses: ScheduledCourse[];
}