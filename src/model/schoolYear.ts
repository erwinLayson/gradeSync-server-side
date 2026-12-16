import { PoolConnection, type RowDataPacket, type ResultSetHeader } from "mysql2/promise";
import { InternalServerError, NotFoundError } from "../middleware/errors.js";

import type { SchoolYear, SchoolYearStatus } from "../constant/schoolYear.js";

const SCHOOL_YEAR_COLUMNS = "id, startYear, endYear, isActive, status, numQuarters, currentQuarter";

export default class SchoolYearModel {
    constructor(private connection: PoolConnection) {}

    async getSchoolYear(): Promise<SchoolYear[]> {
        try {
            const query = `SELECT ${SCHOOL_YEAR_COLUMNS} FROM schoolyear ORDER BY id DESC`;
            const [result] = await this.connection.execute<RowDataPacket[]>(query);
            return result as SchoolYear[];
        } catch (err) {
            throw new InternalServerError("Server Error", 500, err);
        }
    }

    async getActiveSchoolYear(forUpdate: boolean = false): Promise<SchoolYear | null> {
        try {
            const lockClause = forUpdate ? " FOR UPDATE" : "";
            const query = `SELECT ${SCHOOL_YEAR_COLUMNS} FROM schoolyear WHERE isActive = 1 LIMIT 1${lockClause}`;
            const [result] = await this.connection.execute<RowDataPacket[]>(query);
            return (result[0] as SchoolYear) ?? null;
        } catch (err) {
            throw new InternalServerError("Server Error", 500, err);
        }
    }

    async countSchoolYears(): Promise<number> {
        try {
            const query = "SELECT COUNT(*) AS total FROM schoolyear";
            const [rows] = await this.connection.execute<RowDataPacket[]>(query);
            return Number(rows[0]?.total ?? 0);
        } catch (err) {
            throw new InternalServerError("Server Error", 500, err);
        }
    }

    async getSchoolYearById(id: number, forUpdate: boolean = false): Promise<SchoolYear | null> {
        try {
            const lockClause = forUpdate ? " FOR UPDATE" : "";
            const query = `SELECT ${SCHOOL_YEAR_COLUMNS} FROM schoolyear WHERE id = ? LIMIT 1${lockClause}`;
            const [result] = await this.connection.execute<RowDataPacket[]>(query, [id]);
            return (result[0] as SchoolYear) ?? null;
        } catch (err) {
            throw new InternalServerError("Server Error", 500, err);
        }
    }

    async getSchoolYearByStartYear(startYear: number): Promise<SchoolYear | null> {
        try {
            const query = `SELECT ${SCHOOL_YEAR_COLUMNS} FROM schoolyear WHERE startYear = ? LIMIT 1`;
            const [result] = await this.connection.execute<RowDataPacket[]>(query, [String(startYear)]);
            return (result[0] as SchoolYear) ?? null;
        } catch (err) {
            throw new InternalServerError("Server Error", 500, err);
        }
    }

    async createSchoolYear(
        startYear: number,
        endYear: number,
        isActive: boolean = false,
        numQuarters: number = 4,
        currentQuarter: number = 1
    ): Promise<number> {
        try {
            const query = "INSERT INTO schoolyear(startYear, endYear, isActive, numQuarters, currentQuarter) VALUES(?,?,?,?,?)";
            const [result] = await this.connection.execute<ResultSetHeader>(query, [
                String(startYear),
                String(endYear),
                isActive ? 1 : 0,
                numQuarters,
                currentQuarter
            ]);
            return result.insertId;
        } catch (err) {
            throw new InternalServerError("Server Error", 500, err);
        }
    }

    async updateAcademicConfig(
        id: number,
        updates: { numQuarters?: number; currentQuarter?: number }
    ): Promise<void> {
        const fields: string[] = [];
        const values: number[] = [];

        if (updates.numQuarters !== undefined) {
            fields.push("numQuarters = ?");
            values.push(updates.numQuarters);
        }
        if (updates.currentQuarter !== undefined) {
            fields.push("currentQuarter = ?");
            values.push(updates.currentQuarter);
        }

        if (fields.length === 0) return;

        try {
            const query = `UPDATE schoolyear SET ${fields.join(", ")} WHERE id = ?`;
            const [result] = await this.connection.execute<ResultSetHeader>(query, [...values, id]);
            if (result.affectedRows === 0) {
                throw new NotFoundError(`School year with ID ${id} not found`, 404);
            }
        } catch (err) {
            if (err instanceof NotFoundError) throw err;
            throw new InternalServerError("Server Error", 500, err);
        }
    }

    async getNumQuartersBySchoolYearId(schoolYearId: number): Promise<number | null> {
        try {
            const query = "SELECT numQuarters FROM schoolyear WHERE id = ? LIMIT 1";
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, [schoolYearId]);
            if (rows.length === 0 || rows[0]?.numQuarters == null) {
                return null;
            }
            const nq = Number(rows[0].numQuarters);
            return nq === 3 || nq === 4 ? nq : null;
        } catch (err) {
            throw new InternalServerError("Server Error", 500, err);
        }
    }

    async getNumQuartersByEnrollmentId(enrollmentId: number): Promise<number | null> {
        try {
            const query = `
                SELECT COALESCE(sar.numQuarters, sy.numQuarters) AS numQuarters
                FROM enrollments e
                JOIN schoolyear sy ON sy.id = e.schoolYearId
                LEFT JOIN student_academic_records sar ON sar.enrollmentId = e.id
                WHERE e.id = ?
                LIMIT 1
            `;
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, [enrollmentId]);
            if (rows.length === 0 || rows[0]?.numQuarters == null) {
                return null;
            }
            const nq = Number(rows[0].numQuarters);
            return nq === 3 || nq === 4 ? nq : null;
        } catch (err) {
            throw new InternalServerError("Server Error", 500, err);
        }
    }

    // Make `id` the single active school year (all other rows are cleared).
    async activateSchoolYear(id: number): Promise<void> {
        try {
            await this.connection.execute("UPDATE schoolyear SET isActive = 0 WHERE isActive = 1");
            const query = "UPDATE schoolyear SET isActive = 1 WHERE id = ?";
            const [result] = await this.connection.execute<ResultSetHeader>(query, [id]);
            if (result.affectedRows === 0) {
                throw new NotFoundError(`School year with ID ${id} not found`, 404);
            }
        } catch (err) {
            if (err instanceof NotFoundError) {
                throw err;
            }
            throw new InternalServerError("Server Error", 500, err);
        }
    }

    // Officially mark a school year as completed (or reopen it).
    async setSchoolYearStatus(id: number, status: SchoolYearStatus): Promise<void> {
        try {
            const query = "UPDATE schoolyear SET status = ? WHERE id = ?";
            const [result] = await this.connection.execute<ResultSetHeader>(query, [status, id]);
            if (result.affectedRows === 0) {
                throw new NotFoundError(`School year with ID ${id} not found`, 404);
            }
        } catch (err) {
            if (err instanceof NotFoundError) {
                throw err;
            }
            throw new InternalServerError("Server Error", 500, err);
        }
    }

    // The school year whose status gates faculty role changes — the ACTIVE year
    // when one exists, otherwise the most recent one. Read FOR UPDATE inside the
    // caller's transaction so a concurrent "complete year" / "activate next year"
    // cannot be interleaved with the role change that depends on it.
    // Returns null when the table is empty: with nothing to verify, the caller
    // must REFUSE the role change (docs/faculty-role-implementation-plan.md §7).
    async getCurrentSchoolYearForUpdate(): Promise<SchoolYear | null> {
        try {
            const active = await this.connection.execute<RowDataPacket[]>(
                `SELECT ${SCHOOL_YEAR_COLUMNS} FROM schoolyear WHERE isActive = 1 ORDER BY id DESC LIMIT 1 FOR UPDATE`
            );
            const activeRows = active[0] as SchoolYear[];
            if (activeRows.length > 0) {
                return activeRows[0] ?? null;
            }
            const newest = await this.connection.execute<RowDataPacket[]>(
                `SELECT ${SCHOOL_YEAR_COLUMNS} FROM schoolyear ORDER BY id DESC LIMIT 1 FOR UPDATE`
            );
            const rows = newest[0] as SchoolYear[];
            return rows[0] ?? null;
        } catch (err) {
            throw new InternalServerError("Server Error", 500, err);
        }
    }
}
