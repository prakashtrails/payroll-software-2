import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import nodemailer from "https://esm.sh/nodemailer@6.9.9";

// HR Letters (20261207_1): emails issued Attendance Warning / PIP letters to
// each employee's registered email address, on the company letterhead, and
// writes the outcome back to hr_letters (email_status / email_error /
// emailed_at). The in-app notification is written by the web app, not here.
//
// The employee's reporting manager (manager_id, else hod_id — the "Reporting
// Manager" HR sees when issuing) is cc'd when they are active and have a real
// email address, and the letter goes as a PDF attachment too (9 Dec 2026) so
// both can download it. An employee with no email address still gets the
// letter in the app; then the manager alone is emailed. The cc'd address is
// kept in hr_letters.fields.email_cc.
//
// 14 Dec 2026 (20261214_1): Verbal / Written Warning letters, and the PIP Review
// Record, whose row belongs to the reporting manager (profile_id) and is
// about the employee (fields.about_profile_id / employee_name): it is emailed
// to the manager alone — nobody in cc.
//
// POST { letter_ids: uuid[], pdfs?: { [letter_id]: base64 PDF } } with the HR
// user's JWT. The PDF is made in the browser (src/lib/letterPdf.js); a letter
// without one is emailed without the attachment. Only HR (admin) of the
// letters' own company — or a superadmin — may send. Calling it again for a
// letter re-sends it (the "Email again" button).
//
// Secrets: SMTP_HOST/PORT/USER/PASS/FROM (the ones send-otp and
// notification-dispatch already use), APP_URL (default https://crewcore.in)
// — the letterhead images are served from APP_URL/letterheads/.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-app-name",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const APP_URL = (Deno.env.get("APP_URL") || "https://crewcore.in").replace(/\/$/, "");
const PLACEHOLDER_EMAIL = /@phone\.crewcore\.internal$/i;
const MAX_LETTERS = 200;
const MAX_PDF_BASE64 = 12 * 1024 * 1024; // ~9 MB of PDF
const LETTER_SHORT: Record<string, string> = {
  pip: "PIP Letter",
  pip_review: "PIP Review Record",
  warning_first: "Verbal Warning Letter",
  warning_final: "Written Warning Letter",
  attendance_warning: "Attendance Warning Letter",
};
// Letters that go to the reporting manager about an employee (no cc).
const TO_MANAGER = new Set(["pip_review"]);
const validEmail = (e: string) => !!e && !PLACEHOLDER_EMAIL.test(e) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const fullName = (p: { first_name?: string; middle_name?: string; last_name?: string } | undefined) =>
  [p?.first_name, p?.middle_name, p?.last_name].filter(Boolean).join(" ");
const fileSafe = (s: string) => s.replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, " ").trim();

/** The PDF sent for a letter, if it looks like one. */
function pdfFor(pdfs: unknown, id: string): string | null {
  const b64 = pdfs && typeof pdfs === "object" ? (pdfs as Record<string, unknown>)[id] : null;
  if (typeof b64 !== "string" || !b64 || b64.length > MAX_PDF_BASE64) return null;
  try {
    return atob(b64.slice(0, 8)).startsWith("%PDF") ? b64 : null;
  } catch {
    return null;
  }
}

const LETTERHEADS: Record<string, { logo: string; footer: string; color: string }> = {
  raniwala: { logo: "/letterheads/raniwala-logo.png", footer: "/letterheads/raniwala-footer.png", color: "#b7687a" },
};

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

/** Plain-text copy of the letter for mail clients that don't show HTML. */
function toText(html: string) {
  return html
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\s*li[^>]*>/gi, "\n• ")
    .replace(/<\/\s*(p|h\d|div|tr|table|ul|ol)\s*>/gi, "\n")
    .replace(/<\s*hr[^>]*>/gi, "\n----------\n")
    .replace(/<\/\s*t[dh]\s*>/gi, "  ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function emailHtml(bodyHtml: string, letterhead: string | null, intro: string) {
  const lh = letterhead ? LETTERHEADS[letterhead] : null;
  const border = lh?.color || "#d1d5db";
  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head>
<body style="margin:0;padding:0;background:#f3f4f6">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6"><tr><td align="center" style="padding:20px 10px">
<table role="presentation" width="680" cellpadding="0" cellspacing="0" style="max-width:680px;width:100%;background:#ffffff;border:1px solid ${border}">
<tr><td style="padding:22px 34px 0;font-family:Arial,sans-serif;font-size:13px;color:#555">
${escapeHtml(intro)}
</td></tr>
${lh ? `<tr><td align="center" style="padding:22px 0 8px"><img src="${APP_URL}${lh.logo}" width="88" alt="" style="display:block;width:88px;height:auto;border:0"></td></tr>` : ""}
<tr><td style="padding:16px 40px 8px;font-family:Cambria,Georgia,'Times New Roman',serif;font-size:14px;line-height:1.55;color:#111">
${bodyHtml}
</td></tr>
${lh ? `<tr><td align="center" style="padding:14px 0 22px"><img src="${APP_URL}${lh.footer}" width="300" alt="" style="display:block;width:300px;max-width:80%;height:auto;border:0"></td></tr>` : ""}
</table>
<p style="font-family:Arial,sans-serif;font-size:11px;color:#9ca3af;margin:12px 0 0">Sent by HR through CrewCore.</p>
</td></tr></table></body></html>`;
}

let transporter: ReturnType<typeof nodemailer.createTransport> | null = null;
function mailer() {
  const port = parseInt(Deno.env.get("SMTP_PORT") || "465");
  transporter ??= nodemailer.createTransport({
    host: Deno.env.get("SMTP_HOST") || "smtp.gmail.com",
    port,
    secure: port === 465,
    auth: { user: Deno.env.get("SMTP_USER"), pass: Deno.env.get("SMTP_PASS") },
  });
  return transporter;
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const db = createClient(supabaseUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  try {
    const caller = createClient(supabaseUrl, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: { user } } = await caller.auth.getUser();
    if (!user) return json({ error: "Not authenticated." }, 401);

    const { data: me } = await db.from("profiles").select("id, tenant_id, role").eq("id", user.id).single();
    if (!me || !["admin", "superadmin"].includes(me.role)) return json({ error: "Only HR can send letters." }, 403);

    const body = await req.json().catch(() => ({}));
    const ids: string[] = Array.isArray(body?.letter_ids) ? body.letter_ids.filter((x: unknown) => typeof x === "string") : [];
    if (!ids.length) return json({ error: "No letters given." }, 400);
    if (ids.length > MAX_LETTERS) return json({ error: `At most ${MAX_LETTERS} letters at a time.` }, 400);

    if (!Deno.env.get("SMTP_USER") || !Deno.env.get("SMTP_PASS")) {
      return json({ error: "Email (SMTP) is not set up on the server." }, 503);
    }

    let q = db.from("hr_letters").select("id, tenant_id, profile_id, letter_type, subject, body_html, letterhead, fields").in("id", ids);
    if (me.role !== "superadmin") q = q.eq("tenant_id", me.tenant_id);
    const { data: letters, error: lErr } = await q;
    if (lErr) throw lErr;
    if (!letters?.length) return json({ error: "Letters not found." }, 404);

    const profileIds = [...new Set(letters.map((l) => l.profile_id))];
    const { data: people, error: pErr } = await db.from("profiles")
      .select("id, tenant_id, first_name, middle_name, last_name, email, manager_id, hod_id").in("id", profileIds);
    if (pErr) throw pErr;
    const personById = new Map((people || []).map((p) => [p.id, p]));

    // Reporting managers to cc: active, same company.
    const managerIds = [...new Set((people || []).map((p) => p.manager_id || p.hod_id).filter(Boolean))];
    const { data: managers, error: mErr } = managerIds.length
      ? await db.from("profiles").select("id, tenant_id, first_name, middle_name, last_name, email, status").in("id", managerIds)
      : { data: [], error: null };
    if (mErr) throw mErr;
    const managerById = new Map((managers || []).map((m) => [m.id, m]));

    const from = Deno.env.get("SMTP_FROM") || `CrewCore <${Deno.env.get("SMTP_USER")}>`;
    const results: { id: string; status: string; email?: string | null; cc?: string | null; attached?: boolean; error?: string }[] = [];

    for (const l of letters) {
      const p = personById.get(l.profile_id);
      const email = (p?.email || "").trim();
      const name = fullName(p) || "Employee";
      const toManager = TO_MANAGER.has(l.letter_type);
      const m = p && !toManager ? managerById.get(p.manager_id || p.hod_id) : undefined;
      const mEmail = (m?.email || "").trim();
      const mName = fullName(m) || "Reporting Manager";
      const to = validEmail(email) ? email : null;
      const cc = m && m.status === "Active" && m.tenant_id === l.tenant_id && validEmail(mEmail)
        && mEmail.toLowerCase() !== (to || "").toLowerCase() ? mEmail : null;
      const fields = { ...(l.fields || {}), email_cc: cc };

      if (!to && !cc) {
        const msg = toManager ? "No email address on the reporting manager's profile" : "No email address on the employee's profile";
        await db.from("hr_letters").update({ email_status: "skipped", email_error: msg, email_to: null, fields }).eq("id", l.id);
        results.push({ id: l.id, status: "skipped", email: null, error: msg });
        continue;
      }

      const pdf = pdfFor(body?.pdfs, l.id);
      const kind = LETTER_SHORT[l.letter_type] || "Letter";
      const about = String(l.fields?.employee_name || "your team member");
      const intro = toManager
        ? `Dear ${name}, HR has sent you the PIP review record for ${about}, as their reporting manager${pdf ? " (also attached as a PDF)" : ""}. Please record your review remarks and return it to HR. You can also open it in the CrewCore app under My Letters.`
        : to
        ? `Dear ${name}, please find your letter from HR below${pdf ? " (also attached as a PDF)" : ""}. You can also read and acknowledge it in the CrewCore app under My Letters.${cc ? ` A copy goes to your reporting manager, ${mName}.` : ""}`
        : `Dear ${mName}, HR has issued ${name} the ${kind} below. As their reporting manager you get a copy${pdf ? " (attached as a PDF)" : ""}. ${name} has no email address on their profile and gets the letter in the CrewCore app.`;

      try {
        await mailer().sendMail({
          from,
          to: to || cc!,
          ...(to && cc ? { cc } : {}),
          subject: to || toManager ? l.subject : `${l.subject} – ${name}`,
          text: `${intro}\n\n${toText(l.body_html)}`,
          html: emailHtml(l.body_html, l.letterhead, intro),
          ...(pdf ? { attachments: [{ filename: `${fileSafe(`${kind} - ${toManager ? about : name}`)}.pdf`, content: pdf, encoding: "base64", contentType: "application/pdf" }] } : {}),
        });
        if (to) {
          await db.from("hr_letters").update({
            email_status: "sent", email_error: null, email_to: to, emailed_at: new Date().toISOString(), fields,
          }).eq("id", l.id);
          results.push({ id: l.id, status: "sent", email: to, cc, attached: !!pdf });
        } else {
          const msg = `No email address on the employee's profile — emailed to the reporting manager (${cc}) only`;
          await db.from("hr_letters").update({ email_status: "skipped", email_error: msg, email_to: null, fields }).eq("id", l.id);
          results.push({ id: l.id, status: "skipped", email: null, cc, attached: !!pdf, error: msg });
        }
      } catch (e) {
        const msg = ((e as Error).message || "Send failed").slice(0, 300);
        await db.from("hr_letters").update({ email_status: "failed", email_error: msg, email_to: to, fields }).eq("id", l.id);
        results.push({ id: l.id, status: "failed", email: to, cc, error: msg });
      }
    }

    return json({ results });
  } catch (e) {
    console.error("hr-letter-email:", e);
    return json({ error: (e as Error).message || "Failed" }, 500);
  }
});
