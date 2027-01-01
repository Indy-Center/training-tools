ALTER TABLE `lesson_drafts` ADD `content` text DEFAULT '{"outline":{}}' NOT NULL;--> statement-breakpoint
ALTER TABLE `lesson_drafts` ADD `plan_as_started` text;