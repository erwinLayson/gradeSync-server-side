import { getDBPoolConnection } from "../config/database.js";

import StudentRecordModel from "../model/studentRecord.js";
import ClassroomModel from "../model/classrooms.js";
import AcademicSettingsModel from "../model/academicSettings.js";
import ClassSubjectSubmissionModel from "../model/classSubjectSubmission.js";
import AmendmentPermissionModel from "../model/amendmentPermission.js";
import AmendmentRequestModel from "../model/amendmentRequest.js";
import AmendmentAuditModel from "../model/amendmentAudit.js";

// Reuse existing services
import { getStudentByClassroomIdService, getStudentByIdService } from "./students.js";
import { getGradeBookDetailsByClassSubjectIdService, computeAssessmentTypeScore } from "./gradebook.js";
import { getFacultyByUserIdService } from "./faculties.js";
import { getClassAdviserService, getClassroomByIdService } from "./classrooms.js";
import {getAllEnrollmentRecordByStudentId} from "./enrollments.js";

// Helpers
import { computeClassGradeMatrix } from "../helper/computeClassGradeMatrix.js";
import type { ComputedSubjectGrade } from "../helper/computeClassGradeMatrix.js";
import { resolveSubmitter } from "../helper/resolveSubmitter.js";
import { calculateFinalGrade } from "../helper/calculateFinalGrade.js";
import { computeGeneralAverage } from "../helper/computeGeneralAverage.js";
import { getRemarks } from "../helper/getRemarks.js";
import { getNumQuarters, getNumQuartersForEnrollment } from "./academicSettings.js";

import type { PoolConnection } from "mysql2/promise";
import { ConflictError, ForbiddenError, NotFoundError } from "../middleware/errors.js";

import type {
    BlockedStudent,
    ClassRecordsResponse,
    ClassRecordSubject,
    QuarterComponentGrade,
    QuarterSubmissionRow,
    StudentAcademicRecordRow,
    StudentAcademicRecordSubjectRow,
    StudentClassRecordRow,
    StudentRecordPdfComponent,
    StudentRecordPdfEntry,
    StudentRecordPdfSubject,
    StudentSubjectGrade,
    SubmissionSummaryRow,
    SubmitAllResult,
    ClassSubjectSubmissionRow,
    QuarterSubmissionStatus,
    TeacherSubjectOption,
    SubjectClassRecordResponse,
    SubjectStudentRow,
    SubjectSubmissionSummaryRow,
    SubjectStudentAmendData
} from "../constant/studentRecord.js";
import type { ComponentGrade, StudentAcademicRecordComponentRow } from "../constant/subjectComponents.js";

import { logActivityService } from "./activityAudit.js";
import { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES } from "../constant/activityAudit.js";

// ==================== helpers ====================

async function resolveActorUserId(
    conn: PoolConnection,
    facultyId: number | null,
    actorUser?: { id: number; role: string }
): Promise<number> {
    if (actorUser?.id) return actorUser.id;
    if (facultyId) {
        const [rows] = await conn.execute<import("mysql2/promise").RowDataPacket[]>(
            "SELECT userId FROM faculties WHERE id = ? LIMIT 1",
            [facultyId]
        );
        if (rows[0]?.userId) return Number(rows[0].userId);
    }
    return 0;
}

export async function resolveFacultyIdByUserIdService(userId: number): Promise<number> {
    const faculty = await getFacultyByUserIdService(userId);
    return faculty.id;
}

async function assertAdviserOfClass(connection: PoolConnection, classId: number, facultyId: number | null): Promise<void> {
    if (facultyId === null) {
        return;
    }
    const classroomModel = new ClassroomModel(connection);
    const adviserClassId = await classroomModel.getClassIdByAdviser(facultyId);
    if (adviserClassId !== classId) {
        throw new ForbiddenError("You are not the class adviser of this class");
    }
}

export async function getAdvisedClassIdService(facultyId: number): Promise<number | null> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();
    try {
        const classroomModel = new ClassroomModel(connection);
        const classId = await classroomModel.getClassIdByAdviser(facultyId);
        if (classId === null) {
            return null
        }
        return classId;
    } finally {
        connection.release();
    }
}

function normalizeSubmissionDate(submittedAt: Date | string | null): string | null {
    if (submittedAt === null) {
        return null;
    }
    return new Date(submittedAt).toISOString();
}

function extractQuarterValue(
    row: { q1: number | null; q2: number | null; q3: number | null; q4: number | null },
    quarter: number
): number | null {
    const raw = quarter === 1 ? row.q1 : quarter === 2 ? row.q2 : quarter === 3 ? row.q3 : row.q4;
    return raw === null || raw === undefined ? null : Number(raw);
}

function groupComponentsBySubjectRowId(
    componentRows: StudentAcademicRecordComponentRow[]
): Map<number, StudentAcademicRecordComponentRow[]> {
    const bySubjectRowId = new Map<number, StudentAcademicRecordComponentRow[]>();
    for (const compRow of componentRows) {
        const list = bySubjectRowId.get(compRow.subjectRowId) ?? [];
        list.push(compRow);
        bySubjectRowId.set(compRow.subjectRowId, list);
    }
    return bySubjectRowId;
}

function mapFrozenComponentsForQuarter(
    compRows: StudentAcademicRecordComponentRow[],
    quarter: number
): QuarterComponentGrade[] {
    return compRows.map((comp) => ({
        componentId: comp.componentId,
        componentName: comp.componentName,
        componentCode: comp.componentCode,
        weight: null,
        quarterGrade: extractQuarterValue(comp, quarter),
    }));
}

function mapLiveComponentsForQuarter(componentGrades: ComponentGrade[]): QuarterComponentGrade[] {
    return componentGrades.map((comp) => ({
        componentId: comp.componentId,
        componentName: comp.componentName,
        componentCode: comp.componentCode,
        weight: Number(comp.weight),
        quarterGrade: comp.grade,
    }));
}

async function computeStudentGrades(
    subjects: ClassRecordSubject[],
    enrollmentId: number,
    quarter: number
): Promise<Map<number, ComputedSubjectGrade>> {
    const bySubject = new Map<number, ComputedSubjectGrade>();
    for (const subject of subjects) {
        const gradebook = await getGradeBookDetailsByClassSubjectIdService(subject.classSubjectId, quarter);
        const row = gradebook.student.find((s) => s.enrollmentId === enrollmentId);
        bySubject.set(subject.subjectId, {
            grade: row?.quarterGrade ?? null,
            componentGrades: row?.componentGrades ?? []
        });
    }
    return bySubject;
}

async function getEnrolledSubjectIds(
    recordModel: StudentRecordModel,
    subjects: ClassRecordSubject[],
    enrollmentId: number
): Promise<number[]> {
    const classSubjectIds = new Set(subjects.map((s) => s.subjectId));
    const rows = await recordModel.getEnrollmentSubjectIds([enrollmentId]);
    return rows
        .filter((r) => r.enrollmentId === enrollmentId && classSubjectIds.has(r.subjectId))
        .map((r) => r.subjectId);
}

async function freezeRecordWithin(
    connection: PoolConnection,
    enrollmentId: number,
    quarter: number,
    submittedBy: number | null,
    adviserName: string,
    classSection: string,
    classGradeLevel: number,
    subjects: ClassRecordSubject[],
    computed: Map<number, ComputedSubjectGrade>
): Promise<void> {
    const recordModel = new StudentRecordModel(connection);

    const enrolledSubjectIds = await getEnrolledSubjectIds(recordModel, subjects, enrollmentId);
    const missingSubjectIds = enrolledSubjectIds.filter((subjectId) => computed.get(subjectId)?.grade == null);
    if (missingSubjectIds.length > 0) {
        const names = subjects.filter((s) => missingSubjectIds.includes(s.subjectId)).map((s) => s.subjectName);
        throw new ConflictError(`Record cannot be submitted: no grade yet for ${names.join(", ")}`);
    }

    let record = await recordModel.getRecordByEnrollmentId(enrollmentId);
    if (!record) {
        const enrollmentNumQuarters = await getNumQuartersForEnrollment(enrollmentId, connection);
        const recordId = await recordModel.createRecord({
            enrollmentId,
            classSection,
            classGradeLevel,
            adviserName,
            numQuarters: enrollmentNumQuarters
        });
        record = {
            id: recordId,
            enrollmentId,
            classSection,
            classGradeLevel,
            adviserName,
            numQuarters: enrollmentNumQuarters
        };
    }

    for (const subjectId of enrolledSubjectIds) {
        const computedSubject = computed.get(subjectId);
        if (!computedSubject || computedSubject.grade === null) {
            continue;
        }
        const subject = subjects.find((s) => s.subjectId === subjectId);
        if (!subject) {
            continue;
        }
        await recordModel.upsertSubjectQuarterGrade(record.id, subject.subjectName, subject.subjectCode, quarter, computedSubject.grade);

        // Composite subjects (e.g. MAPEH): freeze each component's grade for this
        // quarter as well, so the report card's sub-component rows have official
        // data to read (student_academic_record_components).
        if (computedSubject.componentGrades.length === 0) {
            continue;
        }
        const subjectRowId = await recordModel.getSubjectRowId(record.id, subject.subjectName);
        if (subjectRowId === null) {
            continue;
        }
        for (const componentGrade of computedSubject.componentGrades) {
            if (componentGrade.grade === null) {
                continue;
            }
            await recordModel.upsertSubjectComponentQuarterGrade(
                subjectRowId,
                componentGrade.componentId,
                componentGrade.componentName,
                componentGrade.componentCode,
                quarter,
                componentGrade.grade
            );
        }
    }

    await recordModel.upsertQuarterSubmission(record.id, quarter, submittedBy);
}

async function assertSubmissionsNotLocked(connection: PoolConnection): Promise<void> {
    const model = new AcademicSettingsModel(connection);
    const settings = await model.getSettings();
    if (settings?.submissionsLocked) {
        throw new ForbiddenError("Grade submissions are currently locked by the administrator");
    }
}

// ==================== class records view ====================

export async function getClassRecordsService(classId: number, quarter: number, facultyId: number | null): Promise<ClassRecordsResponse> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();
    try {
        await assertAdviserOfClass(connection, classId, facultyId);

        const classroom = await getClassroomByIdService(classId, connection);
        if (!classroom) {
            throw new NotFoundError("Classroom not found", 404);
        }
        const adviser = await getClassAdviserService(classId);

        const recordModel = new StudentRecordModel(connection);
        const subjects = await recordModel.getClassSubjects(classId);
        const roster = await getStudentByClassroomIdService(classId, connection);
        const enrollmentIds = roster.map((s) => s.enrollmentId);

        const computedMatrix = await computeClassGradeMatrix(subjects, quarter);

        const enrolledRows = await recordModel.getEnrollmentSubjectIds(enrollmentIds);
        const classSubjectIds = new Set(subjects.map((s) => s.subjectId));
        const enrolledByEnrollment = new Map<number, Set<number>>();
        for (const row of enrolledRows) {
            if (!classSubjectIds.has(row.subjectId)) {
                continue;
            }
            let set = enrolledByEnrollment.get(row.enrollmentId);
            if (!set) {
                set = new Set();
                enrolledByEnrollment.set(row.enrollmentId, set);
            }
            set.add(row.subjectId);
        }

        const records = await recordModel.getRecordsByEnrollmentIds(enrollmentIds);
        const recordByEnrollment = new Map<number, StudentAcademicRecordRow>();
        for (const record of records) {
            recordByEnrollment.set(record.enrollmentId, record);
        }
        const recordIds = records.map((r) => r.id);

        const [subjectRows, componentRows, submissions] = await Promise.all([
            recordModel.getSubjectRowsByRecordIds(recordIds),
            recordModel.getComponentRowsByRecordIds(recordIds),
            recordModel.getSubmissionsByRecordIds(recordIds, quarter),
        ]);

        const storedByRecord = new Map<number, Map<string, { rowId: number; grade: number | null }>>();
        for (const row of subjectRows) {
            let bySubject = storedByRecord.get(row.recordId);
            if (!bySubject) {
                bySubject = new Map();
                storedByRecord.set(row.recordId, bySubject);
            }
            const entry = {
                rowId: row.id,
                grade: extractQuarterValue(row, quarter),
            };
            if (row.subjectName) {
                bySubject.set(`name:${row.subjectName.toLowerCase()}`, entry);
            }
            if (row.subjectCode) {
                bySubject.set(`code:${row.subjectCode.toLowerCase()}`, entry);
            }
        }
        const componentsBySubjectRowId = groupComponentsBySubjectRowId(componentRows);

        const submissionByRecord = new Map<number, QuarterSubmissionRow>();
        for (const submission of submissions) {
            submissionByRecord.set(submission.recordId, submission);
        }

        const students: StudentClassRecordRow[] = roster.map((student) => {
            const record = recordByEnrollment.get(student.enrollmentId);
            const submission = record ? submissionByRecord.get(record.id) : undefined;
            const isSubmitted = submission?.status === "submitted";
            const stored = record ? storedByRecord.get(record.id) : undefined;

            const subjectGrades: StudentSubjectGrade[] = subjects.map((subject) => {
                const enrolled = enrolledByEnrollment.get(student.enrollmentId)?.has(subject.subjectId) ?? false;
                let grade: number | null = null;
                let source: "computed" | "frozen" = "computed";
                let components: QuarterComponentGrade[] = [];
                if (isSubmitted) {
                    const frozen =
                        stored?.get(`name:${subject.subjectName.toLowerCase()}`) ??
                        (subject.subjectCode ? stored?.get(`code:${subject.subjectCode.toLowerCase()}`) : undefined);
                    grade = frozen ? frozen.grade : null;
                    source = "frozen";
                    if (frozen) {
                        components = mapFrozenComponentsForQuarter(
                            componentsBySubjectRowId.get(frozen.rowId) ?? [],
                            quarter
                        );
                    }
                } else {
                    const computed = computedMatrix.get(student.enrollmentId)?.get(subject.subjectId);
                    grade = computed?.grade ?? null;
                    components = mapLiveComponentsForQuarter(computed?.componentGrades ?? []);
                }
                return {
                    subjectId: subject.subjectId,
                    enrolled,
                    grade,
                    source,
                    ...(components.length > 0 ? { components } : {}),
                };
            });

            return {
                enrollmentId: student.enrollmentId,
                studentId: student.studentId,
                studentLrn: student.studentLrn,
                fullname: student.fullname,
                studentSex: student.studentSex,
                status: isSubmitted ? "submitted" : "pending",
                submittedAt: submission ? normalizeSubmissionDate(submission.submittedAt) : null,
                recordId: record?.id ?? null,
                subjects: subjectGrades
            };
        });

        const subjectsWithMeta: ClassRecordSubject[] = subjects.map((subject) => ({
            ...subject,
            hasComponents: students.some(
                (st) => (st.subjects.find((sg) => sg.subjectId === subject.subjectId)?.components?.length ?? 0) > 0
            ),
        }));

        const submitted = students.filter((s) => s.status === "submitted").length;

        return {
            classId,
            section: classroom.section,
            gradeLevel: classroom.gradeLevel,
            adviserId: adviser.adviserId,
            adviserFullname: adviser.adviserFullname,
            quarter,
            subjects: subjectsWithMeta,
            students,
            progress: { total: students.length, submitted, pending: students.length - submitted }
        };
    } finally {
        connection.release();
    }
}

// ==================== submit / submit-all / reopen ====================

export async function submitStudentRecordService(
    classId: number,
    enrollmentId: number,
    quarter: number,
    facultyId: number | null,
    actorUser?: { id: number; role: string }
): Promise<{ recordId: number; status: "submitted" }> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();
    try {
        await assertSubmissionsNotLocked(connection);
        await assertAdviserOfClass(connection, classId, facultyId);

        const classroom = await getClassroomByIdService(classId, connection);
        if (!classroom) {
            throw new NotFoundError("Classroom not found", 404);
        }
        const roster = await getStudentByClassroomIdService(classId, connection);
        const student = roster.find((s) => s.enrollmentId === enrollmentId);
        if (!student) {
            throw new NotFoundError("Student is not enrolled in this class", 404);
        }

        const recordModel = new StudentRecordModel(connection);
        const subjects = await recordModel.getClassSubjects(classId);
        const computed = await computeStudentGrades(subjects, enrollmentId, quarter);
        const { submittedBy, adviserName } = await resolveSubmitter(classId, facultyId);

        await connection.beginTransaction();
        try {
            await freezeRecordWithin(
                connection,
                enrollmentId,
                quarter,
                submittedBy,
                adviserName,
                classroom.section,
                classroom.gradeLevel,
                subjects,
                computed
            );
            await connection.commit();
        } catch (err) {
            await connection.rollback();
            throw err;
        }

        const record = await recordModel.getRecordByEnrollmentId(enrollmentId);

        const actorUserId = await resolveActorUserId(connection, facultyId, actorUser);
        if (actorUserId > 0) {
            await logActivityService({
                actorUserId,
                actorFacultyId: facultyId,
                action: AUDIT_ACTIONS.GRADE_SUBMITTED,
                description: `Submitted quarter ${quarter} records for student ${student.fullname} in Grade ${classroom.gradeLevel} - ${classroom.section}`,
                entityType: AUDIT_ENTITY_TYPES.GRADE_SUBMISSION,
                entityId: String(enrollmentId),
                schoolYearId: (await recordModel.getActiveSchoolYearId()) ?? null,
                classroomId: classId,
                gradeLevel: classroom.gradeLevel,
                classroomName: `Grade ${classroom.gradeLevel} - ${classroom.section}`,
                quarter,
                status: "success",
                metadata: {
                    submissionType: "adviser_single",
                    classId,
                    enrollmentId,
                    studentName: student.fullname,
                },
            }, connection);
        }

        return { recordId: record?.id ?? 0, status: "submitted" };
    } finally {
        connection.release();
    }
}

export async function submitAllStudentRecordsService(
    classId: number,
    quarter: number,
    facultyId: number | null,
    actorUser?: { id: number; role: string }
): Promise<SubmitAllResult> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();
    try {
        await assertSubmissionsNotLocked(connection);
        await assertAdviserOfClass(connection, classId, facultyId);

        const classroom = await getClassroomByIdService(classId, connection);
        if (!classroom) {
            throw new NotFoundError("Classroom not found", 404);
        }

        const recordModel = new StudentRecordModel(connection);
        const subjects = await recordModel.getClassSubjects(classId);
        const roster = await getStudentByClassroomIdService(classId, connection);
        const enrollmentIds = roster.map((s) => s.enrollmentId);

        const records = await recordModel.getRecordsByEnrollmentIds(enrollmentIds);
        const recordByEnrollment = new Map(records.map((r) => [r.enrollmentId, r]));
        const submissions = await recordModel.getSubmissionsByRecordIds(records.map((r) => r.id), quarter);
        const submittedEnrollmentIds = new Set<number>();
        for (const submission of submissions) {
            const record = recordByEnrollment.get(submission.recordId);
            if (record && submission.status === "submitted") {
                submittedEnrollmentIds.add(record.enrollmentId);
            }
        }

        const pending = roster.filter((s) => !submittedEnrollmentIds.has(s.enrollmentId));
        const computedMatrix = await computeClassGradeMatrix(subjects, quarter);
        const { submittedBy, adviserName } = await resolveSubmitter(classId, facultyId);

        const blocked: BlockedStudent[] = [];
        let submittedCount = 0;

        await connection.beginTransaction();
        try {
            for (const student of pending) {
                const computed = computedMatrix.get(student.enrollmentId) ?? new Map();
                try {
                    await freezeRecordWithin(
                        connection,
                        student.enrollmentId,
                        quarter,
                        submittedBy,
                        adviserName,
                        classroom.section,
                        classroom.gradeLevel,
                        subjects,
                        computed
                    );
                    submittedCount++;
                } catch (err) {
                    if (err instanceof ConflictError) {
                        const enrolledSubjectIds = await getEnrolledSubjectIds(recordModel, subjects, student.enrollmentId);
                        const missingSubjects = enrolledSubjectIds
                            .filter((subjectId) => computed.get(subjectId)?.grade == null)
                            .map((subjectId) => subjects.find((s) => s.subjectId === subjectId)?.subjectName ?? `Subject #${subjectId}`);
                        blocked.push({ enrollmentId: student.enrollmentId, fullname: student.fullname, missingSubjects });
                    } else {
                        throw err;
                    }
                }
            }
            await connection.commit();
        } catch (err) {
            await connection.rollback();
            throw err;
        }

        const actorUserId = await resolveActorUserId(connection, facultyId, actorUser);
        if (actorUserId > 0) {
            await logActivityService({
                actorUserId,
                actorFacultyId: facultyId,
                action: AUDIT_ACTIONS.GRADE_SUBMITTED,
                description: `Submitted quarter ${quarter} records for classroom "${classroom.section}" (${submittedCount} submitted, ${blocked.length} blocked)`,
                entityType: AUDIT_ENTITY_TYPES.GRADE_SUBMISSION,
                entityId: String(classId),
                schoolYearId: (await recordModel.getActiveSchoolYearId()) ?? null,
                classroomId: classId,
                gradeLevel: classroom.gradeLevel,
                classroomName: `Grade ${classroom.gradeLevel} - ${classroom.section}`,
                quarter,
                status: "success",
                metadata: {
                    submissionType: "adviser_all",
                    classId,
                    submittedCount,
                    blockedCount: blocked.length,
                    blockedStudents: blocked.map((b) => b.fullname),
                },
            }, connection);
        }

        return { submitted: submittedCount, alreadySubmitted: submittedEnrollmentIds.size, blocked };
    } finally {
        connection.release();
    }
}

export async function reopenStudentRecordService(
    classId: number,
    enrollmentId: number,
    quarter: number,
    facultyId: number | null
): Promise<{ status: "pending" }> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();
    try {
        await assertAdviserOfClass(connection, classId, facultyId);

        const roster = await getStudentByClassroomIdService(classId, connection);
        if (!roster.some((s) => s.enrollmentId === enrollmentId)) {
            throw new NotFoundError("Student is not enrolled in this class", 404);
        }

        const recordModel = new StudentRecordModel(connection);
        const record = await recordModel.getRecordByEnrollmentId(enrollmentId);
        if (!record) {
            throw new NotFoundError("No student record found for this student", 404);
        }

        // Policy Enforcement: Reopening a finalized student record requires an approved amendment request
        if (facultyId !== null) {
            const { default: AmendmentPermissionModel } = await import("../model/amendmentPermission.js");
            const { default: AmendmentRequestModel } = await import("../model/amendmentRequest.js");
            const { default: AmendmentAuditModel } = await import("../model/amendmentAudit.js");

            const permModel = new AmendmentPermissionModel(connection);
            const activePerm = await permModel.getActivePermission(
                facultyId,
                enrollmentId,
                null,
                quarter,
                "student_record_grade"
            );

            if (!activePerm) {
                throw new ForbiddenError(
                    `Reopening student records for Quarter ${quarter} requires an approved Amendment Request from the Register/Admin.`
                );
            }

            await permModel.consumePermission(activePerm.id);
            const reqModel = new AmendmentRequestModel(connection);
            await reqModel.markCompleted(activePerm.requestId);

            const auditModel = new AmendmentAuditModel(connection);
            await auditModel.logAudit({
                requestId: activePerm.requestId,
                action: "reopened",
                actorUserId: (await recordModel.getActiveSchoolYearId()) ?? 0, // Fallback actor
                actorRole: "teacher",
                recordType: "student_record_grade",
                enrollmentId,
                quarter,
                targetTable: "student_academic_record_quarters",
                targetRecordId: String(record.id),
                reason: "Student record reopened via approved amendment"
            });
        }

        const reopened = await recordModel.reopenQuarterSubmission(record.id, quarter);
        if (!reopened) {
            throw new ConflictError("Record is not currently submitted for this quarter");
        }
        return { status: "pending" };
    } finally {
        connection.release();
    }
}

// ==================== admin summary ====================

export async function getSubmissionSummaryService(schoolYearId?: number): Promise<SubmissionSummaryRow[]> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();
    try {
        const recordModel = new StudentRecordModel(connection);
        let yearId = schoolYearId;
        if (yearId === undefined) {
            const activeId = await recordModel.getActiveSchoolYearId();
            if (activeId === null) {
                return [];
            }
            yearId = activeId;
        }

        const classRows = await recordModel.getSubmissionSummary(yearId);
        const countRows = await recordModel.getSubmittedCountsByClass(yearId);

        const countsByClass = new Map<number, Record<number, number>>();
        for (const row of countRows) {
            let counts = countsByClass.get(row.classId);
            if (!counts) {
                counts = {};
                countsByClass.set(row.classId, counts);
            }
            counts[row.quarter] = Number(row.submittedCount);
        }

        return classRows.map((row) => ({
            classId: row.classId,
            section: row.section,
            gradeLevel: row.gradeLevel,
            adviserId: row.adviserId,
            adviserFullname: row.adviserFullname,
            totalStudents: Number(row.totalStudents) || 0,
            submitted: countsByClass.get(row.classId) ?? {}
        }));
    } finally {
        connection.release();
    }
}

// ==================== enforcement ====================

export async function assertQuarterCompleteService(quarter: number, existingConnection?: PoolConnection): Promise<void> {
    const pool = getDBPoolConnection();
    const connection = existingConnection ?? await pool.getConnection();
    const ownConnection = !existingConnection;
    try {
        const recordModel = new StudentRecordModel(connection);

        // The completeness rules are defined per ACTIVE school year (the only
        // year the gradebook and submission workflow operate on). Without one
        // there is nothing meaningful to validate, so a forward advancement is
        // refused instead of silently passing with no checks at all.
        const schoolYearId = await recordModel.getActiveSchoolYearId();
        if (schoolYearId === null) {
            throw new ConflictError(
                "Cannot advance the quarter: no active school year is set. Activate a school year first."
            );
        }

        const withoutAdviser = await recordModel.getClassesWithoutAdviser(schoolYearId);
        const incomplete = await recordModel.getIncompleteClasses(quarter, schoolYearId);
        const incompleteSubjects = await recordModel.getIncompleteClassSubjects(quarter, schoolYearId);

        // EMPTY-CLASS POLICY (explicit): a year whose classes all have advisers
        // and no outstanding submissions has nothing blocking it — including the
        // case where the active year has zero eligible classes. Both blocker
        // lists being empty is the single success condition; there is no
        // separate "must have at least one class" rule.
        if (withoutAdviser.length === 0 && incomplete.length === 0 && incompleteSubjects.length === 0) {
            return;
        }

        const problems: string[] = [];
        for (const cls of incomplete) {
            problems.push(`${cls.section} (${cls.submitted} of ${cls.total} students submitted)`);
        }
        for (const cls of withoutAdviser) {
            problems.push(`${cls.section} has no assigned class adviser`);
        }
        for (const subj of incompleteSubjects) {
            problems.push(`${subj.subjectName} in ${subj.section} (Teacher: ${subj.teacherName || "Unassigned"}) has not submitted records`);
        }
        throw new ConflictError(
            `Cannot advance the quarter: ${problems.join("; ")}. Submit all student records first.`
        );
    } finally {
        if (ownConnection) {
            connection.release();
        }
    }
}

// ==================== PDF details ====================

export function determineRecordNumQuarters(
    enrollment: { schoolYearId?: number; isActive?: boolean | number; schoolYearNumQuarters?: number | null },
    recordSubRows: StudentAcademicRecordSubjectRow[],
    recordSubmissions: QuarterSubmissionRow[],
    schoolYearsWithQ4: Set<number>,
    currentNumQuarters: number,
    recordNumQuarters?: number | null
): number {
    // 1. If any subject row in this record has a recorded Q4 grade, it's 4 quarters.
    const hasQ4Grade = recordSubRows.some((row) => row.q4 !== null && row.q4 !== undefined && !Number.isNaN(Number(row.q4)));
    if (hasQ4Grade) {
        return 4;
    }

    // 2. If Q4 submission exists and was submitted for this record, it's 4 quarters.
    const hasQ4Submission = recordSubmissions.some((s) => s.quarter === 4 && s.status === "submitted");
    if (hasQ4Submission) {
        return 4;
    }

    // 3. Authoritative snapshot stored on the frozen academic record itself.
    if (recordNumQuarters === 3 || recordNumQuarters === 4) {
        return recordNumQuarters;
    }

    // 4. Authoritative per-school-year configuration stored on `schoolyear`.
    if (enrollment.schoolYearNumQuarters === 3 || enrollment.schoolYearNumQuarters === 4) {
        return enrollment.schoolYearNumQuarters;
    }

    // 5. If this enrollment is for the currently active school year, use the configured academic setting.
    const isActive = Boolean(enrollment.isActive);
    if (isActive) {
        return currentNumQuarters === 3 ? 3 : 4;
    }

    // 6. Fallback for historical/completed school years without explicit config:
    // If any record in that school year had Q4 data, it's a 4-quarter year.
    if (enrollment.schoolYearId && schoolYearsWithQ4.has(enrollment.schoolYearId)) {
        return 4;
    }

    // Otherwise, this historical year only had 3 quarters.
    return 3;
}

export async function StudentRecordPDFDetailsService(
    studentId: number,
    options?: { enrollmentIds?: number[] }
) {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();

    try {
        const student = await getStudentByIdService(studentId, connection);

        const studentRecordModel = new StudentRecordModel(connection);
        // Respect the admin-configured number of grading periods: quarters
        // beyond it are excluded from final ratings and hidden in the PDF.
        const numQuarters = await getNumQuarters();

        let studentEnrollmentRecord = await getAllEnrollmentRecordByStudentId(studentId, connection);
        if (options?.enrollmentIds && options.enrollmentIds.length > 0) {
            const selectedSet = new Set(options.enrollmentIds);
            studentEnrollmentRecord = studentEnrollmentRecord.filter((e) => selectedSet.has(e.enrollmentId));
        }
        const enrollmentIds = studentEnrollmentRecord.map((e) => e.enrollmentId);

        const recordRows = await studentRecordModel.getRecordsByEnrollmentIds(enrollmentIds);
        const recordIds = recordRows.map((r) => r.id);
        const [subjectRows, componentRows, allSubmissions] = await Promise.all([
            studentRecordModel.getSubjectRowsByRecordIds(recordIds),
            studentRecordModel.getComponentRowsByRecordIds(recordIds),
            studentRecordModel.getAllSubmissionsByRecordIds(recordIds),
        ]);
        const schoolYearIds = studentEnrollmentRecord
            .map((e) => e.schoolYearId)
            .filter((id): id is number => typeof id === "number");
        const schoolYearsWithQ4 = await studentRecordModel.getSchoolYearsWithQuarter4Data(schoolYearIds);

        const recordByEnrollment = new Map(recordRows.map((r) => [r.enrollmentId, r]));
        const subjectRowsByRecordId = new Map<number, StudentAcademicRecordSubjectRow[]>();
        for (const row of subjectRows) {
            const list = subjectRowsByRecordId.get(row.recordId) ?? [];
            list.push(row);
            subjectRowsByRecordId.set(row.recordId, list);
        }

        const componentsBySubjectRowId = new Map<number, StudentAcademicRecordComponentRow[]>();
        for (const compRow of componentRows) {
            const list = componentsBySubjectRowId.get(compRow.subjectRowId) ?? [];
            list.push(compRow);
            componentsBySubjectRowId.set(compRow.subjectRowId, list);
        }

        const submissionsByRecordId = new Map<number, QuarterSubmissionRow[]>();
        for (const s of allSubmissions) {
            const list = submissionsByRecordId.get(s.recordId) ?? [];
            list.push(s);
            submissionsByRecordId.set(s.recordId, list);
        }

        const academicRecord: StudentRecordPdfEntry[] = studentEnrollmentRecord.map((enrollment) => {
            const record = recordByEnrollment.get(enrollment.enrollmentId);
            const recordSubRows = record ? (subjectRowsByRecordId.get(record.id) ?? []) : [];
            const recordSubmissions = record ? (submissionsByRecordId.get(record.id) ?? []) : [];
            const recordNq = determineRecordNumQuarters(
                enrollment,
                recordSubRows,
                recordSubmissions,
                schoolYearsWithQ4,
                numQuarters,
                record?.numQuarters
            );

            const subjects: StudentRecordPdfSubject[] = recordSubRows.map((row) => {
                const finalRating = calculateFinalGrade({
                    q1: row.q1 != null ? String(row.q1) : null,
                    q2: row.q2 != null ? String(row.q2) : null,
                    q3: row.q3 != null ? String(row.q3) : null,
                    q4: row.q4 != null ? String(row.q4) : null,
                }, recordNq);
                const remarks = finalRating === null ? "" : getRemarks(finalRating);

                const frozenComps = componentsBySubjectRowId.get(row.id) ?? [];
                const components: StudentRecordPdfComponent[] | undefined = frozenComps.length > 0
                    ? frozenComps.map((comp) => {
                        const compFinal = calculateFinalGrade({
                            q1: comp.q1 != null ? String(comp.q1) : null,
                            q2: comp.q2 != null ? String(comp.q2) : null,
                            q3: comp.q3 != null ? String(comp.q3) : null,
                            q4: comp.q4 != null ? String(comp.q4) : null,
                        }, recordNq);
                        const compRemarks = compFinal === null ? "" : getRemarks(compFinal);
                        return {
                            componentId: comp.componentId,
                            componentName: comp.componentName,
                            componentCode: comp.componentCode,
                            weight: null,
                            q1: comp.q1 === null ? null : Number(comp.q1),
                            q2: comp.q2 === null ? null : Number(comp.q2),
                            q3: comp.q3 === null ? null : Number(comp.q3),
                            q4: comp.q4 === null ? null : Number(comp.q4),
                            finalRating: compFinal,
                            remarks: compRemarks,
                        };
                    })
                    : undefined;

                return {
                    subjectName: row.subjectName,
                    subjectCode: row.subjectCode,
                    q1: row.q1 === null ? null : Number(row.q1),
                    q2: row.q2 === null ? null : Number(row.q2),
                    q3: row.q3 === null ? null : Number(row.q3),
                    q4: row.q4 === null ? null : Number(row.q4),
                    finalRating,
                    remarks,
                    ...(components ? { components } : {})
                };
            });

            // Same helper as the SF9 report card, so an ungraded year is null
            // (rendered blank by the template) instead of a misleading 0.
            const generalAverage = computeGeneralAverage(
                subjects.map((subject) => ({ finalGrades: subject.finalRating }))
            );

            return {
                enrollmentId: enrollment.enrollmentId,
                schoolYear: enrollment.schoolYear,
                recordId: record?.id ?? null,
                classSection: record?.classSection ?? enrollment.section ?? null,
                classGradeLevel: record?.classGradeLevel ?? enrollment.gradeLevel ?? null,
                adviserName: record?.adviserName ?? null,
                subjects,
                generalAverage: generalAverage.score,
                generalAverageRemarks: generalAverage.remarks,
                numQuarters: recordNq
            };
        });

        const sem1 = academicRecord.slice(0, 2);
        const sem2 = academicRecord.slice(2);

        return { student, academicRecord: {semester1: sem1, semester2: sem2}, numQuarters };
    } finally {
        connection.release();
    }
}

// ==================== Subject Teacher Record Ownership Services ====================

export async function getTeacherAssignedSubjectsService(facultyId: number): Promise<TeacherSubjectOption[]> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();
    try {
        const recordModel = new StudentRecordModel(connection);
        const activeSchoolYearId = await recordModel.getActiveSchoolYearId();
        if (!activeSchoolYearId) {
            return [];
        }

        const subjects = await recordModel.getTeacherClassSubjects(facultyId, activeSchoolYearId);
        if (subjects.length === 0) {
            return [];
        }

        const classSubjectSubmissionModel = new ClassSubjectSubmissionModel(connection);
        const classSubjectIds = subjects.map((s) => s.classSubjectId);
        const submissions = await classSubjectSubmissionModel.getSubmissionsByClassSubjectIds(classSubjectIds, activeSchoolYearId);

        const subMap = new Map<string, QuarterSubmissionStatus>();
        for (const sub of submissions) {
            subMap.set(`${sub.classSubjectId}_${sub.quarter}`, sub.status);
        }

        return subjects.map((s) => {
            const submissionStatus: Record<number, QuarterSubmissionStatus> = {
                1: subMap.get(`${s.classSubjectId}_1`) ?? "pending",
                2: subMap.get(`${s.classSubjectId}_2`) ?? "pending",
                3: subMap.get(`${s.classSubjectId}_3`) ?? "pending",
                4: subMap.get(`${s.classSubjectId}_4`) ?? "pending",
            };
            return {
                ...s,
                submissionStatus
            };
        });
    } finally {
        connection.release();
    }
}

export async function getSubjectClassRecordsService(
    classSubjectId: number,
    quarter: number,
    actorFacultyId: number | null
): Promise<SubjectClassRecordResponse> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();
    try {
        const recordModel = new StudentRecordModel(connection);
        const classSubject = await recordModel.getClassSubjectById(classSubjectId);
        if (!classSubject) {
            throw new NotFoundError("Class subject assignment not found", 404);
        }

        if (actorFacultyId !== null && classSubject.facultyId !== actorFacultyId) {
            throw new ForbiddenError("You are not assigned to teach this class subject");
        }

        const activeSchoolYearId = await recordModel.getActiveSchoolYearId();
        if (!activeSchoolYearId) {
            throw new ConflictError("No active school year is set");
        }

        const classSubjectSubmissionModel = new ClassSubjectSubmissionModel(connection);
        const submission = await classSubjectSubmissionModel.getSubmission(classSubjectId, quarter, activeSchoolYearId);

        const permModel = new AmendmentPermissionModel(connection);
        const activePermissions = await permModel.getActivePermissionsForClassSubject(classSubjectId, quarter);
        const activePermByEnrollmentId = new Map(activePermissions.map((p) => [p.enrollmentId, p.id]));

        const reqModel = new AmendmentRequestModel(connection);
        const subjectRequests = await reqModel.getLatestRequestsForClassSubject(classSubjectId, quarter);
        const latestRequestByEnrollmentId = new Map<number, { id: number; status: string }>();
        for (const req of subjectRequests) {
            if (!latestRequestByEnrollmentId.has(req.enrollmentId)) {
                latestRequestByEnrollmentId.set(req.enrollmentId, { id: req.id, status: req.status });
            }
        }

        const gradebook = await getGradeBookDetailsByClassSubjectIdService(classSubjectId, quarter);

        // Fetch frozen subject grades if any student was submitted
        const enrollmentIds = gradebook.student.map((s) => s.enrollmentId);
        const records = await recordModel.getRecordsByEnrollmentIds(enrollmentIds);
        const recordByEnrollment = new Map(records.map((r) => [r.enrollmentId, r]));
        const recordIds = records.map((r) => r.id);
        const [subjectRows, componentRows] = await Promise.all([
            recordModel.getSubjectRowsByRecordIds(recordIds),
            recordModel.getComponentRowsByRecordIds(recordIds),
        ]);

        const frozenSubjectByRecordId = new Map<number, { rowId: number; grade: number | null }>();
        for (const row of subjectRows) {
            if (row.subjectName.toLowerCase() === classSubject.subjectName.toLowerCase() || row.subjectCode.toLowerCase() === classSubject.subjectCode.toLowerCase()) {
                frozenSubjectByRecordId.set(row.recordId, {
                    rowId: row.id,
                    grade: extractQuarterValue(row, quarter),
                });
            }
        }
        const componentsBySubjectRowId = groupComponentsBySubjectRowId(componentRows);
        const allAssessments = gradebook.assessment ?? [];

        const isSubjectSubmitted = submission?.status === "submitted";

        const students: SubjectStudentRow[] = gradebook.student.map((s) => {
            const record = recordByEnrollment.get(s.enrollmentId);
            const frozenSubj = record ? frozenSubjectByRecordId.get(record.id) : undefined;
            const frozenGrade = frozenSubj?.grade ?? null;
            const isStudentSubmitted = isSubjectSubmitted || frozenGrade !== null;
            const useFrozen = isStudentSubmitted && frozenSubj !== undefined && frozenGrade !== null;
            const latestReq = latestRequestByEnrollmentId.get(s.enrollmentId);

            const writtenWorkScore = s.writtenWorkScore ?? (s.scores && gradebook.assessment ? computeAssessmentTypeScore(gradebook.assessment as any, "written_work", s.scores) : null);
            const performanceTaskScore = s.performanceTaskScore ?? (s.scores && gradebook.assessment ? computeAssessmentTypeScore(gradebook.assessment as any, "performance_task", s.scores) : null);
            const quarterlyAssessmentScore = s.quarterlyAssessmentScore ?? (s.scores && gradebook.assessment ? computeAssessmentTypeScore(gradebook.assessment as any, "quarterly_assessment", s.scores) : null);

            let componentGrades: QuarterComponentGrade[] = [];
            if (useFrozen) {
                componentGrades = mapFrozenComponentsForQuarter(
                    componentsBySubjectRowId.get(frozenSubj.rowId) ?? [],
                    quarter
                );
            } else if (s.componentGrades && s.componentGrades.length > 0) {
                componentGrades = s.componentGrades.map((comp: ComponentGrade) => {
                    const compAssessments = allAssessments.filter((a) => a.componentId === comp.componentId);
                    const scoresMap = s.scores ?? {};
                    return {
                        componentId: comp.componentId,
                        componentName: comp.componentName,
                        componentCode: comp.componentCode,
                        weight: Number(comp.weight),
                        quarterGrade: comp.grade,
                        writtenWorkScore: computeAssessmentTypeScore(compAssessments as any, "written_work", scoresMap),
                        performanceTaskScore: computeAssessmentTypeScore(compAssessments as any, "performance_task", scoresMap),
                        quarterlyAssessmentScore: computeAssessmentTypeScore(compAssessments as any, "quarterly_assessment", scoresMap),
                    };
                });
            }

            return {
                enrollmentId: s.enrollmentId,
                studentId: s.studentId,
                studentLrn: s.studentLrn,
                fullname: s.fullname,
                studentSex: s.studentSex,
                writtenWorkScore,
                performanceTaskScore,
                quarterlyAssessmentScore,
                attendancePresentDays: s.attendance?.presentDays ?? 0,
                attendanceTotalDays: s.attendance?.totalDays ?? 0,
                attendanceRate: s.attendance?.percentage ?? null,
                quarterGrade: useFrozen ? frozenGrade : s.quarterGrade,
                ...(componentGrades.length > 0 ? { componentGrades } : {}),
                source: useFrozen ? "frozen" : "computed",
                isFrozen: isStudentSubmitted,
                status: isStudentSubmitted ? "submitted" : "pending",
                submittedAt: submission?.status === "submitted" ? normalizeSubmissionDate(submission.submittedAt) : null,
                hasActiveAmendment: activePermByEnrollmentId.has(s.enrollmentId),
                activePermissionId: activePermByEnrollmentId.get(s.enrollmentId) ?? null,
                amendmentStatus: latestReq?.status ?? null,
                amendmentRequestId: latestReq?.id ?? null,
            };
        });

        const submittedCount = students.filter((s) => s.status === "submitted").length;

        // Resolve teacher name for submittedBy
        let submittedByName: string | null = null;
        if (submission?.submittedBy) {
            const [fRows] = await connection.execute<import("mysql2/promise").RowDataPacket[]>(
                `SELECT CONCAT_WS(' ', firstname, middlename, lastname, IF(suffix IS NOT NULL, CONCAT(' ', suffix), '')) AS name FROM faculties WHERE id = ? LIMIT 1`,
                [submission.submittedBy]
            );
            submittedByName = fRows[0]?.name ?? null;
        }

        return {
            classSubjectId,
            subjectId: classSubject.subjectId,
            subjectName: classSubject.subjectName,
            subjectCode: classSubject.subjectCode,
            classId: classSubject.classId,
            classSection: classSubject.classSection,
            classGradeLevel: classSubject.classGradeLevel,
            quarter,
            hasComponents: Boolean(gradebook.hasComponents),
            components: (gradebook.components ?? []).map((c) => ({
                id: c.id,
                name: c.name,
                code: c.code,
                weight: Number(c.weight),
            })),
            isSubjectSubmitted,
            submittedAt: submission ? normalizeSubmissionDate(submission.submittedAt) : null,
            submittedBy: submission?.submittedBy ?? null,
            submittedByName,
            students,
            progress: {
                total: students.length,
                submitted: submittedCount,
                pending: students.length - submittedCount
            }
        };
    } finally {
        connection.release();
    }
}

export async function submitSubjectRecordsService(
    classSubjectId: number,
    quarter: number,
    facultyId: number | null,
    _actorUser?: { id: number; role: string }
): Promise<{ classSubjectId: number; quarter: number; status: "submitted"; totalStudents: number }> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();
    try {
        await assertSubmissionsNotLocked(connection);
        const recordModel = new StudentRecordModel(connection);
        const classSubject = await recordModel.getClassSubjectById(classSubjectId);
        if (!classSubject) {
            throw new NotFoundError("Class subject assignment not found", 404);
        }

        if (facultyId !== null && classSubject.facultyId !== facultyId) {
            throw new ForbiddenError("You are not assigned to teach this class subject");
        }

        const activeSchoolYearId = await recordModel.getActiveSchoolYearId();
        if (!activeSchoolYearId) {
            throw new ConflictError("No active school year is set");
        }

        const gradebook = await getGradeBookDetailsByClassSubjectIdService(classSubjectId, quarter);
        const missingStudents = gradebook.student.filter((s) => s.quarterGrade === null);
        if (missingStudents.length > 0) {
            throw new ConflictError(
                `Record cannot be submitted: missing grades for ${missingStudents.map((s) => s.fullname).join(", ")}`
            );
        }

        // Adviser details for header creation if needed
        const classroom = await getClassroomByIdService(classSubject.classId, connection);
        const adviser = await getClassAdviserService(classSubject.classId);

        await connection.beginTransaction();
        try {
            for (const student of gradebook.student) {
                let record = await recordModel.getRecordByEnrollmentId(student.enrollmentId);
                if (!record) {
                    const enrollmentNumQuarters = await getNumQuartersForEnrollment(student.enrollmentId, connection);
                    const recordId = await recordModel.createRecord({
                        enrollmentId: student.enrollmentId,
                        classSection: classroom?.section ?? classSubject.classSection,
                        classGradeLevel: classroom?.gradeLevel ?? classSubject.classGradeLevel,
                        adviserName: adviser?.adviserFullname ?? "",
                        numQuarters: enrollmentNumQuarters
                    });
                    record = {
                        id: recordId,
                        enrollmentId: student.enrollmentId,
                        classSection: classroom?.section ?? classSubject.classSection,
                        classGradeLevel: classroom?.gradeLevel ?? classSubject.classGradeLevel,
                        adviserName: adviser?.adviserFullname ?? "",
                        numQuarters: enrollmentNumQuarters
                    };
                }

                // Freeze subject grade
                await recordModel.upsertSubjectQuarterGrade(
                    record.id,
                    classSubject.subjectName,
                    classSubject.subjectCode,
                    quarter,
                    student.quarterGrade!
                );

                // Freeze components if composite
                if (student.componentGrades && student.componentGrades.length > 0) {
                    const subjectRowId = await recordModel.getSubjectRowId(record.id, classSubject.subjectName);
                    if (subjectRowId !== null) {
                        for (const comp of student.componentGrades) {
                            if (comp.grade !== null) {
                                await recordModel.upsertSubjectComponentQuarterGrade(
                                    subjectRowId,
                                    comp.componentId,
                                    comp.componentName,
                                    comp.componentCode,
                                    quarter,
                                    comp.grade
                                );
                            }
                        }
                    }
                }

                // Check if all enrolled subjects for this student now have submitted grades
                const enrolledRows = await recordModel.getEnrollmentSubjectIds([student.enrollmentId]);
                const enrolledSubjectIds = enrolledRows.filter((r) => r.enrollmentId === student.enrollmentId).map((r) => r.subjectId);
                const subRows = await recordModel.getSubjectRowsByRecordIds([record.id]);
                const hasGradeForQuarter = (col: number | null | undefined) => col !== null && col !== undefined && !Number.isNaN(Number(col));
                const allDone = enrolledSubjectIds.every((_subjId) => {
                    const found = subRows.find((sr) => sr.subjectName === classSubject.subjectName);
                    return found && hasGradeForQuarter(quarter === 1 ? found.q1 : quarter === 2 ? found.q2 : quarter === 3 ? found.q3 : found.q4);
                });
                if (allDone) {
                    await recordModel.upsertQuarterSubmission(record.id, quarter, facultyId);
                }
            }

            const classSubjectSubmissionModel = new ClassSubjectSubmissionModel(connection);
            await classSubjectSubmissionModel.upsertSubmission({
                classSubjectId,
                quarter,
                schoolYearId: activeSchoolYearId,
                status: "submitted",
                submittedBy: facultyId,
                totalStudents: gradebook.student.length,
                submittedStudents: gradebook.student.length
            });

            await connection.commit();

            const actorUserId = await resolveActorUserId(connection, facultyId, _actorUser);
            if (actorUserId > 0) {
                await logActivityService({
                    actorUserId,
                    actorFacultyId: facultyId,
                    action: AUDIT_ACTIONS.GRADE_SUBMITTED,
                    description: `Submitted quarter ${quarter} grades for ${classSubject.subjectName} in Grade ${classSubject.classGradeLevel} - ${classSubject.classSection} (${gradebook.student.length} students)`,
                    entityType: AUDIT_ENTITY_TYPES.GRADE_SUBMISSION,
                    entityId: String(classSubjectId),
                    schoolYearId: activeSchoolYearId,
                    classroomId: classSubject.classId,
                    gradeLevel: classroom?.gradeLevel ?? classSubject.classGradeLevel,
                    classroomName: `Grade ${classroom?.gradeLevel ?? classSubject.classGradeLevel} - ${classroom?.section ?? classSubject.classSection}`,
                    subjectId: classSubject.subjectId,
                    subjectName: classSubject.subjectName,
                    quarter,
                    status: "success",
                    metadata: {
                        submissionType: "subject",
                        classSubjectId,
                        totalStudents: gradebook.student.length,
                        studentEnrollmentIds: gradebook.student.map((s) => s.enrollmentId),
                        grades: gradebook.student.map((s) => ({
                            enrollmentId: s.enrollmentId,
                            fullname: s.fullname,
                            quarterGrade: s.quarterGrade,
                        })),
                    },
                }, connection);
            }
        } catch (err) {
            await connection.rollback();
            throw err;
        }

        return {
            classSubjectId,
            quarter,
            status: "submitted",
            totalStudents: gradebook.student.length
        };
    } finally {
        connection.release();
    }
}

export async function submitSingleStudentSubjectRecordService(
    classSubjectId: number,
    enrollmentId: number,
    quarter: number,
    facultyId: number | null,
    actorUser?: { id: number; role: string }
): Promise<{ enrollmentId: number; quarter: number; status: "submitted" }> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();
    try {
        await assertSubmissionsNotLocked(connection);
        const recordModel = new StudentRecordModel(connection);
        const classSubject = await recordModel.getClassSubjectById(classSubjectId);
        if (!classSubject) {
            throw new NotFoundError("Class subject assignment not found", 404);
        }

        if (facultyId !== null && classSubject.facultyId !== facultyId) {
            throw new ForbiddenError("You are not assigned to teach this class subject");
        }

        const activeSchoolYearId = await recordModel.getActiveSchoolYearId();
        if (!activeSchoolYearId) {
            throw new ConflictError("No active school year is set");
        }

        const gradebook = await getGradeBookDetailsByClassSubjectIdService(classSubjectId, quarter);
        const student = gradebook.student.find((s) => s.enrollmentId === enrollmentId);
        if (!student) {
            throw new NotFoundError("Student not found in this class subject", 404);
        }
        if (student.quarterGrade === null) {
            throw new ConflictError(`Cannot submit record: no grade computed yet for ${student.fullname}`);
        }

        const classroom = await getClassroomByIdService(classSubject.classId, connection);
        const adviser = await getClassAdviserService(classSubject.classId);

        await connection.beginTransaction();
        try {
            let record = await recordModel.getRecordByEnrollmentId(enrollmentId);
            if (!record) {
                const enrollmentNumQuarters = await getNumQuartersForEnrollment(enrollmentId, connection);
                const recordId = await recordModel.createRecord({
                    enrollmentId,
                    classSection: classroom?.section ?? classSubject.classSection,
                    classGradeLevel: classroom?.gradeLevel ?? classSubject.classGradeLevel,
                    adviserName: adviser?.adviserFullname ?? "",
                    numQuarters: enrollmentNumQuarters
                });
                record = {
                    id: recordId,
                    enrollmentId,
                    classSection: classroom?.section ?? classSubject.classSection,
                    classGradeLevel: classroom?.gradeLevel ?? classSubject.classGradeLevel,
                    adviserName: adviser?.adviserFullname ?? "",
                    numQuarters: enrollmentNumQuarters
                };
            }

            await recordModel.upsertSubjectQuarterGrade(
                record.id,
                classSubject.subjectName,
                classSubject.subjectCode,
                quarter,
                student.quarterGrade
            );

            if (student.componentGrades && student.componentGrades.length > 0) {
                const subjectRowId = await recordModel.getSubjectRowId(record.id, classSubject.subjectName);
                if (subjectRowId !== null) {
                    for (const comp of student.componentGrades) {
                        if (comp.grade !== null) {
                            await recordModel.upsertSubjectComponentQuarterGrade(
                                subjectRowId,
                                comp.componentId,
                                comp.componentName,
                                comp.componentCode,
                                quarter,
                                comp.grade
                            );
                        }
                    }
                }
            }

            const classSubjectSubmissionModel = new ClassSubjectSubmissionModel(connection);
            const currentSub = await classSubjectSubmissionModel.getSubmission(classSubjectId, quarter, activeSchoolYearId);
            const nextSubmittedCount = (currentSub?.submittedStudents ?? 0) + 1;
            const isAllSubmitted = nextSubmittedCount >= gradebook.student.length;

            await classSubjectSubmissionModel.upsertSubmission({
                classSubjectId,
                quarter,
                schoolYearId: activeSchoolYearId,
                status: isAllSubmitted ? "submitted" : (currentSub?.status ?? "pending"),
                submittedBy: facultyId,
                totalStudents: gradebook.student.length,
                submittedStudents: Math.min(nextSubmittedCount, gradebook.student.length)
            });

            await connection.commit();

            const actorUserId = await resolveActorUserId(connection, facultyId, actorUser);
            if (actorUserId > 0) {
                await logActivityService({
                    actorUserId,
                    actorFacultyId: facultyId,
                    action: AUDIT_ACTIONS.GRADE_SUBMITTED,
                    description: `Submitted quarter ${quarter} grade for student ${student.fullname} in ${classSubject.subjectName} (${student.quarterGrade})`,
                    entityType: AUDIT_ENTITY_TYPES.GRADE_SUBMISSION,
                    entityId: `${classSubjectId}_${enrollmentId}`,
                    schoolYearId: activeSchoolYearId,
                    classroomId: classSubject.classId,
                    gradeLevel: classSubject.classGradeLevel,
                    classroomName: `Grade ${classSubject.classGradeLevel} - ${classSubject.classSection}`,
                    subjectId: classSubject.subjectId,
                    subjectName: classSubject.subjectName,
                    quarter,
                    status: "success",
                    metadata: {
                        submissionType: "single_student_subject",
                        classSubjectId,
                        enrollmentId,
                        studentName: student.fullname,
                        quarterGrade: student.quarterGrade,
                    },
                }, connection);
            }
        } catch (err) {
            await connection.rollback();
            throw err;
        }

        return { enrollmentId, quarter, status: "submitted" };
    } finally {
        connection.release();
    }
}

export async function reopenSubjectRecordService(
    classSubjectId: number,
    quarter: number,
    facultyId: number | null,
    _actorUser?: { id: number; role: string }
): Promise<{ status: "pending" }> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();
    try {
        const recordModel = new StudentRecordModel(connection);
        const classSubject = await recordModel.getClassSubjectById(classSubjectId);
        if (!classSubject) {
            throw new NotFoundError("Class subject assignment not found", 404);
        }

        if (facultyId !== null && classSubject.facultyId !== facultyId) {
            throw new ForbiddenError("You are not assigned to teach this class subject");
        }

        const activeSchoolYearId = await recordModel.getActiveSchoolYearId();
        if (!activeSchoolYearId) {
            throw new ConflictError("No active school year is set");
        }

        const classSubjectSubmissionModel = new ClassSubjectSubmissionModel(connection);
        const currentSub = await classSubjectSubmissionModel.getSubmission(classSubjectId, quarter, activeSchoolYearId);
        if (!currentSub || currentSub.status !== "submitted") {
            throw new ConflictError("Class subject record is not currently submitted for this quarter");
        }

        await classSubjectSubmissionModel.upsertSubmission({
            classSubjectId,
            quarter,
            schoolYearId: activeSchoolYearId,
            status: "pending",
            submittedBy: null,
            totalStudents: currentSub.totalStudents,
            submittedStudents: 0
        });

        return { status: "pending" };
    } finally {
        connection.release();
    }
}

export async function getSubjectSubmissionSummaryService(schoolYearId?: number): Promise<SubjectSubmissionSummaryRow[]> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();
    try {
        const recordModel = new StudentRecordModel(connection);
        let yearId = schoolYearId;
        if (yearId === undefined) {
            const activeId = await recordModel.getActiveSchoolYearId();
            if (activeId === null) {
                return [];
            }
            yearId = activeId;
        }

        const rows = await recordModel.getSubjectSubmissionSummary(yearId);
        if (rows.length === 0) {
            return [];
        }

        const classSubjectSubmissionModel = new ClassSubjectSubmissionModel(connection);
        const allSubmissions = await classSubjectSubmissionModel.getAllSubmissionsBySchoolYear(yearId);

        const subMap = new Map<string, ClassSubjectSubmissionRow>();
        for (const s of allSubmissions) {
            subMap.set(`${s.classSubjectId}_${s.quarter}`, s);
        }

        return rows.map((r) => {
            const submittedCounts: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
            const statusByQuarter: Record<number, QuarterSubmissionStatus> = {
                1: "pending",
                2: "pending",
                3: "pending",
                4: "pending"
            };

            for (let q = 1; q <= 4; q++) {
                const sub = subMap.get(`${r.classSubjectId}_${q}`);
                if (sub) {
                    submittedCounts[q] = sub.submittedStudents;
                    statusByQuarter[q] = sub.status;
                }
            }

            return {
                ...r,
                submitted: submittedCounts,
                statusByQuarter
            };
        });
    } finally {
        connection.release();
    }
}

export async function getSubjectStudentAmendDataService(
    classSubjectId: number,
    enrollmentId: number,
    quarter: number,
    facultyId: number | null
): Promise<SubjectStudentAmendData> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();
    try {
        const recordModel = new StudentRecordModel(connection);
        const classSubject = await recordModel.getClassSubjectById(classSubjectId);
        if (!classSubject) {
            throw new NotFoundError("Class subject not found", 404);
        }

        if (facultyId !== null && classSubject.facultyId !== facultyId) {
            throw new ForbiddenError("You are not assigned to teach this class subject");
        }

        // Check active amendment permission
        const permModel = new AmendmentPermissionModel(connection);
        const activePerm = facultyId !== null
            ? await permModel.getActivePermission(
                facultyId,
                enrollmentId,
                classSubjectId,
                quarter,
                ["gradebook_score", "attendance", "subject_record"]
            )
            : (await permModel.getActivePermissionsForClassSubject(classSubjectId, quarter)).find((p) => p.enrollmentId === enrollmentId) ?? null;

        if (!activePerm && facultyId !== null) {
            throw new ForbiddenError("No active amendment permission found for this student and quarter");
        }

        const reqModel = new AmendmentRequestModel(connection);
        const request = activePerm ? await reqModel.getRequestById(activePerm.requestId) : null;
        if (!request && facultyId !== null) {
            throw new NotFoundError("Associated amendment request not found", 404);
        }

        // Student details
        const [studentRows] = await connection.execute<import("mysql2/promise").RowDataPacket[]>(
            `SELECT e.id AS enrollmentId, s.lrn AS studentLrn,
                    CONCAT_WS(' ', s.firstname, s.middlename, s.lastname, s.suffix) AS fullname
             FROM enrollments e
             JOIN students s ON s.id = e.studentId
             WHERE e.id = ? LIMIT 1`,
            [enrollmentId]
        );
        if (studentRows.length === 0 || !studentRows[0]) {
            throw new NotFoundError("Student not found", 404);
        }
        const studentInfo = studentRows[0] as { enrollmentId: number; studentLrn: string; fullname: string };

        // Assessments for this subject and quarter
        const [assessmentRows] = await connection.execute<import("mysql2/promise").RowDataPacket[]>(
            `SELECT a.id, a.title, a.type, a.maxScore, ss.score AS currentScore
             FROM assessments a
             LEFT JOIN student_scores ss ON ss.assessmentId = a.id AND ss.enrollmentId = ?
             WHERE a.classSubjectId = ? AND a.quarter = ?
             ORDER BY a.type ASC, a.id ASC`,
            [enrollmentId, classSubjectId, quarter]
        );

        const assessments = assessmentRows.map((a) => ({
            id: Number(a.id),
            title: String(a.title),
            type: a.type as "written_work" | "performance_task" | "quarterly_assessment",
            maxScore: Number(a.maxScore),
            currentScore: a.currentScore !== null && a.currentScore !== undefined ? Number(a.currentScore) : null
        }));

        // Attendance for this student, subject, and quarter
        const [attendanceRows] = await connection.execute<import("mysql2/promise").RowDataPacket[]>(
            `SELECT id, DATE_FORMAT(date, '%Y-%m-%d') AS date, status
             FROM student_attendance
             WHERE classSubjectId = ? AND enrollmentId = ? AND quarter = ?
             ORDER BY date ASC`,
            [classSubjectId, enrollmentId, quarter]
        );

        const attendance = attendanceRows.map((att) => ({
            id: Number(att.id),
            date: String(att.date),
            status: att.status as "present" | "absent" | "late" | "excused"
        }));

        return {
            permission: activePerm ? {
                id: activePerm.id,
                requestId: activePerm.requestId,
                status: activePerm.status,
                expiresAt: activePerm.expiresAt,
                recordType: activePerm.recordType
            } : {
                id: 0,
                requestId: 0,
                status: "active",
                expiresAt: new Date(Date.now() + 86400000).toISOString(),
                recordType: "subject_record"
            },
            request: request ? {
                id: request.id,
                requestNumber: request.requestNumber,
                status: request.status,
                reason: request.reason,
                quarter: request.quarter
            } : {
                id: 0,
                requestNumber: "AMD-DIRECT",
                status: "approved",
                reason: "Direct Administrative Correction",
                quarter
            },
            student: studentInfo,
            classSubject: {
                id: classSubject.classSubjectId,
                subjectName: classSubject.subjectName,
                subjectCode: classSubject.subjectCode,
                classSection: classSubject.classSection,
                classGradeLevel: classSubject.classGradeLevel
            },
            assessments,
            attendance
        };
    } finally {
        connection.release();
    }
}
