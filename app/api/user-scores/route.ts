// POST   /api/user-scores  body: { presidentId, subCriterionId, goodScore, harmScore, notes, evidence: [{...}] }
//   - Gated on email_verified + reputation≥0.5
//   - Upserts on (userId, presidentId, subCriterionId) — re-submission updates the score
//   - Inserts/replaces Evidence rows
// DELETE /api/user-scores  body: { userScoreId }
//   - Owner-only delete

import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { currentUser } from "@/lib/auth";
import {
  evaluateEligibility,
  SOURCE_TYPES,
  evidenceSourceUrl,
} from "@/lib/user-scores";
import { enforce, SUBMIT_PER_HOUR } from "@/lib/rate-limit";
import { requireJsonContentType } from "@/lib/http";
import { isAdminUnlocked } from "@/lib/admin";
import { logAuditEvent, type AuditAction } from "@/lib/audit";
import { getClientIp } from "@/lib/request-ip";
import { deletedScoreRecord, wasFlaggedWhenDeleted } from "@/lib/outlier-math";

const evidenceItem = z.object({
  sourceUrl: evidenceSourceUrl,
  claim: z.string().min(10).max(500),
  direction: z.enum(["good", "harm"]),
  sourceType: z.enum(SOURCE_TYPES).default("journalism"),
  tier: z.number().int().min(1).max(4).default(2),
});

const postSchema = z.object({
  presidentId: z.string().uuid(),
  subCriterionId: z.string().uuid(),
  goodScore: z.number().int().min(0).max(10),
  harmScore: z.number().int().min(0).max(10),
  notes: z.string().min(10).max(500),
  evidence: z.array(evidenceItem).min(1).max(8),
});

const deleteSchema = z.object({
  userScoreId: z.string().uuid(),
});

// The User-Agent header is caller-controlled and otherwise unbounded.
const MAX_USER_AGENT_LENGTH = 512;

export async function POST(request: Request) {
  const ctError = requireJsonContentType(request);
  if (ctError) return ctError;

  const user = await currentUser();
  if (!user) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  const elig = evaluateEligibility(user);
  if (!elig.eligible) {
    return NextResponse.json(
      { error: "NOT_ELIGIBLE", reasons: elig.reasons },
      { status: 403 }
    );
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "INVALID_BODY" }, { status: 400 });
  }
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "VALIDATION_ERROR", details: parsed.error.format() },
      { status: 400 }
    );
  }
  const data = parsed.data;

  // Verify referenced President + SubCriterion exist
  const [president, sub] = await Promise.all([
    prisma.president.findUnique({
      where: { id: data.presidentId },
      select: { id: true },
    }),
    prisma.subCriterion.findUnique({
      where: { id: data.subCriterionId },
      select: { id: true },
    }),
  ]);
  if (!president || !sub) {
    return NextResponse.json(
      { error: "TARGET_NOT_FOUND" },
      { status: 404 }
    );
  }

  // Spend the hourly allowance only on a submission that can be stored. It
  // used to be charged first, so ten malformed requests (a form bug, a typo)
  // locked the user out for an hour without saving anything.
  const rl = await enforce(`submit:hr:${user.id}`, SUBMIT_PER_HOUR);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "RATE_LIMITED", retryAfterMs: rl.retryAfterMs ?? 0 },
      {
        status: 429,
        headers: {
          "Retry-After": String(Math.ceil((rl.retryAfterMs ?? 0) / 1000)),
        },
      }
    );
  }

  // Upsert UserScore + replace its Evidence rows in a single transaction.
  // A real upsert on the unique (user, president, sub-criterion) key: a double
  // submit used to race two "not found → create" paths into a unique-key
  // error and a 500. The second writer now waits for the first and updates.
  const { userScore, wasUpdate } = await prisma.$transaction(async (tx) => {
    const key = {
      userId: user.id,
      presidentId: data.presidentId,
      subCriterionId: data.subCriterionId,
    };
    const existing = await tx.userScore.findUnique({
      where: { userId_presidentId_subCriterionId: key },
      select: { id: true },
    });
    const fields = {
      goodScore: data.goodScore,
      harmScore: data.harmScore,
      notes: data.notes,
    };
    const score = await tx.userScore.upsert({
      where: { userId_presidentId_subCriterionId: key },
      update: fields,
      create: { ...key, ...fields },
    });

    // An outlier flag stays until the outlier job clears it. An edit keeps it
    // (the update above does not touch the column). Deleting the score and
    // submitting it again must not be a way round that, so a new row takes
    // the flag of the score's last deletion, by its owner or by an admin.
    //
    // The lookup runs after the upsert on purpose. A new row can only have
    // been inserted once the delete of the previous one committed, and a
    // delete commits together with its record (see DELETE below), so the
    // record is visible here even when the two requests race.
    const isNewRow = !existing || existing.id !== score.id;
    if (isNewRow && !score.outlierFlag) {
      const lastDeletion = await tx.auditLog.findFirst({
        where: {
          AND: [
            { metadata: { path: ["presidentId"], equals: data.presidentId } },
            { metadata: { path: ["subCriterionId"], equals: data.subCriterionId } },
          ],
          OR: [
            { action: "user_score.delete.owner", actorId: user.id },
            {
              action: "user_score.delete.admin",
              metadata: { path: ["originalOwnerId"], equals: user.id },
            },
          ],
        },
        orderBy: { occurredAt: "desc" },
        select: { metadata: true },
      });
      if (wasFlaggedWhenDeleted(lastDeletion?.metadata)) {
        await tx.userScore.update({
          where: { id: score.id },
          data: { outlierFlag: true },
        });
      }
    }

    // Always clear: after the upsert this transaction holds the row, so any
    // evidence a concurrent submit just wrote is visible and replaced.
    await tx.evidence.deleteMany({ where: { userScoreId: score.id } });
    await tx.evidence.createMany({
      data: data.evidence.map((e) => ({
        userScoreId: score.id,
        sourceUrl: e.sourceUrl,
        claim: e.claim,
        direction: e.direction,
        sourceType: e.sourceType,
        tier: e.tier,
        verificationStatus: "pending",
      })),
    });

    return { userScore: score, wasUpdate: Boolean(existing) };
  });

  await logAuditEvent({
    action: wasUpdate ? "user_score.update" : "user_score.create",
    actorId: user.id,
    targetType: "user_score",
    targetId: userScore.id,
    request,
    metadata: {
      presidentId: data.presidentId,
      subCriterionId: data.subCriterionId,
      evidenceCount: data.evidence.length,
    },
  });

  return NextResponse.json({
    userScore: {
      id: userScore.id,
      goodScore: userScore.goodScore,
      harmScore: userScore.harmScore,
      notes: userScore.notes,
    },
  });
}

export async function DELETE(request: Request) {
  const ctError = requireJsonContentType(request);
  if (ctError) return ctError;

  const user = await currentUser();
  if (!user) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "INVALID_BODY" }, { status: 400 });
  }
  const parsed = deleteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "VALIDATION_ERROR", details: parsed.error.format() },
      { status: 400 }
    );
  }
  const existing = await prisma.userScore.findUnique({
    where: { id: parsed.data.userScoreId },
    select: { userId: true },
  });
  if (!existing) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }
  if (existing.userId !== user.id && !user.isAdmin) {
    return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  }
  const isAdminDelete = existing.userId !== user.id && user.isAdmin;
  // Cross-user delete is a privileged admin action — require the second
  // factor (unlock cookie). Owner-deletes never require unlock.
  if (isAdminDelete && !(await isAdminUnlocked(user))) {
    return NextResponse.json(
      { error: "ADMIN_LOCKED" },
      { status: 401 }
    );
  }
  // The delete and its record are one transaction, and the record is not
  // best-effort like other audit events: a later re-submission reads it to
  // decide whether the new row starts flagged (see POST above). If the record
  // cannot be written, the score is not deleted.
  const action: AuditAction = isAdminDelete
    ? "user_score.delete.admin"
    : "user_score.delete.owner";
  try {
    await prisma.$transaction(async (tx) => {
      const removed = await tx.userScore.delete({
        where: { id: parsed.data.userScoreId },
        select: { presidentId: true, subCriterionId: true, outlierFlag: true },
      });
      await tx.auditLog.create({
        data: {
          action,
          actorId: user.id,
          targetType: "user_score",
          targetId: parsed.data.userScoreId,
          ipAddress: getClientIp(request),
          userAgent: request.headers.get("user-agent")?.slice(0, MAX_USER_AGENT_LENGTH) ?? null,
          metadata: {
            ...deletedScoreRecord(removed),
            ...(isAdminDelete ? { originalOwnerId: existing.userId } : {}),
          },
        },
      });
    });
  } catch (err) {
    // Deleted by another request between the lookup and here.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
      return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
    }
    throw err;
  }
  return NextResponse.json({ ok: true });
}
