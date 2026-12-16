-- 0047_add_schoolyear_academic_config.sql
-- Purpose: Store academic grading configuration (numQuarters, currentQuarter) per
-- school year and snapshot numQuarters on frozen student_academic_records so
-- switching grading structures across school years never retroactively alters
-- historical student records or reports.

-- 1. Add numQuarters to schoolyear (3 or 4, default 4)
SET @sy_nq_missing := (
  SELECT COUNT(*) = 0
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'schoolyear'
    AND COLUMN_NAME = 'numQuarters'
);

SET @add_sy_nq := IF(
  @sy_nq_missing,
  'ALTER TABLE `schoolyear` ADD COLUMN `numQuarters` tinyint(1) NOT NULL DEFAULT 4 AFTER `status`, ADD CONSTRAINT `chk_sy_num_quarters` CHECK (`numQuarters` IN (3, 4))',
  'DO 0'
);
PREPARE stmt_add_sy_nq FROM @add_sy_nq;
EXECUTE stmt_add_sy_nq;
DEALLOCATE PREPARE stmt_add_sy_nq;

-- 2. Add currentQuarter to schoolyear (1..4, default 1)
SET @sy_cq_missing := (
  SELECT COUNT(*) = 0
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'schoolyear'
    AND COLUMN_NAME = 'currentQuarter'
);

SET @add_sy_cq := IF(
  @sy_cq_missing,
  'ALTER TABLE `schoolyear` ADD COLUMN `currentQuarter` tinyint(1) NOT NULL DEFAULT 1 AFTER `numQuarters`, ADD CONSTRAINT `chk_sy_current_quarter` CHECK (`currentQuarter` BETWEEN 1 AND 4)',
  'DO 0'
);
PREPARE stmt_add_sy_cq FROM @add_sy_cq;
EXECUTE stmt_add_sy_cq;
DEALLOCATE PREPARE stmt_add_sy_cq;

-- 3. Backfill schoolyear.numQuarters / currentQuarter on initial migration
-- 3a. Sync active school year from global academic_settings
SET @backfill_active_sy := IF(
  @sy_nq_missing,
  'UPDATE `schoolyear` sy
     JOIN (SELECT `numQuarters`, `currentQuarter` FROM `academic_settings` LIMIT 1) s ON 1 = 1
     SET sy.`numQuarters` = IF(s.`numQuarters` IN (3, 4), s.`numQuarters`, 4),
         sy.`currentQuarter` = LEAST(IF(s.`numQuarters` IN (3, 4), s.`numQuarters`, 4), GREATEST(1, s.`currentQuarter`))
     WHERE sy.`isActive` = 1',
  'DO 0'
);
PREPARE stmt_backfill_active_sy FROM @backfill_active_sy;
EXECUTE stmt_backfill_active_sy;
DEALLOCATE PREPARE stmt_backfill_active_sy;

-- 3b. Mark any inactive school year that has Quarter 4 data as 4 quarters
SET @backfill_q4_sy := IF(
  @sy_nq_missing,
  'UPDATE `schoolyear` sy
     SET sy.`numQuarters` = 4,
         sy.`currentQuarter` = IF(sy.`status` = ''completed'', 4, sy.`currentQuarter`)
     WHERE sy.`isActive` = 0
       AND (
         EXISTS (
           SELECT 1
           FROM `enrollments` e
           JOIN `student_academic_records` sar ON sar.`enrollmentId` = e.`id`
           LEFT JOIN `student_academic_record_quarters` sarq
             ON sarq.`recordId` = sar.`id` AND sarq.`quarter` = 4 AND sarq.`status` = ''submitted''
           LEFT JOIN `student_academic_record_subjects` sars
             ON sars.`recordId` = sar.`id` AND sars.`q4` IS NOT NULL
           WHERE e.`schoolYearId` = sy.`id`
             AND (sarq.`id` IS NOT NULL OR sars.`id` IS NOT NULL)
         )
         OR EXISTS (
           SELECT 1 FROM `class_subject_submissions` css
           WHERE css.`schoolYearId` = sy.`id` AND css.`quarter` = 4 AND css.`status` = ''submitted''
         )
       )',
  'DO 0'
);
PREPARE stmt_backfill_q4_sy FROM @backfill_q4_sy;
EXECUTE stmt_backfill_q4_sy;
DEALLOCATE PREPARE stmt_backfill_q4_sy;

-- 3c. Mark completed inactive school years with frozen records and zero Q4 data as 3 quarters
SET @backfill_q3_sy := IF(
  @sy_nq_missing,
  'UPDATE `schoolyear` sy
     SET sy.`numQuarters` = 3,
         sy.`currentQuarter` = 3
     WHERE sy.`isActive` = 0
       AND sy.`status` = ''completed''
       AND EXISTS (
         SELECT 1
         FROM `enrollments` e
         JOIN `student_academic_records` sar ON sar.`enrollmentId` = e.`id`
         WHERE e.`schoolYearId` = sy.`id`
       )
       AND NOT EXISTS (
         SELECT 1
         FROM `enrollments` e
         JOIN `student_academic_records` sar ON sar.`enrollmentId` = e.`id`
         LEFT JOIN `student_academic_record_quarters` sarq
           ON sarq.`recordId` = sar.`id` AND sarq.`quarter` = 4 AND sarq.`status` = ''submitted''
         LEFT JOIN `student_academic_record_subjects` sars
           ON sars.`recordId` = sar.`id` AND sars.`q4` IS NOT NULL
         WHERE e.`schoolYearId` = sy.`id`
           AND (sarq.`id` IS NOT NULL OR sars.`id` IS NOT NULL)
       )
       AND NOT EXISTS (
         SELECT 1 FROM `class_subject_submissions` css
         WHERE css.`schoolYearId` = sy.`id` AND css.`quarter` = 4 AND css.`status` = ''submitted''
       )',
  'DO 0'
);
PREPARE stmt_backfill_q3_sy FROM @backfill_q3_sy;
EXECUTE stmt_backfill_q3_sy;
DEALLOCATE PREPARE stmt_backfill_q3_sy;

-- 4. Add numQuarters snapshot column to student_academic_records
SET @sar_nq_missing := (
  SELECT COUNT(*) = 0
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'student_academic_records'
    AND COLUMN_NAME = 'numQuarters'
);

SET @add_sar_nq := IF(
  @sar_nq_missing,
  'ALTER TABLE `student_academic_records` ADD COLUMN `numQuarters` tinyint(1) DEFAULT NULL AFTER `adviserName`',
  'DO 0'
);
PREPARE stmt_add_sar_nq FROM @add_sar_nq;
EXECUTE stmt_add_sar_nq;
DEALLOCATE PREPARE stmt_add_sar_nq;

-- 5. Backfill student_academic_records.numQuarters from the enrollment's school year
SET @backfill_sar_nq := IF(
  @sar_nq_missing,
  'UPDATE `student_academic_records` sar
     JOIN `enrollments` e ON e.`id` = sar.`enrollmentId`
     JOIN `schoolyear` sy ON sy.`id` = e.`schoolYearId`
     SET sar.`numQuarters` = sy.`numQuarters`
     WHERE sar.`numQuarters` IS NULL',
  'DO 0'
);
PREPARE stmt_backfill_sar_nq FROM @backfill_sar_nq;
EXECUTE stmt_backfill_sar_nq;
DEALLOCATE PREPARE stmt_backfill_sar_nq;
