import emailjs from "@emailjs/browser";
import { getVisitorMetadata } from "@/utils/visitorTracker";

const EMAILJS_SERVICE_ID = process.env.NEXT_PUBLIC_EMAILJS_SERVICE_ID || "service_lw030qp";
const EMAILJS_TEMPLATE_ID = process.env.NEXT_PUBLIC_EMAILJS_TEMPLATE_ID || "template_t2r1s1j";
const EMAILJS_PUBLIC_KEY = process.env.NEXT_PUBLIC_EMAILJS_PUBLIC_KEY || "znlhzaw2OQmZ7uVqd";

export const DELIVERY_ERROR =
  "We couldn't send your message. Please try again, or email us at live40220@gmail.com.";

export interface LeadEmail {
  subject: string;
  from_name: string;
  from_email: string;
  phone: string;
  message: string;
  source: string;
}

/** Sends a form submission to the team inbox. Rejects when it was not delivered. */
export async function sendLeadEmail(email: LeadEmail): Promise<void> {
  const visitor = await getVisitorMetadata();
  await emailjs.send(EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID, { ...email, ...visitor }, EMAILJS_PUBLIC_KEY);
}

export interface InquiryFields {
  fullName: string;
  email: string;
  companyName: string;
  country: string;
  industry: string;
  selectedSolution: string;
  description: string;
  budget: string;
  contactMethod: string;
  honeypot: string;
}

/**
 * Validates and forwards an inquiry through /api/inquiries, then emails the team.
 * Resolves with the reference ID only if the CRM or the inbox received it.
 */
export async function submitInquiry(fields: InquiryFields, source: string): Promise<string> {
  const res = await fetch("/api/inquiries", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fields),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || DELIVERY_ERROR);

  const referenceId: string = data.referenceId || "";
  // Spam caught by the honeypot gets no reference ID and must not reach the inbox.
  if (!referenceId) return "Received";

  const solution = fields.selectedSolution || "General AI Solution";
  try {
    await sendLeadEmail({
      subject: `AI Solution Lead: ${solution} (${fields.budget || "Budget not given"})`,
      from_name: fields.fullName,
      from_email: fields.email,
      phone: `Company: ${fields.companyName || "N/A"} | Country: ${fields.country || "N/A"}`,
      message: `[AI SOLUTIONS INQUIRY]
Reference: ${referenceId}
Solution: ${solution}
Company: ${fields.companyName || "N/A"}
Country: ${fields.country || "N/A"}
Industry: ${fields.industry || "N/A"}
Estimated Budget: ${fields.budget || "N/A"}
Preferred Contact: ${fields.contactMethod}

Project Scope:
${fields.description}`,
      source,
    });
  } catch (err) {
    console.warn("Inquiry email was not delivered:", err);
    if (data.crmStatus !== "connected") throw new Error(DELIVERY_ERROR);
  }
  return referenceId;
}
