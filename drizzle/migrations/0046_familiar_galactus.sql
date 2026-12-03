ALTER TABLE `enrollments` ADD `placed_plan_id` text;--> statement-breakpoint
ALTER TABLE `enrollments` ADD `placed_reason` text;--> statement-breakpoint
ALTER TABLE `enrollments` ADD `placed_by` text;--> statement-breakpoint
ALTER TABLE `enrollments` ADD `placed_at` integer;--> statement-breakpoint
ALTER TABLE `enrollments` ADD `credited_plan_ids` text;--> statement-breakpoint
ALTER TABLE `enrollments` ADD `revision` integer DEFAULT 0 NOT NULL;