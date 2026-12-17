import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { CLASSROOM_SEEDS, CLASS_SUBJECT_PLAN } from "./classrooms.seeder.js";
import { FACULTY_SEEDS, formatFacultyName } from "./faculties.seeder.js";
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

/** Seeds all configured classroom subject selections (`enrollment_details`) for active enrollments. */
export async function seedEnrollmentDetails(
    connection: PoolConnection,
    enrollmentIds: number[],
    classroomCount: number,
    subjectIds: number[]
): Promise<void> {
    console.log("Seeding enrollment_details...");
    const [enrollmentClassRows] = await connection.execute<RowDataPacket[]>(
        "SELECT id AS enrollmentId, classId FROM enrollments"
    );
    const classIdByEnrollmentId = new Map<number, number>(
        enrollmentClassRows.map((row) => [Number(row.enrollmentId), Number(row.classId)])
    );

    const [classSubjectRows] = await connection.execute<RowDataPacket[]>(
        "SELECT DISTINCT classId, subjectId FROM class_subjects ORDER BY classId, subjectId"
    );
    const subjectIdsByClassId = new Map<number, number[]>();
    for (const row of classSubjectRows) {
        const cId = Number(row.classId);
        const list = subjectIdsByClassId.get(cId) ?? [];
        list.push(Number(row.subjectId));
        subjectIdsByClassId.set(cId, list);
    }

    for (let i = 0; i < enrollmentIds.length; i += 1) {
        const enrollmentId = enrollmentIds[i]!;
        const classId = classIdByEnrollmentId.get(enrollmentId);
        const assignedSubjectIds = classId !== undefined ? subjectIdsByClassId.get(classId) : undefined;

        let targetSubjectIds: number[];
        if (assignedSubjectIds && assignedSubjectIds.length > 0) {
            targetSubjectIds = assignedSubjectIds;
        } else {
            const classIdx = getStudentClassroomIndex(i, classroomCount);
            const planEntry = CLASS_SUBJECT_PLAN.find(([ci]) => ci === classIdx);
            targetSubjectIds = planEntry
                ? planEntry[1].map((subjIdx) => subjectIds[subjIdx]!).filter((id) => Number.isFinite(id))
                : [];
        }

        for (const subjectId of targetSubjectIds) {
            await connection.execute(
                "INSERT INTO enrollment_details(enrollmentId, subjectId) VALUES(?,?)",
                sql(enrollmentId, subjectId)
            );
        }
    }
}

/** Seeds initial `student_academic_records` header rows for active enrollments. */
export async function seedInitialStudentRecords(
    connection: PoolConnection,
    enrollmentIds: number[],
    classroomCount: number,
    numQuarters: 3 | 4
): Promise<number[]> {
    console.log("Seeding student_academic_records...");
    const recordIds: number[] = [];
    for (let i = 0; i < enrollmentIds.length; i += 1) {
        const ci = getStudentClassroomIndex(i, classroomCount);
        const adviserName = formatFacultyName(FACULTY_SEEDS[ci]!);
        const [result] = await connection.execute<ResultSetHeader>(
            "INSERT INTO student_academic_records(enrollmentId, classSection, classGradeLevel, adviserName, numQuarters) VALUES(?,?,?,?,?)",
            sql(enrollmentIds[i]!, CLASSROOM_SEEDS[ci]!.section, CLASSROOM_SEEDS[ci]!.gradeLevel, adviserName, numQuarters)
        );
        recordIds.push(result.insertId);
    }
    return recordIds;
}
