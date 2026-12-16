import type { PoolConnection, ResultSetHeader } from "mysql2/promise";
import { CLASSROOM_SEEDS, CLASS_SUBJECT_PLAN } from "./classrooms.seeder.js";
import { FACULTY_SEEDS } from "./faculties.seeder.js";
import { sql } from "./utils.js";

export function getStudentClassroomIndex(index: number, totalClassrooms: number): number {
    if (index < 10) {
        return index % 5;
    }
    return (index - 10) % totalClassrooms;
}

/** Seeds active-term student enrollments. */
export async function seedEnrollments(
    connection: PoolConnection,
    studentIds: number[],
    classroomIds: number[],
    activeSchoolYearId: number
): Promise<number[]> {
    console.log("Seeding enrollments...");
    const enrollmentIds: number[] = [];
    for (let i = 0; i < studentIds.length; i += 1) {
        const ci = getStudentClassroomIndex(i, classroomIds.length);
        const [result] = await connection.execute<ResultSetHeader>(
            "INSERT INTO enrollments(dateEnrolled, classId, schoolYearId, studentId, status) VALUES(CURDATE(),?,?,?, 'enrolled')",
            sql(classroomIds[ci]!, activeSchoolYearId, studentIds[i]!)
        );
        enrollmentIds.push(result.insertId);
    }
    return enrollmentIds;
}

/** Seeds initial subject selections (`enrollment_details`) for active enrollments. */
export async function seedEnrollmentDetails(
    connection: PoolConnection,
    enrollmentIds: number[],
    classroomCount: number,
    subjectIds: number[]
): Promise<void> {
    console.log("Seeding enrollment_details...");
    for (let i = 0; i < enrollmentIds.length; i += 1) {
        const classIdx = getStudentClassroomIndex(i, classroomCount);
        const planEntry = CLASS_SUBJECT_PLAN.find(([ci]) => ci === classIdx);
        if (!planEntry) continue;

        const [, subjectIdxs] = planEntry;
        for (let si = 0; si < Math.min(2, subjectIdxs.length); si += 1) {
            await connection.execute(
                "INSERT INTO enrollment_details(enrollmentId, subjectId) VALUES(?,?)",
                sql(enrollmentIds[i]!, subjectIds[subjectIdxs[si]!]!)
            );
        }
    }
}

/** Seeds initial `student_academic_records` header rows for active enrollments. */
export async function seedInitialStudentRecords(
    connection: PoolConnection,
    enrollmentIds: number[],
    classroomCount: number,
    numQuarters = 4
): Promise<number[]> {
    console.log("Seeding student_academic_records...");
    const recordIds: number[] = [];
    for (let i = 0; i < enrollmentIds.length; i += 1) {
        const ci = getStudentClassroomIndex(i, classroomCount);
        const t = FACULTY_SEEDS[ci]!;
        const adviserName = `${t.firstname} ${t.middlename} ${t.lastname}${t.suffix ? " " + t.suffix : ""}`;
        const [result] = await connection.execute<ResultSetHeader>(
            "INSERT INTO student_academic_records(enrollmentId, classSection, classGradeLevel, adviserName, numQuarters) VALUES(?,?,?,?,?)",
            sql(enrollmentIds[i]!, CLASSROOM_SEEDS[ci]!.section, CLASSROOM_SEEDS[ci]!.gradeLevel, adviserName, numQuarters)
        );
        recordIds.push(result.insertId);
    }
    return recordIds;
}
