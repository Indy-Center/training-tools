ALTER TABLE `gradesheets` ADD `voided_at` integer;--> statement-breakpoint
ALTER TABLE `gradesheets` ADD `voided_by_cid` text;--> statement-breakpoint
ALTER TABLE `gradesheets` ADD `void_wrong_student` integer;--> statement-breakpoint
ALTER TABLE `gradesheets` ADD `void_reason` text;--> statement-breakpoint
ALTER TABLE `gradesheets` ADD `vatusa_gone_at` integer;--> statement-breakpoint
ALTER TABLE `gradesheets` ADD `vatusa_delete_alerted_at` integer;