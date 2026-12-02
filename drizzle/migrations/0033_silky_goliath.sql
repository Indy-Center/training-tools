CREATE TABLE `comments` (
	`id` text PRIMARY KEY NOT NULL,
	`cid` text NOT NULL,
	`author_cid` text NOT NULL,
	`text` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `comments_cid_created_at_idx` ON `comments` (`cid`,`created_at`);