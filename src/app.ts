import dotenv from "dotenv";
import getEnv from "./helper/getEnv.js";
dotenv.config();

const isProduction = process.env.NODE_ENV === "production";

dotenv.config({
    path: isProduction ? ".env" : ".env.example",
    override: true
});

import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import path from "path";

import type { Express } from "express";

import ErrorHandler from "./middleware/errorHandler.js"
import { invalidateCacheOnWrite } from "./middleware/cache.js";
import { checkDBConnection } from "./config/database.js";

// Checking database connection:
checkDBConnection()

//Import Routes
import UserRoutes from "./routes/users.js";
import SystemWipeRoutes from "./routes/systemWipe.js";
import StudentRoutes from "./routes/students.js"
import AuthRoutes from "./routes/auth.js"
import ClassroomRoutes from "./routes/classrooms.js"
import FacultyRoutes from "./routes/faculties.js"
import SubjectRoutes from "./routes/subjects.js"
import ClassStudentsRoutes from "./routes/class_students.js"
import ClassSubjectsRoutes from "./routes/class_subjects.js"
import SchoolYearRoutes from "./routes/schoolYear.js"
import EnrollmentRoutes from "./routes/enrollments.js"
import GradebookRoutes from "./routes/gradebook.js"
import AssessmentRoutes from "./routes/assessments.js"
import AttendanceRoutes from "./routes/attendance.js"
import AnalyticsRoutes from "./routes/analytics.js"
import SchoolInfoRoutes from "./routes/schoolInfo.js"
import GradingWeightDefaultsRoutes from "./routes/gradingWeightDefaults.js"
import AcademicSettingsRoutes from "./routes/academicSettings.js"
import StudentRecordRoutes from "./routes/studentRecord.js"
import StudentReportCardRoutes from "./routes/studentReportCard.js";
import FeatureRoutes from "./routes/features.js";
import LandingContentRoutes from "./routes/landingContent.js";
import UploadRoutes from "./routes/uploads.js";
import DashboardRoutes from "./routes/dashboard.js";
import AmendmentRoutes from "./routes/amendments.js";
import ActivityAuditRoutes from "./routes/activityAudit.js";

const app: Express = express();

const CLIENT_ORIGIN = getEnv("CLIENT_ORIGIN")

app.use(express.json());
app.use(cors({
    origin: CLIENT_ORIGIN,
    credentials: true,
}));
app.use(cookieParser());

// Any mutation drops the cached read responses before it runs, so the next GET
// reflects the write. Mounted before the routers to cover every module.
app.use(invalidateCacheOnWrite());

// Serve static assets (including view CSS files under server/public).
const publicDir = path.join(process.cwd(), "public");
app.use(express.static(publicDir));
app.use("/public", express.static(publicDir));

//Use Routes
app.use("/api", AuthRoutes);
app.use("/api", UserRoutes);
app.use("/api", StudentRoutes);
app.use("/api", ClassroomRoutes);
app.use("/api", FacultyRoutes);
app.use("/api", SubjectRoutes);
app.use("/api", ClassStudentsRoutes);
app.use("/api", ClassSubjectsRoutes);
app.use("/api", SchoolYearRoutes);
app.use("/api", EnrollmentRoutes);
app.use("/api", GradebookRoutes);
app.use("/api", AssessmentRoutes);
app.use("/api", AttendanceRoutes);
app.use("/api", AnalyticsRoutes);
app.use("/api", SchoolInfoRoutes);
app.use("/api", GradingWeightDefaultsRoutes);
app.use("/api", AcademicSettingsRoutes);
app.use("/api", StudentRecordRoutes);
app.use("/api", StudentReportCardRoutes);
app.use("/api", FeatureRoutes);
app.use("/api", LandingContentRoutes);
app.use("/api", UploadRoutes);
app.use("/api", SystemWipeRoutes);
app.use("/api", DashboardRoutes);
app.use("/api", AmendmentRoutes);
app.use("/api", ActivityAuditRoutes);

// Error middleware
app.use(ErrorHandler)

export default app