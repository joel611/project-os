CREATE TABLE `chat_messages` (
	`id` text PRIMARY KEY,
	`ticket_id` text NOT NULL,
	`role` text NOT NULL,
	`content` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_chat_messages_ticket_id_tickets_id_fk` FOREIGN KEY (`ticket_id`) REFERENCES `tickets`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `chat_messages_ticket_idx` ON `chat_messages` (`ticket_id`,`created_at`);