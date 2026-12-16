import type { PoolConnection, ResultSetHeader } from "mysql2/promise";
import { SAMPLE_STUDENTS } from "../constant/sampleStudents.js";
import { CORE_ACCOUNT_EMAILS, FACULTY_SEEDS } from "./faculties.seeder.js";
import { sql } from "./utils.js";

export interface SeededUsersResult {
    registerUserId: number;
    facultyUserIds: number[];
    studentUserIds: number[];
}

/**
 * Seeds system accounts (admin, developer, register), teaching faculty
 * login accounts, and student login accounts for a full database reset.
 */
export async function seedUsers(
    connection: PoolConnection,
    passwordHash: string
): Promise<SeededUsersResult> {
    console.log("Seeding users...");

    await connection.execute(
        "INSERT INTO users(email, password, role) VALUES(?,?,?)",
        sql(CORE_ACCOUNT_EMAILS.admin, passwordHash, "admin")
    );

    await connection.execute(
        "INSERT INTO users(email, password, role) VALUES(?,?,?)",
        sql(CORE_ACCOUNT_EMAILS.developer, passwordHash, "developer")
    );

    const [registerUserResult] = await connection.execute<ResultSetHeader>(
        "INSERT INTO users(email, password, role) VALUES(?,?,?)",
        sql(CORE_ACCOUNT_EMAILS.register, passwordHash, "teacher")
    );
    const registerUserId = registerUserResult.insertId;

    const facultyUserIds: number[] = [];
    for (const faculty of FACULTY_SEEDS) {
        const [result] = await connection.execute<ResultSetHeader>(
            "INSERT INTO users(email, password, role) VALUES(?,?,?)",
            sql(faculty.email, passwordHash, "teacher")
        );
        facultyUserIds.push(result.insertId);
    }

    const studentUserIds: number[] = [];
    for (const student of SAMPLE_STUDENTS) {
        const [result] = await connection.execute<ResultSetHeader>(
            "INSERT INTO users(email, password, role, status) VALUES(?,?,?, 'active')",
            sql(student.email, passwordHash, "student")
        );
        studentUserIds.push(result.insertId);
    }

    return { registerUserId, facultyUserIds, studentUserIds };
}
