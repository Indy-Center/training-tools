CREATE TABLE `course_gradesheets` (
	`course` text PRIMARY KEY NOT NULL,
	`switched_on` integer NOT NULL,
	`changed_by` text NOT NULL,
	`changed_at` integer NOT NULL
);
