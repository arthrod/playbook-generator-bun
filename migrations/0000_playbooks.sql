CREATE TABLE `playbooks_v2` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`family_id` text NOT NULL,
	`version` integer NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`name` text NOT NULL,
	`intent` text NOT NULL,
	`audience` text NOT NULL,
	`our_side` text NOT NULL,
	`contract_type` text,
	`rule_count` integer NOT NULL,
	`vault_only` integer DEFAULT 0 NOT NULL,
	`links` text,
	`payload` text NOT NULL
);
