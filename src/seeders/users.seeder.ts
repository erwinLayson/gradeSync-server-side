import type { PoolConnection, ResultSetHeader } from "mysql2/promise";
import { SAMPLE_STUDENTS } from "../constant/sampleStudents.js";
import { sql } from "./utils.js";

export const CORE_ACCOUNT_EMAILS = {
    admin: "admin@gradesync.edu",
    developer: "dev@gradesync.edu",
    register: "register@gradesync.edu",
} as const;

export const FACULTY_EMAILS: readonly string[] = [
    "juan.delacruz@gradesync.edu",
    "maria.santos@gradesync.edu",
    "carlos.reyes@gradesync.edu",
    "ana.gonzales@gradesync.edu",
    "pedro.ramos@gradesync.edu",
    "luz.villanueva@gradesync.edu",
    "miguel.angeles@gradesync.edu",
    "rosa.lopez@gradesync.edu",
    "antonio.flores@gradesync.edu",
    "elena.garcia@gradesync.edu",
];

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
    for (const email of FACULTY_EMAILS) {
        const [result] = await connection.execute<ResultSetHeader>(
            "INSERT INTO users(email, password, role) VALUES(?,?,?)",
            sql(email, passwordHash, "teacher")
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
