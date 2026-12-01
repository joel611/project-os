CREATE INDEX `tickets_worker_created_idx` ON `tickets` (`worker_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `tickets_updated_idx` ON `tickets` (`updated_at`);--> statement-breakpoint
CREATE INDEX `ticket_events_created_idx` ON `ticket_events` (`created_at`);