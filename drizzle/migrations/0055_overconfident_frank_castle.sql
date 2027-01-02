CREATE TABLE `currency_notices` (
	`quarter` text NOT NULL,
	`cid` text NOT NULL,
	`emailed_at` integer,
	`messaged_at` integer,
	PRIMARY KEY(`quarter`, `cid`)
);
