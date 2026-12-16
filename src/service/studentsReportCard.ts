import StudentReportCardModel from "../model/studentReportCard.js";
import { getDBPoolConnection } from "../config/database.js";
import { NotFoundError } from "../middleware/errors.js";

// ============= Services ===========
import { getSchoolInfoService } from "./schoolInfo.js";
import { getNumQuarters } from "./academicSettings.js";

// ============= Helpers ===========
import { buildSubjectList } from "../helper/buildSubjectList.js";
import { computeGeneralAverage } from "../helper/computeGeneralAverage.js";

export async function getStudentReportCardService(enrollmentId: number) {
    const pool = getDBPoolConnection();
    const connection = await pool.getConnection();

    try {
        const reportCardModel = new StudentReportCardModel(connection);

        const [students, schoolInfo, quarterlyGrades, attendance, componentGradesBySubject, enrollmentNumQuarters] =
            await Promise.all([
                reportCardModel.getStudentsReportCard(enrollmentId),
                getSchoolInfoService(connection),
                reportCardModel.getStudentQuarterlyGrades(enrollmentId),
                reportCardModel.getStudentAttendance(enrollmentId),
                reportCardModel.getComponentGradesByEnrollment(enrollmentId),
                reportCardModel.getEnrollmentNumQuarters(enrollmentId),
            ]);

        if (!students) {
            throw new NotFoundError("Student Not Found", 404);
        }

        // Historical integrity: use the grading structure of the enrollment's
        // school year (or frozen record snapshot), never today's global active
        // setting. Preserve Q4 if any frozen subject already holds a Q4 grade.
        const hasRecordedQ4 = quarterlyGrades.some(
            (g) => g.q4 !== null && g.q4 !== undefined && !Number.isNaN(Number(g.q4))
        );
        const numQuarters = hasRecordedQ4
            ? 4
            : enrollmentNumQuarters ?? (await getNumQuarters());

        const subjects = buildSubjectList(quarterlyGrades, componentGradesBySubject, numQuarters);
        const generalAverages = computeGeneralAverage(subjects);

        return {
            students,
            schoolInfo,
            subjects,
            generalAverages,
            attendance,
            numQuarters,
        };
    } finally {
        connection.release();
    }
}
