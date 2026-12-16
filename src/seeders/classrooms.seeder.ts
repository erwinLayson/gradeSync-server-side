import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { FACULTY_SUBJECT_ASSIGNMENT_PLAN } from "./faculties.seeder.js";
import { sql } from "./utils.js";

export interface ClassroomSeedItem {
    section: string;
    gradeLevel: number;
}

export const CLASSROOM_SEEDS: readonly ClassroomSeedItem[] = [
    { section: "Section A - G7", gradeLevel: 7 },
    { section: "Section B - G7", gradeLevel: 7 },
    { section: "Section C - G8", gradeLevel: 8 },
    { section: "Section D - G8", gradeLevel: 8 },
    { section: "Section E - G9", gradeLevel: 9 },
    { section: "Section F - G9", gradeLevel: 9 },
    { section: "Section G - G10", gradeLevel: 10 },
    { section: "Section H - G10", gradeLevel: 10 },
    { section: "Section I - G11", gradeLevel: 11 },
    { section: "Section J - G11", gradeLevel: 11 },
];

export const CLASS_SUBJECT_PLAN: readonly [number, number[]][] = [
    [0, [0, 1, 2, 3, 4]],   // Room A → Math, Eng, Sci, Fil, AP
    [1, [0, 1, 5, 6, 7]],   // Room B → Math, Eng, Values, MAPEH, TLE
    [2, [2, 3, 8, 9, 10]],  // Room C → Sci, Fil, CS, Chem, Algebra
    [3, [4, 5, 6, 7, 11]],  // Room D → AP, Values, MAPEH, TLE, Literature
    [4, [0, 1, 8, 9, 10]],  // Room E → Math, Eng, CS, Chem, Algebra
    [5, [2, 3, 4, 5, 6]],   // Room F → Sci, Fil, AP, Values, MAPEH
    [6, [7, 8, 9, 10, 11]], // Room G → TLE, CS, Chem, Algebra, Literature
    [7, [0, 1, 2, 3, 7]],   // Room H → Math, Eng, Sci, Fil, TLE
    [8, [4, 5, 6, 8, 11]],  // Room I → AP, Values, MAPEH, CS, Literature
    [9, [0, 2, 8, 10, 11]], // Room J → Math, Sci, CS, Algebra, Literature
];

export async function findOrCreateClassroom(
    connection: PoolConnection,
    section: string,
    gradeLevel: number
): Promise<number> {
    const [rows] = await connection.execute<RowDataPacket[]>(
        "SELECT id FROM classrooms WHERE section = ? AND gradeLevel = ? LIMIT 1",
        [section, gradeLevel]
    );
    if (rows.length > 0) {
        return Number(rows[0]!.id);
    }

    const [res] = await connection.execute<ResultSetHeader>(
        "INSERT INTO classrooms(section, gradeLevel, status) VALUES(?,?,'active')",
        [section, gradeLevel]
    );
    return res.insertId;
}

/** Seeds the 10 classrooms (`Section A - G7` through `Section J - G11`). */
export async function seedClassrooms(connection: PoolConnection): Promise<number[]> {
    console.log("Seeding classrooms...");
    const classroomIds: number[] = [];
    for (const c of CLASSROOM_SEEDS) {
        const [result] = await connection.execute<ResultSetHeader>(
            "INSERT INTO classrooms(section, gradeLevel) VALUES(?,?)",
            sql(c.section, c.gradeLevel)
        );
        classroomIds.push(result.insertId);
    }
    return classroomIds;
}

/** Assigns each seeded teaching faculty as class adviser on a seeded classroom. */
export async function assignClassroomAdvisers(
    connection: PoolConnection,
    facultyIds: number[],
    classroomIds: number[]
): Promise<void> {
    console.log("Setting classroom advisers...");
    for (let i = 0; i < Math.min(facultyIds.length, classroomIds.length); i += 1) {
        await connection.execute(
            "UPDATE classrooms SET adviserFacultyId = ? WHERE id = ?",
            sql(facultyIds[i]!, classroomIds[i]!)
        );
    }
}

/** Assigns subjects and eligible teachers (`class_subjects`) to classrooms. */
export async function seedClassSubjects(
    connection: PoolConnection,
    classroomIds: number[],
    facultyIds: number[],
    subjectIds: number[]
): Promise<{ csCount: number; csByClassSubject: Map<string, number> }> {
    console.log("Seeding class_subjects...");
    const subjectFaculties: number[][] = subjectIds.map(() => []);
    for (const [subjIdx, facultyIdxs] of FACULTY_SUBJECT_ASSIGNMENT_PLAN) {
        const list = subjectFaculties[subjIdx];
        if (list) {
            for (const teachIdx of facultyIdxs) {
                list.push(facultyIds[teachIdx]!);
            }
        }
    }

    const usedPairs = new Set<string>();
    let csCount = 0;
    const csByClassSubject = new Map<string, number>();

    for (const [classIdx, subjIdxs] of CLASS_SUBJECT_PLAN) {
        for (const subjIdx of subjIdxs) {
            const availableFaculties = subjectFaculties[subjIdx];
            if (!availableFaculties || availableFaculties.length === 0) continue;

            const sid = subjectIds[subjIdx]!;
            for (const tid of availableFaculties) {
                const key = `${sid}-${tid}`;
                if (!usedPairs.has(key)) {
                    usedPairs.add(key);
                    const [result] = await connection.execute<ResultSetHeader>(
                        "INSERT INTO class_subjects(classId, facultyId, subjectId) VALUES(?,?,?)",
                        sql(classroomIds[classIdx]!, tid, sid)
                    );
                    csByClassSubject.set(`${classIdx}-${subjIdx}`, result.insertId);
                    csCount += 1;
                    break;
                }
            }
        }
    }

    return { csCount, csByClassSubject };
}
