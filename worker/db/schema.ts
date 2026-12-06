import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/*
 * Supabase Postgres schema (Drizzle). Migrations in supabase/migrations/ are generated from it (npm run db:generate).
 *
 * Column conventions:
 *  - Timestamps are `timestamptz` read and written as `Date` objects.
 *  - Calendar dates (rent due dates, move-in, paid on) are `text` in `YYYY-MM-DD`. They sort and compare as strings.
 *  - Booleans are `boolean`, JSON values are `jsonb`. Money is whole rupees in `integer`.
 *
 * CHECK constraints mirror the values the API writes (routes.ts, toolRoutes.ts, seed.ts); they are a backstop so a
 * bug or a manual SQL edit can't store a role, status or amount the app doesn't understand. Update both together.
 */

const now = () => new Date();

/** One line of a month's add-ons (`charges.lines`): an add-on, or GST on rent or on an add-on. */
export interface ChargeLine {
  kind: string;
  label: string;
  amount: number;
  /** For GST lines: the rate in percent. */
  rate?: number;
}
const createdAt = () =>
  timestamp("created_at", { withTimezone: true, mode: "date" })
    .notNull()
    .$defaultFn(now);

/* ---------- accounts (built-in email + password auth) ---------- */

/** Sign-in accounts. `id` is a random string; `profiles.id` points at it once the person has onboarded. */
export const users = pgTable(
  "users",
  {
    id: text().primaryKey(),
    /** Lower-cased, trimmed. */
    email: text().notNull(),
    name: text().notNull().default(""),
    /** `p2$<iterations>$<salt>$<hash>` (PBKDF2-SHA256 of the login key). Never sent anywhere. */
    passwordHash: text("password_hash").notNull(),
    createdAt: createdAt(),
    /** Bumped on password change: every session issued before it is refused. */
    passwordChangedAt: timestamp("password_changed_at", {
      withTimezone: true,
      mode: "date",
    })
      .notNull()
      .$defaultFn(now),
    /** Set whenever a session starts (sign up, sign in, password change or reset). */
    lastSignInAt: timestamp("last_sign_in_at", {
      withTimezone: true,
      mode: "date",
    }),
  },
  (t) => [uniqueIndex("users_email_uq").on(t.email)],
);

/** Server-side sessions. The browser holds the random token in an HttpOnly cookie; only its SHA-256 is stored. */
export const sessions = pgTable(
  "sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    /** Updated at most once an hour, to slide the expiry without writing on every request. */
    seenAt: timestamp("seen_at", { withTimezone: true, mode: "date" })
      .notNull()
      .$defaultFn(now),
    userAgent: text("user_agent").notNull().default(""),
    /** Rough place the session started, from Vercel's IP geolocation headers ("Pune, India"). Empty when unknown. */
    location: text().notNull().default(""),
  },
  (t) => [
    index("sessions_user_idx").on(t.userId),
    index("sessions_expires_idx").on(t.expiresAt),
  ],
);

/** One-time password reset links (owner-issued, emailed, or made with `npm run reset-link`). */
export const passwordResets = pgTable(
  "password_resets",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true, mode: "date" }),
    createdAt: createdAt(),
  },
  (t) => [index("password_resets_user_idx").on(t.userId)],
);

/* ---------- workspace ---------- */

/** One row per onboarded person. `id` is the user id (users.id). */
export const profiles = pgTable(
  "profiles",
  {
    id: text().primaryKey(),
    role: text().notNull(), // owner | staff | tenant
    /** The owner workspace this person belongs to (owners point at themselves). */
    ownerId: text("owner_id").notNull(),
    fullName: text("full_name").notNull().default(""),
    email: text().notNull().default(""),
    phone: text().notNull().default(""),
    upiId: text("upi_id").notNull().default(""),
    /** Owner's utility rates in paise per unit (meter readings). */
    electricityRate: integer("electricity_rate").notNull().default(800),
    waterRate: integer("water_rate").notNull().default(0),
    createdAt: createdAt(),
    /** Owner's PAN (printed on rent receipts for HRA). Upper-case, validated as AAAAA9999A. Never shown to staff. */
    pan: text().notNull().default(""),
    /** Interface language: "en" or "hi". */
    locale: text().notNull().default("en"),
  },
  (t) => [
    index("profiles_owner_idx").on(t.ownerId),
    check(
      "profiles_role_check",
      sql`${t.role} in ('owner', 'staff', 'tenant')`,
    ),
  ],
);

export const properties = pgTable(
  "properties",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    name: text().notNull(),
    address: text().notNull().default(""),
    ownerId: text("owner_id")
      .notNull()
      .references(() => profiles.id),
    /** Utility rates for this property in paise per unit. Null uses the owner's default rate. */
    electricityRate: integer("electricity_rate"),
    waterRate: integer("water_rate"),
    createdAt: createdAt(),
    /**
     * `name` as it is compared (shared/validate.ts `nameKey`: no case, extra spaces or invisible characters), so one
     * owner can't have two properties with the same name, even when two requests race. Null only on rows that were
     * already duplicates when the column was added.
     */
    nameKey: text("name_key"),
  },
  (t) => [
    index("properties_owner_idx").on(t.ownerId),
    uniqueIndex("properties_owner_name_key_uq").on(t.ownerId, t.nameKey),
  ],
);

export const units = pgTable(
  "units",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    propertyId: integer("property_id")
      .notNull()
      .references(() => properties.id, { onDelete: "cascade" }),
    label: text().notNull(),
    type: text().notNull().default("2BHK"),
    /** Suggested rent for a new tenancy. Optional, so 0 is allowed (the default); the tenancy's own rent must be > 0. */
    baseRent: integer("base_rent").notNull().default(0),
    /**
     * `label` as it is compared (shared/validate.ts `unitKey`: also without spaces, hyphens and dashes, so G-1, g1 and
     * "G 1" are one unit), unique per property. Null only on rows that were already duplicates when it was added.
     */
    labelKey: text("label_key"),
  },
  (t) => [
    index("units_property_idx").on(t.propertyId),
    uniqueIndex("units_property_label_key_uq").on(t.propertyId, t.labelKey),
    check("units_base_rent_check", sql`${t.baseRent} >= 0`),
  ],
);

/** Tenant records. `userId` is set once the tenant claims an invite and signs in. */
export const tenants = pgTable(
  "tenants",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => profiles.id),
    userId: text("user_id").references(() => profiles.id),
    fullName: text("full_name").notNull(),
    phone: text().notNull().default(""),
    email: text().notNull().default(""),
    idNote: text("id_note").notNull().default(""),
    emergencyContact: text("emergency_contact").notNull().default(""),
    moveInDate: text("move_in_date"),
    deposit: integer().notNull().default(0),
    createdAt: createdAt(),
    /** Tenant's PAN (optional, for their own HRA claim). */
    pan: text().notNull().default(""),
    /** Set by the offline outbox (idempotent retries of "Add tenant"). */
    clientKey: text("client_key"),
  },
  (t) => [
    index("tenants_user_idx").on(t.userId),
    index("tenants_owner_idx").on(t.ownerId),
    uniqueIndex("tenants_client_key_uq").on(t.clientKey),
  ],
);

export const tenancies = pgTable(
  "tenancies",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    unitId: integer("unit_id")
      .notNull()
      .references(() => units.id, { onDelete: "cascade" }),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    rent: integer().notNull(),
    dueDay: integer("due_day").notNull().default(5),
    deposit: integer().notNull().default(0),
    startDate: text("start_date").notNull(),
    endDate: text("end_date"),
    status: text().notNull().default("active"), // active | ended
    /**
     * A scheduled move-out (the tenant leaves on this day). Separate from `endDate`, which is when the lease term
     * ends: a lease that ends without a move-out keeps running as a holdover (billed at the last rent) until the
     * owner renews it or ends it.
     */
    moveOutDate: text("move_out_date"),
    /**
     * Automatic rent escalation, applied by the daily cycle on `nextEscalationDate` as an ordinary lease revision
     * (worker/server/domain/escalation.ts). "percent": `escalationValue` is tenths of a percent (50 = 5%); "fixed":
     * rupees. The new rent is rounded to `escalationRound` rupees (1, 10, 50 or 100).
     */
    escalationType: text("escalation_type").notNull().default("none"), // none | percent | fixed
    escalationValue: integer("escalation_value").notNull().default(0),
    escalationEveryMonths: integer("escalation_every_months")
      .notNull()
      .default(12),
    escalationRound: integer("escalation_round").notNull().default(1),
    nextEscalationDate: text("next_escalation_date"),
    /** Lock-in: the tenant agreed not to leave before this many months (0 = none). */
    lockInMonths: integer("lock_in_months").notNull().default(0),
    /** Notice the tenant must give before moving out, in days (Indian agreements: usually 30). */
    noticeDays: integer("notice_days").notNull().default(30),
    /** The day the tenant gave notice (set when a move-out is scheduled; the owner can change it). */
    noticeGivenOn: text("notice_given_on"),
    /** GST on rent in percent (commercial premises: usually 18). 0 for residential. Added as a line on each month. */
    rentGstRate: integer("rent_gst_rate").notNull().default(0),
  },
  (t) => [
    index("tenancies_unit_idx").on(t.unitId),
    index("tenancies_tenant_idx").on(t.tenantId),
    // One active tenancy per unit, also when two "Add tenant" requests race (the API checks first; this is the backstop).
    uniqueIndex("tenancies_active_unit_uq")
      .on(t.unitId)
      .where(sql`status = 'active'`),
    check("tenancies_status_check", sql`${t.status} in ('active', 'ended')`),
    check("tenancies_rent_check", sql`${t.rent} > 0`),
    // The API accepts due days 1 to 28 (cleanInt(dueDay, 1, 28)), so every month has the day.
    check("tenancies_due_day_check", sql`${t.dueDay} between 1 and 28`),
    check(
      "tenancies_escalation_type_check",
      sql`${t.escalationType} in ('none', 'percent', 'fixed')`,
    ),
    check(
      "tenancies_escalation_value_check",
      sql`${t.escalationValue} between 0 and 1000000`,
    ),
    check(
      "tenancies_escalation_every_check",
      sql`${t.escalationEveryMonths} between 1 and 60`,
    ),
    check(
      "tenancies_escalation_round_check",
      sql`${t.escalationRound} in (1, 10, 50, 100)`,
    ),
    check("tenancies_lock_in_check", sql`${t.lockInMonths} between 0 and 120`),
    check("tenancies_notice_check", sql`${t.noticeDays} between 0 and 365`),
    check("tenancies_gst_check", sql`${t.rentGstRate} between 0 and 28`),
  ],
);

export const invites = pgTable(
  "invites",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => profiles.id),
    role: text().notNull(), // staff | tenant
    unitId: integer("unit_id").references(() => units.id, {
      onDelete: "set null",
    }),
    tenantId: integer("tenant_id").references(() => tenants.id, {
      onDelete: "cascade",
    }),
    name: text().notNull().default(""),
    token: text().notNull(),
    pinHash: text("pin_hash").notNull(),
    attempts: integer().notNull().default(0),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    claimedBy: text("claimed_by").references(() => profiles.id),
    claimedAt: timestamp("claimed_at", { withTimezone: true, mode: "date" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("invites_token_uq").on(t.token),
    index("invites_owner_idx").on(t.ownerId),
  ],
);

/** One charge per tenancy per month (month = 'YYYY-MM'). */
export const charges = pgTable(
  "charges",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    tenancyId: integer("tenancy_id")
      .notNull()
      .references(() => tenancies.id, { onDelete: "cascade" }),
    month: text().notNull(),
    amount: integer().notNull(),
    dueDate: text("due_date").notNull(),
    status: text().notNull().default("due"),
    /** Utility bills (meter readings) added on top of rent. Already included in `amount`. */
    extra: integer().notNull().default(0),
    /** The rent part of `amount` when it differs from the tenancy rent (pro-rated move-in or move-out month). */
    rentPart: integer("rent_part"),
    /** Days billed in a pro-rated month (null for a full month). */
    proratedDays: integer("prorated_days"),
    /** Late fees (charge_adjustments that aren't waived). Already included in `amount`, kept in step by triggers. */
    fees: integer().notNull().default(0),
    /**
     * Recurring add-ons (society maintenance, parking, furniture, internet...) and GST, fixed when the month is
     * billed from `tenancy_addons` and the tenancy GST rate. Already included in `amount`. `lines` is the breakdown.
     */
    addons: integer().notNull().default(0),
    lines: jsonb().$type<ChargeLine[]>().notNull().default([]),
    /**
     * One-off charges minus discounts on this month (charge_adjustments of kind "charge" and "discount"). Signed,
     * already included in `amount`, kept in step by triggers like `fees`.
     */
    other: integer().notNull().default(0),
  },
  (t) => [
    uniqueIndex("charges_tenancy_month_uq").on(t.tenancyId, t.month),
    check("charges_amount_check", sql`${t.amount} >= 0`),
  ],
);

/**
 * One money transfer that covers one or more months (multi-month and advance rent). Each month it covers is an
 * ordinary `payments` row with `batch_id` set, so the ledger, reports and statuses keep working month by month.
 * The batch's status always matches its rows: confirm, reject, void and delete act on the whole batch.
 * `client_key` makes a submission idempotent (a retry or double tap returns the first result).
 */
export const paymentBatches = pgTable(
  "payment_batches",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => profiles.id),
    tenancyId: integer("tenancy_id")
      .notNull()
      .references(() => tenancies.id, { onDelete: "cascade" }),
    clientKey: text("client_key").notNull(),
    amount: integer().notNull(),
    /** How many months (charges) this payment is spread over. */
    months: integer().notNull(),
    method: text().notNull(), // upi | cash | bank | cheque
    utr: text().notNull().default(""),
    status: text().notNull().default("confirmed"), // pending | confirmed | rejected | void
    recordedBy: text("recorded_by").references(() => profiles.id),
    paidOn: text("paid_on").notNull(),
    note: text().notNull().default(""),
    voidReason: text("void_reason").notNull().default(""),
    voidedBy: text("voided_by").references(() => profiles.id),
    voidedAt: timestamp("voided_at", { withTimezone: true, mode: "date" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("payment_batches_owner_key_uq").on(t.ownerId, t.clientKey),
    index("payment_batches_tenancy_idx").on(t.tenancyId),
    check(
      "payment_batches_status_check",
      sql`${t.status} in ('pending', 'confirmed', 'rejected', 'void')`,
    ),
    check(
      "payment_batches_method_check",
      sql`${t.method} in ('upi', 'cash', 'bank', 'cheque')`,
    ),
    check("payment_batches_amount_check", sql`${t.amount} > 0`),
    check("payment_batches_months_check", sql`${t.months} >= 1`),
  ],
);

export const payments = pgTable(
  "payments",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    chargeId: integer("charge_id")
      .notNull()
      .references(() => charges.id, { onDelete: "cascade" }),
    amount: integer().notNull(),
    method: text().notNull(), // upi | cash | bank | cheque | credit (paid from the tenant's advance balance)
    utr: text().notNull().default(""),
    status: text().notNull().default("confirmed"), // pending | confirmed | rejected | void
    recordedBy: text("recorded_by").references(() => profiles.id),
    paidOn: text("paid_on").notNull(),
    note: text().notNull().default(""),
    /** Confirmed payments are never deleted; the owner voids them. Receipts stay, marked void. */
    voidReason: text("void_reason").notNull().default(""),
    voidedBy: text("voided_by").references(() => profiles.id),
    voidedAt: timestamp("voided_at", { withTimezone: true, mode: "date" }),
    createdAt: createdAt(),
    /** Set when this month is one part of a multi-month payment (see `paymentBatches`). */
    batchId: integer("batch_id").references(() => paymentBatches.id),
  },
  (t) => [
    index("payments_charge_idx").on(t.chargeId),
    index("payments_batch_idx").on(t.batchId),
    check(
      "payments_status_check",
      sql`${t.status} in ('pending', 'confirmed', 'rejected', 'void')`,
    ),
    check(
      "payments_method_check",
      sql`${t.method} in ('upi', 'cash', 'bank', 'cheque', 'credit')`,
    ),
    check("payments_amount_check", sql`${t.amount} > 0`),
  ],
);

export const maintenanceRequests = pgTable(
  "maintenance_requests",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    unitId: integer("unit_id")
      .notNull()
      .references(() => units.id, { onDelete: "cascade" }),
    raisedBy: text("raised_by").references(() => profiles.id),
    raisedByName: text("raised_by_name").notNull().default(""),
    title: text().notNull(),
    description: text().notNull().default(""),
    priority: text().notNull().default("medium"), // low | medium | high
    status: text().notNull().default("open"), // open | in_progress | done
    assignedTo: text("assigned_to").references(() => profiles.id),
    photoKeys: jsonb("photo_keys").$type<string[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .notNull()
      .$defaultFn(now),
    /** Set by the offline outbox (idempotent retries). */
    clientKey: text("client_key"),
  },
  (t) => [
    uniqueIndex("maintenance_requests_client_key_uq").on(t.clientKey),
    index("maintenance_requests_unit_idx").on(t.unitId),
    check(
      "maintenance_requests_status_check",
      sql`${t.status} in ('open', 'in_progress', 'done')`,
    ),
  ],
);

export const requestComments = pgTable(
  "request_comments",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    requestId: integer("request_id")
      .notNull()
      .references(() => maintenanceRequests.id, { onDelete: "cascade" }),
    authorId: text("author_id").references(() => profiles.id),
    authorName: text("author_name").notNull().default(""),
    body: text().notNull().default(""),
    photoPath: text("photo_path"),
    createdAt: createdAt(),
    /** Set by the offline outbox (idempotent retries of a comment). */
    clientKey: text("client_key"),
  },
  (t) => [
    index("request_comments_request_idx").on(t.requestId),
    uniqueIndex("request_comments_client_key_uq").on(t.clientKey),
  ],
);

export const expenses = pgTable(
  "expenses",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    propertyId: integer("property_id")
      .notNull()
      .references(() => properties.id, { onDelete: "cascade" }),
    category: text().notNull(),
    amount: integer().notNull(),
    date: text().notNull(),
    note: text().notNull().default(""),
    submittedBy: text("submitted_by").references(() => profiles.id),
    approved: boolean().notNull().default(false),
    createdAt: createdAt(),
    /** Set by the offline outbox (idempotent retries). */
    clientKey: text("client_key"),
    /** The recurring expense that generated this row, and the period it covers (YYYY-MM). */
    recurringId: integer("recurring_id").references(
      () => recurringExpenses.id,
      { onDelete: "set null" },
    ),
    period: text(),
  },
  (t) => [
    index("expenses_property_idx").on(t.propertyId),
    uniqueIndex("expenses_client_key_uq").on(t.clientKey),
    uniqueIndex("expenses_recurring_period_uq").on(t.recurringId, t.period),
  ],
);

/** Expenses that repeat (society maintenance, property tax, internet). The daily job turns each due period into an `expenses` row. */
export const recurringExpenses = pgTable(
  "recurring_expenses",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => profiles.id),
    propertyId: integer("property_id")
      .notNull()
      .references(() => properties.id, { onDelete: "cascade" }),
    category: text().notNull(),
    amount: integer().notNull(),
    frequency: text().notNull().default("monthly"), // monthly | quarterly | half_yearly | yearly
    /** YYYY-MM-DD: the next date an expense is generated for. */
    nextDate: text("next_date").notNull(),
    note: text().notNull().default(""),
    active: boolean().notNull().default(true),
    createdBy: text("created_by").references(() => profiles.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("recurring_expenses_owner_idx").on(t.ownerId),
    check(
      "recurring_expenses_frequency_check",
      sql`${t.frequency} in ('monthly', 'quarterly', 'half_yearly', 'yearly')`,
    ),
    check("recurring_expenses_amount_check", sql`${t.amount} > 0`),
  ],
);

export const activityLog = pgTable(
  "activity_log",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    actorId: text("actor_id"),
    action: text().notNull(),
    entity: text().notNull(),
    entityId: text("entity_id"),
    createdAt: createdAt(),
  },
  (t) => [index("activity_log_actor_idx").on(t.actorId, t.createdAt)],
);

/* Meter readings: photo + number (read by the AI, confirmed by a person), usage and bill. */
export const meterReadings = pgTable(
  "meter_readings",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    unitId: integer("unit_id").references(() => units.id, {
      onDelete: "cascade",
    }),
    kind: text().notNull().default("electricity"), // electricity | water
    reading: doublePrecision(),
    previous: doublePrecision(),
    usage: doublePrecision(),
    rate: integer().notNull().default(0), // paise per unit at the time of reading
    amount: integer().notNull().default(0), // bill in rupees
    confidence: doublePrecision(),
    photoPath: text("photo_path"),
    readOn: text("read_on"),
    /**
     * The charge this reading's bill was added to. Changing it moves the bill: the `meter_bill_*` triggers (defined at the
     * end of the initial migration) add or remove `amount` on the charge in the same statement, so the link
     * and the money can never disagree.
     */
    chargeId: integer("charge_id").references(() => charges.id, {
      onDelete: "set null",
    }),
    recordedBy: text("recorded_by").references(() => profiles.id),
    recordedByName: text("recorded_by_name").notNull().default(""),
    /** "pending": a staff reading waiting for the owner (never changes a charge); "approved": saved or approved by the owner. */
    status: text().notNull().default("approved"),
    /** Why the sanity check flagged this reading (unusually high usage), confirmed by the person who saved it. */
    flag: text().notNull().default(""),
    approvedBy: text("approved_by").references(() => profiles.id),
    approvedAt: timestamp("approved_at", { withTimezone: true, mode: "date" }),
    createdAt: createdAt(),
    /** Set by the offline outbox: a retried submission returns the first row instead of saving twice. */
    clientKey: text("client_key"),
  },
  (t) => [
    uniqueIndex("meter_readings_client_key_uq").on(t.clientKey),
    index("meter_readings_unit_idx").on(t.unitId, t.kind),
    check(
      "meter_readings_status_check",
      sql`${t.status} in ('pending', 'approved')`,
    ),
    // Usage is null until a reading has one; a NULL passes a CHECK, so only negative values are refused.
    check("meter_readings_usage_check", sql`${t.usage} >= 0`),
    check("meter_readings_amount_check", sql`${t.amount} >= 0`),
  ],
);

/** Receipts (one per confirmed payment) and rental agreements (one per tenancy). PDFs are rendered on request. */
export const documents = pgTable(
  "documents",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    ownerId: text("owner_id").references(() => profiles.id),
    tenancyId: integer("tenancy_id").references(() => tenancies.id, {
      onDelete: "cascade",
    }),
    paymentId: integer("payment_id").references(() => payments.id, {
      onDelete: "cascade",
    }),
    kind: text().notNull(), // receipt | agreement
    number: text().notNull().default(""),
    path: text(),
    createdAt: createdAt(),
    /**
     * A multi-month payment has one receipt for the whole batch. `paymentId` then points at the batch's first month
     * (so the receipt is reachable from any of its months) and `batchId` at the batch.
     */
    batchId: integer("batch_id").references(() => paymentBatches.id),
  },
  (t) => [
    uniqueIndex("documents_payment_uq").on(t.paymentId),
    uniqueIndex("documents_batch_uq").on(t.batchId),
    index("documents_tenancy_idx").on(t.tenancyId),
  ],
);

/** Ready-made workflows per workspace. `name` is the workflow key (see server/domain/automations.ts). */
export const automations = pgTable(
  "automations",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    ownerId: text("owner_id").references(() => profiles.id),
    name: text().notNull(),
    config: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    enabled: boolean().notNull().default(false),
  },
  (t) => [uniqueIndex("automations_owner_name_uq").on(t.ownerId, t.name)],
);

/** Who uploaded each photo. Keys are random, so ownership is checked here. The image itself is in `photo_data`. */
export const photoUploads = pgTable(
  "photo_uploads",
  {
    key: text().primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => profiles.id),
    uploadedBy: text("uploaded_by").references(() => profiles.id),
    createdAt: createdAt(),
  },
  (t) => [index("photo_uploads_owner_idx").on(t.ownerId)],
);

/**
 * The photo bytes themselves, stored in Postgres as base64 text. Uploads are capped small
 * (MAX_PHOTO_BYTES in worker/server/core/storage.ts).
 */
export const photoData = pgTable("photo_data", {
  key: text().primaryKey(),
  data: text().notNull(),
  size: integer().notNull(),
  createdAt: createdAt(),
});

/** Short-lived counters for database-backed abuse limits (Postgres is strongly consistent). */
export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text().notNull(),
    bucket: text().notNull(),
    count: integer().notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .notNull()
      .$defaultFn(now),
  },
  (t) => [
    uniqueIndex("rate_limits_key_bucket_uq").on(t.key, t.bucket),
    index("rate_limits_updated_idx").on(t.updatedAt),
  ],
);

/** Generated server secrets (for example the photo-link signing key when SIGNING_SECRET isn't set). */
export const appSecrets = pgTable("app_secrets", {
  name: text().primaryKey(),
  value: text().notNull(),
  createdAt: createdAt(),
});

/* ---------- leases, move-out, fees, notifications ---------- */

/**
 * Append-only lease history. The first row (`initial`) mirrors the tenancy as it started; every renewal or rent
 * revision adds a row. `tenancies.rent` / `end_date` always hold the latest term.
 */
export const leaseTerms = pgTable(
  "lease_terms",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => profiles.id),
    tenancyId: integer("tenancy_id")
      .notNull()
      .references(() => tenancies.id, { onDelete: "cascade" }),
    /** YYYY-MM-DD: the day this term (and its rent) starts. */
    startDate: text("start_date").notNull(),
    endDate: text("end_date"),
    rent: integer().notNull(),
    dueDay: integer("due_day").notNull(),
    deposit: integer().notNull().default(0),
    reason: text().notNull().default("initial"), // initial | renewal | revision
    note: text().notNull().default(""),
    createdBy: text("created_by").references(() => profiles.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("lease_terms_tenancy_idx").on(t.tenancyId, t.startDate),
    index("lease_terms_owner_idx").on(t.ownerId),
    check(
      "lease_terms_reason_check",
      sql`${t.reason} in ('initial', 'renewal', 'revision')`,
    ),
    check("lease_terms_rent_check", sql`${t.rent} > 0`),
  ],
);

/** Move-out and deposit settlement, one per tenancy. Numbers are computed by the server; `final` freezes them. */
export const settlements = pgTable(
  "settlements",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => profiles.id),
    tenancyId: integer("tenancy_id")
      .notNull()
      .references(() => tenancies.id, { onDelete: "cascade" }),
    moveOutDate: text("move_out_date").notNull(),
    depositHeld: integer("deposit_held").notNull().default(0),
    outstandingRent: integer("outstanding_rent").notNull().default(0),
    pendingUtilities: integer("pending_utilities").notNull().default(0),
    advanceUnused: integer("advance_unused").notNull().default(0),
    /** deposit - deductions + unused advance. Negative: the tenant owes this much. */
    refundAmount: integer("refund_amount").notNull().default(0),
    refundStatus: text("refund_status").notNull().default("pending"), // pending | paid
    refundMethod: text("refund_method").notNull().default(""),
    refundRef: text("refund_ref").notNull().default(""),
    refundPaidOn: text("refund_paid_on"),
    status: text().notNull().default("draft"), // draft | final
    note: text().notNull().default(""),
    number: text().notNull().default(""),
    finalizedAt: timestamp("finalized_at", {
      withTimezone: true,
      mode: "date",
    }),
    finalizedBy: text("finalized_by").references(() => profiles.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("settlements_tenancy_uq").on(t.tenancyId),
    index("settlements_owner_idx").on(t.ownerId),
    check("settlements_status_check", sql`${t.status} in ('draft', 'final')`),
    check(
      "settlements_refund_status_check",
      sql`${t.refundStatus} in ('pending', 'paid')`,
    ),
  ],
);

export const settlementDeductions = pgTable(
  "settlement_deductions",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    settlementId: integer("settlement_id")
      .notNull()
      .references(() => settlements.id, { onDelete: "cascade" }),
    kind: text().notNull(), // damage | rent | utility | notice | other
    description: text().notNull().default(""),
    amount: integer().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("settlement_deductions_settlement_idx").on(t.settlementId),
    check(
      "settlement_deductions_kind_check",
      sql`${t.kind} in ('damage', 'rent', 'utility', 'notice', 'other')`,
    ),
    check("settlement_deductions_amount_check", sql`${t.amount} > 0`),
  ],
);

/**
 * Late fees (and later other adjustments) on a charge. Unique per charge, kind and period, so the daily job can never
 * apply the same fee twice. Triggers keep `charges.fees` and `charges.amount` in step (insert adds, waive removes).
 */
export const chargeAdjustments = pgTable(
  "charge_adjustments",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => profiles.id),
    chargeId: integer("charge_id")
      .notNull()
      .references(() => charges.id, { onDelete: "cascade" }),
    kind: text().notNull().default("late_fee"), // late_fee | charge (one-off, added) | discount (taken off)
    /** What the fee is for: "once" for a flat or percent fee, YYYY-MM-DD for a per-day fee. */
    period: text().notNull(),
    amount: integer().notNull(),
    note: text().notNull().default(""),
    waivedAt: timestamp("waived_at", { withTimezone: true, mode: "date" }),
    waivedBy: text("waived_by").references(() => profiles.id),
    waiveReason: text("waive_reason").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("charge_adjustments_charge_kind_period_uq").on(
      t.chargeId,
      t.kind,
      t.period,
    ),
    index("charge_adjustments_owner_idx").on(t.ownerId),
    check(
      "charge_adjustments_kind_check",
      sql`${t.kind} in ('late_fee', 'charge', 'discount')`,
    ),
    check("charge_adjustments_amount_check", sql`${t.amount} > 0`),
  ],
);

/** In-app inbox. `dedupe_key` is unique, so an event (or a daily alert) notifies each person once. */
export const notifications = pgTable(
  "notifications",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => profiles.id),
    recipientId: text("recipient_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    kind: text().notNull(),
    title: text().notNull(),
    body: text().notNull().default(""),
    /** In-app path to open (for example /tenants/4). */
    url: text().notNull().default("/"),
    entity: text().notNull().default(""),
    entityId: text("entity_id"),
    dedupeKey: text("dedupe_key").notNull(),
    readAt: timestamp("read_at", { withTimezone: true, mode: "date" }),
    pushedAt: timestamp("pushed_at", { withTimezone: true, mode: "date" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("notifications_dedupe_uq").on(t.dedupeKey),
    index("notifications_recipient_idx").on(t.recipientId, t.createdAt),
    index("notifications_owner_idx").on(t.ownerId),
  ],
);

/** Web Push subscriptions, one per browser. Expired endpoints (404/410 from the push service) are deleted. */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    userId: text("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    ownerId: text("owner_id")
      .notNull()
      .references(() => profiles.id),
    endpoint: text().notNull(),
    p256dh: text().notNull().default(""),
    auth: text().notNull().default(""),
    userAgent: text("user_agent").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("push_subscriptions_endpoint_uq").on(t.endpoint),
    index("push_subscriptions_user_idx").on(t.userId),
  ],
);

/* ---------- payment proofs and live sync ---------- */

/**
 * A screenshot or photo of a payment (UPI app success screen, bank SMS, WhatsApp chat) attached to a payment. Both
 * the owner and the tenant see it next to the payment. `details` keeps what the AI read from the picture (amount,
 * date, payer, UTR), so the owner can compare it with what was recorded. The image itself is in `photo_data`.
 */
export const paymentProofs = pgTable(
  "payment_proofs",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => profiles.id),
    paymentId: integer("payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "cascade" }),
    photoKey: text("photo_key").notNull(),
    uploadedBy: text("uploaded_by").references(() => profiles.id),
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("payment_proofs_payment_uq").on(t.paymentId),
    index("payment_proofs_owner_idx").on(t.ownerId),
  ],
);

/**
 * One counter per workspace, bumped by every successful change (any API write, the daily cycle). Open apps poll
 * `GET /api/sync` (one indexed read) and refetch what is on screen only when the number moved, so owner, staff and
 * tenants see each other's changes without refreshing.
 */
export const syncStamps = pgTable("sync_stamps", {
  ownerId: text("owner_id")
    .primaryKey()
    .references(() => profiles.id, { onDelete: "cascade" }),
  version: integer().notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
    .notNull()
    .$defaultFn(now),
});

/**
 * Smart insights per workspace (the cards on owner Home), worked out by the daily cycle and by `GET /api/insights`
 * (worker/server/domain/insights.ts). `version` is the workspace's sync stamp when they were computed, so a cached
 * set is served only while nothing in the workspace has changed since, and `day` (YYYY-MM-DD, IST) while it is the
 * same day. `data` is the list of insights: English dictionary keys with their values, translated by the app.
 */
export const insightCache = pgTable("insight_cache", {
  ownerId: text("owner_id")
    .primaryKey()
    .references(() => profiles.id, { onDelete: "cascade" }),
  day: text().notNull(),
  version: integer().notNull().default(0),
  data: jsonb().$type<unknown[]>().notNull().default([]),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
    .notNull()
    .$defaultFn(now),
});

/* ---------- real-world rent: add-ons and advance balance ---------- */

/**
 * Recurring add-ons billed with rent every month: society maintenance, parking, furniture rent, internet, water,
 * cleaning. Each month's charge copies the add-ons that apply to it into `charges.addons` / `charges.lines` when the
 * month is billed (worker/server/domain/addons.ts), so changing an add-on never rewrites a month already billed.
 */
export const tenancyAddons = pgTable(
  "tenancy_addons",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => profiles.id),
    tenancyId: integer("tenancy_id")
      .notNull()
      .references(() => tenancies.id, { onDelete: "cascade" }),
    kind: text().notNull().default("maintenance"), // maintenance | parking | furniture | internet | water | cleaning | other
    label: text().notNull().default(""),
    /** Rupees per month, before GST. */
    amount: integer().notNull(),
    /** GST on this add-on in percent (0, 5, 12, 18 or 28). */
    gstRate: integer("gst_rate").notNull().default(0),
    /** First and last month (YYYY-MM) it is billed for. No last month: until it is stopped. */
    fromMonth: text("from_month").notNull(),
    toMonth: text("to_month"),
    /** Pro-rated with the rent in a part month (move-in, move-out) when pro-rating is on. */
    prorate: boolean().notNull().default(true),
    createdBy: text("created_by").references(() => profiles.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("tenancy_addons_tenancy_idx").on(t.tenancyId),
    index("tenancy_addons_owner_idx").on(t.ownerId),
    check(
      "tenancy_addons_kind_check",
      sql`${t.kind} in ('maintenance', 'parking', 'furniture', 'internet', 'water', 'cleaning', 'other')`,
    ),
    check("tenancy_addons_amount_check", sql`${t.amount} > 0`),
    check("tenancy_addons_gst_check", sql`${t.gstRate} in (0, 5, 12, 18, 28)`),
  ],
);

/**
 * The tenant's advance balance (credit), as an append-only ledger: money received ahead of dues (+), money applied to
 * a month (-, with the `payments` row it became), refunds (-) and reversals when an applied payment is voided (+).
 * The balance is the sum. A trigger refuses any row that would take the balance below zero.
 */
export const tenancyCredits = pgTable(
  "tenancy_credits",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => profiles.id),
    tenancyId: integer("tenancy_id")
      .notNull()
      .references(() => tenancies.id, { onDelete: "cascade" }),
    /** Signed rupees: + money in, - money used or returned. */
    amount: integer().notNull(),
    kind: text().notNull(), // advance | applied | reversal | refund | adjustment
    /** For "applied" and "reversal": the payment the credit paid. */
    paymentId: integer("payment_id").references(() => payments.id, {
      onDelete: "set null",
    }),
    /** How an advance came in (upi | cash | bank | cheque) and its reference. */
    method: text().notNull().default(""),
    ref: text().notNull().default(""),
    /** YYYY-MM-DD the money moved. */
    date: text().notNull(),
    note: text().notNull().default(""),
    createdBy: text("created_by").references(() => profiles.id),
    createdAt: createdAt(),
    /** Set by the offline outbox (idempotent retries). */
    clientKey: text("client_key"),
  },
  (t) => [
    index("tenancy_credits_tenancy_idx").on(t.tenancyId),
    index("tenancy_credits_owner_idx").on(t.ownerId),
    uniqueIndex("tenancy_credits_client_key_uq").on(t.clientKey),
    check(
      "tenancy_credits_kind_check",
      sql`${t.kind} in ('advance', 'applied', 'reversal', 'refund', 'adjustment')`,
    ),
    check("tenancy_credits_amount_check", sql`${t.amount} <> 0`),
  ],
);

/**
 * Rent follow-ups: what happened when the owner chased a month's rent. A promise to pay on a date ("promise"), a call
 * that got through ("call") or didn't ("no_answer"), a visit, a free note, or a plain "look again on" date
 * ("snooze"). `follow_up_on` is when the charge comes back into the daily collection round; a promise uses its
 * promised date. The newest row per charge is what the Rent list, Home and the round show.
 */
export const collectionNotes = pgTable(
  "collection_notes",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => profiles.id),
    chargeId: integer("charge_id")
      .notNull()
      .references(() => charges.id, { onDelete: "cascade" }),
    kind: text().notNull().default("note"), // promise | call | no_answer | visit | note | snooze
    note: text().notNull().default(""),
    /** For a promise: the YYYY-MM-DD the tenant said they'd pay, and how much (null: the whole balance). */
    promiseOn: text("promise_on"),
    promiseAmount: integer("promise_amount"),
    /** YYYY-MM-DD the charge should come back into the collection round (null: as soon as it is due). */
    followUpOn: text("follow_up_on"),
    createdBy: text("created_by").references(() => profiles.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("collection_notes_charge_idx").on(t.chargeId),
    index("collection_notes_owner_idx").on(t.ownerId, t.createdAt),
    check(
      "collection_notes_kind_check",
      sql`${t.kind} in ('promise', 'call', 'no_answer', 'visit', 'note', 'snooze')`,
    ),
    check(
      "collection_notes_promise_check",
      sql`${t.kind} <> 'promise' or ${t.promiseOn} is not null`,
    ),
    check(
      "collection_notes_amount_check",
      sql`${t.promiseAmount} is null or ${t.promiseAmount} > 0`,
    ),
  ],
);
