import GradeBookModel from "../model/gradebook.js"
import ClassSubjectSubmissionModel from "../model/classSubjectSubmission.js";
import StudentRecordModel from "../model/studentRecord.js";
import { getDBPoolConnection } from "../config/database.js";


// ================== Service =================
import {getAssessmentService} from "./assessment.js"
import {getStudentByClassroomIdService} from "./students.js"
import {getStudentScoreService} from "./studentScore.js";
import { getGradingWeightsService } from "./gradingWeight.js";
import { getStudentAttendanceByClassSubjectIdService } from "./studentAttendance.js";
import { getSubjectComponentsWithConnection } from "./subjectComponents.js";

// =============== types =================
import type { PoolConnection } from "mysql2/promise";
import type {GradeWeights, StudentScoreProps, StudentAttendanceProps} from "../constant/grade.js"
import type { AssessmentType, AssessmentProps } from "../constant/assessment.js";
import type {StudentWithClassroom} from "../constant/students.js";
import type { SubjectComponent, ComponentGrade } from "../constant/subjectComponents.js";

// ==================== middleware ============
import { NotFoundError } from "../middleware/errors.js";
import { formatDate } from "../helper/formatDate.js";
import { computeAttendanceRate } from "../helper/attendanceRate.js";
import { getRemarks } from "../helper/getRemarks.js";


export async function getGradeBookDetailsByClassSubjectIdService(classSubjectId: number, quarter: number) {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();

    try {
        const gradeDookModel = new GradeBookModel(connection);

        const classSubjectDetails = await gradeDookModel.getGradeBookDetailsByClassSubjectId(classSubjectId, quarter);

        if(!classSubjectDetails || !classSubjectDetails.classSubjectId) {
            throw new NotFoundError("Class Subject Not Found", 404);
        }

        const assessment = await getAssessmentService({classSubjectId, quarter}, connection);
        // NOTE: getStudentByClassroomIdService expects a classrooms.id (classId), NOT a class_subjects.id
        const studentRoaster = await getStudentByClassroomIdService(classSubjectDetails.classId, connection)
        const rowStudentScore = await getStudentScoreService(classSubjectId, quarter, connection);
        // Weights are per CLASS SUBJECT (each faculty's own configuration), so
        // look them up with the class_subjects id, not the shared subject id.
        const gradingWeights = await getGradingWeightsService(classSubjectDetails.classSubjectId, connection)
        // NOTE: attendance is PER SUBJECT (keyed by classSubjectId), so each
        // subject in a class has its own attendance records — a student can be
        // present in one subject and absent in another on the same day.
        const attendanceByEnrollmentId = await getAttendanceByEnrollmentId(classSubjectDetails.classSubjectId, connection, quarter)

        // Check if this subject has components (e.g., MAPEH)
        const components = classSubjectDetails.hasComponents
            ? await getSubjectComponentsWithConnection(classSubjectDetails.subjectId, connection)
            : [];

        // Check submission status for the class subject and individual students
        const recordModel = new StudentRecordModel(connection);
        const activeSchoolYearId = await recordModel.getActiveSchoolYearId();
        let isSubjectSubmitted = false;
        const submittedEnrollmentIds = new Set<number>();

        if (activeSchoolYearId) {
            const classSubjectSubmissionModel = new ClassSubjectSubmissionModel(connection);
            const submission = await classSubjectSubmissionModel.getSubmission(classSubjectId, quarter, activeSchoolYearId);
            isSubjectSubmitted = submission?.status === "submitted";

            const enrollmentIds = studentRoaster.map((s) => s.enrollmentId);
            if (enrollmentIds.length > 0) {
                const records = await recordModel.getRecordsByEnrollmentIds(enrollmentIds);
                const recordIds = records.map((r) => r.id);
                const subjectRows = await recordModel.getSubjectRowsByRecordIds(recordIds);
                const recordById = new Map(records.map((r) => [r.id, r]));

                for (const row of subjectRows) {
                    if (
                        row.subjectName.toLowerCase() === classSubjectDetails.subjectName.toLowerCase() ||
                        row.subjectCode.toLowerCase() === classSubjectDetails.subjectCode.toLowerCase()
                    ) {
                        const col = quarter === 1 ? row.q1 : quarter === 2 ? row.q2 : quarter === 3 ? row.q3 : row.q4;
                        if (col !== null && col !== undefined) {
                            const rec = recordById.get(row.recordId);
                            if (rec) {
                                submittedEnrollmentIds.add(rec.enrollmentId);
                            }
                        }
                    }
                }
            }
        }

        const student = buildStudent(
            studentRoaster,
            assessment,
            gradingWeights,
            rowStudentScore,
            attendanceByEnrollmentId,
            components
        ).map((s) => {
            const isStudentSubmitted = isSubjectSubmitted || submittedEnrollmentIds.has(s.enrollmentId);
            return {
                ...s,
                isSubmitted: isStudentSubmitted,
                isFrozen: isStudentSubmitted,
            };
        });

        return {
            ...classSubjectDetails,
            quarter,
            isSubjectSubmitted,
            components,
            assessment: assessment.map(ass => ({
                ...ass,
                created_at: formatDate(ass.created_at)
            })),
            gradingWeights,
            student
        };
    }finally {
        connection.release();
    }
}


async function getAttendanceByEnrollmentId(classSubjectId: number, connection: PoolConnection, quarter?: number) {
    const attendanceRows: StudentAttendanceProps[] = await getStudentAttendanceByClassSubjectIdService(classSubjectId, connection, quarter);

    const attendanceByEnrollmentId = new Map<number, { presentDays: number; totalDays: number }>();
    for(const row of attendanceRows) {
        attendanceByEnrollmentId.set(row.enrollmentId, {
            presentDays: row.presentDays,
            totalDays: row.totalDays
        });
    }
    return attendanceByEnrollmentId;
}

function getGradedAssessments(
    assessments: AssessmentProps[],
    studentScoresByAssessmentId: Record<number, number>
): AssessmentProps[] {
    return assessments.filter((assessment) => studentScoresByAssessmentId[assessment.id] !== undefined);
}

export function computeAssessmentTypeScore(
    assessments: AssessmentProps[],
    type: AssessmentType,
    studentScoresByAssessmentId: Record<number, number>
): number | null {
    const typeAssessments = assessments.filter((assessment) => assessment.type === type);
    if (typeAssessments.length === 0) {
        return null;
    }

    const gradedAssessments = getGradedAssessments(typeAssessments, studentScoresByAssessmentId);
    if (gradedAssessments.length === 0) {
        return null;
    }

    const earnedScoreSum = gradedAssessments.reduce(
        (runningSum, assessment) => runningSum + studentScoresByAssessmentId[assessment.id]!,
        0
    );

    const maxScoreSum = gradedAssessments.reduce(
        (runningSum, assessment) => runningSum + Number(assessment.maxScore),
        0
    );

    if (maxScoreSum === 0) {
        return null;
    }

    return Math.round(((earnedScoreSum / maxScoreSum) * 100) * 100) / 100;
}

function buildStudent(
    studentRoaster: StudentWithClassroom[],
    assessment: AssessmentProps[],
    gradingWeights: GradeWeights,
    rowStudentScore: StudentScoreProps[],
    attendanceByEnrollmentId: Map<number, { presentDays: number; totalDays: number }>,
    components: SubjectComponent[] = []
) {
    // Scores are keyed by enrollmentId because student_scores now references the
    // enrollments table; the roster provides each student's enrollmentId.
    const scoresByEnrollmentId = new Map<number, Record<number, number>>() 

    for(const scoreRow of rowStudentScore) {
        const studentScoresByAssessmentId = scoresByEnrollmentId.get(scoreRow.enrollmentId) ?? {}
        studentScoresByAssessmentId[scoreRow.assessmentId] = Number(scoreRow.score);
        scoresByEnrollmentId.set(scoreRow.enrollmentId, studentScoresByAssessmentId);
    }

    // Group assessments by componentId for composite subjects
    const assessmentsByComponentId = new Map<number | null, AssessmentProps[]>();
    for (const ass of assessment) {
        const key = ass.componentId ?? null;
        const list = assessmentsByComponentId.get(key) ?? [];
        list.push(ass);
        assessmentsByComponentId.set(key, list);
    }

    const roaster = studentRoaster.map((sr) => {
        const studentScoreAssessmentById = scoresByEnrollmentId.get(sr.enrollmentId) ?? {};

        // Attendance summary for this student (null when no attendance has been recorded,
        // which keeps classes without attendance data completely unaffected).
        const studentAttendance = attendanceByEnrollmentId.get(sr.enrollmentId) ?? null;
        const attendancePercentage = studentAttendance
            ? computeAttendanceRate(studentAttendance.presentDays, studentAttendance.totalDays)
            : null;
        const attendance = studentAttendance && attendancePercentage !== null
            ? {
                presentDays: studentAttendance.presentDays,
                totalDays: studentAttendance.totalDays,
                percentage: attendancePercentage
            }
            : null;

        let quarterGrade: number | null;
        let componentGrades: ComponentGrade[] | undefined;

        if (components.length > 0) {
            // Composite subject: compute grade per component, then aggregate
            const result = computeCompositeQuarterGrade(
                components,
                assessmentsByComponentId,
                studentScoreAssessmentById,
                gradingWeights
            );
            quarterGrade = result.quarterGrade;
            componentGrades = result.componentGrades;
        } else {
            // Flat subject: existing logic
            quarterGrade = computeQuarterGrade(assessment, studentScoreAssessmentById, gradingWeights, attendance);
        }

        // Only count assessments the student has actually been graded on, so the
        // totals stay consistent with the graded-only quarterGrade computation.
        const gradedAssessments = getGradedAssessments(assessment, studentScoreAssessmentById);

        // The filter guarantees the score exists, so the non-null assertion is safe
        // (required because noUncheckedIndexedAccess types the record access as number | undefined).
        const totalScore = gradedAssessments.reduce(
            (runningSum, ass) => runningSum + studentScoreAssessmentById[ass.id]!,
            0
        );

        const totalMaxScore = gradedAssessments.reduce(
            (runningSum, ass) => runningSum + Number(ass.maxScore),
            0
        );

        const writtenWorkScore = computeAssessmentTypeScore(assessment, "written_work", studentScoreAssessmentById);
        const performanceTaskScore = computeAssessmentTypeScore(assessment, "performance_task", studentScoreAssessmentById);
        const quarterlyAssessmentScore = computeAssessmentTypeScore(assessment, "quarterly_assessment", studentScoreAssessmentById);

        const result: any = {
            enrollmentId: sr.enrollmentId,
            studentId: sr.studentId,
            studentLrn: sr.studentLrn,
            fullname: sr.fullname,
            studentSex: sr.studentSex,
            writtenWorkScore,
            performanceTaskScore,
            quarterlyAssessmentScore,
            scores: studentScoreAssessmentById,
            totalScore,
            totalMaxScore,
            attendance,
            quarterGrade,
            remarks: getRemarksForQuarterGrade(quarterGrade)
        };

        // Add component grades for composite subjects
        if (componentGrades) {
            result.componentGrades = componentGrades;
        }

        return result;
    })

    return roaster;
}

// Compute quarter grade for composite subjects (e.g., MAPEH)
// Returns the aggregated grade and individual component grades
export function computeCompositeQuarterGrade(
    components: SubjectComponent[],
    assessmentsByComponentId: Map<number | null, AssessmentProps[]>,
    studentScoresByAssessmentId: Record<number, number>,
    gradeWeights: GradeWeights
): { quarterGrade: number | null; componentGrades: ComponentGrade[] } {
    const componentGrades: ComponentGrade[] = [];

    for (const component of components) {
        // Get assessments for this component
        const componentAssessments = assessmentsByComponentId.get(component.id) ?? [];

        // Compute grade for this component (no attendance for individual components)
        const grade = computeQuarterGrade(componentAssessments, studentScoresByAssessmentId, gradeWeights, null);

        componentGrades.push({
            componentId: component.id,
            componentName: component.name,
            componentCode: component.code,
            weight: Number(component.weight),
            grade
        });
    }

    // Aggregate component grades by weight
    let weightedSum = 0;
    let totalWeight = 0;

    for (const cg of componentGrades) {
        if (cg.grade !== null) {
            const w = Number(cg.weight);
            weightedSum += cg.grade * w;
            totalWeight += w;
        }
    }

    const quarterGrade = totalWeight > 0 ? Math.round((weightedSum / totalWeight) * 100) / 100 : null;

    return { quarterGrade, componentGrades };
}

export function computeQuarterGrade(
    assessments: AssessmentProps[],
    studentScoresByAssessmentId: Record<number, number>,
    gradeWeights: GradeWeights,
    attendance?: { presentDays: number; totalDays: number } | null
): number | null {
    // Normalize with Number() because grading_weights columns are DECIMAL and come back
    // from the driver as strings ("20.00"); without this the += below would string-
    // concatenate instead of adding.
    const weightByAssessmentType: Record<AssessmentType, number> = {
        written_work: Number(gradeWeights.writtenWorkWeight),
        performance_task: Number(gradeWeights.performanceTaskWeight),
        quarterly_assessment: Number(gradeWeights.quarterlyAssessmentWeight),
    };

    const assessmentTypes: AssessmentType[] = ["written_work", "performance_task", "quarterly_assessment"];

    let weightedPercentageSum = 0;
    let activeWeightSum = 0;

    for (const assessmentType of assessmentTypes) {
        const typeAssessments = assessments.filter((assessment) => assessment.type === assessmentType);
        if (typeAssessments.length === 0) {
            continue; // no assessments of this type -> ignore the type entirely
        }

        // Only assessments the student has actually been graded on count toward the math;
        // not-yet-graded assessments are excluded from BOTH the earned sum and the max sum.
        const gradedAssessments = getGradedAssessments(typeAssessments, studentScoresByAssessmentId);
        if (gradedAssessments.length === 0) {
            continue; // student never graded in this type -> ignore the type entirely
        }

        // The filter above guarantees the score exists, so the non-null assertion is safe
        // (required because noUncheckedIndexedAccess types the record access as number | undefined).
        const earnedScoreSum = gradedAssessments.reduce(
            (runningSum, assessment) => runningSum + studentScoresByAssessmentId[assessment.id]!,
            0
        );
        // maxScore is a DECIMAL column and comes back from the driver as a string
        // ("20.00"), so it must be coerced before summing — otherwise the reduce
        // string-concatenates and the grade becomes NaN.
        const maxScoreSum = gradedAssessments.reduce(
            (runningSum, assessment) => runningSum + Number(assessment.maxScore),
            0
        );
        if (maxScoreSum === 0) {
            continue; // guard against a division by zero
        }

        const typePercentage = (earnedScoreSum / maxScoreSum) * 100;
        weightedPercentageSum += typePercentage * weightByAssessmentType[assessmentType];
        activeWeightSum += weightByAssessmentType[assessmentType];
    }

    // Attendance component (optional, faculty-configured weight per subject). Counted only
    // when the student has attendance records AND the weight is positive, so classes without
    // attendance data are completely unaffected.
    const attendanceWeight = Number(gradeWeights.attendanceWeight);
    if (attendance && attendance.totalDays > 0 && attendanceWeight > 0) {
        const attendancePercentage = (attendance.presentDays / attendance.totalDays) * 100;
        weightedPercentageSum += attendancePercentage * attendanceWeight;
        activeWeightSum += attendanceWeight;
    }

    if (activeWeightSum === 0) {
        return null;
    }
    return Math.round((weightedPercentageSum / activeWeightSum) * 100) / 100;
}


export function getRemarksForQuarterGrade(quarterGrade: number | null): string | null {
    if (quarterGrade === null) {
        return null;
    }
    // Delegates to the shared passing mark (helper/getRemarks.ts).
    return getRemarks(quarterGrade);
}