import type { PoolConnection } from "mysql2/promise";
import { DEMO_GRADEBOOK_ROOM_A_STUDENT_INDICES } from "./grades.seeder.js";
import { sql } from "./utils.js";

/** Seeds per-subject `student_attendance` demo records for Quarter 1 matching gradebook students. */
export async function seedAttendanceDemoData(
    connection: PoolConnection,
    csByClassSubject: Map<string, number>,
    enrollmentIds: number[]
): Promise<number> {
    console.log("Seeding student_attendance (per subject)...");
    const gradebookEnrollmentIds = DEMO_GRADEBOOK_ROOM_A_STUDENT_INDICES.map((i) => enrollmentIds[i]!);
    let attendanceCount = 0;
    const attendanceDays = 8;
    const attendanceQuarter = 1;
    const attendanceSeeds: { subjectIdx: number; absences: [number[], number[]] }[] = [
        { subjectIdx: 0, absences: [[], [2, 5]] }, // Mathematics
        { subjectIdx: 1, absences: [[], [4]] },    // English
        { subjectIdx: 2, absences: [[3], []] },    // Science
    ];

    const today = new Date();
    for (const seedItem of attendanceSeeds) {
        const csId = csByClassSubject.get(`0-${seedItem.subjectIdx}`);
        if (csId === undefined) {
            throw new Error(
                `Seed attendance: no class_subjects row for classroom 0, subject ${seedItem.subjectIdx}`
            );
        }
        for (let day = 1; day <= attendanceDays; day += 1) {
            const date = new Date(today);
            date.setDate(today.getDate() - (attendanceDays - day));
            const dateStr = [
                date.getFullYear(),
                String(date.getMonth() + 1).padStart(2, "0"),
                String(date.getDate()).padStart(2, "0"),
            ].join("-");
            for (let si = 0; si < gradebookEnrollmentIds.length; si += 1) {
                const absentDays = seedItem.absences[si] ?? [];
                const status = absentDays.includes(day) ? "absent" : "present";
                await connection.execute(
                    "INSERT INTO student_attendance(classSubjectId, enrollmentId, status, date, quarter) VALUES(?,?,?,?,?)",
                    sql(csId, gradebookEnrollmentIds[si]!, status, dateStr, attendanceQuarter)
                );
                attendanceCount += 1;
            }
        }
    }

    return attendanceCount;
}
