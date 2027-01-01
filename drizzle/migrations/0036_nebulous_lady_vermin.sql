CREATE TABLE `lesson_drafts` (
	`id` text PRIMARY KEY NOT NULL,
	`enrollment_id` text NOT NULL,
	`teacher_cid` text NOT NULL,
	`lesson_plan_id` text NOT NULL,
	`location` text NOT NULL,
	`scenario_id` text,
	`difficulty` text,
	`edition_updated_at` text NOT NULL,
	`started_at` integer NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `lesson_drafts_enrollment_teacher_unique` ON `lesson_drafts` (`enrollment_id`,`teacher_cid`);