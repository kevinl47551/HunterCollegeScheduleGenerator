import * as cheerio from "cheerio";
import { parse } from "devalue";

import type { Term, CatalogConfig, Course, CourseList, Section, SectionList } from './hunterCatalogTypes'

const CATALOG_PAGE = "/catalog/courses?page=1&cq=";

// Nuxt-specific wrapper types. devalue doesn't know these, so tell it how to handle them.
const NUXT_REVIVERS: Record<string, (value: any) => any> = {
  Reactive: (v) => v,
  ShallowReactive: (v) => v,
  Ref: (v) => v,
  ShallowRef: (v) => v,
  EmptyRef: () => undefined,
  EmptyShallowRef: () => undefined,
  NuxtError: (v) => v,
  Island: (v) => v,
};

interface NuxtSettings {
    school: string;
    activeCatalog: string;
    catalogDisplayName: string;
    effectiveDatesRange: { effectiveStartDate: string };
    coursesFilters: unknown;
}

interface NuxtData {
    pinia: { 
        settings: NuxtSettings; 
        terms: {
            terms: Term[];
            allTerms: Term[];
            currentTerm: Term | null;
        };
    }; 
}

export async function getCatalogConfig(): Promise<CatalogConfig> {
    const html = await (await fetch(CATALOG_PAGE)).text();

    const doc = cheerio.load(html);
    const script = doc("script#__NUXT_DATA__");
    if (script.length === 0) throw new Error("__NUXT_DATA__ not found");

    // just in case you need buildid in the future
    // const dataSrc = script.attr("data-src");
    // if (!dataSrc) throw new Error("data-src not found");
    // const buildId = new URL(dataSrc).searchParams.get("_b");
    // if (!buildId) throw new Error("buildId (_b) not found");

    const data = parse(script.text(), NUXT_REVIVERS) as NuxtData;
    const s = data.pinia.settings;

    return {
        school: s.school,                                    // "htr01"
        catalogId: s.activeCatalog,                          // "TKrb16WqUYMgUVoEqK2D"
        catalogName: s.catalogDisplayName,                   // "2026-2027 Undergraduate Catalog ..."
        effectiveDate: s.effectiveDatesRange.effectiveStartDate,  // "2026-08-28"
        coursesFilters: s.coursesFilters,                    // filter body for the POST
        terms: data.pinia.terms.terms.map(t => ({     // the 2 terms: 1272, 1269
            id: t.id,
            displayName: t.displayName,
            startDate: t.startDate,
            endDate: t.endDate,
            year: t.year,
            public: t.public,
        }))
    };
}


export function toCourse(data: any): Course {
  return {
    id: data._id,                         // "1209861-2024-08-28"
    courseGroupId: data.courseGroupId,    // "1209861"
    institutionId: data.institutionId,    // "120986"
    courseName: data.globalCourseTitle,   // "ACCP 47600 - Computer Accounting Systems (3 cr)"
    description: data.description ?? "",
  };
}

export async function fetchCourses(cfg: CatalogConfig, courseName: string, page: number): Promise<CourseList> {
    const COLUMNS = [
    "code",
    "subjectCode",
    "courseNumber",
    "longName",
    "name",
    "description",
    "credits",
    "career",
    "departments",
    "requirementDesignation",
    "courseGroupId",
    "customFields.catalogAttributes",
    "institutionId",
    ].join(",");

    const params = new URLSearchParams({
    catalogId: cfg.catalogId,
    effectiveDatesRange: `${cfg.effectiveDate},${cfg.effectiveDate}`,
    skip: page.toString(), limit: "200", orderBy: "subjectCode",
    formatDependents: "false", ignoreEffectiveDating: "false", ignoreTotalCount: "false",
    columns: COLUMNS,
    });

    const res = await fetch(
        `/coursedog/api/v1/cm/${cfg.school}/courses/search/${encodeURIComponent(courseName)}?${params}`,
        {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Requested-With": "catalog",
            },
            body: JSON.stringify({ condition: "AND", filters: [cfg.coursesFilters] }),
        }
    );

    if (!res.ok) throw new Error(`Request failed: ${res.status}`);
    const json = await res.json();

    return {
        listLength: json.listLength,
        courses: json.data.map(toCourse),
    }
}

export function parseSections(data: any): SectionList {
    const LECTURE = "Lecture"
    const LAB = "Laboratory"
    const REC = "Recitation"

    let lectures: Section[] = [];
    let recs: Record<string, Section[]> = {};
    let labs: Record<string, Section[]> = {};

    (data.sections as Section[]).forEach(section => {
        if (section.status !== "Active") return;
        if (section.sectionType === LECTURE) {
            lectures.push(section);
        }
        else if (section.sectionType === REC) {
            const associated = section.customFields.associatedClass
            if (!recs[associated]) recs[associated] = [section];
            else recs[associated].push(section);
        }
        else if (section.sectionType === LAB) {
            const associated = section.customFields.associatedClass
            if (!labs[associated]) labs[associated] = [section];
            else labs[associated].push(section);
        }
    });

    return {
        lectures: lectures,
        recs: recs,
        labs: labs, 
        professor: data.professors ?? {},
    }
}

export async function fetchSections(cfg: CatalogConfig, course: Course, term: Term): Promise<SectionList> {
    const params = new URLSearchParams({
        includeRelatedData: "true",
        returnFields: [
            "sectionNumber",
            "sectionType",
            "registrationMode",
            "status",
            "customFields.associatedClass",
            "professors",
            "times",
            "instructionMode",
            "enrollment",
            "maxEnrollment",
            "startDate",
            "endDate",
        ].join(","),
        courseIds: `${course.id},${course.institutionId}`
    })

    const res = await fetch(
        `/coursedog/api/v1/ca/${cfg.school}/sections/${term.id}/${course.courseGroupId}?${params}`,
        {
            method: "GET",
            headers: {
                "Content-Type": "application/json",
                "X-Requested-With": "catalog",
            },
        }
    )

    if (!res.ok) throw new Error(`Request failed: ${res.status}`);
    const json = await res.json();
    return parseSections(json);
}