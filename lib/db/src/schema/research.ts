import { pgTable, text, jsonb, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";

export const savedResearchTable = pgTable("saved_research", {
  id: text("id").primaryKey(),
  owner: text("owner").notNull(),
  title: text("title").notNull(),
  hypothesis: text("hypothesis").notNull().default(""),
  outcome: text("outcome").notNull().default(""),
  settings: jsonb("settings").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const insertSavedResearchSchema = createInsertSchema(savedResearchTable).omit({ createdAt: true });
export type SavedResearchRow = typeof savedResearchTable.$inferSelect;
