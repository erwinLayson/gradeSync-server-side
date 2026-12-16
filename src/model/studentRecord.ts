import { PoolConnection, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";

import { InternalServerError } from "../middleware/errors.js";
import SchoolYearModel from "./schoolYear.js";

import type {
    QuarterSubmissionRow,
    StudentAcademicRecordRow,
    StudentAcademicRecordSubjectRow
} from "../constant/studentRecord.js";
import type { StudentAcademicRecordComponentRow } from "../constant/subjectComponents.js";

type QuarterColumn = "q1" | "q2" | "q3" | "q4";
const QUARTER_COLUMNS: QuarterColumn[] = ["q1", "q2", "q3", "q4"];

export default class StudentRecord {
    constructor(private connection: PoolConnection) {}

    // ---------------- student_academic_records ----------------

    async getRecordByEnrollmentId(enrollmentId: number): Promise<StudentAcademicRecordRow | null> {
        try {
            const query = `
                SELECT id, enrollmentId, classSection, classGradeLevel, adviserName, numQuarters
                FROM student_academic_records
                WHERE enrollmentId = ?
                LIMIT 1
            `;
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, [enrollmentId]);
            return rows.length > 0 ? (rows[0] as StudentAcademicRecordRow) : null;
        } catch (err) {
            throw new InternalServerError("Failed to fetch student record", 500, err);
        }
    }

    async getRecordsByEnrollmentIds(enrollmentIds: number[]): Promise<StudentAcademicRecordRow[]> {
        if (enrollmentIds.length === 0) {
            return [];
        }
        try {
            const placeholders = enrollmentIds.map(() => "?").join(", ");
            const query = `
                SELECT id, enrollmentId, classSection, classGradeLevel, adviserName, numQuarters
                FROM student_academic_records
                WHERE enrollmentId IN (${placeholders})
            `;
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, enrollmentIds);
            return rows as StudentAcademicRecordRow[];
        } catch (err) {
            throw new InternalServerError("Failed to fetch student records", 500, err);
        }
    }

    async createRecord(data: {
        enrollmentId: number;
        classSection: string;
        classGradeLevel: number;
        adviserName: string;
        numQuarters?: number | null;
    }): Promise<number> {
        try {
            const query = `
                INSERT INTO student_academic_records (enrollmentId, classSection, classGradeLevel, adviserName, numQuarters)
                VALUES (?, ?, ?, ?, ?)
            `;
            const [result] = await this.connection.execute<ResultSetHeader>(query, [
                data.enrollmentId,
                data.classSection,
                data.classGradeLevel,
                data.adviserName,
                data.numQuarters ?? null
            ]);
            return result.insertId;
        } catch (err) {
            throw new InternalServerError("Failed to create student record", 500, err);
        }
    }

    // ---------------- student_academic_record_subjects ----------------

    async getSubjectRowsByRecordIds(recordIds: number[]): Promise<StudentAcademicRecordSubjectRow[]> {
        if (recordIds.length === 0) {
            return [];
        }
        try {
            const placeholders = recordIds.map(() => "?").join(", ");
            const query = `
                SELECT id, recordId, subjectName, subjectCode, q1, q2, q3, q4
                FROM student_academic_record_subjects
                WHERE recordId IN (${placeholders})
            `;
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, recordIds);
            return rows as StudentAcademicRecordSubjectRow[];
        } catch (err) {
            throw new InternalServerError("Failed to fetch record subject grades", 500, err);
        }
    }

    // Freeze one quarter's grade for a subject row. Idempotent: relies on the
    // uq_record_subject_name (recordId, subjectName) unique key, so re-freezing
    // after a reopen simply overwrites the previous value. The subject's name
    // and code are snapshotted at freeze time so later catalog changes (or a
    // hard delete) can never alter an existing academic record.
    async upsertSubjectQuarterGrade(recordId: number, subjectName: string, subjectCode: string, quarter: number, grade: number): Promise<void> {
        const column = QUARTER_COLUMNS[quarter - 1];
        if (!column) {
            throw new InternalServerError(`Invalid quarter: ${quarter}`, 500);
        }
        try {
            const query = `
                INSERT INTO student_academic_record_subjects (recordId, subjectName, subjectCode, ${column})
                VALUES (?, ?, ?, ?)
                ON DUPLICATE KEY UPDATE ${column} = VALUES(${column})
            `;
            await this.connection.execute<ResultSetHeader>(query, [recordId, subjectName, subjectCode, grade]);
        } catch (err) {
            throw new InternalServerError("Failed to save record subject grade", 500, err);
        }
    }

    // Resolve a frozen subject row so component grades can be attached to it.
    // (ON DUPLICATE KEY does not report the existing row's id, so the row is
    // looked up instead of relying on insertId.)
    async getSubjectRowId(recordId: number, subjectName: string): Promise<number | null> {
        try {
            const query = `
                SELECT id
                FROM student_academic_record_subjects
                WHERE recordId = ? AND subjectName = ?
                LIMIT 1
            `;
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, [recordId, subjectName]);
            const row = rows[0];
            return row !== undefined ? Number(row.id) : null;
        } catch (err) {
            throw new InternalServerError("Failed to fetch record subject row", 500, err);
        }
    }

    // ---------------- student_academic_record_components ----------------

    // Freeze one component's grade for one quarter (e.g. Music inside MAPEH).
    // Idempotent through uq_record_component (subjectRowId, componentId), so
    // re-freezing after a reopen overwrites. The component's name and code are
    // snapshotted here for the same reason subject names are.
    async upsertSubjectComponentQuarterGrade(
        subjectRowId: number,
        componentId: number,
        componentName: string,
        componentCode: string,
        quarter: number,
        grade: number
    ): Promise<void> {
        const column = QUARTER_COLUMNS[quarter - 1];
        if (!column) {
            throw new InternalServerError(`Invalid quarter: ${quarter}`, 500);
        }
        try {
            const query = `
                INSERT INTO student_academic_record_components
                    (subjectRowId, componentId, componentName, componentCode, ${column})
                VALUES (?, ?, ?, ?, ?)
                ON DUPLICATE KEY UPDATE ${column} = VALUES(${column})
            `;
            await this.connection.execute<ResultSetHeader>(query, [
                subjectRowId,
                componentId,
                componentName,
                componentCode,
                grade
            ]);
        } catch (err) {
            throw new InternalServerError("Failed to save record component grade", 500, err);
        }
    }

    // Frozen component rows for the given academic records (report card
    // sub-component grades + the frozen academic-history breakdown).
    async getComponentRowsByRecordIds(recordIds: number[]): Promise<StudentAcademicRecordComponentRow[]> {
        if (recordIds.length === 0) {
            return [];
        }
        try {
            const placeholders = recordIds.map(() => "?").join(", ");
            const query = `
                SELECT sarc.id, sarc.subjectRowId, sarc.componentId, sarc.componentName,
                       sarc.componentCode, sarc.q1, sarc.q2, sarc.q3, sarc.q4
                FROM student_academic_record_components sarc
                JOIN student_academic_record_subjects sars ON sars.id = sarc.subjectRowId
                WHERE sars.recordId IN (${placeholders})
                ORDER BY sars.subjectName, sarc.componentName
            `;
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, recordIds);
            return rows as StudentAcademicRecordComponentRow[];
        } catch (err) {
            throw new InternalServerError("Failed to fetch record component grades", 500, err);
        }
    }

    // ---------------- student_academic_record_quarters ----------------

    async getQuarterSubmission(recordId: number, quarter: number): Promise<QuarterSubmissionRow | null> {
        try {
            const query = `
                SELECT id, recordId, quarter, status, submittedAt, submittedBy
                FROM student_academic_record_quarters
                WHERE recordId = ? AND quarter = ?
                LIMIT 1
            `;
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, [recordId, quarter]);
            return rows.length > 0 ? (rows[0] as QuarterSubmissionRow) : null;
        } catch (err) {
            throw new InternalServerError("Failed to fetch quarter submission", 500, err);
        }
    }

    async getSubmissionsByRecordIds(recordIds: number[], quarter: number): Promise<QuarterSubmissionRow[]> {
        if (recordIds.length === 0) {
            return [];
        }
        try {
            const placeholders = recordIds.map(() => "?").join(", ");
            const query = `
                SELECT id, recordId, quarter, status, submittedAt, submittedBy
                FROM student_academic_record_quarters
                WHERE recordId IN (${placeholders}) AND quarter = ?
            `;
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, [...recordIds, quarter]);
            return rows as QuarterSubmissionRow[];
        } catch (err) {
            throw new InternalServerError("Failed to fetch quarter submissions", 500, err);
        }
    }

    async getAllSubmissionsByRecordIds(recordIds: number[]): Promise<QuarterSubmissionRow[]> {
        if (recordIds.length === 0) {
            return [];
        }
        try {
            const placeholders = recordIds.map(() => "?").join(", ");
            const query = `
                SELECT id, recordId, quarter, status, submittedAt, submittedBy
                FROM student_academic_record_quarters
                WHERE recordId IN (${placeholders})
            `;
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, recordIds);
            return rows as QuarterSubmissionRow[];
        } catch (err) {
            throw new InternalServerError("Failed to fetch all quarter submissions", 500, err);
        }
    }

    async getSchoolYearsWithQuarter4Data(schoolYearIds: number[]): Promise<Set<number>> {
        if (schoolYearIds.length === 0) {
            return new Set<number>();
        }
        try {
            const placeholders = schoolYearIds.map(() => "?").join(", ");
            const query = `
                SELECT DISTINCT e.schoolYearId
                FROM enrollments e
                JOIN student_academic_records sar ON sar.enrollmentId = e.id
                LEFT JOIN student_academic_record_quarters sarq ON sarq.recordId = sar.id AND sarq.quarter = 4 AND sarq.status = 'submitted'
                LEFT JOIN student_academic_record_subjects sars ON sars.recordId = sar.id AND sars.q4 IS NOT NULL
                WHERE e.schoolYearId IN (${placeholders})
                  AND (sarq.id IS NOT NULL OR sars.id IS NOT NULL)
            `;
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, schoolYearIds);
            return new Set<number>(rows.map((r: any) => Number(r.schoolYearId)));
        } catch (err) {
            throw new InternalServerError("Failed to check quarter 4 data for school years", 500, err);
        }
    }

    // Idempotent submit: inserting again re-freezes (bumps submittedAt) — E4.
    async upsertQuarterSubmission(recordId: number, quarter: number, submittedBy: number | null): Promise<void> {
        try {
            const query = `
                INSERT INTO student_academic_record_quarters (recordId, quarter, status, submittedAt, submittedBy)
                VALUES (?, ?, 'submitted', NOW(), ?)
                ON DUPLICATE KEY UPDATE
                    status = 'submitted',
                    submittedAt = NOW(),
                    submittedBy = VALUES(submittedBy)
            `;
            await this.connection.execute<ResultSetHeader>(query, [recordId, quarter, submittedBy]);
        } catch (err) {
            throw new InternalServerError("Failed to save quarter submission", 500, err);
        }
    }

    // Reopen: flip back to pending but KEEP submittedAt/submittedBy (audit trail — E5).
    // Returns false when the quarter was not currently submitted.
    async reopenQuarterSubmission(recordId: number, quarter: number): Promise<boolean> {
        try {
            const query = `
                UPDATE student_academic_record_quarters
                SET status = 'pending'
                WHERE recordId = ? AND quarter = ? AND status = 'submitted'
            `;
            const [result] = await this.connection.execute<ResultSetHeader>(query, [recordId, quarter]);
            return result.affectedRows > 0;
        } catch (err) {
            throw new InternalServerError("Failed to reopen quarter submission", 500, err);
        }
    }

    // ---------------- subjects / enrollment subjects ----------------

    // Subjects taught in a class (class_subjects joined to subjects).
    async getClassSubjects(classId: number): Promise<{ classSubjectId: number; subjectId: number; subjectName: string; subjectCode: string }[]> {
        try {
            const query = `
                SELECT cs.id AS classSubjectId, s.id AS subjectId, s.name AS subjectName, s.code AS subjectCode
                FROM class_subjects cs
                JOIN subjects s ON s.id = cs.subjectId
                WHERE cs.classId = ?
            `;
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, [classId]);
            return rows as { classSubjectId: number; subjectId: number; subjectName: string; subjectCode: string }[];
        } catch (err) {
            throw new InternalServerError("Failed to fetch class subjects", 500, err);
        }
    }

    // Enrolled subjects (enrollment_details) for the given enrollments. The
    // caller intersects these with the class's subjects (E7).
    async getEnrollmentSubjectIds(enrollmentIds: number[]): Promise<{ enrollmentId: number; subjectId: number }[]> {
        if (enrollmentIds.length === 0) {
            return [];
        }
        try {
            const placeholders = enrollmentIds.map(() => "?").join(", ");
            const query = `
                SELECT enrollmentId, subjectId
                FROM enrollment_details
                WHERE enrollmentId IN (${placeholders})
            `;
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, enrollmentIds);
            return rows as { enrollmentId: number; subjectId: number }[];
        } catch (err) {
            throw new InternalServerError("Failed to fetch enrollment subjects", 500, err);
        }
    }

    // ---------------- enforcement / admin summary ----------------

    async getActiveSchoolYearId(): Promise<number | null> {
        const syModel = new SchoolYearModel(this.connection);
        const active = await syModel.getActiveSchoolYear(false);
        return active ? active.id : null;
    }

    // Classes in the school year that have enrolled students but no assigned adviser.
    async getClassesWithoutAdviser(schoolYearId: number): Promise<{ classId: number; section: string }[]> {
        try {
            const query = `
                SELECT DISTINCT c.id AS classId, c.section
                FROM enrollments e
                JOIN classrooms c ON c.id = e.classId
                JOIN students s ON s.id = e.studentId AND (s.status IS NULL OR s.status <> 'inactive')
                WHERE e.schoolYearId = ? AND e.status IN ('enrolled', 'completed') AND c.adviserFacultyId IS NULL
            `;
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, [schoolYearId]);
            return rows as { classId: number; section: string }[];
        } catch (err) {
            throw new InternalServerError("Failed to fetch classes without adviser", 500, err);
        }
    }

    // Classes where some active enrollments still lack a submitted record for the quarter.
    async getIncompleteClasses(
        quarter: number,
        schoolYearId: number
    ): Promise<{ classId: number; section: string; total: number; submitted: number }[]> {
        try {
            const query = `
                SELECT c.id AS classId, c.section,
                       COUNT(DISTINCT e.id) AS total,
                       COUNT(DISTINCT CASE WHEN sarq.id IS NOT NULL AND sarq.status = 'submitted' THEN e.id END) AS submitted
                FROM enrollments e
                JOIN classrooms c ON c.id = e.classId
                JOIN students s ON s.id = e.studentId AND (s.status IS NULL OR s.status <> 'inactive')
                LEFT JOIN student_academic_records sar ON sar.enrollmentId = e.id
                LEFT JOIN student_academic_record_quarters sarq
                    ON sarq.recordId = sar.id AND sarq.quarter = ? AND sarq.status = 'submitted'
                WHERE e.status IN ('enrolled', 'completed') AND e.schoolYearId = ?
                GROUP BY c.id, c.section
                HAVING submitted < total
            `;
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, [quarter, schoolYearId]);
            return rows as { classId: number; section: string; total: number; submitted: number }[];
        } catch (err) {
            throw new InternalServerError("Failed to fetch incomplete classes", 500, err);
        }
    }

    // Per-class rollup for the admin submission tracker.
    async getSubmissionSummary(
        schoolYearId: number
    ): Promise<{ classId: number; section: string; gradeLevel: number; adviserId: number | null; adviserFullname: string | null; totalStudents: number }[]> {
        try {
            const query = `
                SELECT c.id AS classId, c.section, c.gradeLevel,
                       t.id AS adviserId,
                       CONCAT_WS(" ", t.firstname, t.middlename, t.lastname, IF(t.suffix IS NOT NULL, CONCAT(" ", t.suffix), "")) AS adviserFullname,
                       COUNT(DISTINCT CASE WHEN (s.status IS NULL OR s.status <> 'inactive') THEN e.id END) AS totalStudents
                FROM classrooms c
                LEFT JOIN faculties t ON t.id = c.adviserFacultyId
                LEFT JOIN enrollments e ON e.classId = c.id AND e.schoolYearId = ? AND e.status IN ('enrolled', 'completed')
                LEFT JOIN students s ON s.id = e.studentId
                -- Archived classes are hidden from the tracker (soft delete).
                WHERE c.status IS NULL OR c.status <> 'inactive'
                GROUP BY c.id, t.id
                ORDER BY c.gradeLevel, c.section
            `;
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, [schoolYearId]);
            return rows as { classId: number; section: string; gradeLevel: number; adviserId: number | null; adviserFullname: string | null; totalStudents: number }[];
        } catch (err) {
            throw new InternalServerError("Failed to fetch submission summary", 500, err);
        }
    }

    // Per-class submitted counts per quarter (feeds the summary rollup).
    async getSubmittedCountsByClass(schoolYearId: number): Promise<{ classId: number; quarter: number; submittedCount: number }[]> {
        try {
            const query = `
                SELECT e.classId, sarq.quarter, COUNT(DISTINCT e.id) AS submittedCount
                FROM enrollments e
                JOIN students s ON s.id = e.studentId AND (s.status IS NULL OR s.status <> 'inactive')
                JOIN student_academic_records sar ON sar.enrollmentId = e.id
                JOIN student_academic_record_quarters sarq ON sarq.recordId = sar.id AND sarq.status = 'submitted'
                WHERE e.schoolYearId = ? AND e.status IN ('enrolled', 'completed')
                GROUP BY e.classId, sarq.quarter
            `;
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, [schoolYearId]);
            return rows as { classId: number; quarter: number; submittedCount: number }[];
        } catch (err) {
            throw new InternalServerError("Failed to fetch submitted counts", 500, err);
        }
    }

    // ---------------- Subject Teacher Record Ownership queries ----------------

    async getTeacherClassSubjects(
        facultyId: number,
        schoolYearId: number
    ): Promise<import("../constant/studentRecord.js").TeacherSubjectOption[]> {
        try {
            const query = `
                SELECT 
                    cs.id AS classSubjectId,
                    s.id AS subjectId,
                    s.name AS subjectName,
                    s.code AS subjectCode,
                    s.unit AS subjectUnit,
                    c.id AS classId,
                    c.section AS classSection,
                    c.gradeLevel AS classGradeLevel,
                    COUNT(DISTINCT e.id) AS totalStudents
                FROM class_subjects cs
                JOIN subjects s ON cs.subjectId = s.id
                JOIN classrooms c ON c.id = cs.classId
                LEFT JOIN enrollments e ON e.classId = c.id AND e.schoolYearId = ? AND e.status IN ('enrolled', 'completed')
                LEFT JOIN students st ON st.id = e.studentId AND (st.status IS NULL OR st.status <> 'inactive')
                WHERE cs.facultyId = ? AND (c.status IS NULL OR c.status <> 'inactive')
                GROUP BY cs.id, s.id, c.id
                ORDER BY c.gradeLevel ASC, c.section ASC, s.name ASC
            `;
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, [schoolYearId, facultyId]);
            return rows.map((r) => ({
                classSubjectId: Number(r.classSubjectId),
                subjectId: Number(r.subjectId),
                subjectName: r.subjectName,
                subjectCode: r.subjectCode,
                subjectUnit: Number(r.subjectUnit ?? 1),
                classId: Number(r.classId),
                classSection: r.classSection,
                classGradeLevel: Number(r.classGradeLevel),
                totalStudents: Number(r.totalStudents ?? 0),
                submissionStatus: { 1: "pending", 2: "pending", 3: "pending", 4: "pending" },
            }));
        } catch (err) {
            throw new InternalServerError("Failed to fetch teacher class subjects", 500, err);
        }
    }

    async getClassSubjectById(classSubjectId: number): Promise<{
        classSubjectId: number;
        classId: number;
        facultyId: number;
        subjectId: number;
        subjectName: string;
        subjectCode: string;
        classSection: string;
        classGradeLevel: number;
    } | null> {
        try {
            const query = `
                SELECT 
                    cs.id AS classSubjectId,
                    cs.classId,
                    cs.facultyId,
                    cs.subjectId,
                    s.name AS subjectName,
                    s.code AS subjectCode,
                    c.section AS classSection,
                    c.gradeLevel AS classGradeLevel
                FROM class_subjects cs
                JOIN subjects s ON cs.subjectId = s.id
                JOIN classrooms c ON c.id = cs.classId
                WHERE cs.id = ?
                LIMIT 1
            `;
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, [classSubjectId]);
            if (rows.length === 0 || !rows[0]) return null;
            const r = rows[0];
            return {
                classSubjectId: Number(r.classSubjectId),
                classId: Number(r.classId),
                facultyId: Number(r.facultyId),
                subjectId: Number(r.subjectId),
                subjectName: r.subjectName,
                subjectCode: r.subjectCode,
                classSection: r.classSection,
                classGradeLevel: Number(r.classGradeLevel),
            };
        } catch (err) {
            throw new InternalServerError("Failed to fetch class subject details", 500, err);
        }
    }

    async getIncompleteClassSubjects(
        quarter: number,
        schoolYearId: number
    ): Promise<{ classSubjectId: number; subjectName: string; section: string; teacherName: string }[]> {
        try {
            const query = `
                SELECT 
                    cs.id AS classSubjectId,
                    s.name AS subjectName,
                    c.section,
                    CONCAT_WS(' ', f.firstname, f.middlename, f.lastname, IF(f.suffix IS NOT NULL, CONCAT(' ', f.suffix), '')) AS teacherName
                FROM class_subjects cs
                JOIN subjects s ON cs.subjectId = s.id
                JOIN classrooms c ON c.id = cs.classId
                JOIN faculties f ON f.id = cs.facultyId
                JOIN enrollments e ON e.classId = c.id AND e.schoolYearId = ? AND e.status IN ('enrolled', 'completed')
                JOIN students st ON st.id = e.studentId AND (st.status IS NULL OR st.status <> 'inactive')
                LEFT JOIN class_subject_submissions css
                    ON css.classSubjectId = cs.id AND css.quarter = ? AND css.schoolYearId = ? AND css.status = 'submitted'
                WHERE (c.status IS NULL OR c.status <> 'inactive')
                  AND css.id IS NULL
                GROUP BY cs.id, s.name, c.section, f.firstname, f.middlename, f.lastname, f.suffix
                ORDER BY c.gradeLevel ASC, c.section ASC, s.name ASC
            `;
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, [schoolYearId, quarter, schoolYearId]);
            return rows as { classSubjectId: number; subjectName: string; section: string; teacherName: string }[];
        } catch (err) {
            throw new InternalServerError("Failed to fetch incomplete class subjects", 500, err);
        }
    }

    async getSubjectSubmissionSummary(
        schoolYearId: number
    ): Promise<import("../constant/studentRecord.js").SubjectSubmissionSummaryRow[]> {
        try {
            const query = `
                SELECT 
                    cs.id AS classSubjectId,
                    s.id AS subjectId,
                    s.name AS subjectName,
                    s.code AS subjectCode,
                    c.id AS classId,
                    c.section AS classSection,
                    c.gradeLevel AS classGradeLevel,
                    f.id AS teacherId,
                    CONCAT_WS(' ', f.firstname, f.middlename, f.lastname, IF(f.suffix IS NOT NULL, CONCAT(' ', f.suffix), '')) AS teacherName,
                    COUNT(DISTINCT e.id) AS totalStudents
                FROM class_subjects cs
                JOIN subjects s ON cs.subjectId = s.id
                JOIN classrooms c ON c.id = cs.classId
                JOIN faculties f ON f.id = cs.facultyId
                LEFT JOIN enrollments e ON e.classId = c.id AND e.schoolYearId = ? AND e.status IN ('enrolled', 'completed')
                LEFT JOIN students st ON st.id = e.studentId AND (st.status IS NULL OR st.status <> 'inactive')
                WHERE (c.status IS NULL OR c.status <> 'inactive')
                GROUP BY cs.id, s.id, c.id, f.id
                ORDER BY c.gradeLevel ASC, c.section ASC, s.name ASC
            `;
            const [rows] = await this.connection.execute<RowDataPacket[]>(query, [schoolYearId]);
            return rows.map((r) => ({
                classSubjectId: Number(r.classSubjectId),
                subjectId: Number(r.subjectId),
                subjectName: r.subjectName,
                subjectCode: r.subjectCode,
                classId: Number(r.classId),
                classSection: r.classSection,
                classGradeLevel: Number(r.classGradeLevel),
                teacherId: r.teacherId ? Number(r.teacherId) : null,
                teacherName: r.teacherName,
                totalStudents: Number(r.totalStudents ?? 0),
                submitted: { 1: 0, 2: 0, 3: 0, 4: 0 },
                statusByQuarter: { 1: "pending", 2: "pending", 3: "pending", 4: "pending" },
            }));
        } catch (err) {
            throw new InternalServerError("Failed to fetch subject submission summary", 500, err);
        }
    }
}
