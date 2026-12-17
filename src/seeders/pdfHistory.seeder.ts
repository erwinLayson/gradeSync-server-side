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
import {
    buildMapehRecordSubject,
    ensureMapehComponentsExist,
    ensureSubjectsExist,
    MAPEH_SUBJECT_CODE,
    SUBJECT_SEEDS,
} from "./subjects.seeder.js";
import {
    hashDefaultPassword,
    replaceEnrollmentRecordForSchoolYear,
    runIfDirectCli,
    seedFrozenRecordSubjects,
    sql,
    upsertStudentAccountAndProfile,
    type FrozenRecordSubjectSeed,
} from "./utils.js";

export const PDF_TEST_STUDENT = {
    lrn: "123456789999",
    email: "pdf.test@student.edu",
    firstname: "PDF",
    middlename: "Test",
    lastname: "Student",
    suffix: null as string | null,
    birthdate: "2007-02-14",
    sex: "Male" as const,
    birthplace: "Manila",
    permanentAddress: "123 Rizal Ave, Santa Cruz, Manila",
    religion: "Roman Catholic",
    contactNumber: "0917-555-0199",
    guardianName: "Vicente Student",
    guardianRelation: "Father",
    guardianContact: "0917-555-0198",
    guardianOccupation: "Government Employee",
};

const PDF_SUBJECT_CODES = [...SUBJECT_SEEDS.slice(0, 5).map((s) => s.code), MAPEH_SUBJECT_CODE];

function subjectName(code: string): string {
    return SUBJECT_SEEDS.find((s) => s.code === code)!.name;
}

export const PDF_HISTORY_YEARS: {
    startYear: string;
    endYear: string;
    classroomIdx: number;
    adviserIdx: number;
    dateEnrolled: string;
    subjects: FrozenRecordSubjectSeed[];
}[] = [
    {
        startYear: "2019",
        endYear: "2020",
        classroomIdx: 0, // Section A - G7
        adviserIdx: 1,   // Maria L. Santos
        dateEnrolled: "2019-06-10",
        subjects: [
            { name: subjectName("MATH101"), code: "MATH101", q1: 90, q2: 92, q3: 88, q4: 94 },
            { name: subjectName("ENG101"), code: "ENG101", q1: 85, q2: 87, q3: 90, q4: 88 },
            { name: subjectName("FIL101"), code: "FIL101", q1: 80, q2: 82, q3: 85, q4: 83 },
            buildMapehRecordSubject(88, 4, 1),
        ],
    },
    {
        startYear: "2020",
        endYear: "2021",
        classroomIdx: 2, // Section C - G8
        adviserIdx: 2,   // Carlos R. Reyes Jr.
        dateEnrolled: "2020-06-10",
        subjects: [
            { name: subjectName("SCI101"), code: "SCI101", q1: 88, q2: 90, q3: 86, q4: 92 },
            { name: subjectName("ENG101"), code: "ENG101", q1: 91, q2: 93, q3: 89, q4: 95 },
            { name: subjectName("FIL101"), code: "FIL101", q1: 72, q2: 74, q3: 71, q4: 73 },
        ],
    },
    {
        startYear: "2021",
        endYear: "2022",
        classroomIdx: 4, // Section E - G9
        adviserIdx: 3,   // Ana P. Gonzales
        dateEnrolled: "2021-06-10",
        subjects: [
            { name: subjectName("MATH101"), code: "MATH101", q1: 95, q2: 93, q3: 97, q4: 96 },
            { name: subjectName("AP101"), code: "AP101", q1: 86, q2: 88, q3: 90, q4: 87 },
            { name: subjectName("ENG101"), code: "ENG101", q1: 89, q2: 91, q3: 93, q4: 92 },
            buildMapehRecordSubject(91, 4, 3),
        ],
    },
    {
        startYear: "2022",
        endYear: "2023",
        classroomIdx: 6, // Section G - G10
        adviserIdx: 4,   // Pedro S. Ramos
        dateEnrolled: "2022-06-10",
        subjects: [
            { name: subjectName("SCI101"), code: "SCI101", q1: 92, q2: 94, q3: 90, q4: 96 },
            { name: subjectName("MATH101"), code: "MATH101", q1: 88, q2: 85, q3: 90, q4: 87 },
            { name: subjectName("FIL101"), code: "FIL101", q1: 78, q2: 80, q3: 82, q4: 79 },
        ],
    },
];

/**
 * Seeds or refreshes the dedicated 4-year SF10 / Form 137 transcript fixture student,
 * linked to `CLASSROOM_SEEDS`, `FACULTY_SEEDS`, `SUBJECT_SEEDS`, and `SCHOOL_YEAR_SEEDS`.
 */
export async function seedPdfHistory(
    existingConn?: PoolConnection
): Promise<{ studentId: number; enrollmentsCount: number }> {
    const pool = getDBPoolConnection();
    const connection = existingConn ?? (await pool.getConnection());
    const ownsConnection = !existingConn;

    try {
        if (ownsConnection) {
            await connection.beginTransaction();
        }

        console.log("Seeding PDF test student & 4-year academic history for SF10...");
        const hash = await hashDefaultPassword();
        const { studentId } = await upsertStudentAccountAndProfile(connection, PDF_TEST_STUDENT, hash);
        const subjectIdByCode = await ensureSubjectsExist(connection, PDF_SUBJECT_CODES);
        const mapehSubjectId = subjectIdByCode.get(MAPEH_SUBJECT_CODE)!;
        const componentByCode = await ensureMapehComponentsExist(connection, mapehSubjectId);

        let enrollmentsCount = 0;
        for (const year of PDF_HISTORY_YEARS) {
            const classroom = CLASSROOM_SEEDS[year.classroomIdx]!;
            const adviserName = formatFacultyName(FACULTY_SEEDS[year.adviserIdx]!);
            const syId = await findOrCreateSchoolYear(connection, year.startYear, year.endYear, {
                isActive: 0,
                status: "completed",
                numQuarters: 4,
                currentQuarter: 4,
            });
            const classId = await findOrCreateClassroom(connection, classroom.section, classroom.gradeLevel);

            await replaceEnrollmentRecordForSchoolYear(connection, studentId, syId);

            const [enRes] = await connection.execute<ResultSetHeader>(
                "INSERT INTO enrollments(dateEnrolled, classId, schoolYearId, studentId, status) VALUES(?,?,?,?,'completed')",
                sql(year.dateEnrolled, classId, syId, studentId)
            );
            const enrollmentId = enRes.insertId;
            enrollmentsCount += 1;

            const [recRes] = await connection.execute<ResultSetHeader>(
                "INSERT INTO student_academic_records(enrollmentId, classSection, classGradeLevel, adviserName, numQuarters) VALUES(?,?,?,?,4)",
                sql(enrollmentId, classroom.section, classroom.gradeLevel, adviserName)
            );
            const recordId = recRes.insertId;

            await seedFrozenRecordSubjects(connection, {
                recordId,
                enrollmentId,
                subjects: year.subjects,
                subjectIdByCode,
                componentByCode,
            });

            for (let q = 1; q <= 4; q += 1) {
                await connection.execute(
                    `INSERT INTO student_academic_record_quarters(recordId, quarter, status, submittedAt)
                     VALUES(?,?,'submitted',?)
                     ON DUPLICATE KEY UPDATE status = 'submitted'`,
                    sql(recordId, q, `${year.dateEnrolled.slice(0, 4)}-10-25 10:00:00`)
                );
            }
        }

        if (ownsConnection) {
            await connection.commit();
        }

        console.log(`  ✓ PDF test student initialized (studentId=${studentId}, LRN=${PDF_TEST_STUDENT.lrn})`);
        console.log(`  ✓ 4 complete academic years seeded (Grade 7 - 10, SF10 transcript ready)`);
        return { studentId, enrollmentsCount };
    } catch (err) {
        if (ownsConnection) {
            await connection.rollback();
        }
        console.error("Failed to seed PDF test history:", err);
        throw err;
    } finally {
        if (ownsConnection) {
            connection.release();
        }
    }
}

runIfDirectCli(import.meta.url, "pdfHistory.seeder", seedPdfHistory);
