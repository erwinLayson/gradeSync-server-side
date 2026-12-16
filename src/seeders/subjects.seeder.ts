import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { sql } from "./utils.js";

export interface SubjectSeedItem {
    name: string;
    code: string;
    unit: number;
    hasComponents: boolean;
}

export const SUBJECT_SEEDS: readonly SubjectSeedItem[] = [
    { name: "Mathematics", code: "MATH101", unit: 3, hasComponents: false },
    { name: "English", code: "ENG101", unit: 3, hasComponents: false },
    { name: "Science", code: "SCI101", unit: 3, hasComponents: false },
    { name: "Filipino", code: "FIL101", unit: 3, hasComponents: false },
    { name: "Araling Panlipunan", code: "AP101", unit: 2, hasComponents: false },
    { name: "Values Education", code: "VAL101", unit: 2, hasComponents: false },
    { name: "MAPEH", code: "MAPEH101", unit: 2, hasComponents: true },
    { name: "Technology and Livelihood Education", code: "TLE101", unit: 2, hasComponents: false },
    { name: "Computer Science", code: "CS101", unit: 3, hasComponents: false },
    { name: "Science 2 - Chemistry", code: "SCI201", unit: 3, hasComponents: false },
    { name: "Mathematics 2 - Algebra", code: "MATH201", unit: 3, hasComponents: false },
    { name: "English 2 - Literature", code: "ENG201", unit: 3, hasComponents: false },
];

export const MAPEH_COMPONENT_SEEDS: readonly { name: string; code: string; weight: number }[] = [
    { name: "Music", code: "MAPEH-M", weight: 25 },
    { name: "Arts", code: "MAPEH-A", weight: 25 },
    { name: "Physical Education", code: "MAPEH-PE", weight: 25 },
    { name: "Health", code: "MAPEH-H", weight: 25 },
];

export async function findOrCreateSubject(
    connection: PoolConnection,
    subj: Pick<SubjectSeedItem, "name" | "code" | "unit"> & { hasComponents?: boolean }
): Promise<number> {
    const [rows] = await connection.execute<RowDataPacket[]>(
        "SELECT id FROM subjects WHERE code = ? LIMIT 1",
        [subj.code]
    );
    if (rows.length > 0) {
        return Number(rows[0]!.id);
    }

    const [res] = await connection.execute<ResultSetHeader>(
        "INSERT INTO subjects(name, code, unit, hasComponents) VALUES(?,?,?,?)",
        [subj.name, subj.code, subj.unit, subj.hasComponents ? 1 : 0]
    );
    return res.insertId;
}

/** Ensures the given subject definitions exist and returns a `code -> subjectId` map. */
export async function ensureSubjectsExist(
    connection: PoolConnection,
    codes: readonly string[]
): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    for (const code of codes) {
        const def = SUBJECT_SEEDS.find((s) => s.code === code);
        if (!def) {
            throw new Error(`Unknown subject code "${code}" in seeder`);
        }
        const id = await findOrCreateSubject(connection, def);
        map.set(code, id);
    }
    return map;
}

/** Seeds the 12 core curriculum subjects and MAPEH sub-components. */
export async function seedSubjects(connection: PoolConnection): Promise<number[]> {
    console.log("Seeding subjects...");
    const subjectIds: number[] = [];
    for (const subj of SUBJECT_SEEDS) {
        const [result] = await connection.execute<ResultSetHeader>(
            "INSERT INTO subjects(name, code, unit, hasComponents) VALUES(?,?,?,?)",
            sql(subj.name, subj.code, subj.unit, subj.hasComponents ? 1 : 0)
        );
        subjectIds.push(result.insertId);
    }

    console.log("Seeding MAPEH components...");
    const mapehSubjectId = subjectIds[6]!;
    for (const comp of MAPEH_COMPONENT_SEEDS) {
        await connection.execute(
            "INSERT INTO subject_components(parentSubjectId, name, code, weight) VALUES(?,?,?,?)",
            sql(mapehSubjectId, comp.name, comp.code, comp.weight)
        );
    }

    return subjectIds;
}
