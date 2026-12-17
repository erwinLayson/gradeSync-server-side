import bcrypt from "bcrypt";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDBPoolConnection } from "../config/database.js";
import type { SubjectComponentSeedRecord } from "./subjects.seeder.js";

export const DEFAULT_SEED_PASSWORD = "password123";

/** Coerces `undefined` values to SQL `NULL` for mysql2 parameter arrays. */
export function sql(
    ...args: (string | number | boolean | null | undefined)[]
): (string | number | boolean | null)[] {
    return args.map((v) => (v === undefined ? null : v));
}

export async function hashDefaultPassword(): Promise<string> {
    return bcrypt.hash(DEFAULT_SEED_PASSWORD, 10);
}

export interface StudentProfileInput {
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
}

/**
 * Finds or creates a student's `users` + `students` row cleanly without
 * creating duplicate accounts when a seeder is run multiple times.
 */
export async function upsertStudentAccountAndProfile(
    connection: PoolConnection,
    profile: StudentProfileInput,
    passwordHash: string
): Promise<{ userId: number; studentId: number; newlyAdded: boolean }> {
    let userId: number;
    const [userRows] = await connection.execute<RowDataPacket[]>(
        "SELECT id FROM users WHERE email = ? LIMIT 1",
        [profile.email]
    );
    if (userRows.length > 0) {
        userId = Number(userRows[0]!.id);
    } else {
        const [userRes] = await connection.execute<ResultSetHeader>(
            "INSERT INTO users(email, password, role, status) VALUES(?,?, 'student', 'active')",
            sql(profile.email, passwordHash)
        );
        userId = userRes.insertId;
    }

    const [studentRows] = await connection.execute<RowDataPacket[]>(
        "SELECT id FROM students WHERE lrn = ? OR email = ? LIMIT 1",
        [profile.lrn, profile.email]
    );

    if (studentRows.length > 0) {
        const studentId = Number(studentRows[0]!.id);
        await connection.execute(
            `UPDATE students SET
               userId = ?, email = ?, lrn = ?, firstname = ?, middlename = ?, lastname = ?,
               suffix = ?, birthdate = ?, sex = ?, status = 'active',
               birthplace = ?, permanentAddress = ?, religion = ?, contactNumber = ?,
               guardianName = ?, guardianRelation = ?, guardianContact = ?, guardianOccupation = ?
             WHERE id = ?`,
            sql(
                userId,
                profile.email,
                profile.lrn,
                profile.firstname,
                profile.middlename,
                profile.lastname,
                profile.suffix,
                profile.birthdate,
                profile.sex,
                profile.birthplace,
                profile.permanentAddress,
                profile.religion,
                profile.contactNumber,
                profile.guardianName,
                profile.guardianRelation,
                profile.guardianContact,
                profile.guardianOccupation,
                studentId
            )
        );
        return { userId, studentId, newlyAdded: false };
    }

    const [studentRes] = await connection.execute<ResultSetHeader>(
        `INSERT INTO students(
           userId, lrn, email, firstname, middlename, lastname, suffix, birthdate, sex, status,
           birthplace, permanentAddress, religion, contactNumber,
           guardianName, guardianRelation, guardianContact, guardianOccupation
         ) VALUES(?,?,?,?,?,?,?,?,?,'active',?,?,?,?,?,?,?,?)`,
        sql(
            userId,
            profile.lrn,
            profile.email,
            profile.firstname,
            profile.middlename,
            profile.lastname,
            profile.suffix,
            profile.birthdate,
            profile.sex,
            profile.birthplace,
            profile.permanentAddress,
            profile.religion,
            profile.contactNumber,
            profile.guardianName,
            profile.guardianRelation,
            profile.guardianContact,
            profile.guardianOccupation
        )
    );
    return { userId, studentId: studentRes.insertId, newlyAdded: true };
}

/** Inserts frozen `enrollment_details`, subject rows, and any sub-component rows for one record. */
export async function seedFrozenRecordSubjects(
    connection: PoolConnection,
    params: {
        recordId: number;
        enrollmentId: number;
        subjects: readonly FrozenRecordSubjectSeed[];
        subjectIdByCode: ReadonlyMap<string, number>;
        componentByCode: ReadonlyMap<string, SubjectComponentSeedRecord>;
    }
): Promise<void> {
    const { recordId, enrollmentId, subjects, subjectIdByCode, componentByCode } = params;
    for (const subj of subjects) {
        const subjectId = subjectIdByCode.get(subj.code);
        if (subjectId) {
            await connection.execute(
                "INSERT INTO enrollment_details(enrollmentId, subjectId) VALUES(?,?)",
                [enrollmentId, subjectId]
            );
        }

        const [subjRes] = await connection.execute<ResultSetHeader>(
            `INSERT INTO student_academic_record_subjects(recordId, subjectName, subjectCode, q1, q2, q3, q4)
             VALUES(?,?,?,?,?,?,?)`,
            sql(recordId, subj.name, subj.code, subj.q1, subj.q2, subj.q3, subj.q4)
        );
        const subjectRowId = subjRes.insertId;

        if (subj.components && subj.components.length > 0) {
            for (const comp of subj.components) {
                const componentMeta = componentByCode.get(comp.code);
                if (!componentMeta) {
                    throw new Error(`Missing seeded subject component "${comp.code}" for "${subj.code}"`);
                }
                await connection.execute(
                    `INSERT INTO student_academic_record_components
                     (subjectRowId, componentId, componentName, componentCode, q1, q2, q3, q4)
                     VALUES(?,?,?,?,?,?,?,?)`,
                    sql(
                        subjectRowId,
                        componentMeta.id,
                        comp.name,
                        comp.code,
                        comp.q1,
                        comp.q2,
                        comp.q3,
                        comp.q4
                    )
                );
            }
        }
    }
}

export interface FrozenRecordComponentSeed {
    name: string;
    code: string;
    q1: number;
    q2: number;
    q3: number;
    q4: number | null;
}

export interface FrozenRecordSubjectSeed {
    name: string;
    code: string;
    unit?: number;
    q1: number;
    q2: number;
    q3: number;
    q4: number | null;
    components?: FrozenRecordComponentSeed[];
}

/** Removes any prior enrollment + frozen academic record for `(studentId, schoolYearId)`. */
export async function replaceEnrollmentRecordForSchoolYear(
    connection: PoolConnection,
    studentId: number,
    schoolYearId: number
): Promise<void> {
    const [existingEnrollments] = await connection.execute<RowDataPacket[]>(
        "SELECT id FROM enrollments WHERE studentId = ? AND schoolYearId = ?",
        [studentId, schoolYearId]
    );
    for (const row of existingEnrollments) {
        const oldEnrollmentId = Number(row.id);
        const [oldRecords] = await connection.execute<RowDataPacket[]>(
            "SELECT id FROM student_academic_records WHERE enrollmentId = ?",
            [oldEnrollmentId]
        );
        for (const oldRec of oldRecords) {
            await connection.execute(
                "DELETE FROM student_academic_record_quarters WHERE recordId = ?",
                [oldRec.id]
            );
            await connection.execute(
                `DELETE sarc FROM student_academic_record_components sarc
                 JOIN student_academic_record_subjects sars ON sars.id = sarc.subjectRowId
                 WHERE sars.recordId = ?`,
                [oldRec.id]
            );
            await connection.execute(
                "DELETE FROM student_academic_record_subjects WHERE recordId = ?",
                [oldRec.id]
            );
        }
        await connection.execute("DELETE FROM student_academic_records WHERE enrollmentId = ?", [oldEnrollmentId]);
        await connection.execute("DELETE FROM enrollment_details WHERE enrollmentId = ?", [oldEnrollmentId]);
        await connection.execute("DELETE FROM enrollments WHERE id = ?", [oldEnrollmentId]);
    }
}

/** Runs a standalone seeder entrypoint and closes the shared MySQL pool cleanly. */
export function runIfDirectCli(
    importMetaUrl: string,
    fileBaseName: string,
    runner: () => Promise<unknown>
): void {
    const invoked = process.argv[1]?.replace(/\\/g, "/") ?? "";
    const isDirectRun =
        importMetaUrl === `file:///${invoked}` ||
        invoked.endsWith(`${fileBaseName}.ts`) ||
        invoked.endsWith(`${fileBaseName}.js`);

    if (!isDirectRun) return;

    const pool = getDBPoolConnection();
    runner()
        .then(async () => {
            await pool.end();
            process.exit(0);
        })
        .catch(async (err) => {
            console.error(err);
            await pool.end();
            process.exit(1);
        });
}
