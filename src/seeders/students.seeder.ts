import dotenv from "dotenv";
dotenv.config();

const isProduction = process.env.NODE_ENV === "production";
const envPath = isProduction ? ".env" : ".env.example";
dotenv.config({ path: envPath, override: true });

import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDBPoolConnection } from "../config/database.js";
import { SAMPLE_STUDENTS, type SampleStudent } from "../constant/sampleStudents.js";
import { CLASSROOM_SEEDS, CLASS_SUBJECT_PLAN } from "./classrooms.seeder.js";
import { FACULTY_SEEDS, formatFacultyName } from "./faculties.seeder.js";
import { ACTIVE_SCHOOL_YEAR_SPEC, findOrCreateSchoolYear } from "./schoolYears.seeder.js";
import {
    ensureMapehComponentsExist,
    ensureSubjectsExist,
    MAPEH_SUBJECT_CODE,
    SUBJECT_SEEDS,
} from "./subjects.seeder.js";
import { hashDefaultPassword, runIfDirectCli, sql, upsertStudentAccountAndProfile } from "./utils.js";

export { SAMPLE_STUDENTS };

/**
 * Ensures the given sample students exist in `users` and `students`, returning
 * a lookup map of `lrn -> studentId` so dependent seeders attach directly to
 * the exact students seeded here.
 */
export async function ensureSampleStudentsSeeded(
    connection: PoolConnection,
    students: readonly SampleStudent[] = SAMPLE_STUDENTS
): Promise<{ studentIdByLrn: Map<string, number>; newlyAdded: number }> {
    const defaultHash = await hashDefaultPassword();
    const studentIdByLrn = new Map<string, number>();
    let newlyAdded = 0;

    for (const s of students) {
        const { studentId, newlyAdded: isNew } = await upsertStudentAccountAndProfile(
            connection,
            s,
            defaultHash
        );
        studentIdByLrn.set(s.lrn, studentId);
        if (isNew) newlyAdded += 1;
    }

    return { studentIdByLrn, newlyAdded };
}

/** Seeds all `SAMPLE_STUDENTS` rows during a full master seed reset. */
export async function seedStudentsBatch(
    connection: PoolConnection,
    studentUserIds: number[]
): Promise<number[]> {
    console.log(`Seeding students (${SAMPLE_STUDENTS.length})...`);
    const studentIds: number[] = [];
    for (let i = 0; i < SAMPLE_STUDENTS.length; i += 1) {
        const s = SAMPLE_STUDENTS[i]!;
        const [result] = await connection.execute<ResultSetHeader>(
            `INSERT INTO students(
               userId, lrn, email, firstname, middlename, lastname, suffix, birthdate, sex, status,
               birthplace, permanentAddress, religion, contactNumber,
               guardianName, guardianRelation, guardianContact, guardianOccupation
             ) VALUES(?,?,?,?,?,?,?,?,?,'active',?,?,?,?,?,?,?,?)`,
            sql(
                studentUserIds[i]!,
                s.lrn,
                s.email,
                s.firstname,
                s.middlename,
                s.lastname,
                s.suffix,
                s.birthdate,
                s.sex,
                s.birthplace,
                s.permanentAddress,
                s.religion,
                s.contactNumber,
                s.guardianName,
                s.guardianRelation,
                s.guardianContact,
                s.guardianOccupation
            )
        );
        studentIds.push(result.insertId);
    }
    return studentIds;
}

/**
 * Incrementally seeds or updates `SAMPLE_STUDENTS` and ensures active-term
 * enrollments without clearing existing database data.
 */
export async function seedStudentsOnly(): Promise<{ totalProcessed: number; newlyAdded: number }> {
    const pool = getDBPoolConnection();
    const connection: PoolConnection = await pool.getConnection();

    try {
        await connection.beginTransaction();
        console.log(`Starting seed of sample student data (dataset size: ${SAMPLE_STUDENTS.length})...`);

        // 1. Get active school year or create the configured active term from schoolYears.seeder
        const [syRows] = await connection.execute<RowDataPacket[]>(
            "SELECT id, numQuarters FROM schoolyear WHERE isActive = 1 ORDER BY id DESC LIMIT 1"
        );
        let activeSyId: number;
        let activeNumQuarters: number;
        if (syRows.length === 0) {
            console.log(
                `No active school year found. Creating SY ${ACTIVE_SCHOOL_YEAR_SPEC.startYear}-${ACTIVE_SCHOOL_YEAR_SPEC.endYear}...`
            );
            activeSyId = await findOrCreateSchoolYear(
                connection,
                ACTIVE_SCHOOL_YEAR_SPEC.startYear,
                ACTIVE_SCHOOL_YEAR_SPEC.endYear,
                {
                    isActive: 1,
                    status: ACTIVE_SCHOOL_YEAR_SPEC.status,
                    numQuarters: ACTIVE_SCHOOL_YEAR_SPEC.numQuarters,
                    currentQuarter: ACTIVE_SCHOOL_YEAR_SPEC.currentQuarter,
                }
            );
            activeNumQuarters = ACTIVE_SCHOOL_YEAR_SPEC.numQuarters;
        } else {
            activeSyId = Number(syRows[0]!.id);
            activeNumQuarters = Number(syRows[0]!.numQuarters ?? ACTIVE_SCHOOL_YEAR_SPEC.numQuarters);
        }

        // 2. Fetch existing classrooms or create from CLASSROOM_SEEDS
        const [classroomRows] = await connection.execute<RowDataPacket[]>(
            "SELECT id, section, gradeLevel FROM classrooms ORDER BY gradeLevel ASC, section ASC"
        );
        let classrooms = classroomRows.map((r) => ({
            id: Number(r.id),
            section: String(r.section),
            gradeLevel: Number(r.gradeLevel),
        }));

        if (classrooms.length === 0) {
            console.log("No classrooms found. Creating default classrooms...");
            classrooms = [];
            for (const dc of CLASSROOM_SEEDS) {
                const [cRes] = await connection.execute<ResultSetHeader>(
                    "INSERT INTO classrooms(section, gradeLevel, status) VALUES(?,?,'active')",
                    sql(dc.section, dc.gradeLevel)
                );
                classrooms.push({ id: cRes.insertId, section: dc.section, gradeLevel: dc.gradeLevel });
            }
        }

        // 3. Fetch advisers per classroom (falling back cleanly to FACULTY_SEEDS)
        const [adviserRows] = await connection.execute<RowDataPacket[]>(`
          SELECT c.id AS classId, f.firstname, f.middlename, f.lastname, f.suffix
          FROM classrooms c
          JOIN faculties f ON f.id = c.adviserFacultyId
        `);
        const adviserMap = new Map<number, string>();
        for (const row of adviserRows) {
            adviserMap.set(
                Number(row.classId),
                formatFacultyName({
                    firstname: String(row.firstname),
                    middlename: String(row.middlename),
                    lastname: String(row.lastname),
                    suffix: row.suffix ? String(row.suffix) : null,
                })
            );
        }

        // 4. Ensure curriculum subjects and composite sub-components exist cleanly
        const allSubjectCodes = SUBJECT_SEEDS.map((s) => s.code);
        const subjectMap = await ensureSubjectsExist(connection, allSubjectCodes);
        const mapehId = subjectMap.get(MAPEH_SUBJECT_CODE);
        if (mapehId !== undefined) {
            await ensureMapehComponentsExist(connection, mapehId);
        }
        const subjectIds = allSubjectCodes.map((code) => subjectMap.get(code)!);

        const [csRows] = await connection.execute<RowDataPacket[]>(
            "SELECT DISTINCT classId, subjectId FROM class_subjects ORDER BY classId, subjectId"
        );
        const subjectIdsByClassId = new Map<number, number[]>();
        for (const row of csRows) {
            const cId = Number(row.classId);
            const list = subjectIdsByClassId.get(cId) ?? [];
            list.push(Number(row.subjectId));
            subjectIdsByClassId.set(cId, list);
        }

        const { studentIdByLrn, newlyAdded } = await ensureSampleStudentsSeeded(connection, SAMPLE_STUDENTS);

        for (let i = 0; i < SAMPLE_STUDENTS.length; i += 1) {
            const s = SAMPLE_STUDENTS[i]!;
            const studentId = studentIdByLrn.get(s.lrn)!;

            const classIdx = i < 10 ? i % Math.min(5, classrooms.length) : (i - 10) % classrooms.length;
            const targetClassroom = classrooms[classIdx]!;

            const [enrollRows] = await connection.execute<RowDataPacket[]>(
                "SELECT id FROM enrollments WHERE studentId = ? AND schoolYearId = ? LIMIT 1",
                [studentId, activeSyId]
            );

            if (enrollRows.length === 0) {
                const [enRes] = await connection.execute<ResultSetHeader>(
                    "INSERT INTO enrollments(dateEnrolled, classId, schoolYearId, studentId, status) VALUES(CURDATE(),?,?,?, 'enrolled')",
                    sql(targetClassroom.id, activeSyId, studentId)
                );
                const enrollmentId = enRes.insertId;

                const assignedIds = subjectIdsByClassId.get(targetClassroom.id);
                const planEntry = CLASS_SUBJECT_PLAN.find(([ci]) => ci === classIdx);
                const targetSubjectIds =
                    assignedIds && assignedIds.length > 0
                        ? assignedIds
                        : planEntry
                            ? planEntry[1].map((idx) => subjectIds[idx]!).filter((id) => Number.isFinite(id))
                            : subjectIds.slice(0, 5);

                for (const subjectId of targetSubjectIds) {
                    await connection.execute(
                        "INSERT IGNORE INTO enrollment_details(enrollmentId, subjectId) VALUES(?,?)",
                        sql(enrollmentId, subjectId)
                    );
                }

                const fallbackAdviser = formatFacultyName(FACULTY_SEEDS[classIdx % FACULTY_SEEDS.length]!);
                const adviser = adviserMap.get(targetClassroom.id) ?? fallbackAdviser;
                await connection.execute(
                    "INSERT IGNORE INTO student_academic_records(enrollmentId, classSection, classGradeLevel, adviserName, numQuarters) VALUES(?,?,?,?,?)",
                    sql(enrollmentId, targetClassroom.section, targetClassroom.gradeLevel, adviser, activeNumQuarters)
                );
            }
        }

        await connection.commit();

        console.log("\n==========================================");
        console.log("  STUDENT SEED COMPLETE!");
        console.log("==========================================");
        console.log(`  Total sample students: ${SAMPLE_STUDENTS.length}`);
        console.log(`  Newly added students:  ${newlyAdded}`);
        console.log(`  All accounts login:    password123`);
        console.log("==========================================\n");

        return { totalProcessed: SAMPLE_STUDENTS.length, newlyAdded };
    } catch (err) {
        await connection.rollback();
        console.error("Student seed failed, rolled back:", err);
        throw err;
    } finally {
        connection.release();
    }
}

runIfDirectCli(import.meta.url, "students.seeder", seedStudentsOnly);
