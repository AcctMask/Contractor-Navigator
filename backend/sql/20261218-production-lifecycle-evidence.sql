-- Navigator operational lifecycle evidence. Run only after isolated DB tests
-- and Chairman-approved production change. No historical backfill.
-- Uses the existing timeline authority; never changes the job or follow-up state.
BEGIN;
CREATE OR REPLACE FUNCTION record_navigator_production_stage_entry()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.stage IS DISTINCT FROM OLD.stage
     AND NEW.stage IN ('contract_signed', 'pre_production', 'in_production',
                       'completed', 'invoiced', 'paid') THEN
    INSERT INTO timeline_events (tenant_id, job_id, kind, message, meta, created_at)
    VALUES (NEW.tenant_id, NEW.id, 'production_lifecycle_stage_entered',
      'Operational lifecycle milestone recorded',
      jsonb_build_object('stage', NEW.stage, 'previous_stage', OLD.stage,
                         'job_type', NEW.job_type, 'previous_job_type', OLD.job_type),
      statement_timestamp());
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS jobs_record_production_stage_entry ON jobs;
CREATE TRIGGER jobs_record_production_stage_entry
AFTER UPDATE OF stage ON jobs
FOR EACH ROW EXECUTE FUNCTION record_navigator_production_stage_entry();
COMMIT;
