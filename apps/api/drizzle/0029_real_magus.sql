ALTER TABLE "bookmarks" ADD COLUMN "completed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bookmarks" ADD COLUMN "priority" varchar(8) DEFAULT 'none' NOT NULL;