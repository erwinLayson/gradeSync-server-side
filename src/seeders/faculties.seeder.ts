import type { PoolConnection, ResultSetHeader } from "mysql2/promise";
import { CORE_ACCOUNT_EMAILS, FACULTY_EMAILS } from "./users.seeder.js";
import { sql } from "./utils.js";

export interface FacultyProfileSeed {
    firstname: string;
    middlename: string;
    lastname: string;
    suffix: string | null;
    gender: "Male" | "Female";
}

export const FACULTY_SEEDS: readonly FacultyProfileSeed[] = [
    { firstname: "Juan", middlename: "M.", lastname: "Dela Cruz", suffix: null, gender: "Male" },
    { firstname: "Maria", middlename: "L.", lastname: "Santos", suffix: null, gender: "Female" },
    { firstname: "Carlos", middlename: "R.", lastname: "Reyes", suffix: "Jr.", gender: "Male" },
    { firstname: "Ana", middlename: "P.", lastname: "Gonzales", suffix: null, gender: "Female" },
    { firstname: "Pedro", middlename: "S.", lastname: "Ramos", suffix: null, gender: "Male" },
    { firstname: "Luz", middlename: "T.", lastname: "Villanueva", suffix: null, gender: "Female" },
    { firstname: "Miguel", middlename: "D.", lastname: "Angeles", suffix: "III", gender: "Male" },
    { firstname: "Rosa", middlename: "C.", lastname: "Lopez", suffix: null, gender: "Female" },
    { firstname: "Antonio", middlename: "B.", lastname: "Flores", suffix: null, gender: "Male" },
    { firstname: "Elena", middlename: "G.", lastname: "Garcia", suffix: null, gender: "Female" },
];

export const FACULTY_SUBJECT_ASSIGNMENT_PLAN: readonly [number, number[]][] = [
    [0, [0, 1]], // Math → Juan, Maria
    [1, [1, 2]], // English → Maria, Carlos
    [2, [3]],    // Science → Ana
    [3, [4]],    // Filipino → Pedro
    [4, [5]],    // AP → Luz
    [5, [6]],    // Values → Miguel
    [6, [7]],    // MAPEH → Rosa
    [7, [8]],    // TLE → Antonio
    [8, [9, 0]], // CS → Elena, Juan
    [9, [3]],    // Chemistry → Ana
    [10, [0]],   // Algebra → Juan
    [11, [2]],   // Literature → Carlos
];

/** Seeds teaching faculty profiles and the register staff profile. */
export async function seedFaculties(
    connection: PoolConnection,
    facultyUserIds: number[],
    registerUserId: number
): Promise<number[]> {
    console.log("Seeding faculties...");
    const facultyIds: number[] = [];
    for (let i = 0; i < FACULTY_SEEDS.length; i += 1) {
        const t = FACULTY_SEEDS[i]!;
        const [result] = await connection.execute<ResultSetHeader>(
            "INSERT INTO faculties(email, firstname, middlename, lastname, suffix, gender, role, userId) VALUES(?,?,?,?,?,?,?,?)",
            sql(FACULTY_EMAILS[i]!, t.firstname, t.middlename, t.lastname, t.suffix, t.gender, "teacher", facultyUserIds[i]!)
        );
        facultyIds.push(result.insertId);
    }

    await connection.execute<ResultSetHeader>(
        "INSERT INTO faculties(email, firstname, middlename, lastname, suffix, gender, role, userId) VALUES(?,?,?,?,?,?,?,?)",
        sql(CORE_ACCOUNT_EMAILS.register, "Rosario", "M.", "Dizon", null, "Female", "register", registerUserId)
    );

    return facultyIds;
}

/** Seeds teacher-subject eligibility assignments (`faculty_subject_assignment`). */
export async function seedFacultySubjectAssignments(
    connection: PoolConnection,
    facultyIds: number[],
    subjectIds: number[]
): Promise<number[][]> {
    console.log("Seeding faculty_subject_assignment...");
    const tsaIds: number[][] = subjectIds.map(() => []);
    for (const [subjIdx, facultyIdxs] of FACULTY_SUBJECT_ASSIGNMENT_PLAN) {
        for (const teachIdx of facultyIdxs) {
            const [result] = await connection.execute<ResultSetHeader>(
                "INSERT INTO faculty_subject_assignment(facultyId, subjectId) VALUES(?,?)",
                sql(facultyIds[teachIdx]!, subjectIds[subjIdx]!)
            );
            const list = tsaIds[subjIdx];
            if (list) list.push(result.insertId);
        }
    }
    return tsaIds;
}
