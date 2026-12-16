import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { sql } from "./utils.js";

export interface SchoolYearSeedSpec {
    startYear: string;
    endYear: string;
    numQuarters: 3 | 4;
    status: "ongoing" | "completed";
    isActive: 0 | 1;
    currentQuarter: number;
}

export const SCHOOL_YEAR_SEEDS: readonly string[] = [
    "2015-2016",
    "2016-2017",
    "2017-2018",
    "2018-2019",
    "2019-2020",
    "2020-2021",
    "2021-2022",
    "2022-2023",
    "2023-2024",
    "2024-2025",
    "2025-2026",
    "2026-2027",
];

export const ACTIVE_SCHOOL_YEAR_SPEC: SchoolYearSeedSpec = {
    startYear: "2026",
    endYear: "2027",
    numQuarters: 4,
    status: "ongoing",
    isActive: 1,
    currentQuarter: 1,
};

export async function findOrCreateSchoolYear(
    connection: PoolConnection,
    startYear: string,
    endYear: string,
    options?: { isActive?: 0 | 1; status?: "ongoing" | "completed"; numQuarters?: 3 | 4; currentQuarter?: number }
): Promise<number> {
    const [rows] = await connection.execute<RowDataPacket[]>(
        "SELECT id FROM schoolyear WHERE startYear = ? AND endYear = ? LIMIT 1",
        [startYear, endYear]
    );
    if (rows.length > 0) {
        return Number(rows[0]!.id);
    }

    const isActive = options?.isActive ?? 0;
    const status = options?.status ?? "completed";
    const numQuarters = options?.numQuarters ?? 4;
    const currentQuarter = options?.currentQuarter ?? numQuarters;

    const [res] = await connection.execute<ResultSetHeader>(
        "INSERT INTO schoolyear(startYear, endYear, isActive, status, numQuarters, currentQuarter) VALUES(?,?,?,?,?,?)",
        [startYear, endYear, isActive, status, numQuarters, currentQuarter]
    );
    return res.insertId;
}

/** Seeds the historical + active `schoolyear` calendar table. */
export async function seedSchoolYears(connection: PoolConnection): Promise<{
    schoolYearIds: number[];
    activeSchoolYearId: number;
    activeNumQuarters: 3 | 4;
    activeCurrentQuarter: number;
}> {
    console.log("Seeding schoolyear...");
    const schoolYearIds: number[] = [];
    for (let i = 0; i < SCHOOL_YEAR_SEEDS.length; i += 1) {
        const sy = SCHOOL_YEAR_SEEDS[i]!;
        const parts = sy.split("-");
        const isLast = i === SCHOOL_YEAR_SEEDS.length - 1;
        const numQuarters: 3 | 4 = sy === "2024-2025" ? 3 : 4;
        const currentQuarter = isLast ? ACTIVE_SCHOOL_YEAR_SPEC.currentQuarter : numQuarters;
        const [result] = await connection.execute<ResultSetHeader>(
            "INSERT INTO schoolyear(startYear, endYear, isActive, status, numQuarters, currentQuarter) VALUES(?,?,?,?,?,?)",
            sql(
                parts[0],
                parts[1],
                isLast ? 1 : 0,
                isLast ? "ongoing" : "completed",
                numQuarters,
                currentQuarter
            )
        );
        schoolYearIds.push(result.insertId);
    }

    return {
        schoolYearIds,
        activeSchoolYearId: schoolYearIds[schoolYearIds.length - 1]!,
        activeNumQuarters: ACTIVE_SCHOOL_YEAR_SPEC.numQuarters,
        activeCurrentQuarter: ACTIVE_SCHOOL_YEAR_SPEC.currentQuarter,
    };
}
