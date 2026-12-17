import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { sql, type FrozenRecordComponentSeed, type FrozenRecordSubjectSeed } from "./utils.js";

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

export const MAPEH_SUBJECT_CODE = "MAPEH101" as const;

export const MAPEH_COMPONENT_SEEDS: readonly { name: string; code: string; weight: number }[] = [
    { name: "Music", code: "MAPEH-M", weight: 25 },
    { name: "Arts", code: "MAPEH-A", weight: 25 },
    { name: "Physical Education", code: "MAPEH-PE", weight: 25 },
    { name: "Health", code: "MAPEH-H", weight: 25 },
];

export interface SubjectComponentSeedRecord {
    id: number;
    name: string;
    code: string;
    weight: number;
}

const clampGrade = (val: number) => Math.max(75, Math.min(99, val));

function weightedAverage(items: readonly { score: number; weight: number }[]): number {
    const totalWeight = items.reduce((sum, item) => sum + item.weight, 0);
    const weightedSum = items.reduce((sum, item) => sum + item.score * item.weight, 0);
    return totalWeight > 0 ? Math.round((weightedSum / totalWeight) * 100) / 100 : 0;
}

/** Builds a composite MAPEH record subject whose quarter grades equal its weighted components. */
export function buildMapehRecordSubject(
    baseScore: number,
    numQuarters: 3 | 4,
    offset: number
): FrozenRecordSubjectSeed {
    const mapeh = SUBJECT_SEEDS.find((s) => s.code === MAPEH_SUBJECT_CODE)!;
    const components: FrozenRecordComponentSeed[] = MAPEH_COMPONENT_SEEDS.map((comp, idx) => {
        const shift = ((offset + idx) % 5) - 2;
        return {
            name: comp.name,
            code: comp.code,
            q1: clampGrade(baseScore + shift),
            q2: clampGrade(baseScore + shift + 1),
            q3: clampGrade(baseScore + shift + 2),
            q4: numQuarters === 4 ? clampGrade(baseScore + shift + 1) : null,
        };
    });

    const quarterAvg = (key: "q1" | "q2" | "q3" | "q4") =>
        weightedAverage(
            components.map((comp, idx) => ({
                score: comp[key]!,
                weight: MAPEH_COMPONENT_SEEDS[idx]!.weight,
            }))
        );

    return {
        name: mapeh.name,
        code: mapeh.code,
        unit: mapeh.unit,
        q1: quarterAvg("q1"),
        q2: quarterAvg("q2"),
        q3: quarterAvg("q3"),
        q4: numQuarters === 4 ? quarterAvg("q4") : null,
        components,
    };
}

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

/** Ensures MAPEH sub-components exist and returns a `code -> component` map. */
export async function ensureMapehComponentsExist(
    connection: PoolConnection,
    parentSubjectId: number
): Promise<Map<string, SubjectComponentSeedRecord>> {
    const map = new Map<string, SubjectComponentSeedRecord>();
    for (const comp of MAPEH_COMPONENT_SEEDS) {
        const [rows] = await connection.execute<RowDataPacket[]>(
            "SELECT id, weight FROM subject_components WHERE parentSubjectId = ? AND code = ? LIMIT 1",
            [parentSubjectId, comp.code]
        );
        if (rows.length > 0) {
            map.set(comp.code, {
                id: Number(rows[0]!.id),
                name: comp.name,
                code: comp.code,
                weight: Number(rows[0]!.weight ?? comp.weight),
            });
            continue;
        }

        const [res] = await connection.execute<ResultSetHeader>(
            "INSERT INTO subject_components(parentSubjectId, name, code, weight) VALUES(?,?,?,?)",
            sql(parentSubjectId, comp.name, comp.code, comp.weight)
        );
        map.set(comp.code, {
            id: res.insertId,
            name: comp.name,
            code: comp.code,
            weight: comp.weight,
        });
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
    await ensureMapehComponentsExist(connection, mapehSubjectId);

    return subjectIds;
}
