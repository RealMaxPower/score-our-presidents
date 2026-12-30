import { NextResponse } from "next/server";
import { clearSessionCookie, currentUser } from "@/lib/auth";
import { clearAdminUnlockCookie } from "@/lib/admin";
import { logAuditEvent } from "@/lib/audit";
import { requireJsonContentType } from "@/lib/http";

export async function POST(request: Request) {
  const ctError = requireJsonContentType(request);
  if (ctError) return ctError;

  // Capture who was signed in BEFORE we clear the cookie, so the audit
  // entry has a non-null actorId.
  const user = await currentUser();
  await clearSessionCookie();
  // Signing out also ends any admin unlock in this browser.
  await clearAdminUnlockCookie();
  // Anonymous calls are not audited: nothing was signed out, and they would
  // be a free way to append rows to the audit log.
  if (user) {
    await logAuditEvent({
      action: "sign_out",
      actorId: user.id,
      request,
    });
  }
  return NextResponse.json({ ok: true });
}
