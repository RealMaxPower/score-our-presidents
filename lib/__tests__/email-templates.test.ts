import { describe, expect, it } from "vitest";
import { accountDeletedEmail, accountSuspendedEmail } from "../emails/templates";

describe("accountSuspendedEmail", () => {
  const email = accountSuspendedEmail({ displayName: "Alex <b>" });

  it("says the account is suspended and the data is still there", () => {
    expect(email.subject).toContain("suspended");
    for (const body of [email.text, email.html]) {
      expect(body).toContain("suspended");
      expect(body).toContain("has not been deleted");
    }
  });

  it("does not make the deletion email's claim that data was removed", () => {
    for (const body of [email.text, email.html]) {
      expect(body).not.toContain("have been removed");
      expect(body).not.toContain("has been deleted");
    }
    // The self-service deletion email still says so, correctly.
    expect(accountDeletedEmail({}).text).toContain("have been removed");
  });

  it("escapes the display name in HTML", () => {
    expect(email.html).toContain("Alex &lt;b&gt;");
    expect(email.html).not.toContain("Alex <b>");
  });
});
