-- Roles discarded only because research could not confirm unstated terms are
-- now shown as "apply and verify". Let discovery find them again; every other
-- discard reason (closed, duplicate, not qualified) stays in effect.
DELETE FROM job_dedup WHERE reason IN ('research_expired','research_overflow');
