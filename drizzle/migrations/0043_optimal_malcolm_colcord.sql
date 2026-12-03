ALTER TABLE `gradesheets` ADD `revision` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `gradesheets` ADD `corrected_by_cid` text;--> statement-breakpoint
ALTER TABLE `gradesheets` ADD `corrected_at` integer;--> statement-breakpoint
ALTER TABLE `gradesheets` ADD `vatusa_update_since` integer;--> statement-breakpoint
ALTER TABLE `gradesheets` ADD `vatusa_update_alerted_at` integer;--> statement-breakpoint
ALTER TABLE `gradesheets` ADD `vatusa_missing_at` integer;--> statement-breakpoint
ALTER TABLE `gradesheets` ADD `vatusa_still` text;