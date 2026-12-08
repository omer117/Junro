ALTER TABLE "trips" ADD COLUMN IF NOT EXISTS "start_date" date;
--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN IF NOT EXISTS "end_date" date;
--> statement-breakpoint
-- A trip that already has days gets the range they cover. A trip with no days keeps none.
UPDATE "trips" SET
  "start_date" = d."first",
  "end_date" = d."last"
FROM (SELECT "trip_id", min("date") AS "first", max("date") AS "last" FROM "days" GROUP BY "trip_id") AS d
WHERE d."trip_id" = "trips"."id" AND "trips"."start_date" IS NULL;
