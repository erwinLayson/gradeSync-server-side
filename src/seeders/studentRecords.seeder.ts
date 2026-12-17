import dotenv from "dotenv";
dotenv.config();

const isProduction = process.env.NODE_ENV === "production";
const envPath = isProduction ? ".env" : ".env.example";
dotenv.config({ path: envPath, override: true });

import type { PoolConnection, ResultSetHeader } from "mysql2/promise";
import { getDBPoolConnection } from "../config/database.js";
import { CLASSROOM_SEEDS, findOrCreateClassroom } from "./classrooms.seeder.js";
import { FACULTY_SEEDS, formatFacultyName } from "./faculties.seeder.js";
import { findOrCreateSchoolYear } from "./schoolYears.seeder.js";
import { ensureSampleStudentsSeeded, SAMPLE_STUDENTS } from "./students.seeder.js";
import {
    buildMapehRecordSubject,
    ensureMapehComponentsExist,
    ensureSubjectsExist,
    MAPEH_SUBJECT_CODE,
    SUBJECT_SEEDS,
} from "./subjects.seeder.js";
import {
    replaceEnrollmentRecordForSchoolYear,
    runIfDirectCli,
    seedFrozenRecordSubjects,
    sql,
    type FrozenRecordSubjectSeed,
} from "./utils.js";

export type StudentRecordSeedSubject = FrozenRecordSubjectSeed;

export interface StudentRecordYearEntry {
    startYear: string;
    endYear: string;
    numQuarters: 3 | 4;
    classroomIdx: number;
    adviserIdx: number;
    dateEnrolled: string;
    subjects: StudentRecordSeedSubject[];
}

export interface LinkedStudentRecordPlan {
    lrn: string;
    records: StudentRecordYearEntry[];
}

const CORE_SUBJECT_CODES = SUBJECT_SEEDS.slice(0, 5).map((s) => s.code);
const RECORD_SUBJECT_CODES = [...CORE_SUBJECT_CODES, MAPEH_SUBJECT_CODE];

function buildSubjects(
    baseScore: number,
    numQuarters: 3 | 4,
    offset: number,
    options?: { includeMapeh?: boolean }
): StudentRecordSeedSubject[] {
    const clamp = (val: number) => Math.max(75, Math.min(99, val));
    const subjects: StudentRecordSeedSubject[] = CORE_SUBJECT_CODES.map((code, idx) => {
        const subj = SUBJECT_SEEDS[idx]!;
        const shift = ((offset + idx) % 5) - 2;
        return {
            name: subj.name,
            code,
            unit: subj.unit,
            q1: clamp(baseScore + shift),
            q2: clamp(baseScore + shift + 1),
            q3: clamp(baseScore + shift + 2),
            q4: numQuarters === 4 ? clamp(baseScore + shift + 3) : null,
        };
    });

    if (options?.includeMapeh) {
        subjects.push(buildMapehRecordSubject(baseScore, numQuarters, offset));
    }

    return subjects;
}

/**
 * Historical academic records linked directly to:
 *  - `SAMPLE_STUDENTS[0..11]` from `students.seeder.ts` (LRN `123456789001`..`123456789012`)
 *  - `CLASSROOM_SEEDS` from `classrooms.seeder.ts`
 *  - `FACULTY_SEEDS` advisers from `faculties.seeder.ts`
 *  - `SUBJECT_SEEDS` + `MAPEH_COMPONENT_SEEDS` from `subjects.seeder.ts`
 * Spans mixed 3-quarter (SY 2024–2025) and 4-quarter (SY 2023–2024 / 2025–2026) periods,
 * with selected records containing composite MAPEH sub-component grades (`Music`, `Arts`, `PE`, `Health`).
 */
export const STUDENT_RECORD_PLANS: readonly LinkedStudentRecordPlan[] = [
    {
        lrn: SAMPLE_STUDENTS[0]!.lrn, // Alex Garcia — mixed 3Q + 4Q with MAPEH subcomponents in both years
        records: [
            {
                startYear: "2024",
                endYear: "2025",
                numQuarters: 3,
                classroomIdx: 0, // Section A - G7
                adviserIdx: 0,   // Juan M. Dela Cruz
                dateEnrolled: "2024-07-15",
                subjects: buildSubjects(89, 3, 1, { includeMapeh: true }),
            },
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                classroomIdx: 2, // Section C - G8
                adviserIdx: 2,   // Carlos R. Reyes Jr.
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(91, 4, 2, { includeMapeh: true }),
            },
        ],
    },
    {
        lrn: SAMPLE_STUDENTS[1]!.lrn, // Beatriz Mercado — mixed 3Q (flat) + 4Q (with MAPEH subcomponents)
        records: [
            {
                startYear: "2024",
                endYear: "2025",
                numQuarters: 3,
                classroomIdx: 0,
                adviserIdx: 0,
                dateEnrolled: "2024-07-15",
                subjects: buildSubjects(92, 3, 3),
            },
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                classroomIdx: 2,
                adviserIdx: 2,
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(94, 4, 4, { includeMapeh: true }),
            },
        ],
    },
    {
        lrn: SAMPLE_STUDENTS[2]!.lrn, // Carlo Mendoza — mixed 3Q + 4Q with MAPEH subcomponents in both years
        records: [
            {
                startYear: "2024",
                endYear: "2025",
                numQuarters: 3,
                classroomIdx: 1, // Section B - G7
                adviserIdx: 1,   // Maria L. Santos
                dateEnrolled: "2024-07-15",
                subjects: buildSubjects(84, 3, 2, { includeMapeh: true }),
            },
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                classroomIdx: 3, // Section D - G8
                adviserIdx: 3,   // Ana P. Gonzales
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(86, 4, 1, { includeMapeh: true }),
            },
        ],
    },
    {
        lrn: SAMPLE_STUDENTS[3]!.lrn, // Diana Lorenzo — mixed 3Q (with MAPEH subcomponents) + 4Q (flat)
        records: [
            {
                startYear: "2024",
                endYear: "2025",
                numQuarters: 3,
                classroomIdx: 2,
                adviserIdx: 2,
                dateEnrolled: "2024-07-15",
                subjects: buildSubjects(90, 3, 4, { includeMapeh: true }),
            },
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                classroomIdx: 4, // Section E - G9
                adviserIdx: 4,   // Pedro S. Ramos
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(91, 4, 3),
            },
        ],
    },
    {
        lrn: SAMPLE_STUDENTS[4]!.lrn, // Eduardo Silva — mixed 3Q + 4Q (flat baseline)
        records: [
            {
                startYear: "2024",
                endYear: "2025",
                numQuarters: 3,
                classroomIdx: 2,
                adviserIdx: 2,
                dateEnrolled: "2024-07-15",
                subjects: buildSubjects(87, 3, 0),
            },
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                classroomIdx: 4,
                adviserIdx: 4,
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(88, 4, 2),
            },
        ],
    },
    {
        lrn: SAMPLE_STUDENTS[5]!.lrn, // Francesca Cruz — mixed 3Q + 4Q with MAPEH subcomponents
        records: [
            {
                startYear: "2024",
                endYear: "2025",
                numQuarters: 3,
                classroomIdx: 4,
                adviserIdx: 4,
                dateEnrolled: "2024-07-15",
                subjects: buildSubjects(93, 3, 1, { includeMapeh: true }),
            },
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                classroomIdx: 6, // Section G - G10
                adviserIdx: 6,   // Miguel D. Angeles III
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(95, 4, 0, { includeMapeh: true }),
            },
        ],
    },
    {
        lrn: SAMPLE_STUDENTS[6]!.lrn, // Gabriel Torres II — mixed 3Q + 4Q with MAPEH subcomponents
        records: [
            {
                startYear: "2024",
                endYear: "2025",
                numQuarters: 3,
                classroomIdx: 0,
                adviserIdx: 0,
                dateEnrolled: "2024-07-15",
                subjects: buildSubjects(84, 3, 2, { includeMapeh: true }),
            },
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                classroomIdx: 2,
                adviserIdx: 2,
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(85, 4, 3, { includeMapeh: true }),
            },
        ],
    },
    {
        lrn: SAMPLE_STUDENTS[7]!.lrn, // Hannah Aguilar — 3-year 4Q -> 3Q -> 4Q mix with MAPEH subcomponents
        records: [
            {
                startYear: "2023",
                endYear: "2024",
                numQuarters: 4,
                classroomIdx: 1, // Section B - G7
                adviserIdx: 1,
                dateEnrolled: "2023-07-10",
                subjects: buildSubjects(89, 4, 2, { includeMapeh: true }),
            },
            {
                startYear: "2024",
                endYear: "2025",
                numQuarters: 3,
                classroomIdx: 3, // Section D - G8
                adviserIdx: 3,
                dateEnrolled: "2024-07-15",
                subjects: buildSubjects(90, 3, 3, { includeMapeh: true }),
            },
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                classroomIdx: 5, // Section F - G9
                adviserIdx: 5,
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(91, 4, 4, { includeMapeh: true }),
            },
        ],
    },
    {
        lrn: SAMPLE_STUDENTS[8]!.lrn, // Ivan Delos Santos
        records: [
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                classroomIdx: 2,
                adviserIdx: 2,
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(83, 4, 1),
            },
        ],
    },
    {
        lrn: SAMPLE_STUDENTS[9]!.lrn, // Jasmine Romero
        records: [
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                classroomIdx: 4,
                adviserIdx: 4,
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(89, 4, 2),
            },
        ],
    },
    {
        lrn: SAMPLE_STUDENTS[10]!.lrn, // Christian Bautista
        records: [
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                classroomIdx: 6,
                adviserIdx: 6,
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(88, 4, 3),
            },
        ],
    },
    {
        lrn: SAMPLE_STUDENTS[11]!.lrn, // Nicole Castillo — 4Q with MAPEH subcomponents
        records: [
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                classroomIdx: 7, // Section H - G10
                adviserIdx: 7,   // Rosa C. Lopez
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(92, 4, 4, { includeMapeh: true }),
            },
        ],
    },
];

/**
 * Ensures the linked students, classrooms, subjects, and school years exist,
 * then seeds 18 complete historical `student_academic_records` across 12 students.
 */
export async function seedStudentsAndRecords(
    existingConn?: PoolConnection
): Promise<{ studentsProcessed: number; recordsCreated: number }> {
    const pool = getDBPoolConnection();
    const connection = existingConn ?? (await pool.getConnection());
    const ownsConnection = !existingConn;

    try {
        if (ownsConnection) {
            await connection.beginTransaction();
        }

        const linkedStudents = SAMPLE_STUDENTS.slice(0, STUDENT_RECORD_PLANS.length);
        console.log(
            `Seeding historical academic records for ${linkedStudents.length} students from students.seeder...`
        );

        const { studentIdByLrn } = await ensureSampleStudentsSeeded(connection, linkedStudents);
        const subjectIdByCode = await ensureSubjectsExist(connection, RECORD_SUBJECT_CODES);
        const mapehSubjectId = subjectIdByCode.get(MAPEH_SUBJECT_CODE)!;
        const componentByCode = await ensureMapehComponentsExist(connection, mapehSubjectId);

        let studentsProcessed = 0;
        let recordsCreated = 0;

        for (const plan of STUDENT_RECORD_PLANS) {
            const studentId = studentIdByLrn.get(plan.lrn);
            if (!studentId) {
                throw new Error(`Missing seeded studentId for LRN ${plan.lrn}`);
            }
            studentsProcessed += 1;

            for (const rec of plan.records) {
                const classroom = CLASSROOM_SEEDS[rec.classroomIdx]!;
                const adviserName = formatFacultyName(FACULTY_SEEDS[rec.adviserIdx]!);
                const schoolYearId = await findOrCreateSchoolYear(connection, rec.startYear, rec.endYear, {
                    isActive: 0,
                    status: "completed",
                    numQuarters: rec.numQuarters,
                    currentQuarter: rec.numQuarters,
                });
                const classId = await findOrCreateClassroom(connection, classroom.section, classroom.gradeLevel);

                await replaceEnrollmentRecordForSchoolYear(connection, studentId, schoolYearId);

                const [enRes] = await connection.execute<ResultSetHeader>(
                    "INSERT INTO enrollments(dateEnrolled, classId, schoolYearId, studentId, status) VALUES(?,?,?,?,'completed')",
                    sql(rec.dateEnrolled, classId, schoolYearId, studentId)
                );
                const enrollmentId = enRes.insertId;

                const [recRes] = await connection.execute<ResultSetHeader>(
                    `INSERT INTO student_academic_records(enrollmentId, classSection, classGradeLevel, adviserName, numQuarters)
                     VALUES(?,?,?,?,?)`,
                    sql(enrollmentId, classroom.section, classroom.gradeLevel, adviserName, rec.numQuarters)
                );
                const recordId = recRes.insertId;

                await seedFrozenRecordSubjects(connection, {
                    recordId,
                    enrollmentId,
                    subjects: rec.subjects,
                    subjectIdByCode,
                    componentByCode,
                });

                for (let q = 1; q <= rec.numQuarters; q += 1) {
                    await connection.execute(
                        `INSERT INTO student_academic_record_quarters(recordId, quarter, status, submittedAt)
                         VALUES(?,?,'submitted',?)
                         ON DUPLICATE KEY UPDATE status = 'submitted'`,
                        sql(recordId, q, `${rec.endYear}-03-28 10:00:00`)
                    );
                }

                recordsCreated += 1;
            }
        }

        if (ownsConnection) {
            await connection.commit();
        }

        console.log(`  ✓ Linked students verified: ${studentsProcessed}`);
        console.log(`  ✓ Student academic records seeded: ${recordsCreated}`);
        return { studentsProcessed, recordsCreated };
    } catch (err) {
        if (ownsConnection) {
            await connection.rollback();
        }
        console.error("Failed to seed student records:", err);
        throw err;
    } finally {
        if (ownsConnection) {
            connection.release();
        }
    }
}

runIfDirectCli(import.meta.url, "studentRecords.seeder", seedStudentsAndRecords);
