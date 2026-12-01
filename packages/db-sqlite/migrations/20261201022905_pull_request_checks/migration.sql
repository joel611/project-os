CREATE TABLE `pull_request_checks` (
	`ticket_id` text PRIMARY KEY,
	`due_at` integer NOT NULL,
	`checks` integer NOT NULL,
	CONSTRAINT `fk_pull_request_checks_ticket_id_tickets_id_fk` FOREIGN KEY (`ticket_id`) REFERENCES `tickets`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `pull_request_checks_due_idx` ON `pull_request_checks` (`due_at`);
--> statement-breakpoint
-- A completed ticket is checked for merged PRs once its Worker reported a PR link in a result
-- (`LIKE` is a cheap superset of `pullRequestLinks`, which the check applies). Leaving
-- `completed` drops the ticket; completing again starts its backoff over.
CREATE TRIGGER `pull_request_checks_enroll`
AFTER UPDATE OF `status` ON `tickets`
WHEN OLD.status IS NOT NEW.status
BEGIN
  DELETE FROM `pull_request_checks` WHERE `ticket_id` = NEW.id;
  INSERT INTO `pull_request_checks` (`ticket_id`, `due_at`, `checks`)
  SELECT NEW.id, 0, 0
  WHERE NEW.status = 'completed' AND EXISTS (
    SELECT 1 FROM `ticket_events`
    WHERE `ticket_id` = NEW.id AND `type` = 'result' AND `actor` = 'worker'
      AND `body` LIKE '%github.com/%/pull/%'
  );
END;
--> statement-breakpoint
-- Tickets completed before this migration, by the same rule.
INSERT INTO `pull_request_checks` (`ticket_id`, `due_at`, `checks`)
SELECT `id`, 0, 0 FROM `tickets`
WHERE `status` = 'completed' AND EXISTS (
  SELECT 1 FROM `ticket_events`
  WHERE `ticket_id` = `tickets`.`id` AND `type` = 'result' AND `actor` = 'worker'
    AND `body` LIKE '%github.com/%/pull/%'
);