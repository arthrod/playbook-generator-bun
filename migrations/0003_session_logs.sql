CREATE TABLE `session_logs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`session_key` text NOT NULL,
	`created_at` text NOT NULL,
	`level` text NOT NULL,
	`event` text NOT NULL,
	`detail` text
);
CREATE INDEX `session_logs_session_key_id` ON `session_logs` (`session_key`, `id`);
