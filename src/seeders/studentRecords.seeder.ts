import dotenv from "dotenv";
dotenv.config();

import type { PoolConnection, ResultSetHeader } from "mysql2/promise";
import { getDBPoolConnection } from "../config/database.js";
import { findOrCreateClassroom } from "./classrooms.seeder.js";
import { findOrCreateSchoolYear } from "./schoolYears.seeder.js";
import { findOrCreateSubject } from "./subjects.seeder.js";
import {
    hashDefaultPassword,
    replaceEnrollmentRecordForSchoolYear,
    runIfDirectCli,
    sql,
    upsertStudentAccountAndProfile,
} from "./utils.js";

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
    section: string;
    gradeLevel: number;
    adviserName: string;
    dateEnrolled: string;
    subjects: StudentRecordSeedSubject[];
}

export interface StudentWithRecordsSeed {
    lrn: string;
    email: string;
    firstname: string;
    middlename: string;
    lastname: string;
    suffix: string | null;
    birthdate: string;
    sex: "Male" | "Female";
    birthplace: string;
    permanentAddress: string;
    religion: string;
    contactNumber: string;
    guardianName: string;
    guardianRelation: string;
    guardianContact: string;
    guardianOccupation: string;
    records: StudentRecordYearEntry[];
}

const CORE_SUBJECTS: readonly { name: string; code: string; unit: number }[] = [
    { name: "Mathematics", code: "MATH101", unit: 3 },
    { name: "English", code: "ENG101", unit: 3 },
    { name: "Science", code: "SCI101", unit: 3 },
    { name: "Filipino", code: "FIL101", unit: 3 },
    { name: "Araling Panlipunan", code: "AP101", unit: 3 },
];

function buildSubjects(baseScore: number, numQuarters: 3 | 4, offset: number): StudentRecordSeedSubject[] {
    return CORE_SUBJECTS.map((subj, idx) => {
        const shift = ((offset + idx) % 5) - 2;
        const clamp = (val: number) => Math.max(75, Math.min(99, val));
        return {
            name: subj.name,
            code: subj.code,
            unit: subj.unit,
            q1: clamp(baseScore + shift),
            q2: clamp(baseScore + shift + 1),
            q3: clamp(baseScore + shift + 2),
            q4: numQuarters === 4 ? clamp(baseScore + shift + 3) : null,
        };
    });
}

/**
 * 12 students with frozen multi-year / multi-grade student academic records
 * spanning both 3-quarter (SY 2024-2025) and 4-quarter (SY 2025-2026) periods.
 */
export const STUDENT_RECORD_SEEDS: readonly StudentWithRecordsSeed[] = [
    {
        lrn: "123457000001",
        email: "rafael.alcantara@student.edu",
        firstname: "Rafael",
        middlename: "M.",
        lastname: "Alcantara",
        suffix: null,
        birthdate: "2012-04-12",
        sex: "Male",
        birthplace: "Manila",
        permanentAddress: "14 Mabini St, Ermita, Manila",
        religion: "Roman Catholic",
        contactNumber: "0917-300-0001",
        guardianName: "Elena Alcantara",
        guardianRelation: "Mother",
        guardianContact: "0917-400-0001",
        guardianOccupation: "Nurse",
        records: [
            {
                startYear: "2024",
                endYear: "2025",
                numQuarters: 3,
                section: "Ruby",
                gradeLevel: 7,
                adviserName: "Maria L. Santos",
                dateEnrolled: "2024-07-15",
                subjects: buildSubjects(89, 3, 1),
            },
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                section: "Emerald",
                gradeLevel: 8,
                adviserName: "Carlos R. Reyes",
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(91, 4, 2),
            },
        ],
    },
    {
        lrn: "123457000002",
        email: "camille.bautista@student.edu",
        firstname: "Camille",
        middlename: "D.",
        lastname: "Bautista",
        suffix: null,
        birthdate: "2012-08-19",
        sex: "Female",
        birthplace: "Quezon City",
        permanentAddress: "28 Katipunan Ave, Quezon City",
        religion: "Roman Catholic",
        contactNumber: "0917-300-0002",
        guardianName: "Marco Bautista",
        guardianRelation: "Father",
        guardianContact: "0917-400-0002",
        guardianOccupation: "Accountant",
        records: [
            {
                startYear: "2024",
                endYear: "2025",
                numQuarters: 3,
                section: "Ruby",
                gradeLevel: 7,
                adviserName: "Maria L. Santos",
                dateEnrolled: "2024-07-15",
                subjects: buildSubjects(92, 3, 3),
            },
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                section: "Emerald",
                gradeLevel: 8,
                adviserName: "Carlos R. Reyes",
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(94, 4, 4),
            },
        ],
    },
    {
        lrn: "123457000003",
        email: "gabriel.cruz@student.edu",
        firstname: "Gabriel",
        middlename: "P.",
        lastname: "Cruz",
        suffix: null,
        birthdate: "2012-11-03",
        sex: "Male",
        birthplace: "Pasig",
        permanentAddress: "92 Ortigas Ext, Pasig City",
        religion: "Christian",
        contactNumber: "0917-300-0003",
        guardianName: "Lorna Cruz",
        guardianRelation: "Mother",
        guardianContact: "0917-400-0003",
        guardianOccupation: "Pharmacist",
        records: [
            {
                startYear: "2024",
                endYear: "2025",
                numQuarters: 3,
                section: "Ruby",
                gradeLevel: 7,
                adviserName: "Maria L. Santos",
                dateEnrolled: "2024-07-15",
                subjects: buildSubjects(84, 3, 2),
            },
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                section: "Emerald",
                gradeLevel: 8,
                adviserName: "Carlos R. Reyes",
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(86, 4, 1),
            },
        ],
    },
    {
        lrn: "123457000004",
        email: "danica.dimaculangan@student.edu",
        firstname: "Danica",
        middlename: "R.",
        lastname: "Dimaculangan",
        suffix: null,
        birthdate: "2011-02-27",
        sex: "Female",
        birthplace: "Makati",
        permanentAddress: "51 Ayala Ave, Makati City",
        religion: "Roman Catholic",
        contactNumber: "0917-300-0004",
        guardianName: "Ramon Dimaculangan",
        guardianRelation: "Father",
        guardianContact: "0917-400-0004",
        guardianOccupation: "Architect",
        records: [
            {
                startYear: "2024",
                endYear: "2025",
                numQuarters: 3,
                section: "Emerald",
                gradeLevel: 8,
                adviserName: "Carlos R. Reyes",
                dateEnrolled: "2024-07-15",
                subjects: buildSubjects(90, 3, 4),
            },
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                section: "Sapphire",
                gradeLevel: 9,
                adviserName: "Ana P. Gonzales",
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(91, 4, 3),
            },
        ],
    },
    {
        lrn: "123457000005",
        email: "ethan.evangelista@student.edu",
        firstname: "Ethan",
        middlename: "L.",
        lastname: "Evangelista",
        suffix: null,
        birthdate: "2011-06-14",
        sex: "Male",
        birthplace: "Marikina",
        permanentAddress: "77 Shoe Ave, Marikina City",
        religion: "Roman Catholic",
        contactNumber: "0917-300-0005",
        guardianName: "Grace Evangelista",
        guardianRelation: "Mother",
        guardianContact: "0917-400-0005",
        guardianOccupation: "Small Business Owner",
        records: [
            {
                startYear: "2024",
                endYear: "2025",
                numQuarters: 3,
                section: "Emerald",
                gradeLevel: 8,
                adviserName: "Carlos R. Reyes",
                dateEnrolled: "2024-07-15",
                subjects: buildSubjects(87, 3, 0),
            },
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                section: "Sapphire",
                gradeLevel: 9,
                adviserName: "Ana P. Gonzales",
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(88, 4, 2),
            },
        ],
    },
    {
        lrn: "123457000006",
        email: "fiona.fernandez@student.edu",
        firstname: "Fiona",
        middlename: "T.",
        lastname: "Fernandez",
        suffix: null,
        birthdate: "2010-09-08",
        sex: "Female",
        birthplace: "Taguig",
        permanentAddress: "305 BGC High St, Taguig City",
        religion: "Christian",
        contactNumber: "0917-300-0006",
        guardianName: "Victor Fernandez",
        guardianRelation: "Father",
        guardianContact: "0917-400-0006",
        guardianOccupation: "Software Engineer",
        records: [
            {
                startYear: "2024",
                endYear: "2025",
                numQuarters: 3,
                section: "Sapphire",
                gradeLevel: 9,
                adviserName: "Ana P. Gonzales",
                dateEnrolled: "2024-07-15",
                subjects: buildSubjects(93, 3, 1),
            },
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                section: "Diamond",
                gradeLevel: 10,
                adviserName: "Pedro S. Ramos",
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(95, 4, 0),
            },
        ],
    },
    {
        lrn: "123457000007",
        email: "ivan.gutierrez@student.edu",
        firstname: "Ivan",
        middlename: "C.",
        lastname: "Gutierrez",
        suffix: "Jr.",
        birthdate: "2012-01-25",
        sex: "Male",
        birthplace: "Caloocan",
        permanentAddress: "19 Samson Rd, Caloocan City",
        religion: "Roman Catholic",
        contactNumber: "0917-300-0007",
        guardianName: "Teresa Gutierrez",
        guardianRelation: "Mother",
        guardianContact: "0917-400-0007",
        guardianOccupation: "Teacher",
        records: [
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                section: "Ruby",
                gradeLevel: 7,
                adviserName: "Maria L. Santos",
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(85, 4, 3),
            },
        ],
    },
    {
        lrn: "123457000008",
        email: "jasmine.hernandez@student.edu",
        firstname: "Jasmine",
        middlename: "V.",
        lastname: "Hernandez",
        suffix: null,
        birthdate: "2012-05-30",
        sex: "Female",
        birthplace: "Mandaluyong",
        permanentAddress: "64 Shaw Blvd, Mandaluyong City",
        religion: "Roman Catholic",
        contactNumber: "0917-300-0008",
        guardianName: "Noel Hernandez",
        guardianRelation: "Father",
        guardianContact: "0917-400-0008",
        guardianOccupation: "Electrician",
        records: [
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                section: "Ruby",
                gradeLevel: 7,
                adviserName: "Maria L. Santos",
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(91, 4, 4),
            },
        ],
    },
    {
        lrn: "123457000009",
        email: "kevin.ignacio@student.edu",
        firstname: "Kevin",
        middlename: "A.",
        lastname: "Ignacio",
        suffix: null,
        birthdate: "2011-07-11",
        sex: "Male",
        birthplace: "Paranaque",
        permanentAddress: "210 Sucat Rd, Paranaque City",
        religion: "Iglesia ni Cristo",
        contactNumber: "0917-300-0009",
        guardianName: "Rosario Ignacio",
        guardianRelation: "Mother",
        guardianContact: "0917-400-0009",
        guardianOccupation: "Sales Manager",
        records: [
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                section: "Emerald",
                gradeLevel: 8,
                adviserName: "Carlos R. Reyes",
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(83, 4, 1),
            },
        ],
    },
    {
        lrn: "123457000010",
        email: "leah.javier@student.edu",
        firstname: "Leah",
        middlename: "B.",
        lastname: "Javier",
        suffix: null,
        birthdate: "2010-12-02",
        sex: "Female",
        birthplace: "San Juan",
        permanentAddress: "45 N. Domingo St, San Juan City",
        religion: "Roman Catholic",
        contactNumber: "0917-300-0010",
        guardianName: "Eduardo Javier",
        guardianRelation: "Father",
        guardianContact: "0917-400-0010",
        guardianOccupation: "Chef",
        records: [
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                section: "Sapphire",
                gradeLevel: 9,
                adviserName: "Ana P. Gonzales",
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(89, 4, 2),
            },
        ],
    },
    {
        lrn: "123457000011",
        email: "miguel.lopez@student.edu",
        firstname: "Miguel",
        middlename: "E.",
        lastname: "Lopez",
        suffix: null,
        birthdate: "2009-10-17",
        sex: "Male",
        birthplace: "Las Pinas",
        permanentAddress: "88 Alabang-Zapote Rd, Las Pinas City",
        religion: "Roman Catholic",
        contactNumber: "0917-300-0011",
        guardianName: "Sonia Lopez",
        guardianRelation: "Mother",
        guardianContact: "0917-400-0011",
        guardianOccupation: "Administrative Officer",
        records: [
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                section: "Diamond",
                gradeLevel: 10,
                adviserName: "Pedro S. Ramos",
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(88, 4, 3),
            },
        ],
    },
    {
        lrn: "123457000012",
        email: "nadine.mendoza@student.edu",
        firstname: "Nadine",
        middlename: "F.",
        lastname: "Mendoza",
        suffix: null,
        birthdate: "2009-03-22",
        sex: "Female",
        birthplace: "Valenzuela",
        permanentAddress: "120 MacArthur Hwy, Valenzuela City",
        religion: "Christian",
        contactNumber: "0917-300-0012",
        guardianName: "Arturo Mendoza",
        guardianRelation: "Father",
        guardianContact: "0917-400-0012",
        guardianOccupation: "Civil Servant",
        records: [
            {
                startYear: "2025",
                endYear: "2026",
                numQuarters: 4,
                section: "Diamond",
                gradeLevel: 10,
                adviserName: "Pedro S. Ramos",
                dateEnrolled: "2025-06-16",
                subjects: buildSubjects(92, 4, 4),
            },
        ],
    },
];

/**
 * Seeds 12 students and 18 frozen academic records (`student_academic_records`,
 * `student_academic_record_subjects`, `student_academic_record_quarters`).
 * Safe to run repeatedly without creating duplicates.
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

        console.log(`Seeding ${STUDENT_RECORD_SEEDS.length} students and their academic records...`);
        const passwordHash = await hashDefaultPassword();

        const subjectIdByCode = new Map<string, number>();
        for (const subj of CORE_SUBJECTS) {
            const subjectId = await findOrCreateSubject(connection, subj.name, subj.code, subj.unit);
            subjectIdByCode.set(subj.code, subjectId);
        }

        let studentsProcessed = 0;
        let recordsCreated = 0;

        for (const entry of STUDENT_RECORD_SEEDS) {
            const { studentId } = await upsertStudentAccountAndProfile(connection, entry, passwordHash);
            studentsProcessed += 1;

            for (const rec of entry.records) {
                const schoolYearId = await findOrCreateSchoolYear(connection, rec.startYear, rec.endYear, {
                    isActive: 0,
                    status: "completed",
                    numQuarters: rec.numQuarters,
                    currentQuarter: rec.numQuarters,
                });
                const classId = await findOrCreateClassroom(connection, rec.section, rec.gradeLevel);

                await replaceEnrollmentRecordForSchoolYear(connection, studentId, schoolYearId);

                const [enRes] = await connection.execute<ResultSetHeader>(
                    "INSERT INTO enrollments(dateEnrolled, classId, schoolYearId, studentId, status) VALUES(?,?,?,?,'completed')",
                    sql(rec.dateEnrolled, classId, schoolYearId, studentId)
                );
                const enrollmentId = enRes.insertId;

                const [recRes] = await connection.execute<ResultSetHeader>(
                    `INSERT INTO student_academic_records(enrollmentId, classSection, classGradeLevel, adviserName, numQuarters)
                     VALUES(?,?,?,?,?)`,
                    sql(enrollmentId, rec.section, rec.gradeLevel, rec.adviserName, rec.numQuarters)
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

        console.log(`  ✓ Students seeded: ${studentsProcessed}`);
        console.log(`  ✓ Student academic records seeded: ${recordsCreated}`);
        return { studentsProcessed, recordsCreated };
    } catch (err) {
        if (ownsConnection) {
            await connection.rollback();
        }
        console.error("Failed to seed students and student records:", err);
        throw err;
    } finally {
        if (ownsConnection) {
            connection.release();
        }
    }
}

runIfDirectCli(import.meta.url, "studentRecords.seeder", seedStudentsAndRecords);
