import dotenv from "dotenv";
dotenv.config();

const isProduction = process.env.NODE_ENV === "production";
const envPath = isProduction ? ".env" : ".env.example";
dotenv.config({ path: envPath, override: true });

import type { PoolConnection } from "mysql2/promise";
import { getDBPoolConnection } from "../config/database.js";
import { LANDING_CONTENT_SEED } from "../constant/landingSeed.js";

import { seedAttendanceDemoData } from "./attendance.seeder.js";
import { assignClassroomAdvisers, seedClassSubjects, seedClassrooms } from "./classrooms.seeder.js";
import { seedEnrollmentDetails, seedEnrollments, seedInitialStudentRecords } from "./enrollments.seeder.js";
import { seedFaculties, seedFacultySubjectAssignments } from "./faculties.seeder.js";
import { seedGradingDemoData, seedGradingSubmissions } from "./grades.seeder.js";
import { seedPdfHistory } from "./pdfHistory.seeder.js";
import { seedSchoolConfig } from "./schoolConfig.seeder.js";
import { seedSchoolYears } from "./schoolYears.seeder.js";
import { seedStudentsAndRecords } from "./studentRecords.seeder.js";
import { seedStudentsBatch, seedStudentsOnly } from "./students.seeder.js";
import { seedSubjects } from "./subjects.seeder.js";
import { seedUsers } from "./users.seeder.js";
import { hashDefaultPassword } from "./utils.js";

async function clearDatabaseInDependencyOrder(connection: PoolConnection): Promise<void> {
    console.log("Clearing existing data...");

    // Audits & amendment requests
    await connection.execute("DELETE FROM amendment_audit_logs");
    await connection.execute("DELETE FROM amendment_permissions");
    await connection.execute("DELETE FROM amendment_requests");
    await connection.execute("DELETE FROM activity_audit_logs");

    // Academic submissions & records
    await connection.execute("DELETE FROM class_subject_submissions");
    await connection.execute("DELETE FROM student_academic_record_quarters");
    await connection.execute("DELETE FROM student_academic_record_subjects");
    await connection.execute("DELETE FROM student_academic_records");
    await connection.execute("DELETE FROM student_scores");
    await connection.execute("DELETE FROM student_attendance");
    await connection.execute("DELETE FROM class_daily_attendance");
    await connection.execute("DELETE FROM assessments");
    await connection.execute("DELETE FROM grading_weights");
    await connection.execute("DELETE FROM student_academic_record_components");
    await connection.execute("DELETE FROM subject_components");
    await connection.execute("DELETE FROM class_subjects");
    await connection.execute("DELETE FROM enrollment_details");
    await connection.execute("DELETE FROM enrollments");

    // Structure & assignments
    await connection.execute("UPDATE classrooms SET adviserFacultyId = NULL");
    await connection.execute("DELETE FROM faculty_subject_assignment");
    await connection.execute("DELETE FROM classrooms");
    await connection.execute("DELETE FROM subjects");

    // Persons & login accounts
    await connection.execute("DELETE FROM students");
    await connection.execute("DELETE FROM faculties");
    await connection.execute("DELETE FROM users");

    // Academic calendar & school config
    await connection.execute("DELETE FROM academic_settings");
    await connection.execute("DELETE FROM schoolyear");
    await connection.execute("DELETE FROM school_info");
}

/**
 * Primary Master Seed Orchestrator.
 * Clears the database and delegates to each domain seeder in FK dependency order.
 */
export async function seed(): Promise<void> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        await clearDatabaseInDependencyOrder(connection);

        const passwordHash = await hashDefaultPassword();
        const { registerUserId, facultyUserIds, studentUserIds } = await seedUsers(connection, passwordHash);
        const facultyIds = await seedFaculties(connection, facultyUserIds, registerUserId);
        const studentIds = await seedStudentsBatch(connection, studentUserIds);
        const subjectIds = await seedSubjects(connection);
        const classroomIds = await seedClassrooms(connection);
        const { schoolYearIds, activeSchoolYearId, activeNumQuarters, activeCurrentQuarter } =
            await seedSchoolYears(connection);

        await assignClassroomAdvisers(connection, facultyIds, classroomIds);
        const tsaIds = await seedFacultySubjectAssignments(connection, facultyIds, subjectIds);

        const enrollmentIds = await seedEnrollments(connection, studentIds, classroomIds, activeSchoolYearId);
        const { csCount, csByClassSubject } = await seedClassSubjects(
            connection,
            classroomIds,
            facultyIds,
            subjectIds
        );
        await seedEnrollmentDetails(connection, enrollmentIds, classroomIds.length, subjectIds);
        const recordIds = await seedInitialStudentRecords(
            connection,
            enrollmentIds,
            classroomIds.length,
            activeNumQuarters
        );

        const { weightsCount, assessmentCount, scoreCount } = await seedGradingDemoData(
            connection,
            csByClassSubject,
            enrollmentIds
        );
        const attendanceCount = await seedAttendanceDemoData(connection, csByClassSubject, enrollmentIds);

        await seedSchoolConfig(connection, {
            currentQuarter: activeCurrentQuarter,
            numQuarters: activeNumQuarters,
        });
        const pdfResult = await seedPdfHistory(connection);
        const extraRecordResult = await seedStudentsAndRecords(connection);

        await connection.commit();

        const submittedCount = await seedGradingSubmissions(classroomIds, enrollmentIds, facultyIds);

        console.log("\n==========================================");
        console.log("  SEED COMPLETE!");
        console.log("==========================================");
        console.log(`  Users:                      ${3 + facultyIds.length + studentIds.length + 1}`);
        console.log(`  Faculties:                  ${facultyIds.length + 1} (${facultyIds.length} teachers + 1 register)`);
        console.log(`  Students:                   ${studentIds.length + 1}`);
        console.log(`  Subjects:                   ${subjectIds.length}`);
        console.log(`  Classrooms:                 ${classroomIds.length}`);
        console.log(`  Schoolyears:                ${schoolYearIds.length}`);
        console.log(`  TSA assignments:            ${tsaIds.flat().length}`);
        console.log(
            `  Enrollments:                ${enrollmentIds.length + pdfResult.enrollmentsCount + extraRecordResult.recordsCreated}`
        );
        console.log(`  class_subjects:             ${csCount}`);
        console.log(
            `  student_academic_records:   ${recordIds.length + pdfResult.enrollmentsCount + extraRecordResult.recordsCreated}`
        );
        console.log(`  student-record submissions: ${submittedCount}`);
        console.log(`  Assessments:                ${assessmentCount}`);
        console.log(`  student_scores:             ${scoreCount}`);
        console.log(`  student_attendance:         ${attendanceCount}`);
        console.log(`  grading_weights:            ${weightsCount}`);
        console.log(`  school_info:                1`);
        console.log(`  landing_content:            ${Object.keys(LANDING_CONTENT_SEED).length} sections`);
        console.log("==========================================");
        console.log("  Default password for all users: password123");
        console.log("==========================================\n");
    } catch (err) {
        await connection.rollback();
        console.error("Seed failed, transaction rolled back.", err);
        process.exit(1);
    } finally {
        connection.release();
        await pool.end();
    }
}

export { seedPdfHistory, seedStudentsAndRecords, seedStudentsOnly };

const invoked = process.argv[1]?.replace(/\\/g, "/") ?? "";
const isDirectRun =
    import.meta.url === `file:///${invoked}` ||
    invoked.endsWith("seeders/index.ts") ||
    invoked.endsWith("seeders/index.js");

if (isDirectRun) {
    const args = process.argv.slice(2);
    const studentsOnly = args.includes("--students-only") || args.includes("--students");
    const pdfOnly = args.includes("--pdf-only") || args.includes("--pdf");
    const recordsOnly = args.includes("--records-only") || args.includes("--student-records");

    if (studentsOnly) {
        const pool = getDBPoolConnection();
        seedStudentsOnly()
            .then(async () => {
                await pool.end();
                process.exit(0);
            })
            .catch(async (err) => {
                console.error(err);
                await pool.end();
                process.exit(1);
            });
    } else if (pdfOnly) {
        const pool = getDBPoolConnection();
        seedPdfHistory()
            .then(async () => {
                await pool.end();
                process.exit(0);
            })
            .catch(async (err) => {
                console.error(err);
                await pool.end();
                process.exit(1);
            });
    } else if (recordsOnly) {
        const pool = getDBPoolConnection();
        seedStudentsAndRecords()
            .then(async () => {
                await pool.end();
                process.exit(0);
            })
            .catch(async (err) => {
                console.error(err);
                await pool.end();
                process.exit(1);
            });
    } else {
        seed()
            .then(() => process.exit(0))
            .catch((err) => {
                console.error(err);
                process.exit(1);
            });
    }
}
