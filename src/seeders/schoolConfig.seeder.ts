import type { PoolConnection } from "mysql2/promise";
import { LANDING_CONTENT_SEED } from "../constant/landingSeed.js";
import { sql } from "./utils.js";

/** Seeds `school_info`, global `academic_settings`, and `landing_content`. */
export async function seedSchoolConfig(
    connection: PoolConnection,
    activeConfig: { currentQuarter: number; numQuarters: 3 | 4 } = { currentQuarter: 1, numQuarters: 4 }
): Promise<void> {
    console.log("Seeding school_info...");
    await connection.execute(
        "INSERT INTO school_info(schoolId, name, district, division, region, principal, address) VALUES(?,?,?,?,?,?,?)",
        sql(
            12345,
            "GradeSync National High School",
            "District I",
            "City Schools Division",
            "National Capital Region",
            "Dr. Juanito Ramos",
            "Manila, Philippines"
        )
    );

    console.log("Seeding academic_settings...");
    await connection.execute(
        "INSERT INTO academic_settings(currentQuarter, numQuarters, enrollmentOpen, submissionsLocked) VALUES(?,?,1,0)",
        sql(activeConfig.currentQuarter, activeConfig.numQuarters)
    );

    console.log("Seeding landing_content...");
    for (const [section, content] of Object.entries(LANDING_CONTENT_SEED)) {
        await connection.execute(
            "INSERT IGNORE INTO landing_content (section, content) VALUES (?, ?)",
            sql(section, JSON.stringify(content))
        );
    }
}
