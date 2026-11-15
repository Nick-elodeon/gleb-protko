/** Lab: hypotheses (wave 3: lab_items, lab_measurements, lab_reports). */
import {
  pgTable, uuid, text, date,
} from "drizzle-orm/pg-core";
import { ts } from "./_helpers";
import { businessEnum, hypothesisStatusEnum } from "./core";

export const hypotheses = pgTable("hypotheses", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  title: text("title").notNull(),
  ifThen: text("if_then").notNull().default(""),
  metric: text("metric").notNull().default(""),
  target: text("target").notNull().default(""),
  budget: text("budget").notNull().default(""),
  status: hypothesisStatusEnum("status").notNull().default("idea"),
  startsOn: date("starts_on"),
  endsOn: date("ends_on"),
  result: text("result").notNull().default(""),
  decision: text("decision").notNull().default(""), // scale | iterate | kill
  owner: text("owner").notNull().default(""),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});
