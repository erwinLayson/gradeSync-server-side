import type { Request, Response, NextFunction } from 'express';

import {
    activateSchoolYearService,
    getSchoolYearService,
    getActiveSchoolYearService,
    createSchoolYearService,
    setSchoolYearStatusService,
    recoverActiveSchoolYearService
} from '../service/schoolYear.js';
import {
    checkSchoolYearGradingImpact,
    updateAcademicSettingsService
} from '../service/academicSettings.js';
import { SuccessResponse } from '../helper/response.js';
import Validate from '../helper/validate.js';
import { BadRequestError } from '../middleware/errors.js';
import { isSchoolYearStatus, SCHOOL_YEAR_STATUSES } from '../constant/schoolYear.js';
import { MAX_QUARTERS, MIN_QUARTERS, parseQuarterInput } from '../helper/quarterValidation.js';

export async function getSchoolYearController(_req: Request, res: Response, next: NextFunction) {
    try {
        const schoolYear = await getSchoolYearService();
        res.status(200).json(
            SuccessResponse({
                message: "Successfully retrieved school year data",
                data: schoolYear
            })
        );
    } catch (err) {
        next(err);
    }
}

// GET /schoolYear/active — get the currently active school year (or null)
export async function getActiveSchoolYearController(_req: Request, res: Response, next: NextFunction) {
    try {
        const activeSchoolYear = await getActiveSchoolYearService();
        res.status(200).json(
            SuccessResponse({
                message: activeSchoolYear ? "Active school year retrieved" : "No active school year",
                data: {
                    activeSchoolYear,
                    hasActive: activeSchoolYear !== null
                }
            })
        );
    } catch (err) {
        next(err);
    }
}

// POST /schoolYear/recover-active — admin recovery to activate the newest ongoing year if none is active
export async function recoverActiveSchoolYearController(_req: Request, res: Response, next: NextFunction) {
    try {
        const recovered = await recoverActiveSchoolYearService();
        res.status(200).json(
            SuccessResponse({
                message: `School year SY ${recovered.startYear}–${recovered.endYear} activated`,
                data: recovered
            })
        );
    } catch (err) {
        next(err);
    }
}

export async function createSchoolYearController(
    req: Request<{}, {}, { startYear?: number | string; endYear?: number | string; numQuarters?: number | string }>,
    res: Response,
    next: NextFunction
) {
    try {
        const body = req.body ?? {};
        let startYear: number | undefined;
        let endYear: number | undefined;
        let numQuarters: number | undefined;

        if (body.startYear !== undefined) {
            const parsed = Number(body.startYear);
            if (!Number.isInteger(parsed) || parsed < 1900 || parsed > 3000) {
                throw new BadRequestError("startYear must be a valid 4-digit year");
            }
            startYear = parsed;
        }

        if (body.endYear !== undefined) {
            const parsed = Number(body.endYear);
            if (!Number.isInteger(parsed) || parsed < 1900 || parsed > 3000) {
                throw new BadRequestError("endYear must be a valid 4-digit year");
            }
            endYear = parsed;
        }

        if (body.numQuarters !== undefined) {
            const parsed = parseQuarterInput(body.numQuarters);
            if (parsed !== MIN_QUARTERS && parsed !== MAX_QUARTERS) {
                throw new BadRequestError(`numQuarters must be ${MIN_QUARTERS} or ${MAX_QUARTERS}`);
            }
            numQuarters = parsed;
        }

        const schoolYear = await createSchoolYearService({
            ...(startYear !== undefined ? { startYear } : {}),
            ...(endYear !== undefined ? { endYear } : {}),
            ...(numQuarters !== undefined ? { numQuarters } : {}),
        });
        res.status(201).json(
            SuccessResponse({
                message: "School year created successfully",
                data: schoolYear
            })
        );
    } catch (err) {
        next(err);
    }
}

// PATCH /schoolYear/:id/activate — make one school year the single active one.
export async function activateSchoolYearController(req: Request<{id: number}>, res: Response, next: NextFunction) {
    try {
        const { id } = req.params;
        Validate({ id });

        const parsedId = Number(id);
        if (Number.isNaN(parsedId)) {
            throw new BadRequestError("Invalid school year id");
        }

        const schoolYears = await activateSchoolYearService(parsedId);
        res.status(200).json(
            SuccessResponse({
                message: "School year activated successfully",
                data: schoolYears
            })
        );
    } catch (err) {
        next(err);
    }
}

// PATCH /schoolYear/:id/status  { status: 'ongoing' | 'completed' }
export async function setSchoolYearStatusController(req: Request<{id: number}, {}, {status: string}>, res: Response, next: NextFunction) {
    try {
        const { id } = req.params;
        const { status } = req.body;
        Validate({ id, status });

        const parsedId = Number(id);
        if (Number.isNaN(parsedId)) {
            throw new BadRequestError("Invalid school year id");
        }
        if (!isSchoolYearStatus(status)) {
            throw new BadRequestError(`"status" must be one of: ${SCHOOL_YEAR_STATUSES.join(", ")}`);
        }

        const result = await setSchoolYearStatusService(parsedId, status);
        const message = status === "completed"
            ? (result.totalCleared > 0
                ? `School year marked as completed. ${result.totalCleared} student(s) cleared from ${result.classroomsCleared} classroom(s).`
                : "School year marked as completed")
            : "School year reopened";

        res.status(200).json(
            SuccessResponse({
                message,
                data: result.schoolYears
            })
        );
    } catch (err) {
        next(err);
    }
}

// GET /schoolYear/:id/grading-impact — inspect enrollments and Q4 data before changing grading config
export async function getSchoolYearGradingImpactController(
    req: Request<{ id: string }>,
    res: Response,
    next: NextFunction
) {
    try {
        const parsedId = Number(req.params.id);
        if (!Number.isInteger(parsedId) || parsedId <= 0) {
            throw new BadRequestError("Invalid school year id");
        }
        const impact = await checkSchoolYearGradingImpact(parsedId);
        res.status(200).json(
            SuccessResponse({
                message: "School year grading impact retrieved",
                data: impact,
            })
        );
    } catch (err) {
        next(err);
    }
}

// PATCH /schoolYear/:id/academic-config — safely update numQuarters for a specific school year
export async function updateSchoolYearAcademicConfigController(
    req: Request<{ id: string }, {}, { numQuarters?: number; confirmForce?: boolean }>,
    res: Response,
    next: NextFunction
) {
    try {
        const parsedId = Number(req.params.id);
        if (!Number.isInteger(parsedId) || parsedId <= 0) {
            throw new BadRequestError("Invalid school year id");
        }

        const { numQuarters: rawNumQuarters, confirmForce } = req.body ?? {};
        const num = parseQuarterInput(rawNumQuarters);
        if (num !== MIN_QUARTERS && num !== MAX_QUARTERS) {
            throw new BadRequestError(`numQuarters must be ${MIN_QUARTERS} or ${MAX_QUARTERS}`);
        }

        const result = await updateAcademicSettingsService(
            { schoolYearId: parsedId, numQuarters: num },
            confirmForce
        );

        if (result.quarter4Warning) {
            res.status(200).json(
                SuccessResponse({
                    message: "Quarter 4 contains existing data",
                    data: { ...result.settings, quarter4Warning: result.quarter4Warning.counts }
                })
            );
            return;
        }

        const schoolYears = await getSchoolYearService();
        res.status(200).json(
            SuccessResponse({
                message: "School year grading configuration updated successfully",
                data: {
                    settings: result.settings,
                    schoolYears,
                }
            })
        );
    } catch (err) {
        next(err);
    }
}
