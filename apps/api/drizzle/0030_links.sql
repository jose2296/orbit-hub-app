CREATE TABLE "links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid,
	"owner_id" uuid,
	"from_type" varchar(16) NOT NULL,
	"from_id" uuid NOT NULL,
	"to_type" varchar(16) NOT NULL,
	"to_id" uuid NOT NULL,
	"origin" varchar(8) DEFAULT 'manual' NOT NULL,
	"pair_key" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "links_owner_or_workspace" CHECK (("links"."workspace_id" is not null) <> ("links"."owner_id" is not null)),
	CONSTRAINT "links_not_self" CHECK ("links"."from_id" <> "links"."to_id")
);
--> statement-breakpoint
ALTER TABLE "links" ADD CONSTRAINT "links_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "links" ADD CONSTRAINT "links_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "links_pair_key_idx" ON "links" USING btree ("pair_key");--> statement-breakpoint
CREATE INDEX "links_workspace_updated_at_idx" ON "links" USING btree ("workspace_id","updated_at");--> statement-breakpoint
CREATE INDEX "links_owner_idx" ON "links" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "links_from_idx" ON "links" USING btree ("from_type","from_id");--> statement-breakpoint
CREATE INDEX "links_to_idx" ON "links" USING btree ("to_type","to_id");