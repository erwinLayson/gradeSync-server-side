import type { PoolConnection, ResultSetHeader } from "mysql2/promise";
import type { AssessmentType } from "../constant/assessment.js";
import { submitStudentRecordService } from "../service/studentRecord.js";
import { sql } from "./utils.js";

/** Student indices in `SAMPLE_STUDENTS` whose active-term gradebook + attendance are populated. */
export const DEMO_GRADEBOOK_ROOM_A_STUDENT_INDICES = [0, 5] as const;
export const DEMO_GRADEBOOK_ROOM_B_STUDENT_INDICES = [1, 6] as const;

interface AssessmentSeed {
    type: AssessmentType;
    title: string;
    maxScore: number;
    dateGiven: string;
}

interface GradeSeed {
    classIdx: number;
    subjectIdx: number;
    quarter: number;
    assessments: AssessmentSeed[];
    scores: number[][];
    studentEnrollmentIds?: number[];
}

/**
 * Seeds grading weights (`grading_weights`), sample assessments (`assessments`),
 * and student scores (`student_scores`) for live gradebook demos.
 */
export async function seedGradingDemoData(
    connection: PoolConnection,
    csByClassSubject: Map<string, number>,
    enrollmentIds: number[]
): Promise<{ weightsCount: number; assessmentCount: number; scoreCount: number }> {
    console.log("Seeding grading demo data...");
    await connection.execute(
        "INSERT INTO grading_weights(classSubjectId, writtenWorkWeight, performanceTaskWeight, quarterlyAssessmentWeight, attendanceWeight) VALUES(NULL, 20.00, 60.00, 20.00, 0.00)"
    );

    const weightSeeds = [
        { classIdx: 0, subjectIdx: 0, ww: 19, pt: 57, qa: 19, attendance: 5 },
        { classIdx: 0, subjectIdx: 1, ww: 28.5, pt: 47.5, qa: 19, attendance: 5 },
        { classIdx: 0, subjectIdx: 2, ww: 19, pt: 57, qa: 19, attendance: 5 },
        { classIdx: 1, subjectIdx: 0, ww: 19, pt: 57, qa: 19, attendance: 5 },
        { classIdx: 1, subjectIdx: 1, ww: 28.5, pt: 47.5, qa: 19, attendance: 5 },
    ];

    for (const w of weightSeeds) {
        const csId = csByClassSubject.get(`${w.classIdx}-${w.subjectIdx}`);
        if (csId === undefined) {
            throw new Error(
                `Seed grading weights: no class_subjects row for classroom ${w.classIdx}, subject ${w.subjectIdx}`
            );
        }
        await connection.execute(
            "INSERT INTO grading_weights(classSubjectId, writtenWorkWeight, performanceTaskWeight, quarterlyAssessmentWeight, attendanceWeight) VALUES(?,?,?,?,?)",
            sql(csId, w.ww, w.pt, w.qa, w.attendance)
        );
    }

    const roomAEnrollments = DEMO_GRADEBOOK_ROOM_A_STUDENT_INDICES.map((i) => enrollmentIds[i]!);
    const roomBEnrollments = DEMO_GRADEBOOK_ROOM_B_STUDENT_INDICES.map((i) => enrollmentIds[i]!);

    const gradeSeeds: GradeSeed[] = [
        {
            classIdx: 0,
            subjectIdx: 0,
            quarter: 1,
            assessments: [
                { type: "written_work", title: "Quiz 1: Fractions", maxScore: 20, dateGiven: "2026-08-15" },
                { type: "written_work", title: "Quiz 2: Decimals", maxScore: 20, dateGiven: "2026-09-05" },
                { type: "performance_task", title: "Problem Set", maxScore: 30, dateGiven: "2026-09-20" },
                { type: "performance_task", title: "Math Project", maxScore: 30, dateGiven: "2026-10-05" },
                { type: "quarterly_assessment", title: "Quarter 1 Exam", maxScore: 50, dateGiven: "2026-10-18" },
            ],
            scores: [
                [18, 15],
                [19, 14],
                [27, 24],
                [28, 22],
                [46, 40],
            ],
        },
        {
            classIdx: 0,
            subjectIdx: 1,
            quarter: 1,
            assessments: [
                { type: "written_work", title: "Quiz 1: Grammar", maxScore: 20, dateGiven: "2026-08-18" },
                { type: "written_work", title: "Persuasive Essay", maxScore: 30, dateGiven: "2026-09-12" },
                { type: "performance_task", title: "Speech Delivery", maxScore: 30, dateGiven: "2026-10-02" },
                { type: "performance_task", title: "Reading Portfolio", maxScore: 30, dateGiven: "2026-10-12" },
                { type: "quarterly_assessment", title: "Quarter 1 Exam", maxScore: 50, dateGiven: "2026-10-20" },
            ],
            scores: [
                [18, 14],
                [26, 22],
                [27, 20],
                [28, 24],
                [45, 42],
            ],
        },
        {
            classIdx: 0,
            subjectIdx: 2,
            quarter: 1,
            assessments: [
                { type: "written_work", title: "Quiz 1: Matter", maxScore: 20, dateGiven: "2026-08-20" },
                { type: "performance_task", title: "Lab Report", maxScore: 30, dateGiven: "2026-09-25" },
                { type: "performance_task", title: "Experiment Demo", maxScore: 30, dateGiven: "2026-10-08" },
                { type: "quarterly_assessment", title: "Quarter 1 Exam", maxScore: 50, dateGiven: "2026-10-22" },
            ],
            scores: [
                [17, 12],
                [27, 20],
                [28, 22],
                [44, 33],
            ],
        },
        {
            classIdx: 1,
            subjectIdx: 0,
            quarter: 1,
            assessments: [
                { type: "written_work", title: "Quiz 1: Integers", maxScore: 20, dateGiven: "2026-08-14" },
                { type: "written_work", title: "Quiz 2: Equations", maxScore: 20, dateGiven: "2026-09-04" },
                { type: "performance_task", title: "Problem Set", maxScore: 30, dateGiven: "2026-09-19" },
                { type: "performance_task", title: "Math Project", maxScore: 30, dateGiven: "2026-10-06" },
                { type: "quarterly_assessment", title: "Quarter 1 Exam", maxScore: 50, dateGiven: "2026-10-17" },
            ],
            scores: [
                [17, 16],
                [18, 17],
                [26, 25],
                [27, 26],
                [43, 41],
            ],
            studentEnrollmentIds: roomBEnrollments,
        },
        {
            classIdx: 1,
            subjectIdx: 1,
            quarter: 1,
            assessments: [
                { type: "written_work", title: "Quiz 1: Grammar", maxScore: 20, dateGiven: "2026-08-17" },
                { type: "performance_task", title: "Persuasive Essay", maxScore: 30, dateGiven: "2026-09-11" },
                { type: "performance_task", title: "Speech Delivery", maxScore: 30, dateGiven: "2026-10-01" },
                { type: "quarterly_assessment", title: "Quarter 1 Exam", maxScore: 50, dateGiven: "2026-10-19" },
            ],
            scores: [
                [16, 15],
                [25, 24],
                [26, 25],
                [42, 40],
            ],
            studentEnrollmentIds: roomBEnrollments,
        },
        {
            classIdx: 0,
            subjectIdx: 0,
            quarter: 2,
            assessments: [
                { type: "written_work", title: "Quiz 1: Algebra Basics", maxScore: 20, dateGiven: "2026-11-15" },
                { type: "performance_task", title: "Group Problem Solving", maxScore: 30, dateGiven: "2026-12-05" },
            ],
            scores: [
                [17, 12],
                [27, 21],
            ],
        },
    ];

    let assessmentCount = 0;
    let scoreCount = 0;

    for (const gradeSeed of gradeSeeds) {
        const csId = csByClassSubject.get(`${gradeSeed.classIdx}-${gradeSeed.subjectIdx}`);
        if (csId === undefined) {
            throw new Error(
                `Seed grading: no class_subjects row for classroom ${gradeSeed.classIdx}, subject ${gradeSeed.subjectIdx}`
            );
        }

        const assessmentIds: number[] = [];
        for (const a of gradeSeed.assessments) {
            const [result] = await connection.execute<ResultSetHeader>(
                "INSERT INTO assessments(classSubjectId, quarter, type, title, maxScore, dateGiven) VALUES(?,?,?,?,?,?)",
                sql(csId, gradeSeed.quarter, a.type, a.title, a.maxScore, a.dateGiven)
            );
            assessmentIds.push(result.insertId);
            assessmentCount += 1;
        }

        const studentList = gradeSeed.studentEnrollmentIds ?? roomAEnrollments;
        for (let ai = 0; ai < gradeSeed.assessments.length; ai += 1) {
            const row = gradeSeed.scores[ai];
            if (!row) continue;
            for (let si = 0; si < studentList.length; si += 1) {
                const score = row[si];
                if (score === undefined) continue;
                await connection.execute(
                    "INSERT INTO student_scores(assessmentId, enrollmentId, score) VALUES(?,?,?)",
                    sql(assessmentIds[ai]!, studentList[si]!, score)
                );
                scoreCount += 1;
            }
        }
    }

    return { weightsCount: weightSeeds.length, assessmentCount, scoreCount };
}

/** Freezes demo Q1 student record submissions through the official submit service. */
export async function seedGradingSubmissions(
    classroomIds: number[],
    enrollmentIds: number[],
    facultyIds: number[]
): Promise<number> {
    console.log("Seeding student-record submissions (via submit service)...");
    const submissionStates: { classId: number; enrollmentId: number; quarter: number; adviserId: number }[] = [
        {
            classId: classroomIds[0]!,
            enrollmentId: enrollmentIds[DEMO_GRADEBOOK_ROOM_A_STUDENT_INDICES[0]]!,
            quarter: 1,
            adviserId: facultyIds[0]!,
        },
        ...DEMO_GRADEBOOK_ROOM_B_STUDENT_INDICES.map((idx) => ({
            classId: classroomIds[1]!,
            enrollmentId: enrollmentIds[idx]!,
            quarter: 1,
            adviserId: facultyIds[1]!,
        })),
    ];
    for (const sub of submissionStates) {
        await submitStudentRecordService(sub.classId, sub.enrollmentId, sub.quarter, sub.adviserId);
    }
    return submissionStates.length;
}
