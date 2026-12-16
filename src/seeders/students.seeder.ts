import dotenv from "dotenv";
dotenv.config();

import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDBPoolConnection } from "../config/database.js";
import { SAMPLE_STUDENTS } from "../constant/sampleStudents.js";
import { CLASSROOM_SEEDS } from "./classrooms.seeder.js";
import { hashDefaultPassword, runIfDirectCli, sql, upsertStudentAccountAndProfile } from "./utils.js";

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

        // 1. Get or create active school year
        const [syRows] = await connection.execute<RowDataPacket[]>(
            "SELECT id FROM schoolyear WHERE isActive = 1 ORDER BY id DESC LIMIT 1"
        );
        let activeSyId: number;
        if (syRows.length === 0) {
            console.log("No active school year found. Creating default 2024-2025 school year...");
            const [syRes] = await connection.execute<ResultSetHeader>(
                "INSERT INTO schoolyear(startYear, endYear, isActive, status, numQuarters, currentQuarter) VALUES('2024','2025',1,'ongoing',4,1)"
            );
            activeSyId = syRes.insertId;
        } else {
            activeSyId = Number(syRows[0]!.id);
        }

        // 2. Fetch or seed default classrooms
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

        // 3. Fetch advisers per classroom
        const [adviserRows] = await connection.execute<RowDataPacket[]>(`
          SELECT c.id AS classId, f.firstname, f.middlename, f.lastname, f.suffix
          FROM classrooms c
          JOIN faculties f ON f.id = c.adviserFacultyId
        `);
        const adviserMap = new Map<number, string>();
        for (const row of adviserRows) {
            const name = `${row.firstname} ${row.middlename} ${row.lastname}${row.suffix ? " " + row.suffix : ""}`;
            adviserMap.set(Number(row.classId), name);
        }

        const [subjectRows] = await connection.execute<RowDataPacket[]>("SELECT id FROM subjects LIMIT 5");
        const subjectIds = subjectRows.map((r) => Number(r.id));

        const defaultHash = await hashDefaultPassword();
        let newlyAdded = 0;

        for (let i = 0; i < SAMPLE_STUDENTS.length; i += 1) {
            const s = SAMPLE_STUDENTS[i]!;
            const { studentId, newlyAdded: isNew } = await upsertStudentAccountAndProfile(
                connection,
                s,
                defaultHash
            );
            if (isNew) newlyAdded += 1;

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

                for (let si = 0; si < Math.min(2, subjectIds.length); si += 1) {
                    await connection.execute(
                        "INSERT IGNORE INTO enrollment_details(enrollmentId, subjectId) VALUES(?,?)",
                        sql(enrollmentId, subjectIds[si]!)
                    );
                }

                const adviser = adviserMap.get(targetClassroom.id) || "Adviser";
                await connection.execute(
                    "INSERT IGNORE INTO student_academic_records(enrollmentId, classSection, classGradeLevel, adviserName) VALUES(?,?,?,?)",
                    sql(enrollmentId, targetClassroom.section, targetClassroom.gradeLevel, adviser)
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
