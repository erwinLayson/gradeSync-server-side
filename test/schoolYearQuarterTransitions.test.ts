import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";

import { count, getTestConnection, insert, select } from "./helpers/db.js";
import {
    activateSchoolYearService,
    createSchoolYearService,
    setSchoolYearStatusService,
} from "../src/service/schoolYear.js";
import {
    checkQuarter4DataExists,
    checkSchoolYearGradingImpact,
    getAcademicSettingsService,
    getNumQuartersForSchoolYear,
    updateAcademicSettingsService,
} from "../src/service/academicSettings.js";
import { getStudentReportCardService } from "../src/service/studentsReportCard.js";
import {
    assertQuarterCompleteService,
    StudentRecordPDFDetailsService,
} from "../src/service/studentRecord.js";
import { getStudentAcademicHistoryService } from "../src/service/studentClasses.js";
import { getPastSubmittedGradesService } from "../src/service/pastGrades.js";
import { clearAllFromClassService } from "../src/service/enrollments.js";
import { setClassAdviserService } from "../src/service/classrooms.js";
import { BadRequestError } from "../src/middleware/errors.js";

/**
 * End-to-end integration tests for multi-year grading period transitions
 * (3 Quarters <-> 4 Quarters and 3 -> 4 -> 3 -> 4) covering Scenarios A through E
 * plus completed-year locks and scoped Quarter-4 impact safeguards.
 */
describe("School-year specific academic quarter configuration and historical preservation", () => {
    let connection: PoolConnection;
    let baselineSettings: {
        id: number;
        currentQuarter: number;
        numQuarters: number;
        enrollmentOpen: number;
        submissionsLocked: number;
    } | null = null;
    let baselineActiveSyId: number | null = null;

    // Entities created during each test, deleted in FK-safe order in afterEach
    let createdSchoolYearIds: number[] = [];
    let createdEnrollmentIds: number[] = [];
    let createdClassSubjectIds: number[] = [];
    let createdClassroomIds: number[] = [];
    let createdSubjectIds: number[] = [];
    let createdFacultyIds: number[] = [];
    let createdStudentIds: number[] = [];
    let createdUserIds: number[] = [];
    let sequence = 0;

    let baseStartCursor = 3000;

    beforeAll(async () => {
        connection = await getTestConnection();
        const maxRows = await select<{ maxSy: number | null }>(
            connection,
            "SELECT MAX(CAST(startYear AS UNSIGNED)) AS maxSy FROM schoolyear"
        );
        baseStartCursor = Math.max(3000, Number(maxRows[0]?.maxSy ?? 3000) + 20);
        const rows = await select<{
            id: number;
            currentQuarter: number;
            numQuarters: number;
            enrollmentOpen: number;
            submissionsLocked: number;
        }>(
            connection,
            "SELECT id, currentQuarter, numQuarters, enrollmentOpen, submissionsLocked FROM academic_settings LIMIT 1"
        );
        baselineSettings = rows[0] ?? null;

        const [syRows] = await connection.execute<RowDataPacket[]>(
            "SELECT id FROM schoolyear WHERE isActive = 1 LIMIT 1"
        );
        baselineActiveSyId = (syRows[0] as { id: number } | undefined)?.id ?? null;
    });

    afterEach(async () => {
        // Restore active school year & academic_settings first
        await connection.execute("UPDATE schoolyear SET isActive = 0 WHERE isActive = 1");
        if (baselineActiveSyId !== null) {
            await connection.execute("UPDATE schoolyear SET isActive = 1 WHERE id = ?", [baselineActiveSyId]);
        }
        if (baselineSettings !== null) {
            await connection.execute(
                "UPDATE academic_settings SET currentQuarter = ?, numQuarters = ?, enrollmentOpen = ?, submissionsLocked = ? WHERE id = ?",
                [
                    baselineSettings.currentQuarter,
                    baselineSettings.numQuarters,
                    baselineSettings.enrollmentOpen,
                    baselineSettings.submissionsLocked,
                    baselineSettings.id,
                ]
            );
        }

        // Teardown test data in reverse FK dependency order
        for (const eid of createdEnrollmentIds) {
            const recs = await select<{ id: number }>(
                connection,
                "SELECT id FROM student_academic_records WHERE enrollmentId = ?",
                [eid]
            );
            for (const rec of recs) {
                await connection.execute("DELETE FROM student_academic_record_quarters WHERE recordId = ?", [rec.id]);
                await connection.execute("DELETE FROM student_academic_record_subjects WHERE recordId = ?", [rec.id]);
                await connection.execute("DELETE FROM student_academic_records WHERE id = ?", [rec.id]);
            }
            await connection.execute("DELETE FROM student_scores WHERE enrollmentId = ?", [eid]);
            await connection.execute("DELETE FROM student_attendance WHERE enrollmentId = ?", [eid]);
            await connection.execute("DELETE FROM class_daily_attendance WHERE enrollmentId = ?", [eid]);
            await connection.execute("DELETE FROM enrollment_details WHERE enrollmentId = ?", [eid]);
            await connection.execute("DELETE FROM enrollments WHERE id = ?", [eid]);
        }

        for (const csid of createdClassSubjectIds) {
            await connection.execute("DELETE FROM class_subject_submissions WHERE classSubjectId = ?", [csid]);
            await connection.execute("DELETE FROM assessments WHERE classSubjectId = ?", [csid]);
            await connection.execute("DELETE FROM class_subjects WHERE id = ?", [csid]);
        }

        for (const cid of createdClassroomIds) {
            await connection.execute("DELETE FROM classrooms WHERE id = ?", [cid]);
        }

        for (const sid of createdSubjectIds) {
            await connection.execute("DELETE FROM subjects WHERE id = ?", [sid]);
        }

        for (const fid of createdFacultyIds) {
            await connection.execute("DELETE FROM faculties WHERE id = ?", [fid]);
        }

        for (const stid of createdStudentIds) {
            await connection.execute("DELETE FROM students WHERE id = ?", [stid]);
        }

        for (const uid of createdUserIds) {
            await connection.execute("DELETE FROM users WHERE id = ?", [uid]);
        }

        for (const syid of createdSchoolYearIds) {
            await connection.execute("DELETE FROM schoolyear WHERE id = ?", [syid]);
        }

        createdSchoolYearIds = [];
        createdEnrollmentIds = [];
        createdClassSubjectIds = [];
        createdClassroomIds = [];
        createdSubjectIds = [];
        createdFacultyIds = [];
        createdStudentIds = [];
        createdUserIds = [];
    });

    afterAll(() => {
        connection.release();
    });

    function nextTag(): string {
        sequence += 1;
        return `${Date.now().toString(36)}${sequence}`.slice(-10);
    }

    async function createStudentAndFaculty(tag: string) {
        const facEmail = `tr.fac.${tag}@test.local`;
        const facUserId = await insert(
            connection,
            "INSERT INTO users(email, password, role, status) VALUES(?,?,?,?)",
            [facEmail, "hash", "teacher", "active"]
        );
        createdUserIds.push(facUserId);
        const facultyId = await insert(
            connection,
            "INSERT INTO faculties(email, firstname, middlename, lastname, gender, userId) VALUES(?,?,?,?,?,?)",
            [facEmail, "Fac", "T", `User${tag}`, "Female", facUserId]
        );
        createdFacultyIds.push(facultyId);

        const stuEmail = `tr.stu.${tag}@test.local`;
        const stuUserId = await insert(
            connection,
            "INSERT INTO users(email, password, role, status) VALUES(?,?,?,?)",
            [stuEmail, "hash", "student", "active"]
        );
        createdUserIds.push(stuUserId);
        const studentId = await insert(
            connection,
            "INSERT INTO students(userId, email, lrn, firstname, middlename, lastname, sex, status) VALUES(?,?,?,?,?,?,?,?)",
            [stuUserId, stuEmail, `8${tag}`.slice(0, 20), "Stu", "T", `Grad${tag}`, "Male", "active"]
        );
        createdStudentIds.push(studentId);

        const subjectId = await insert(
            connection,
            "INSERT INTO subjects(name, code, unit, hasComponents) VALUES(?,?,?,0)",
            [`Math-${tag}`.slice(0, 20), `MTH${tag}`.slice(0, 20), 3]
        );
        createdSubjectIds.push(subjectId);

        return {
            stuUserId,
            studentId,
            facultyId,
            subjectId,
            subjectName: `Math-${tag}`.slice(0, 20),
            subjectCode: `MTH${tag}`.slice(0, 20),
            adviserName: `Adviser ${tag}`.slice(0, 50),
        };
    }

    async function enrollAndFinalizeForYear(params: {
        schoolYearId: number;
        studentId: number;
        facultyId: number;
        subjectId: number;
        subjectName: string;
        subjectCode: string;
        adviserName: string;
        gradeLevel: number;
        section: string;
        numQuarters: 3 | 4;
        grades: [number | null, number | null, number | null, number | null];
    }) {
        const yearTag = nextTag();
        const yearFacEmail = `tr.yfac.${yearTag}@test.local`;
        const yearFacUserId = await insert(
            connection,
            "INSERT INTO users(email, password, role, status) VALUES(?,?,?,?)",
            [yearFacEmail, "hash", "teacher", "active"]
        );
        createdUserIds.push(yearFacUserId);
        const yearFacultyId = await insert(
            connection,
            "INSERT INTO faculties(email, firstname, middlename, lastname, gender, userId) VALUES(?,?,?,?,?,?)",
            [yearFacEmail, "Year", "T", `Adv${yearTag}`, "Female", yearFacUserId]
        );
        createdFacultyIds.push(yearFacultyId);

        const classroomId = await insert(
            connection,
            "INSERT INTO classrooms(section, gradeLevel, status) VALUES(?,?, 'active')",
            [params.section.slice(0, 20), params.gradeLevel]
        );
        createdClassroomIds.push(classroomId);
        await setClassAdviserService(classroomId, yearFacultyId);

        const classSubjectId = await insert(
            connection,
            "INSERT INTO class_subjects(classId, facultyId, subjectId) VALUES(?,?,?)",
            [classroomId, params.facultyId, params.subjectId]
        );
        createdClassSubjectIds.push(classSubjectId);

        const enrollmentId = await insert(
            connection,
            "INSERT INTO enrollments(classId, schoolYearId, studentId, status) VALUES(?,?,?, 'enrolled')",
            [classroomId, params.schoolYearId, params.studentId]
        );
        createdEnrollmentIds.push(enrollmentId);

        await insert(
            connection,
            "INSERT INTO enrollment_details(enrollmentId, subjectId) VALUES(?,?)",
            [enrollmentId, params.subjectId]
        );

        const recordId = await insert(
            connection,
            `INSERT INTO student_academic_records(enrollmentId, classSection, classGradeLevel, adviserName, numQuarters)
             VALUES(?,?,?,?,?)`,
            [enrollmentId, params.section.slice(0, 20), params.gradeLevel, params.adviserName, params.numQuarters]
        );

        await insert(
            connection,
            `INSERT INTO student_academic_record_subjects(recordId, subjectName, subjectCode, q1, q2, q3, q4)
             VALUES(?,?,?,?,?,?,?)`,
            [
                recordId,
                params.subjectName,
                params.subjectCode,
                params.grades[0],
                params.grades[1],
                params.grades[2],
                params.grades[3],
            ]
        );

        for (let q = 1; q <= params.numQuarters; q += 1) {
            await insert(
                connection,
                `INSERT INTO student_academic_record_quarters(recordId, quarter, status, submittedAt, submittedBy)
                 VALUES(?,?,'submitted',NOW(),?)`,
                [recordId, q, params.facultyId]
            );
            await insert(
                connection,
                `INSERT INTO class_subject_submissions(classSubjectId, schoolYearId, quarter, status, submittedAt, submittedBy)
                 VALUES(?,?,?,'submitted',NOW(),?)`,
                [classSubjectId, params.schoolYearId, q, params.facultyId]
            );
        }

        return { classroomId, classSubjectId, enrollmentId, recordId };
    }

    it("Scenario A (3 -> 4): generating a 4-quarter year preserves an earlier 3-quarter year without expecting Q4", async () => {
        const tag = nextTag();
        const people = await createStudentAndFaculty(tag);
        const baseStart = baseStartCursor;
        baseStartCursor += 10;

        const sy1 = await createSchoolYearService({
            startYear: baseStart,
            endYear: baseStart + 1,
            numQuarters: 3,
        });
        createdSchoolYearIds.push(sy1.id);
        expect(sy1.numQuarters).toBe(3);
        await activateSchoolYearService(sy1.id);

        const sy1Data = await enrollAndFinalizeForYear({
            schoolYearId: sy1.id,
            ...people,
            gradeLevel: 7,
            section: `A1-${tag}`,
            numQuarters: 3,
            grades: [86, 88, 90, null], // avg = 88
        });

        await setSchoolYearStatusService(sy1.id, "completed");

        const sy2 = await createSchoolYearService({
            startYear: baseStart + 1,
            endYear: baseStart + 2,
            numQuarters: 4,
        });
        createdSchoolYearIds.push(sy2.id);
        expect(sy2.numQuarters).toBe(4);
        await activateSchoolYearService(sy2.id);

        const sy2Data = await enrollAndFinalizeForYear({
            schoolYearId: sy2.id,
            ...people,
            gradeLevel: 8,
            section: `A2-${tag}`,
            numQuarters: 4,
            grades: [80, 84, 88, 92], // avg = 86
        });

        // Verify SY2 active config is 4 quarters
        const activeSettings = await getAcademicSettingsService();
        expect(activeSettings?.numQuarters).toBe(4);

        // Previous SY1 SF9 still uses 3 quarters and keeps final = 88
        const sy1Card = await getStudentReportCardService(sy1Data.enrollmentId);
        const sy1Subj = sy1Card.subjects[0];
        expect(sy1Subj).toBeDefined();
        expect(sy1Card.numQuarters).toBe(3);
        expect(sy1Subj!.quarters.q4).toBeNull();
        expect(sy1Subj!.finalGrades).toBe(88);
        expect(sy1Card.generalAverages.score).toBe(88);

        // Current SY2 SF9 uses 4 quarters and calculates final = 86
        const sy2Card = await getStudentReportCardService(sy2Data.enrollmentId);
        const sy2Subj = sy2Card.subjects[0];
        expect(sy2Subj).toBeDefined();
        expect(sy2Card.numQuarters).toBe(4);
        expect(Number(sy2Subj!.quarters.q4)).toBe(92);
        expect(sy2Subj!.finalGrades).toBe(86);
        expect(sy2Card.generalAverages.score).toBe(86);
    });

    it("Scenarios B, C, D (4 -> 3 + Progression + Historical Report Retrieval): preserves Q4, final ratings, and SF9/SF10 after switching active setting to 3 quarters", async () => {
        const tag = nextTag();
        const people = await createStudentAndFaculty(tag);
        const baseStart = baseStartCursor;
        baseStartCursor += 10;

        // SY1: 4 quarters, student earns Q1=85, Q2=87, Q3=89, Q4=95 -> avg = 89
        const sy1 = await createSchoolYearService({
            startYear: baseStart,
            endYear: baseStart + 1,
            numQuarters: 4,
        });
        createdSchoolYearIds.push(sy1.id);
        await activateSchoolYearService(sy1.id);

        const sy1Data = await enrollAndFinalizeForYear({
            schoolYearId: sy1.id,
            ...people,
            gradeLevel: 7,
            section: `B1-${tag}`,
            numQuarters: 4,
            grades: [85, 87, 89, 95],
        });

        // Retrieve SF9 BEFORE switching to 3 quarters
        const sy1CardBefore = await getStudentReportCardService(sy1Data.enrollmentId);
        expect(sy1CardBefore.numQuarters).toBe(4);
        expect(sy1CardBefore.subjects[0]!.finalGrades).toBe(89);
        expect(sy1CardBefore.generalAverages.score).toBe(89);

        await setSchoolYearStatusService(sy1.id, "completed");

        // SY2: Student progresses to next SY configured with 3 quarters
        const sy2 = await createSchoolYearService({
            startYear: baseStart + 1,
            endYear: baseStart + 2,
            numQuarters: 3,
        });
        createdSchoolYearIds.push(sy2.id);
        await activateSchoolYearService(sy2.id);

        // Confirm global active settings switched to 3 quarters for SY2
        const sy2Settings = await getAcademicSettingsService();
        expect(sy2Settings?.numQuarters).toBe(3);

        // SY2 enrolls student in Grade 8 under 3 quarters and completes Q1-Q3
        const sy2Data = await enrollAndFinalizeForYear({
            schoolYearId: sy2.id,
            ...people,
            gradeLevel: 8,
            section: `B2-${tag}`,
            numQuarters: 3,
            grades: [90, 92, 94, null], // avg = 92
        });

        // Student has two separate enrollment rows
        expect(
            await count(connection, "SELECT COUNT(*) AS cnt FROM enrollments WHERE studentId = ?", [people.studentId])
        ).toBe(2);

        // Quarter completeness & classroom clear work for 3-quarter SY2 even without Q4
        await expect(assertQuarterCompleteService(3, connection)).resolves.toBeUndefined();
        const clearedSy2 = await clearAllFromClassService(sy2Data.classroomId);
        expect(clearedSy2).toBe(1);

        // Re-retrieve SY1 SF9 while active year is 3 quarters -> IDENTICAL to before
        const sy1CardAfter = await getStudentReportCardService(sy1Data.enrollmentId);
        expect(sy1CardAfter.numQuarters).toBe(4);
        expect(Number(sy1CardAfter.subjects[0]!.quarters.q4)).toBe(95);
        expect(sy1CardAfter.subjects[0]!.finalGrades).toBe(89);
        expect(sy1CardAfter.generalAverages.score).toBe(89);

        // SY1 SF10 PDF details retain Q4 and 89 even though active setting is 3 quarters
        const sf10 = await StudentRecordPDFDetailsService(people.studentId);
        const allSf10Entries = [...sf10.academicRecord.semester1, ...sf10.academicRecord.semester2];
        const sf10Sy1 = allSf10Entries.find((e) => e.enrollmentId === sy1Data.enrollmentId);
        const sf10Sy2 = allSf10Entries.find((e) => e.enrollmentId === sy2Data.enrollmentId);

        expect(sf10Sy1).toBeDefined();
        expect(sf10Sy1!.numQuarters).toBe(4);
        expect(sf10Sy1!.subjects[0]!.q4).toBe(95);
        expect(sf10Sy1!.subjects[0]!.finalRating).toBe(89);
        expect(sf10Sy1!.generalAverage).toBe(89);

        expect(sf10Sy2).toBeDefined();
        expect(sf10Sy2!.numQuarters).toBe(3);
        expect(sf10Sy2!.subjects[0]!.q4).toBeNull();
        expect(sf10Sy2!.subjects[0]!.finalRating).toBe(92);
        expect(sf10Sy2!.generalAverage).toBe(92);

        // Student academic history and past submitted grades both expose per-year quarter arrays
        const history = await getStudentAcademicHistoryService(people.studentId);
        const histSy1 = history.classes.find((c) => c.enrollmentId === sy1Data.enrollmentId);
        const histSy2 = history.classes.find((c) => c.enrollmentId === sy2Data.enrollmentId);
        expect(histSy1).toBeDefined();
        expect(histSy2).toBeDefined();
        expect(histSy1!.numQuarters).toBe(4);
        expect(histSy1!.subjects[0]!.quarters).toEqual([85, 87, 89, 95]);
        expect(histSy2!.numQuarters).toBe(3);
        expect(histSy2!.subjects[0]!.quarters).toEqual([90, 92, 94]);

        const pastGrades = await getPastSubmittedGradesService(people.studentId);
        const pastSy1 = pastGrades.classes.find((c) => c.enrollmentId === sy1Data.enrollmentId);
        const pastSy2 = pastGrades.classes.find((c) => c.enrollmentId === sy2Data.enrollmentId);
        expect(pastSy1).toBeDefined();
        expect(pastSy2).toBeDefined();
        expect(pastSy1!.numQuarters).toBe(4);
        expect(pastSy1!.subjects[0]!.quarters).toHaveLength(4);
        expect(pastSy2!.numQuarters).toBe(3);
        expect(pastSy2!.subjects[0]!.quarters).toHaveLength(3);
    });

    it("Scenario E (3 -> 4 -> 3 -> 4 transitions): each year keeps its exact configuration and averages across four transitions", async () => {
        const tag = nextTag();
        const people = await createStudentAndFaculty(tag);
        const baseStart = baseStartCursor;
        baseStartCursor += 10;

        const configs: { nq: 3 | 4; grades: [number, number, number, number | null]; expectedAvg: number }[] = [
            { nq: 3, grades: [82, 84, 86, null], expectedAvg: 84 },
            { nq: 4, grades: [85, 87, 89, 95], expectedAvg: 89 },
            { nq: 3, grades: [90, 93, 96, null], expectedAvg: 93 },
            { nq: 4, grades: [88, 90, 92, 94], expectedAvg: 91 },
        ];

        const enrolledRecords: { enrollmentId: number; nq: 3 | 4; expectedAvg: number }[] = [];

        for (let i = 0; i < configs.length; i += 1) {
            const cfg = configs[i]!;
            const sy = await createSchoolYearService({
                startYear: baseStart + i,
                endYear: baseStart + i + 1,
                numQuarters: cfg.nq,
            });
            createdSchoolYearIds.push(sy.id);
            await activateSchoolYearService(sy.id);

            const enrolled = await enrollAndFinalizeForYear({
                schoolYearId: sy.id,
                ...people,
                gradeLevel: 7 + i,
                section: `E${i + 1}-${tag}`,
                numQuarters: cfg.nq,
                grades: cfg.grades,
            });
            enrolledRecords.push({ enrollmentId: enrolled.enrollmentId, nq: cfg.nq, expectedAvg: cfg.expectedAvg });

            if (i < configs.length - 1) {
                await setSchoolYearStatusService(sy.id, "completed");
            }
        }

        // With the 4th year (4 quarters) now active, verify every prior year retains its own structure & grades
        for (const item of enrolledRecords) {
            const card = await getStudentReportCardService(item.enrollmentId);
            const subj = card.subjects[0]!;
            expect(card.numQuarters).toBe(item.nq);
            expect(subj.finalGrades).toBe(item.expectedAvg);
            expect(card.generalAverages.score).toBe(item.expectedAvg);
            if (item.nq === 3) {
                expect(subj.quarters.q4).toBeNull();
            } else {
                expect(subj.quarters.q4).not.toBeNull();
            }
        }
    });

    it("Safeguards: blocks modifying completed years, scopes Q4 warnings to the target year, and preserves Q4 rows on forced switch", async () => {
        const tag = nextTag();
        const people = await createStudentAndFaculty(tag);
        const baseStart = baseStartCursor;
        baseStartCursor += 10;

        // Completed SY1 with Q4 assessment/score data
        const sy1 = await createSchoolYearService({
            startYear: baseStart,
            endYear: baseStart + 1,
            numQuarters: 4,
        });
        createdSchoolYearIds.push(sy1.id);

        const sy1Data = await enrollAndFinalizeForYear({
            schoolYearId: sy1.id,
            ...people,
            gradeLevel: 7,
            section: `S1-${tag}`,
            numQuarters: 4,
            grades: [84, 86, 88, 90],
        });

        const sy1AssessmentQ4 = await insert(
            connection,
            `INSERT INTO assessments(classSubjectId, quarter, type, title, maxScore)
             VALUES(?, 4, 'written_work', ?, 20.00)`,
            [sy1Data.classSubjectId, `Q4-SY1-${tag}`]
        );
        await insert(
            connection,
            "INSERT INTO student_scores(assessmentId, enrollmentId, score) VALUES(?,?,18)",
            [sy1AssessmentQ4, sy1Data.enrollmentId]
        );

        await setSchoolYearStatusService(sy1.id, "completed");

        // Attempting to alter a completed school year must fail
        await expect(
            updateAcademicSettingsService({ schoolYearId: sy1.id, numQuarters: 3 }, true)
        ).rejects.toBeInstanceOf(BadRequestError);

        // Ongoing SY2 created with 4 quarters (has NO Q4 data of its own)
        const sy2 = await createSchoolYearService({
            startYear: baseStart + 1,
            endYear: baseStart + 2,
            numQuarters: 4,
        });
        createdSchoolYearIds.push(sy2.id);
        await activateSchoolYearService(sy2.id);

        // Scoped check for SY2 must NOT false-positive from SY1's Q4 data
        const sy2Q4Check = await checkQuarter4DataExists(sy2.id);
        expect(sy2Q4Check.hasQuarter4Data).toBe(false);

        const sy1Q4Check = await checkQuarter4DataExists(sy1.id);
        expect(sy1Q4Check.hasQuarter4Data).toBe(true);

        // Now add Q4 assessment + submission inside SY2 and check impact & warning
        const sy2ClassroomId = await insert(
            connection,
            "INSERT INTO classrooms(section, gradeLevel, status) VALUES(?,?, 'active')",
            [`S2-${tag}`.slice(0, 20), 8]
        );
        createdClassroomIds.push(sy2ClassroomId);
        const sy2ClassSubjId = await insert(
            connection,
            "INSERT INTO class_subjects(classId, facultyId, subjectId) VALUES(?,?,?)",
            [sy2ClassroomId, people.facultyId, people.subjectId]
        );
        createdClassSubjectIds.push(sy2ClassSubjId);
        const sy2EnrollmentId = await insert(
            connection,
            "INSERT INTO enrollments(classId, schoolYearId, studentId, status) VALUES(?,?,?, 'enrolled')",
            [sy2ClassroomId, sy2.id, people.studentId]
        );
        createdEnrollmentIds.push(sy2EnrollmentId);
        const sy2AssessmentQ4 = await insert(
            connection,
            `INSERT INTO assessments(classSubjectId, quarter, type, title, maxScore)
             VALUES(?, 4, 'written_work', ?, 20.00)`,
            [sy2ClassSubjId, `Q4-SY2-${tag}`]
        );
        await insert(
            connection,
            "INSERT INTO student_scores(assessmentId, enrollmentId, score) VALUES(?,?,19)",
            [sy2AssessmentQ4, sy2EnrollmentId]
        );

        const impact = await checkSchoolYearGradingImpact(sy2.id);
        expect(impact.schoolYearId).toBe(sy2.id);
        expect(impact.enrollmentsCount).toBe(1);
        expect(impact.hasQuarter4Data).toBe(true);
        expect(impact.quarter4Counts.assessments).toBe(1);
        expect(impact.quarter4Counts.scores).toBe(1);

        // Unconfirmed switch 4 -> 3 returns quarter4Warning and keeps numQuarters at 4
        const unconfirmed = await updateAcademicSettingsService({ schoolYearId: sy2.id, numQuarters: 3 });
        expect(unconfirmed.quarter4Warning).toBeDefined();
        expect(unconfirmed.settings.numQuarters).toBe(4);

        // Confirmed switch 4 -> 3 updates SY2 without deleting the underlying Q4 score row
        const confirmed = await updateAcademicSettingsService(
            { schoolYearId: sy2.id, numQuarters: 3 },
            true
        );
        expect(confirmed.settings.numQuarters).toBe(3);
        expect(await getNumQuartersForSchoolYear(sy2.id)).toBe(3);
        expect(
            await count(
                connection,
                "SELECT COUNT(*) AS cnt FROM student_scores WHERE assessmentId = ? AND enrollmentId = ?",
                [sy2AssessmentQ4, sy2EnrollmentId]
            )
        ).toBe(1);

        // Editing an inactive upcoming year (sy3) updates only sy3 without altering active SY2's settings
        const sy3 = await createSchoolYearService({
            startYear: baseStart + 2,
            endYear: baseStart + 3,
            numQuarters: 4,
        });
        createdSchoolYearIds.push(sy3.id);
        await updateAcademicSettingsService({ schoolYearId: sy3.id, numQuarters: 3 });
        expect(await getNumQuartersForSchoolYear(sy3.id)).toBe(3);
        expect((await getAcademicSettingsService())?.numQuarters).toBe(3);

        await updateAcademicSettingsService({ schoolYearId: sy3.id, numQuarters: 4 });
        expect(await getNumQuartersForSchoolYear(sy3.id)).toBe(4);
        // Active SY2 stays at 3 quarters even after inactive SY3 switched to 4
        expect((await getAcademicSettingsService())?.numQuarters).toBe(3);

        // Activating SY1 (after reopening) or SY3 syncs active academic_settings accurately
        await setSchoolYearStatusService(sy1.id, "ongoing");
        await activateSchoolYearService(sy1.id);
        const reactivatedSettings = await getAcademicSettingsService();
        expect(reactivatedSettings?.numQuarters).toBe(4);
    });
});
