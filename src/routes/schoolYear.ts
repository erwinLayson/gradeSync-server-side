import { Router, type RequestHandler } from "express";
import {
    getSchoolYearController,
    getActiveSchoolYearController,
    createSchoolYearController,
    activateSchoolYearController,
    setSchoolYearStatusController,
    recoverActiveSchoolYearController,
    getSchoolYearGradingImpactController,
    updateSchoolYearAcademicConfigController
} from "../controller/schoolYear.js";

// Role-based access control
import allowedRoles from "../middleware/allowedRoles.js";
import { allowedFacultyRoles } from "../middleware/allowedFacultyRoles.js";
import { cacheResponse } from "../middleware/cache.js";
import { ValidateToken } from "../middleware/validateToken.js";
import { ROLES } from "../constant/users.js";
import { FACULTY_ROLES } from "../constant/faculties.js";


const router: Router = Router();

const adminOnly: RequestHandler[] = [ValidateToken, allowedRoles([ROLES.ADMIN])];
const adminOnlyWithId: RequestHandler<{id: number}>[] = [ValidateToken, allowedRoles([ROLES.ADMIN])];
// Creating a school year is authorized for Admin and Register staff.
const adminRegister: RequestHandler[] = [
    ValidateToken,
    allowedRoles([ROLES.ADMIN, ROLES.TEACHER]),
    allowedFacultyRoles([FACULTY_ROLES.REGISTER], { allowAdmin: true }),
];

// Register picks the enrollment school year from the list. Activating a school year
// stays Admin-only.
//
// After the migration there is no user-level `register` role, so the school-year
// paths for register staff are authorized through the authenticated user's
// verified faculty record (`faculties.role === "register"`).
const adminFacultyRegister: RequestHandler[] = [
    ValidateToken,
    allowedRoles([ROLES.ADMIN, ROLES.TEACHER]),
    allowedFacultyRoles([FACULTY_ROLES.TEACHER, FACULTY_ROLES.REGISTER], { allowAdmin: true }),
];

// ==================== ADMIN + REGISTER ====================
router.post("/schoolYear", adminRegister, createSchoolYearController);

// ==================== ADMIN ONLY ====================
router.patch("/schoolYear/:id/activate", adminOnlyWithId, activateSchoolYearController);
router.post("/schoolYear/recover-active", adminOnly, recoverActiveSchoolYearController);
// Officially complete (or reopen) a school year — the gate that unlocks faculty
// role changes (docs/faculty-role-implementation-plan.md §7).
router.patch("/schoolYear/:id/status", adminOnlyWithId, setSchoolYearStatusController);
router.get("/schoolYear/:id/grading-impact", adminOnly, getSchoolYearGradingImpactController);
router.patch("/schoolYear/:id/academic-config", adminOnly, updateSchoolYearAcademicConfigController);

// ==================== ADMIN + TEACHER + REGISTER (read list & active) ====================
// Register picks the enrollment school year from the list. Creating and
// activating a school year stay Admin-only (docs/register-role-implementation-plan.md §6.2).
router.get("/schoolYear/active", adminFacultyRegister, getActiveSchoolYearController);
router.get("/schoolYear", adminFacultyRegister, cacheResponse({ ttl: 60_000, shared: true }), getSchoolYearController);

export default router;