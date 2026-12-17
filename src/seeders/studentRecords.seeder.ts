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
import { ensureSubjectsExist, SUBJECT_SEEDS } from "./subjects.seeder.js";
import { replaceEnrollmentRecordForSchoolYear, runIfDirectCli, sql } from "./utils.js";

export interface StudentRecordSeedSubject {
    name: string;
    code: string;
    unit: number;
    q1: number;
    q2: number;
    q3: number;
    q4: number | null;
}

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

function buildSubjects(baseScore: number, numQuarters: 3 | 4, offset: number): StudentRecordSeedSubject[] {
    return CORE_SUBJECT_CODES.map((code, idx) => {
        const subj = SUBJECT_SEEDS[idx]!;
        const shift = ((offset + idx) % 5) - 2;
        const clamp = (val: number) => Math.max(75, Math.min(99, val));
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
}

/**
 * Historical academic records linked directly to:
 *  - `SAMPLE_STUDENTS[0..11]` from `students.seeder.ts` (LRN `123456789001`..`123456789012`)
 *  - `CLASSROOM_SEEDS` from `classrooms.seeder.ts`
 *  - `FACULTY_SEEDS` advisers from `faculties.seeder.ts`
 *  - `SUBJECT_SEEDS` subjects from `subjects.seeder.ts`
 * Spans both 3-quarter (SY 2024–2025) and 4-quarter (SY 2025–2026) periods.
 */
export const STUDENT_RECORD_PLANS: readonly LinkedStudentRecordPlan[] = [
    {
        lrn: SAMPLE_STUDENTS[0]!.lrn, // Alex Garcia
        records: [
            {
                startYear: "2024",
                endYear: "2025",
                numQuarters: 3,
                classroomIdx: 0, // Section A - G7
                adviserIdx: 0,   // Juan M. Dela Cruz
                dateEnrolled: "2024-07-15",
                subjects: buildSubjects(89, 3, 1),
            },
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                classroomIdx: 2, // Section C - G8
                adviserIdx: 2,   // Carlos R. Reyes Jr.
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(91, 4, 2),
            },
        ],
    },
    {
        lrn: SAMPLE_STUDENTS[1]!.lrn, // Beatriz Mercado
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
                subjects: buildSubjects(94, 4, 4),
            },
        ],
    },
    {
        lrn: SAMPLE_STUDENTS[2]!.lrn, // Carlo Mendoza
        records: [
            {
                startYear: "2024",
                endYear: "2025",
                numQuarters: 3,
                classroomIdx: 1, // Section B - G7
                adviserIdx: 1,   // Maria L. Santos
                dateEnrolled: "2024-07-15",
                subjects: buildSubjects(84, 3, 2),
            },
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                classroomIdx: 3, // Section D - G8
                adviserIdx: 3,   // Ana P. Gonzales
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(86, 4, 1),
            },
        ],
    },
    {
        lrn: SAMPLE_STUDENTS[3]!.lrn, // Diana Lorenzo
        records: [
            {
                startYear: "2024",
                endYear: "2025",
                numQuarters: 3,
                classroomIdx: 2,
                adviserIdx: 2,
                dateEnrolled: "2024-07-15",
                subjects: buildSubjects(90, 3, 4),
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
        lrn: SAMPLE_STUDENTS[4]!.lrn, // Eduardo Silva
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
        lrn: SAMPLE_STUDENTS[5]!.lrn, // Francesca Cruz
        records: [
            {
                startYear: "2024",
                endYear: "2025",
                numQuarters: 3,
                classroomIdx: 4,
                adviserIdx: 4,
                dateEnrolled: "2024-07-15",
                subjects: buildSubjects(93, 3, 1),
            },
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                classroomIdx: 6, // Section G - G10
                adviserIdx: 6,   // Miguel D. Angeles III
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(95, 4, 0),
            },
        ],
    },
    {
        lrn: SAMPLE_STUDENTS[6]!.lrn, // Gabriel Torres II
        records: [
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                classroomIdx: 0,
                adviserIdx: 0,
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(85, 4, 3),
            },
        ],
    },
    {
        lrn: SAMPLE_STUDENTS[7]!.lrn, // Hannah Aguilar
        records: [
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                classroomIdx: 1,
                adviserIdx: 1,
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(91, 4, 4),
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
        lrn: SAMPLE_STUDENTS[11]!.lrn, // Nicole Castillo
        records: [
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                classroomIdx: 7, // Section H - G10
                adviserIdx: 7,   // Rosa C. Lopez
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(92, 4, 4),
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
        const subjectIdByCode = await ensureSubjectsExist(connection, CORE_SUBJECT_CODES);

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

                for (const subj of rec.subjects) {
                    const subjectId = subjectIdByCode.get(subj.code);
                    if (subjectId) {
                        await connection.execute(
                            "INSERT INTO enrollment_details(enrollmentId, subjectId) VALUES(?,?)",
                            [enrollmentId, subjectId]
                        );
                    }

                    await connection.execute(
                        `INSERT INTO student_academic_record_subjects(recordId, subjectName, subjectCode, q1, q2, q3, q4)
                         VALUES(?,?,?,?,?,?,?)`,
                        sql(recordId, subj.name, subj.code, subj.q1, subj.q2, subj.q3, subj.q4)
                    );
                }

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
