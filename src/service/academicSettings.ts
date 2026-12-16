import { getDBPoolConnection } from "../config/database.js";
import { BadRequestError, InternalServerError, NotFoundError } from "../middleware/errors.js";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";

import { classifyQuarterTransition, isValidQuarter, MAX_QUARTERS, MIN_QUARTERS } from "../helper/quarterValidation.js";
import { invalidateByPrefix } from "../helper/cache.js";

import AcademicSettingsModel from "../model/academicSettings.js";
import SchoolYearModel from "../model/schoolYear.js";

// Enforcement: advancing the quarter requires every student record for the
// completed quarter to be submitted first (see docs/student-record-submission.md).
import { assertQuarterCompleteService } from "./studentRecord.js";

import type { AcademicSettingsProps, AcademicSettingsUpdateProps } from "../constant/academicSettings.js";

export async function getAcademicSettingsService(): Promise<AcademicSettingsProps | null> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();
    try {
        const model = new AcademicSettingsModel(connection);
        return await model.getSettings();
    } finally {
        connection.release();
    }
}

/** Convenience helper — returns the configured number of quarters (default 4). */
export async function getNumQuarters(): Promise<number> {
    const settings = await getAcademicSettingsService();
    return settings?.numQuarters ?? 4;
}

/** Convenience helper — returns the configured current quarter (default 1). */
export async function getCurrentQuarter(): Promise<number> {
    const settings = await getAcademicSettingsService();
    return settings?.currentQuarter ?? 1;
}

/**
 * Returns the configured number of quarters for a specific school year (3 or 4).
 * Falls back to the active academic setting only when the school year cannot be found.
 */
export async function getNumQuartersForSchoolYear(
    schoolYearId: number,
    existingConnection?: PoolConnection
): Promise<number> {
    const pool = getDBPoolConnection();
    const connection = existingConnection ?? await pool.getConnection();
    const ownConnection = !existingConnection;
    try {
        const syModel = new SchoolYearModel(connection);
        const nq = await syModel.getNumQuartersBySchoolYearId(schoolYearId);
        if (nq !== null) {
            return nq;
        }
        const settingsModel = new AcademicSettingsModel(connection);
        const settings = await settingsModel.getSettings();
        return settings?.numQuarters ?? 4;
    } finally {
        if (ownConnection) {
            connection.release();
        }
    }
}

/**
 * Returns the authoritative number of quarters for a specific student enrollment
 * (preferring the frozen academic record snapshot when available, otherwise the
 * enrollment's school year configuration).
 */
export async function getNumQuartersForEnrollment(
    enrollmentId: number,
    existingConnection?: PoolConnection
): Promise<number> {
    const pool = getDBPoolConnection();
    const connection = existingConnection ?? await pool.getConnection();
    const ownConnection = !existingConnection;
    try {
        const syModel = new SchoolYearModel(connection);
        const nq = await syModel.getNumQuartersByEnrollmentId(enrollmentId);
        if (nq !== null) {
            return nq;
        }
        const settingsModel = new AcademicSettingsModel(connection);
        const settings = await settingsModel.getSettings();
        return settings?.numQuarters ?? 4;
    } finally {
        if (ownConnection) {
            connection.release();
        }
    }
}

/**
 * Check whether any Quarter 4 data exists for the given school year (or the
 * active school year when omitted). Never scans unrelated historical years so
 * a completed 4-quarter past year does not falsely block configuring a new
 * 3-quarter school year.
 */
export async function checkQuarter4DataExists(schoolYearId?: number): Promise<{
    hasQuarter4Data: boolean;
    counts: { assessments: number; scores: number; attendance: number; dailyAttendance: number; submissions: number };
}> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();
    try {
        let targetSchoolYearId = schoolYearId;
        if (targetSchoolYearId === undefined) {
            const syModel = new SchoolYearModel(connection);
            const active = await syModel.getActiveSchoolYear(false);
            targetSchoolYearId = active?.id;
        }

        if (targetSchoolYearId === undefined) {
            return {
                hasQuarter4Data: false,
                counts: { assessments: 0, scores: 0, attendance: 0, dailyAttendance: 0, submissions: 0 },
            };
        }

        const [assessmentsRows] = await connection.execute<RowDataPacket[]>(
            `SELECT COUNT(DISTINCT a.id) AS assessments
             FROM assessments a
             JOIN class_subjects cs ON cs.id = a.classSubjectId
             JOIN classrooms c ON c.id = cs.classId
             JOIN enrollments e ON e.classId = c.id
             WHERE a.quarter = 4 AND e.schoolYearId = ?`,
            [targetSchoolYearId]
        );
        const [scoresRows] = await connection.execute<RowDataPacket[]>(
            `SELECT COUNT(*) AS scores
             FROM student_scores s
             JOIN assessments a ON s.assessmentId = a.id
             JOIN enrollments e ON e.id = s.enrollmentId
             WHERE a.quarter = 4 AND e.schoolYearId = ?`,
            [targetSchoolYearId]
        );
        const [attendanceRows] = await connection.execute<RowDataPacket[]>(
            `SELECT COUNT(*) AS attendance
             FROM student_attendance sa
             JOIN enrollments e ON e.id = sa.enrollmentId
             WHERE sa.quarter = 4 AND e.schoolYearId = ?`,
            [targetSchoolYearId]
        );
        const [dailyAttendanceRows] = await connection.execute<RowDataPacket[]>(
            `SELECT COUNT(*) AS dailyAttendance
             FROM class_daily_attendance cda
             JOIN enrollments e ON e.id = cda.enrollmentId
             WHERE cda.quarter = 4 AND e.schoolYearId = ?`,
            [targetSchoolYearId]
        );
        const [recordSubRows] = await connection.execute<RowDataPacket[]>(
            `SELECT COUNT(*) AS submissions
             FROM student_academic_record_quarters sarq
             JOIN student_academic_records sar ON sar.id = sarq.recordId
             JOIN enrollments e ON e.id = sar.enrollmentId
             WHERE sarq.quarter = 4 AND sarq.status = 'submitted' AND e.schoolYearId = ?`,
            [targetSchoolYearId]
        );
        const [subjectSubRows] = await connection.execute<RowDataPacket[]>(
            `SELECT COUNT(*) AS submissions
             FROM class_subject_submissions
             WHERE quarter = 4 AND status = 'submitted' AND schoolYearId = ?`,
            [targetSchoolYearId]
        );
        const [frozenQ4Rows] = await connection.execute<RowDataPacket[]>(
            `SELECT COUNT(*) AS submissions
             FROM student_academic_record_subjects sars
             JOIN student_academic_records sar ON sar.id = sars.recordId
             JOIN enrollments e ON e.id = sar.enrollmentId
             WHERE sars.q4 IS NOT NULL AND e.schoolYearId = ?`,
            [targetSchoolYearId]
        );

        const assessments = Number(assessmentsRows[0]?.assessments ?? 0);
        const scores = Number(scoresRows[0]?.scores ?? 0);
        const attendance = Number(attendanceRows[0]?.attendance ?? 0);
        const dailyAttendance = Number(dailyAttendanceRows[0]?.dailyAttendance ?? 0);
        const submissions =
            Number(recordSubRows[0]?.submissions ?? 0) +
            Number(subjectSubRows[0]?.submissions ?? 0) +
            Number(frozenQ4Rows[0]?.submissions ?? 0);

        const hasQuarter4Data = (assessments + scores + attendance + dailyAttendance + submissions) > 0;
        return { hasQuarter4Data, counts: { assessments, scores, attendance, dailyAttendance, submissions } };
    } finally {
        connection.release();
    }
}

export async function checkSchoolYearGradingImpact(schoolYearId: number): Promise<{
    schoolYearId: number;
    status: "ongoing" | "completed";
    numQuarters: number;
    currentQuarter: number;
    enrollmentsCount: number;
    recordedGradesCount: number;
    quarter4Counts: { assessments: number; scores: number; attendance: number; dailyAttendance: number; submissions: number };
    hasQuarter4Data: boolean;
}> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();
    try {
        const syModel = new SchoolYearModel(connection);
        const sy = await syModel.getSchoolYearById(schoolYearId);
        if (!sy) {
            throw new NotFoundError(`School year with ID ${schoolYearId} not found`, 404);
        }

        const [enrollRows] = await connection.execute<RowDataPacket[]>(
            `SELECT COUNT(*) AS cnt FROM enrollments WHERE schoolYearId = ? AND status IN ('enrolled', 'completed')`,
            [schoolYearId]
        );
        const [gradeRows] = await connection.execute<RowDataPacket[]>(
            `SELECT COUNT(*) AS cnt
             FROM student_academic_records sar
             JOIN enrollments e ON e.id = sar.enrollmentId
             WHERE e.schoolYearId = ?`,
            [schoolYearId]
        );

        const q4 = await checkQuarter4DataExists(schoolYearId);
        return {
            schoolYearId: sy.id,
            status: sy.status ?? "ongoing",
            numQuarters: sy.numQuarters ?? 4,
            currentQuarter: sy.currentQuarter ?? 1,
            enrollmentsCount: Number(enrollRows[0]?.cnt ?? 0),
            recordedGradesCount: Number(gradeRows[0]?.cnt ?? 0),
            quarter4Counts: q4.counts,
            hasQuarter4Data: q4.hasQuarter4Data,
        };
    } finally {
        connection.release();
    }
}

export async function updateAcademicSettingsService(
    updates: AcademicSettingsUpdateProps,
    confirmForce?: boolean
): Promise<{ settings: AcademicSettingsProps; quarter4Warning?: { counts: Record<string, number> } }> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();
    try {
        const model = new AcademicSettingsModel(connection);
        const syModel = new SchoolYearModel(connection);
        // Self-heal: seed the default row when the table is empty (e.g. after a
        // settings wipe) instead of failing every save with 404. Runs BEFORE the
        // transaction so the locking read below always has a row to lock.
        const existing = await model.ensureSettings();

        const targetSchoolYearId = updates.schoolYearId;
        const targetYearPre = targetSchoolYearId !== undefined
            ? await syModel.getSchoolYearById(targetSchoolYearId)
            : await syModel.getActiveSchoolYear(false);

        if (targetSchoolYearId !== undefined && !targetYearPre) {
            throw new NotFoundError(`School year with ID ${targetSchoolYearId} not found`, 404);
        }

        // Prevent retroactive modification of completed school years.
        if (
            targetYearPre &&
            targetYearPre.status === "completed" &&
            (updates.numQuarters !== undefined || updates.currentQuarter !== undefined)
        ) {
            throw new BadRequestError(
                `Cannot modify the grading configuration of completed school year SY ${targetYearPre.startYear}–${targetYearPre.endYear}. Historical academic records are locked.`
            );
        }

        const baselineNumQuarters = targetSchoolYearId !== undefined
            ? (targetYearPre?.numQuarters ?? 4)
            : existing.numQuarters;

        // ------------------------------------------------------------------
        // Quarter CONFIGURATION (numQuarters) is a separate concern from the
        // quarter TRANSITION. Reducing 4 → 3 may need the Q4-data confirmation,
        // which returns without writing anything, so it is handled before the
        // transaction opens.
        // ------------------------------------------------------------------
        if (updates.numQuarters !== undefined) {
            if (updates.numQuarters !== MIN_QUARTERS && updates.numQuarters !== MAX_QUARTERS) {
                throw new BadRequestError(`numQuarters must be ${MIN_QUARTERS} or ${MAX_QUARTERS}`);
            }

            // When switching from 4 → 3, check if Q4 data exists in the target school year
            if (baselineNumQuarters === MAX_QUARTERS && updates.numQuarters === MIN_QUARTERS && !confirmForce) {
                if (targetYearPre) {
                    const q4Check = await checkQuarter4DataExists(targetYearPre.id);
                    if (q4Check.hasQuarter4Data) {
                        return {
                            settings: existing,
                            quarter4Warning: { counts: q4Check.counts }
                        };
                    }
                }
            }
        }

        // ------------------------------------------------------------------
        // The transition itself runs in ONE transaction that first takes an
        // exclusive lock on the settings row and target schoolyear row.
        // ------------------------------------------------------------------
        async function applyTransition(): Promise<AcademicSettingsProps> {
            await connection.beginTransaction();
            try {
                const current = await model.getSettingsForUpdate();
                if (!current) {
                    throw new InternalServerError("Academic settings not found", 500);
                }

                const lockedTargetYear = targetSchoolYearId !== undefined
                    ? await syModel.getSchoolYearById(targetSchoolYearId, true)
                    : await syModel.getActiveSchoolYear(true);

                if (targetSchoolYearId !== undefined && !lockedTargetYear) {
                    throw new NotFoundError(`School year with ID ${targetSchoolYearId} not found`, 404);
                }

                if (
                    lockedTargetYear &&
                    lockedTargetYear.status === "completed" &&
                    (updates.numQuarters !== undefined || updates.currentQuarter !== undefined)
                ) {
                    throw new BadRequestError(
                        `Cannot modify the grading configuration of completed school year SY ${lockedTargetYear.startYear}–${lockedTargetYear.endYear}. Historical academic records are locked.`
                    );
                }

                const isNonActiveSpecificYear =
                    targetSchoolYearId !== undefined &&
                    lockedTargetYear !== null &&
                    !Boolean(lockedTargetYear.isActive);

                if (isNonActiveSpecificYear && updates.currentQuarter !== undefined) {
                    throw new BadRequestError(
                        "Quarter advancement only applies to the active school year. Activate this school year first."
                    );
                }

                const effectiveBaselineNumQuarters = isNonActiveSpecificYear
                    ? (lockedTargetYear?.numQuarters ?? 4)
                    : current.numQuarters;
                const effectiveBaselineCurrentQuarter = isNonActiveSpecificYear
                    ? (lockedTargetYear?.currentQuarter ?? 1)
                    : current.currentQuarter;

                const effectiveNumQuarters = updates.numQuarters ?? effectiveBaselineNumQuarters;

                if (updates.numQuarters === MIN_QUARTERS && effectiveBaselineCurrentQuarter === MAX_QUARTERS) {
                    throw new BadRequestError(
                        "Cannot switch to 3 quarters while Quarter 4 is the active quarter. Advance or rewind the current quarter first."
                    );
                }

                if (updates.currentQuarter !== undefined) {
                    if (!isValidQuarter(updates.currentQuarter, effectiveNumQuarters)) {
                        throw new BadRequestError(
                            `currentQuarter must be an integer between 1 and ${effectiveNumQuarters}`
                        );
                    }

                    const transition = classifyQuarterTransition(effectiveBaselineCurrentQuarter, updates.currentQuarter);

                    if (transition === "skip") {
                        throw new BadRequestError(
                            `Cannot skip quarters: advance one quarter at a time (current Quarter ${effectiveBaselineCurrentQuarter}, requested Quarter ${updates.currentQuarter}).`
                        );
                    }

                    if (transition === "advance") {
                        await assertQuarterCompleteService(effectiveBaselineCurrentQuarter, connection);
                    }
                }

                // Update per-school-year config when a target school year exists
                if (lockedTargetYear && (updates.numQuarters !== undefined || updates.currentQuarter !== undefined)) {
                    await syModel.updateAcademicConfig(lockedTargetYear.id, {
                        ...(updates.numQuarters !== undefined ? { numQuarters: updates.numQuarters } : {}),
                        ...(updates.currentQuarter !== undefined ? { currentQuarter: updates.currentQuarter } : {}),
                    });
                }

                // Update global/active academic_settings:
                // When modifying a non-active school year specifically, do NOT overwrite
                // the active year's numQuarters/currentQuarter on academic_settings.
                const globalUpdates: AcademicSettingsUpdateProps = isNonActiveSpecificYear
                    ? {
                        ...(updates.enrollmentOpen !== undefined ? { enrollmentOpen: updates.enrollmentOpen } : {}),
                        ...(updates.submissionsLocked !== undefined ? { submissionsLocked: updates.submissionsLocked } : {}),
                    }
                    : updates;

                await model.updateSettings(current.id, globalUpdates);

                const updated = await model.getSettings();
                if (!updated) {
                    throw new InternalServerError("Academic settings not found after update", 500);
                }

                await connection.commit();
                return updated;
            } catch (err) {
                await connection.rollback();
                throw err;
            }
        }

        const settings = await applyTransition();
        invalidateByPrefix("http:GET:/academic-settings");
        invalidateByPrefix("http:GET:/students/current-quarter");
        invalidateByPrefix("http:GET:/schoolYear");
        return { settings };
    } finally {
        connection.release();
    }
}
