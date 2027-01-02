CREATE TABLE `atc_session_checks` (
	`cid` text PRIMARY KEY NOT NULL,
	`checked_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `atc_sessions` (
	`cid` text NOT NULL,
	`connection_id` integer NOT NULL,
	`callsign` text NOT NULL,
	`started_at` integer NOT NULL,
	`ended_at` integer NOT NULL,
	PRIMARY KEY(`cid`, `connection_id`)
);
--> statement-breakpoint
CREATE INDEX `atc_sessions_ended_at_idx` ON `atc_sessions` (`ended_at`);--> statement-breakpoint
CREATE TABLE `currency_exemptions` (
	`cid` text PRIMARY KEY NOT NULL,
	`note` text NOT NULL,
	`set_by` text NOT NULL,
	`set_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `roster_members` ADD `roster_joined_at` integer;