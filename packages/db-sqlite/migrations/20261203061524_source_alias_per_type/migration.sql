DROP INDEX IF EXISTS `project_sources_project_alias_uq`;--> statement-breakpoint
CREATE UNIQUE INDEX `project_sources_project_type_alias_uq` ON `project_sources` (`project_id`,`type`,`alias`);