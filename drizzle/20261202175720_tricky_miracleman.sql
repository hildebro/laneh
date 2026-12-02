ALTER TABLE "shopping_item" ADD COLUMN "parent_id" text;--> statement-breakpoint
ALTER TABLE "shopping_item" ADD COLUMN "selectable" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "shopping_item" ADD CONSTRAINT "shopping_item_parent_id_shopping_item_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."shopping_item"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopping_item" ADD CONSTRAINT "shopping_item_not_own_parent" CHECK ("shopping_item"."parent_id" <> "shopping_item"."id");