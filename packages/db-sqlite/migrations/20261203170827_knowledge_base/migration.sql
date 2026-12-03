CREATE TABLE `kb_changes` (
	`id` text PRIMARY KEY,
	`project_id` text NOT NULL,
	`actor` text NOT NULL,
	`reason` text NOT NULL,
	`source_ref` text,
	`status` text NOT NULL,
	`created_at` text NOT NULL,
	`decided_by` text,
	`decided_at` text,
	CONSTRAINT `fk_kb_changes_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`)
);
--> statement-breakpoint
CREATE TABLE `kb_links` (
	`from_page_id` text NOT NULL,
	`project_id` text NOT NULL,
	`to_slug` text NOT NULL,
	CONSTRAINT `fk_kb_links_from_page_id_kb_pages_id_fk` FOREIGN KEY (`from_page_id`) REFERENCES `kb_pages`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `kb_log` (
	`id` text PRIMARY KEY,
	`project_id` text NOT NULL,
	`at` text NOT NULL,
	`kind` text NOT NULL,
	`page_slug` text,
	`change_id` text,
	`summary` text NOT NULL,
	`actor` text NOT NULL,
	CONSTRAINT `fk_kb_log_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`)
);
--> statement-breakpoint
CREATE TABLE `kb_page_revisions` (
	`id` text PRIMARY KEY,
	`change_id` text NOT NULL,
	`page_id` text NOT NULL,
	`slug` text NOT NULL,
	`title_before` text,
	`summary_before` text,
	`body_before` text,
	`title_after` text NOT NULL,
	`summary_after` text NOT NULL,
	`body_after` text NOT NULL,
	`base_version` integer NOT NULL,
	CONSTRAINT `fk_kb_page_revisions_change_id_kb_changes_id_fk` FOREIGN KEY (`change_id`) REFERENCES `kb_changes`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `kb_pages` (
	`id` text PRIMARY KEY,
	`project_id` text NOT NULL,
	`slug` text NOT NULL,
	`title` text NOT NULL,
	`summary` text NOT NULL,
	`body` text NOT NULL,
	`version` integer NOT NULL,
	`updated_by` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `fk_kb_pages_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`)
);
--> statement-breakpoint
CREATE INDEX `kb_changes_project_idx` ON `kb_changes` (`project_id`,`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `kb_links_uq` ON `kb_links` (`from_page_id`,`to_slug`);--> statement-breakpoint
CREATE INDEX `kb_links_target_idx` ON `kb_links` (`project_id`,`to_slug`);--> statement-breakpoint
CREATE INDEX `kb_log_project_idx` ON `kb_log` (`project_id`);--> statement-breakpoint
CREATE INDEX `kb_page_revisions_change_idx` ON `kb_page_revisions` (`change_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `kb_pages_project_slug_uq` ON `kb_pages` (`project_id`,`slug`);