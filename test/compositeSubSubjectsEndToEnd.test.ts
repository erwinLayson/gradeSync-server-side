import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";

// Loads .env / .env.example cleanly while test/setupEnv.ts locks DB_NAME to gradesync_test.
import app from "../src/app.js";

import { HTMLRenderer } from "../src/helper/HTMLRenderer.js";
import { createSubjectService, updateSubjectService } from "../src/service/subjects.js";
import { updateComponentService } from "../src/service/subjectComponents.js";
import {
    getClassRecordsService,
    getSubjectClassRecordsService,
    StudentRecordPDFDetailsService,
    submitStudentRecordService,
} from "../src/service/studentRecord.js";
import { getPastSubmittedGradesService } from "../src/service/pastGrades.js";
import { getStudentAcademicHistoryService } from "../src/service/studentClasses.js";
import { seedEnrollmentDetails } from "../src/seeders/enrollments.seeder.js";
import { seedGradingDemoData } from "../src/seeders/grades.seeder.js";
import { ensureMapehComponentsExist, ensureSubjectsExist, MAPEH_SUBJECT_CODE, SUBJECT_SEEDS } from "../src/seeders/subjects.seeder.js";
import { getTestConnection, insert } from "./helpers/db.js";

interface TestCleanupState {
    userIds: number[];
    studentIds: number[];
    facultyIds: number[];
    subjectIds: number[];
    classroomIds: number[];
    classSubjectIds: number[];
    enrollmentIds: number[];
    recordIds: number[];
    createdActiveSyId: number | null;
}

function emptyCleanup(): TestCleanupState {
    return {
        userIds: [],
        studentIds: [],
        facultyIds: [],
        subjectIds: [],
        classroomIds: [],
        classSubjectIds: [],
        enrollmentIds: [],
        recordIds: [],
        createdActiveSyId: null,
    };
}

async function cleanupTestState(connection: PoolConnection, state: TestCleanupState): Promise<void> {
    if (state.recordIds.length > 0) {
        const ph = state.recordIds.map(() => "?").join(",");
        await connection.execute(
            `DELETE FROM student_academic_record_components WHERE subjectRowId IN (SELECT id FROM student_academic_record_subjects WHERE recordId IN (${ph}))`,
            state.recordIds
        );
        await connection.execute(`DELETE FROM student_academic_record_subjects WHERE recordId IN (${ph})`, state.recordIds);
        await connection.execute(`DELETE FROM student_academic_record_quarters WHERE recordId IN (${ph})`, state.recordIds);
        await connection.execute(`DELETE FROM student_academic_records WHERE id IN (${ph})`, state.recordIds);
    }
    if (state.enrollmentIds.length > 0) {
        const ph = state.enrollmentIds.map(() => "?").join(",");
        await connection.execute(`DELETE FROM student_scores WHERE enrollmentId IN (${ph})`, state.enrollmentIds);
        await connection.execute(`DELETE FROM student_attendance WHERE enrollmentId IN (${ph})`, state.enrollmentIds);
        await connection.execute(`DELETE FROM class_daily_attendance WHERE enrollmentId IN (${ph})`, state.enrollmentIds);
        await connection.execute(`DELETE FROM enrollment_details WHERE enrollmentId IN (${ph})`, state.enrollmentIds);
        await connection.execute(`DELETE FROM enrollments WHERE id IN (${ph})`, state.enrollmentIds);
    }
    if (state.classSubjectIds.length > 0) {
        const ph = state.classSubjectIds.map(() => "?").join(",");
        await connection.execute(`DELETE FROM assessments WHERE classSubjectId IN (${ph})`, state.classSubjectIds);
        await connection.execute(`DELETE FROM class_subject_submissions WHERE classSubjectId IN (${ph})`, state.classSubjectIds);
        await connection.execute(`DELETE FROM grading_weights WHERE classSubjectId IN (${ph})`, state.classSubjectIds);
        await connection.execute(`DELETE FROM class_subjects WHERE id IN (${ph})`, state.classSubjectIds);
    }
    if (state.classroomIds.length > 0) {
        const ph = state.classroomIds.map(() => "?").join(",");
        await connection.execute(`DELETE FROM classrooms WHERE id IN (${ph})`, state.classroomIds);
    }
    if (state.subjectIds.length > 0) {
        const ph = state.subjectIds.map(() => "?").join(",");
        await connection.execute(`DELETE FROM faculty_subject_assignment WHERE subjectId IN (${ph})`, state.subjectIds);
        await connection.execute(`DELETE FROM subject_components WHERE parentSubjectId IN (${ph})`, state.subjectIds);
        await connection.execute(`DELETE FROM subjects WHERE id IN (${ph})`, state.subjectIds);
    }
    if (state.facultyIds.length > 0) {
        const ph = state.facultyIds.map(() => "?").join(",");
        await connection.execute(`DELETE FROM faculties WHERE id IN (${ph})`, state.facultyIds);
    }
    if (state.studentIds.length > 0) {
        const ph = state.studentIds.map(() => "?").join(",");
        await connection.execute(`DELETE FROM students WHERE id IN (${ph})`, state.studentIds);
    }
    if (state.userIds.length > 0) {
        const ph = state.userIds.map(() => "?").join(",");
        await connection.execute(`DELETE FROM users WHERE id IN (${ph})`, state.userIds);
    }
    if (state.createdActiveSyId !== null) {
        await connection.execute("DELETE FROM schoolyear WHERE id = ?", [state.createdActiveSyId]);
    }
}

describe("End-to-End Sub-Subject (Composite) Support", () => {
    let connection: PoolConnection;
    let state: TestCleanupState = emptyCleanup();

    beforeAll(async () => {
        connection = await getTestConnection();
    });

    afterEach(async () => {
        await cleanupTestState(connection, state);
        state = emptyCleanup();
    });

    afterAll(() => {
        connection.release();
    });

    it("renders nested sub-component rows in SF10 HTML template for both 3Q (sem1) and 4Q (sem2) pages", () => {
        const html = HTMLRenderer("studentRecord.ejs", {
            numQuarters: 4,
            student: { lastname: "Garcia", firstname: "Alex", suffix: null, middlename: "R." },
            scholastic: {
                semester1: [
                    {
                        classGradeLevel: 7,
                        classSection: "A",
                        schoolYear: "2024-2025",
                        adviserName: "Adviser One",
                        generalAverage: 90,
                        generalAverageRemarks: "Passed",
                        numQuarters: 3,
                        subjects: [
                            {
                                subjectName: "MAPEH",
                                subjectCode: "MAPEH101",
                                q1: 89.25,
                                q2: 90.25,
                                q3: 91.25,
                                q4: null,
                                finalRating: 90.25,
                                remarks: "Passed",
                                components: [
                                    { componentId: 1, componentName: "Music", componentCode: "MAPEH-M", weight: null, q1: 88, q2: 89, q3: 90, q4: null, finalRating: 89, remarks: "Passed" },
                                    { componentId: 2, componentName: "Arts", componentCode: "MAPEH-A", weight: null, q1: 90.5, q2: 91.5, q3: 92.5, q4: null, finalRating: 91.5, remarks: "Passed" },
                                ],
                            },
                        ],
                    },
                    {
                        classGradeLevel: 8,
                        classSection: "C",
                        schoolYear: "2025-2026",
                        adviserName: "Adviser Two",
                        generalAverage: 91,
                        generalAverageRemarks: "Passed",
                        numQuarters: 4,
                        subjects: [
                            { subjectName: "Mathematics", subjectCode: "MATH101", q1: 90, q2: 91, q3: 91, q4: 92, finalRating: 91, remarks: "Passed" },
                        ],
                    },
                ],
                semester2: [
                    {
                        classGradeLevel: 9,
                        classSection: "E",
                        schoolYear: "2025-2026",
                        adviserName: "Adviser Three",
                        generalAverage: 92,
                        generalAverageRemarks: "Passed",
                        numQuarters: 4,
                        subjects: [
                            {
                                subjectName: "MAPEH",
                                subjectCode: "MAPEH101",
                                q1: 90,
                                q2: 91,
                                q3: 92,
                                q4: 93,
                                finalRating: 91.5,
                                remarks: "Passed",
                                components: [
                                    { componentId: 3, componentName: "Physical Education", componentCode: "MAPEH-PE", weight: null, q1: 90, q2: 91, q3: 92, q4: 93, finalRating: 91.5, remarks: "Passed" },
                                ],
                            },
                        ],
                    },
                ],
            },
            schoolInfo: { name: "Test School", schoolId: "123456", district: "District", region: "Region" },
            certification: {
                studentName: "Alex R. Garcia",
                studentLrn: "123456789001",
                admission_to: 10,
                schoolName: "Test School",
                schoolId: "123456",
                date: "12/17/26",
                schoolPrincipal: "Principal",
                lastSchoolYear: "2025-2026",
            },
            signature: null,
        });

        expect(html).toContain("MAPEH");
        expect(html).toContain("&#8627; Music");
        expect(html).toContain("&#8627; Arts");
        expect(html).toContain("&#8627; Physical Education");
        expect(html).toContain("sub-component-row");
    });

    it("supports arbitrary composite subjects end-to-end across live services, freezing, SF10, Past Grades, and preserves frozen snapshot after config changes", async () => {
        const suffix = `${Date.now().toString(36).slice(-7)}`;

        // Ensure an active school year exists for getSubjectClassRecordsService
        const [activeRows] = await connection.execute<RowDataPacket[]>(
            "SELECT id, startYear, endYear FROM schoolyear WHERE isActive = 1 LIMIT 1"
        );
        let activeSyId: number;
        if (activeRows.length > 0) {
            activeSyId = Number(activeRows[0]!.id);
        } else {
            activeSyId = await insert(
                connection,
                "INSERT INTO schoolyear(startYear, endYear, isActive, status, numQuarters, currentQuarter) VALUES(?, ?, 1, 'ongoing', 4, 1)",
                ["2026", "2027"]
            );
            state.createdActiveSyId = activeSyId;
        }

        // Create generic 2-component composite subject (60% / 40%) + 1 flat subject
        const compSubjectName = `CompositeTech_${suffix}`;
        const compSubjectCode = `CT${suffix}`.slice(0, 12);
        const flatSubjectName = `Algebra_${suffix}`;
        const flatSubjectCode = `AL${suffix}`.slice(0, 12);

        const compSubjectId = await createSubjectService(
            { name: compSubjectName, code: compSubjectCode, unit: 2, hasComponents: true },
            [
                { name: "Theory", code: `TH${suffix}`.slice(0, 12), weight: 60 },
                { name: "Practicum", code: `PR${suffix}`.slice(0, 12), weight: 40 },
            ]
        );
        state.subjectIds.push(compSubjectId);

        const flatSubjectId = await createSubjectService(
            { name: flatSubjectName, code: flatSubjectCode, unit: 3, hasComponents: false },
            []
        );
        state.subjectIds.push(flatSubjectId);

        const [compRows] = await connection.execute<RowDataPacket[]>(
            "SELECT id, name, code, weight FROM subject_components WHERE parentSubjectId = ? ORDER BY id ASC",
            [compSubjectId]
        );
        expect(compRows.length).toBe(2);
        const theoryId = Number(compRows[0]!.id);
        const practicumId = Number(compRows[1]!.id);

        const facultyUserId = await insert(
            connection,
            "INSERT INTO users(email, password, role, status) VALUES(?, 'hash', 'teacher', 'active')",
            [`fac.${suffix}@test.local`]
        );
        const studentUserId = await insert(
            connection,
            "INSERT INTO users(email, password, role, status) VALUES(?, 'hash', 'student', 'active')",
            [`stu.${suffix}@test.local`]
        );
        state.userIds.push(facultyUserId, studentUserId);

        const facultyId = await insert(
            connection,
            "INSERT INTO faculties(email, firstname, middlename, lastname, role, userId) VALUES(?, 'Ana', 'M.', 'Cruz', 'teacher', ?)",
            [`fac.${suffix}@test.local`, facultyUserId]
        );
        state.facultyIds.push(facultyId);

        const studentLrn = `9${String(Date.now()).slice(-11)}`;
        const studentId = await insert(
            connection,
            "INSERT INTO students(userId, lrn, email, firstname, middlename, lastname, birthdate, sex, status) VALUES(?, ?, ?, 'Leo', 'P.', 'Reyes', '2011-05-10', 'Male', 'active')",
            [studentUserId, studentLrn, `stu.${suffix}@test.local`]
        );
        state.studentIds.push(studentId);

        const classroomId = await insert(
            connection,
            "INSERT INTO classrooms(section, gradeLevel, adviserFacultyId, status) VALUES(?, 8, ?, 'active')",
            [`Sec_${suffix}`.slice(0, 20), facultyId]
        );
        state.classroomIds.push(classroomId);

        const compCsId = await insert(
            connection,
            "INSERT INTO class_subjects(classId, facultyId, subjectId) VALUES(?, ?, ?)",
            [classroomId, facultyId, compSubjectId]
        );
        const flatCsId = await insert(
            connection,
            "INSERT INTO class_subjects(classId, facultyId, subjectId) VALUES(?, ?, ?)",
            [classroomId, facultyId, flatSubjectId]
        );
        state.classSubjectIds.push(compCsId, flatCsId);

        const enrollmentId = await insert(
            connection,
            "INSERT INTO enrollments(dateEnrolled, classId, schoolYearId, studentId, status) VALUES('2026-06-15', ?, ?, ?, 'enrolled')",
            [classroomId, activeSyId, studentId]
        );
        state.enrollmentIds.push(enrollmentId);

        await insert(connection, "INSERT INTO enrollment_details(enrollmentId, subjectId) VALUES(?, ?)", [enrollmentId, compSubjectId]);
        await insert(connection, "INSERT INTO enrollment_details(enrollmentId, subjectId) VALUES(?, ?)", [enrollmentId, flatSubjectId]);

        // Seed component assessments: Theory = 90/100 -> 90; Practicum = 80/100 -> 80 => 0.6*90 + 0.4*80 = 86
        const assTheory = await insert(
            connection,
            "INSERT INTO assessments(classSubjectId, componentId, quarter, type, title, maxScore, dateGiven) VALUES(?, ?, 1, 'written_work', 'Theory WW', 100, '2026-08-15')",
            [compCsId, theoryId]
        );
        const assPracticum = await insert(
            connection,
            "INSERT INTO assessments(classSubjectId, componentId, quarter, type, title, maxScore, dateGiven) VALUES(?, ?, 1, 'performance_task', 'Practicum PT', 100, '2026-08-20')",
            [compCsId, practicumId]
        );
        const assFlat = await insert(
            connection,
            "INSERT INTO assessments(classSubjectId, quarter, type, title, maxScore, dateGiven) VALUES(?, 1, 'written_work', 'Flat WW', 100, '2026-08-18')",
            [flatCsId]
        );

        await insert(connection, "INSERT INTO student_scores(assessmentId, enrollmentId, score) VALUES(?, ?, 90)", [assTheory, enrollmentId]);
        await insert(connection, "INSERT INTO student_scores(assessmentId, enrollmentId, score) VALUES(?, ?, 80)", [assPracticum, enrollmentId]);
        await insert(connection, "INSERT INTO student_scores(assessmentId, enrollmentId, score) VALUES(?, ?, 92)", [assFlat, enrollmentId]);

        // 1. Live Subject Class Records (Scenario A & D)
        const liveSubjectRecords = await getSubjectClassRecordsService(compCsId, 1, facultyId);
        expect(liveSubjectRecords.hasComponents).toBe(true);
        expect(liveSubjectRecords.students[0]!.quarterGrade).toBe(86);
        expect(liveSubjectRecords.students[0]!.componentGrades).toHaveLength(2);
        expect(liveSubjectRecords.students[0]!.componentGrades![0]).toMatchObject({
            componentName: "Theory",
            weight: 60,
            quarterGrade: 90,
            writtenWorkScore: 90,
        });
        expect(liveSubjectRecords.students[0]!.componentGrades![1]).toMatchObject({
            componentName: "Practicum",
            weight: 40,
            quarterGrade: 80,
            performanceTaskScore: 80,
        });

        // 2. Live Adviser Class Records (Scenario A & C)
        const liveClassRecords = await getClassRecordsService(classroomId, 1, facultyId);
        const compSubjectEntry = liveClassRecords.students[0]!.subjects.find((s) => s.subjectId === compSubjectId);
        const flatSubjectEntry = liveClassRecords.students[0]!.subjects.find((s) => s.subjectId === flatSubjectId);
        expect(compSubjectEntry?.grade).toBe(86);
        expect(compSubjectEntry?.components).toHaveLength(2);
        expect(flatSubjectEntry?.grade).toBe(92);
        expect(flatSubjectEntry?.components).toBeUndefined();

        // 3. Freeze Q1 via adviser submit service
        const submitRes = await submitStudentRecordService(classroomId, enrollmentId, 1, facultyId);
        state.recordIds.push(submitRes.recordId);

        // 4. Scenario F: Mutate current component weights/names on the catalog AFTER submission
        await updateComponentService(theoryId, { name: "Theory Renamed" });
        await connection.execute("UPDATE subject_components SET weight = 50 WHERE id IN (?, ?)", [theoryId, practicumId]);
        await updateSubjectService(compSubjectId, { name: `${compSubjectName} Renamed`, code: compSubjectCode, unit: null });

        // Verify frozen active Faculty Subject & Class Records return frozen components untouched by live catalog config
        const frozenSubjectRecords = await getSubjectClassRecordsService(compCsId, 1, facultyId);
        expect(frozenSubjectRecords.students[0]!.source).toBe("frozen");
        expect(frozenSubjectRecords.students[0]!.quarterGrade).toBe(86);
        expect(frozenSubjectRecords.students[0]!.componentGrades!.find((c) => c.componentName === "Theory")).toMatchObject({
            componentName: "Theory",
            weight: null,
            quarterGrade: 90,
        });

        const frozenClassRecords = await getClassRecordsService(classroomId, 1, facultyId);
        const frozenClassComp = frozenClassRecords.students[0]!.subjects.find((s) => s.subjectId === compSubjectId);
        expect(frozenClassComp?.grade).toBe(86);
        expect(frozenClassComp?.source).toBe("frozen");
        expect(frozenClassComp?.components?.find((c) => c.componentName === "Theory")).toMatchObject({
            componentName: "Theory",
            weight: null,
            quarterGrade: 90,
        });

        // Mark enrollment completed to also exercise getPastSubmittedGradesService & historical SF10
        await connection.execute("UPDATE enrollments SET status = 'completed' WHERE id = ?", [enrollmentId]);

        // Verify SF10 PDF keeps frozen parent and original frozen component snapshot
        const sf10 = await StudentRecordPDFDetailsService(studentId);
        const sf10Entry = sf10.academicRecord.semester1[0]!;
        const sf10Comp = sf10Entry.subjects.find((s) => s.subjectCode === compSubjectCode);
        const sf10Flat = sf10Entry.subjects.find((s) => s.subjectCode === flatSubjectCode);
        expect(sf10Comp?.subjectName).toBe(compSubjectName);
        expect(sf10Comp?.q1).toBe(86);
        expect(sf10Comp?.components).toHaveLength(2);
        expect(sf10Comp?.components!.find((c) => c.componentName === "Theory")).toMatchObject({ componentName: "Theory", q1: 90, weight: null });
        expect(sf10Comp?.components!.find((c) => c.componentName === "Practicum")).toMatchObject({ componentName: "Practicum", q1: 80, weight: null });
        expect(sf10Flat?.components).toBeUndefined();

        // Verify Past Submitted Grades preserves frozen componentBreakdown
        const past = await getPastSubmittedGradesService(studentId);
        const pastComp = past.classes[0]!.subjects.find((s) => s.code === compSubjectCode);
        expect(pastComp?.componentBreakdown).toHaveLength(2);
        expect(pastComp?.componentBreakdown!.find((c) => c.name === "Theory")).toMatchObject({ name: "Theory", weight: null, grades: [90, null, null, null] });
        expect(pastComp?.componentBreakdown!.find((c) => c.name === "Practicum")).toMatchObject({ name: "Practicum", weight: null, grades: [80, null, null, null] });

        // Verify Academic History uses frozen snapshot too
        const history = await getStudentAcademicHistoryService(studentId, { skipFrozen: false });
        const histComp = history.classes[0]!.subjects.find((s) => s.code === compSubjectCode);
        expect(histComp?.name).toBe(compSubjectName);
        expect(histComp?.componentBreakdown!.find((c) => c.name === "Theory")).toBeTruthy();
    });

    it("enrolls active-term students into all classroom subjects (including MAPEH101) and seeds component scores generically", async () => {
        // Test inside a rolled-back transaction on isolated dummy data
        await connection.beginTransaction();
        try {
            const suffix = `${Date.now().toString(36).slice(-6)}`;
            const syId = await insert(
                connection,
                "INSERT INTO schoolyear(startYear, endYear, isActive, status, numQuarters, currentQuarter) VALUES('2098', '2099', 0, 'ongoing', 4, 1)",
                []
            );

            const allCodes = SUBJECT_SEEDS.map((s) => s.code);
            const subjectMap = await ensureSubjectsExist(connection, allCodes);
            const mapehId = subjectMap.get(MAPEH_SUBJECT_CODE)!;
            await ensureMapehComponentsExist(connection, mapehId);

            const tUserId = await insert(
                connection,
                "INSERT INTO users(email, password, role, status) VALUES(?, 'hash', 'teacher', 'active')",
                [`seedt.${suffix}@test.local`]
            );
            const facultyId = await insert(
                connection,
                "INSERT INTO faculties(email, firstname, middlename, lastname, role, userId) VALUES(?, 'Seed', 'T.', 'Teacher', 'teacher', ?)",
                [`seedt.${suffix}@test.local`, tUserId]
            );

            const classIds: number[] = [];
            for (const c of [0, 1]) {
                classIds.push(
                    await insert(
                        connection,
                        "INSERT INTO classrooms(section, gradeLevel, adviserFacultyId, status) VALUES(?, 7, ?, 'active')",
                        [`SeedRoom${c}_${suffix}`, facultyId]
                    )
                );
            }

            // Assign Room B subjects ([0, 1, 5, 6, 7]) including MAPEH101 (idx 6) to classIds[1]
            const csByClassSubject = new Map<string, number>();
            const roomSubjectPlans: [number, number[]][] = [
                [0, [0, 1, 2, 3, 4]],
                [1, [0, 1, 5, 6, 7]],
            ];
            for (const [ci, subIdxs] of roomSubjectPlans) {
                for (const si of subIdxs) {
                    const sid = subjectMap.get(SUBJECT_SEEDS[si]!.code)!;
                    const csId = await insert(
                        connection,
                        "INSERT INTO class_subjects(classId, facultyId, subjectId) VALUES(?, ?, ?)",
                        [classIds[ci]!, facultyId, sid]
                    );
                    csByClassSubject.set(`${ci}-${si}`, csId);
                }
            }

            const enrollmentIds: number[] = [];
            for (let i = 0; i < 7; i += 1) {
                const sUser = await insert(
                    connection,
                    "INSERT INTO users(email, password, role, status) VALUES(?, 'hash', 'student', 'active')",
                    [`seeds${i}.${suffix}@test.local`]
                );
                const stuId = await insert(
                    connection,
                    "INSERT INTO students(userId, lrn, email, firstname, middlename, lastname, birthdate, sex, status) VALUES(?, ?, ?, 'Test', 'S.', 'Student', '2012-01-01', 'Female', 'active')",
                    [sUser, `8${String(Date.now()).slice(-10)}${i}`.slice(0, 12), `seeds${i}.${suffix}@test.local`]
                );
                const classId = i === 1 || i === 6 ? classIds[1]! : classIds[0]!;
                enrollmentIds.push(
                    await insert(
                        connection,
                        "INSERT INTO enrollments(dateEnrolled, classId, schoolYearId, studentId, status) VALUES('2026-06-15', ?, ?, ?, 'enrolled')",
                        [classId, syId, stuId]
                    )
                );
            }

            const orderedSubjectIds = allCodes.map((c) => subjectMap.get(c)!);
            await seedEnrollmentDetails(connection, enrollmentIds, classIds.length, orderedSubjectIds);

            // Student 1 (in Room B) must be enrolled in all 5 Room B subjects including MAPEH101 (no 2-subject cap)
            const [roomBDetails] = await connection.execute<RowDataPacket[]>(
                "SELECT subjectId FROM enrollment_details WHERE enrollmentId = ?",
                [enrollmentIds[1]!]
            );
            expect(roomBDetails.map((r) => Number(r.subjectId))).toContain(mapehId);
            expect(roomBDetails.length).toBe(5);

            // seedGradingDemoData must generate component-linked assessments and scores for MAPEH101 in Room B
            await seedGradingDemoData(connection, csByClassSubject, enrollmentIds);
            const mapehCsId = csByClassSubject.get("1-6")!;
            const [mapehAssessments] = await connection.execute<RowDataPacket[]>(
                "SELECT id, componentId, quarter FROM assessments WHERE classSubjectId = ?",
                [mapehCsId]
            );
            expect(mapehAssessments.length).toBeGreaterThanOrEqual(12); // 4 components * 3 assessments in Q1 (+ Q2)
            expect(mapehAssessments.every((a) => a.componentId !== null)).toBe(true);
        } finally {
            await connection.rollback();
        }
    });

    it("serves separated view CSS files statically from public directory", async () => {
        const server = app.listen(0);
        try {
            const addr = server.address();
            const port = typeof addr === "object" && addr ? addr.port : 0;
            expect(port).toBeGreaterThan(0);

            for (const cssPath of [
                "/css/studentRecord.css",
                "/css/studentCard.css",
                "/public/css/studentRecord.css",
                "/public/css/studentCard.css",
            ]) {
                const res = await fetch(`http://127.0.0.1:${port}${cssPath}`);
                expect(res.status).toBe(200);
                expect(res.headers.get("content-type")).toContain("text/css");
                const body = await res.text();
                expect(body).toContain(".school-head-signature-image");
            }
        } finally {
            await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
        }
    });
});
