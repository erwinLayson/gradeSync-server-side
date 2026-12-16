import { getDBPoolConnection } from "../config/database.js";

import SchoolYearModel from "../model/schoolYear.js";
import AcademicSettingsModel from "../model/academicSettings.js";
import { BadRequestError, ConflictError, NotFoundError } from "../middleware/errors.js";
import type { PoolConnection } from "mysql2/promise";
import type { SchoolYear, SchoolYearStatus } from "../constant/schoolYear.js";
import { invalidateByPrefix } from "../helper/cache.js";
import { MAX_QUARTERS, MIN_QUARTERS } from "../helper/quarterValidation.js";
import { clearAllClassroomsService } from "./enrollments.js";

export async function getSchoolYearService(): Promise<SchoolYear[]> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();

    try {
        const SYModel = new SchoolYearModel(connection);
        return await SYModel.getSchoolYear();
    } finally {
        connection.release();
    }
}

export async function getActiveSchoolYearService(): Promise<SchoolYear | null> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();

    try {
        const SYModel = new SchoolYearModel(connection);
        return await SYModel.getActiveSchoolYear(false);
    } finally {
        connection.release();
    }
}

export interface CreateSchoolYearOptions {
    startYear?: number;
    endYear?: number;
    numQuarters?: number;
}

// Create a new school year for the current (or specified) academic period
export async function createSchoolYearService(options: CreateSchoolYearOptions = {}): Promise<SchoolYear> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();
        const SYModel = new SchoolYearModel(connection);
        const settingsModel = new AcademicSettingsModel(connection);

        const startYear = options.startYear ?? new Date().getFullYear();
        const endYear = options.endYear ?? (startYear + 1);

        if (!Number.isInteger(startYear) || !Number.isInteger(endYear) || endYear <= startYear) {
            throw new BadRequestError("Invalid school year range: endYear must be greater than startYear");
        }

        let numQuarters = options.numQuarters;
        if (numQuarters !== undefined) {
            if (numQuarters !== MIN_QUARTERS && numQuarters !== MAX_QUARTERS) {
                throw new BadRequestError(`numQuarters must be ${MIN_QUARTERS} or ${MAX_QUARTERS}`);
            }
        } else {
            const currentSettings = await settingsModel.getSettings();
            numQuarters = currentSettings?.numQuarters === MIN_QUARTERS ? MIN_QUARTERS : MAX_QUARTERS;
        }

        const existing = await SYModel.getSchoolYearByStartYear(startYear);
        if (existing) {
            throw new ConflictError(`School year ${startYear} - ${endYear} already exists`);
        }

        // Rule 2: If there are 0 existing school years or no active year exists,
        // automatically activate the newly created school year.
        const totalYears = await SYModel.countSchoolYears();
        const currentActive = await SYModel.getActiveSchoolYear(true);
        const shouldBeActive = totalYears === 0 || currentActive === null;

        const currentQuarter = 1;
        const id = await SYModel.createSchoolYear(startYear, endYear, shouldBeActive, numQuarters, currentQuarter);

        // If this new school year becomes active immediately, sync academic_settings to it
        if (shouldBeActive) {
            const settings = await settingsModel.ensureSettings();
            await settingsModel.updateSettings(settings.id, {
                numQuarters,
                currentQuarter,
            });
        }

        await connection.commit();

        invalidateByPrefix("http:GET:/schoolYear");
        invalidateByPrefix("http:GET:/academic-settings");
        invalidateByPrefix("http:GET:/students/current-quarter");

        return {
            id,
            startYear: String(startYear),
            endYear: String(endYear),
            isActive: shouldBeActive,
            status: "ongoing",
            numQuarters,
            currentQuarter,
        };
    } catch (err) {
        await connection.rollback();
        throw err;
    } finally {
        connection.release();
    }
}

// Make `id` the single active school year and synchronize academic_settings
// to that school year's own grading structure (numQuarters, currentQuarter).
export async function activateSchoolYearService(id: number): Promise<SchoolYear[]> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();
        const SYModel = new SchoolYearModel(connection);
        const settingsModel = new AcademicSettingsModel(connection);

        const existing = await SYModel.getSchoolYearById(id, true);
        if (!existing) {
            throw new NotFoundError(`School year with ID ${id} not found`, 404);
        }

        if (existing.status === "completed") {
            throw new BadRequestError("Cannot activate a completed school year. Reopen the school year first.");
        }

        await SYModel.activateSchoolYear(id);

        // Synchronize academic_settings with the newly activated school year's configuration
        const targetNumQuarters = existing.numQuarters === MIN_QUARTERS ? MIN_QUARTERS : MAX_QUARTERS;
        const targetCurrentQuarter = Math.min(
            targetNumQuarters,
            Math.max(1, Number(existing.currentQuarter ?? 1))
        );
        const settings = await settingsModel.ensureSettings();
        await settingsModel.updateSettings(settings.id, {
            numQuarters: targetNumQuarters,
            currentQuarter: targetCurrentQuarter,
        });

        await connection.commit();

        invalidateByPrefix("http:GET:/schoolYear");
        invalidateByPrefix("http:GET:/academic-settings");
        invalidateByPrefix("http:GET:/students/current-quarter");

        return await SYModel.getSchoolYear();
    } catch (err) {
        await connection.rollback();
        throw err;
    } finally {
        connection.release();
    }
}

// Explicit administrative recovery: activate the newest ongoing (or newest) school year
export async function recoverActiveSchoolYearService(): Promise<SchoolYear> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();
        const SYModel = new SchoolYearModel(connection);
        const settingsModel = new AcademicSettingsModel(connection);

        const currentActive = await SYModel.getActiveSchoolYear(true);
        if (currentActive) {
            await connection.rollback();
            return currentActive;
        }

        const allYears = await SYModel.getSchoolYear();
        if (allYears.length === 0) {
            throw new NotFoundError("No school years exist to activate.", 404);
        }

        const target = allYears.find((y) => y.status === "ongoing") ?? allYears[0]!;
        await SYModel.activateSchoolYear(target.id);

        const targetNumQuarters = target.numQuarters === MIN_QUARTERS ? MIN_QUARTERS : MAX_QUARTERS;
        const targetCurrentQuarter = Math.min(
            targetNumQuarters,
            Math.max(1, Number(target.currentQuarter ?? 1))
        );
        const settings = await settingsModel.ensureSettings();
        await settingsModel.updateSettings(settings.id, {
            numQuarters: targetNumQuarters,
            currentQuarter: targetCurrentQuarter,
        });

        await connection.commit();

        invalidateByPrefix("http:GET:/schoolYear");
        invalidateByPrefix("http:GET:/academic-settings");
        invalidateByPrefix("http:GET:/students/current-quarter");

        return { ...target, isActive: true };
    } catch (err) {
        await connection.rollback();
        throw err;
    } finally {
        connection.release();
    }
}

/**
 * Gate for every faculty-role change (docs/faculty-role-implementation-plan.md §7).
 */
export async function assertSchoolYearAllowsRoleChange(connection: PoolConnection): Promise<void> {
    const SYModel = new SchoolYearModel(connection);
    const year = await SYModel.getCurrentSchoolYearForUpdate();

    if (!year) {
        throw new ConflictError(
            "Faculty roles cannot be changed: no school year could be verified. " +
            "Create a school year and mark it completed first."
        );
    }

    if (year.status !== "completed") {
        throw new ConflictError(
            "Faculty roles can only be changed after the current school year has been officially completed. " +
            `School year ${year.startYear}-${year.endYear} is ${year.status ?? "unknown"}.`
        );
    }
}

/**
 * Officially mark (or reopen) a school year. Admin-only at the route layer.
 *
 * When marking as 'completed', all active classroom rosters for that school
 * year are cleared and enrollments completed, ensuring all required grades
 * and snapshots have been finalized according to THAT school year's numQuarters.
 */
export async function setSchoolYearStatusService(
    id: number,
    status: SchoolYearStatus
): Promise<{ schoolYears: SchoolYear[]; totalCleared: number; classroomsCleared: number }> {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();

    try {
        const SYModel = new SchoolYearModel(connection);
        const existing = await SYModel.getSchoolYearById(id);
        if (!existing) {
            throw new NotFoundError(`School year with ID ${id} not found`, 404);
        }

        let totalCleared = 0;
        let classroomsCleared = 0;

        if (status === "completed") {
            const clearResult = await clearAllClassroomsService(id);
            totalCleared = clearResult.totalCleared;
            classroomsCleared = clearResult.classroomsCleared;
        }

        await SYModel.setSchoolYearStatus(id, status);
        const schoolYears = await SYModel.getSchoolYear();
        invalidateByPrefix("http:GET:/schoolYear");
        return { schoolYears, totalCleared, classroomsCleared };
    } finally {
        connection.release();
    }
}
