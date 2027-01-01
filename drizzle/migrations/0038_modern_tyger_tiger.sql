CREATE TABLE `gradesheets` (
	`id` text PRIMARY KEY NOT NULL,
	`enrollment_id` text NOT NULL,
	`cid` text NOT NULL,
	`course` text NOT NULL,
	`teacher_cid` text NOT NULL,
	`lesson_plan_id` text NOT NULL,
	`plan_code` text NOT NULL,
	`plan_title` text NOT NULL,
	`edition_id` text NOT NULL,
	`edition_number` integer,
	`outline` text NOT NULL,
	`lines` text NOT NULL,
	`minimum` text,
	`scale_name` text,
	`scale` text NOT NULL,
	`location` text NOT NULL,
	`scenario_name` text,
	`difficulty` text,
	`position` text NOT NULL,
	`started_at` integer NOT NULL,
	`duration_minutes` integer NOT NULL,
	`general_comments` text NOT NULL,
	`result` text NOT NULL,
	`next_lesson_plan_id` text,
	`next_plan_code` text,
	`next_plan_title` text,
	`filed_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `gradesheets_enrollment_idx` ON `gradesheets` (`enrollment_id`);--> statement-breakpoint
ALTER TABLE `enrollments` ADD `lesson_passes` text;--> statement-breakpoint
ALTER TABLE `enrollments` ADD `next_lesson_plan_id` text;