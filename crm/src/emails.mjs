// Email designs: saved block layouts built in the CRM's email editor, used by one-time sends and sequences.
// Rendering lives in email-render.cjs so the editor's live preview and the real email are the same HTML.
import { GetCommand, PutCommand, QueryCommand, DeleteCommand } from "@aws-sdk/lib-dynamodb";
import { S3Client, PutObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import R from "./email-render.cjs";
import { ddb, TABLE, now, newId, leadVars } from "./lib.mjs";

const s3 = new S3Client({});
export const ORG_LINE = "Family Transitions, Inc. · 620 Moorefield Park Dr, Suite 218, North Chesterfield, VA 23236 · (804) 745-5101";
export const REASON = {
  marketing: "You're receiving this because you asked for updates from Family Transitions.",
  "follow-up": "You're receiving this because you contacted Family Transitions.",
};
export const siteUrl = () => (process.env.SITE_URL || "https://familytransitionsinc.com").replace(/\/$/, "");
const strip = ({ pk, sk, ...d }) => d;

export async function listEmails() {
  const r = await ddb.send(new QueryCommand({ TableName: TABLE, KeyConditionExpression: "pk = :p", ExpressionAttributeValues: { ":p": "EMAILS" } }));
  return r.Items.map(strip).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}
export async function getEmail(id) {
  const r = await ddb.send(new GetCommand({ TableName: TABLE, Key: { pk: "EMAILS", sk: String(id) } }));
  return r.Item ? strip(r.Item) : null;
}
export async function saveEmail(body, existing, by) {
  const d = R.cleanDesign(body);
  const item = { ...d, id: existing?.id || newId(), createdAt: existing?.createdAt || now(), updatedAt: now(), updatedBy: by };
  if (JSON.stringify(item).length > 350000) throw Object.assign(new Error("This email is too large. Remove some blocks."), { status: 400 });
  await ddb.send(new PutCommand({ TableName: TABLE, Item: { pk: "EMAILS", sk: item.id, ...item } }));
  return item;
}
export async function deleteEmail(id) { await ddb.send(new DeleteCommand({ TableName: TABLE, Key: { pk: "EMAILS", sk: String(id) } })); }

export function starterDesign(id) {
  const s = R.starters(siteUrl()).find((x) => x.id === id);
  return s ? s.design : null;
}
export const starterList = () => R.starters(siteUrl()).map(({ id, label, description }) => ({ id, label, description }));

// Renders a design for one person. kind: "marketing" adds the unsubscribe link.
export function renderFor(design, lead, { kind = "marketing", unsubUrl, subject } = {}) {
  const out = R.render({ ...design, subject: subject || design.subject }, {
    vars: leadVars(lead), footer: { org: ORG_LINE, reason: REASON[kind] || REASON.marketing, unsubUrl: kind === "marketing" ? unsubUrl : "" },
  });
  if (!out.subject.trim()) throw Object.assign(new Error("This email design has no subject line."), { status: 400 });
  return out;
}

// ---------- pictures for emails: a public bucket (pictures only, never anything about a person) ----------
const TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif" };
export const imagesBase = () => `https://${process.env.EMAIL_IMAGES_BUCKET}.s3.${process.env.AWS_REGION}.amazonaws.com`;
export async function imageUpload(type, size) {
  if (!process.env.EMAIL_IMAGES_BUCKET) throw Object.assign(new Error("Picture uploads aren't set up yet."), { status: 400 });
  if (!TYPES[type]) throw Object.assign(new Error("Use a PNG, JPG or GIF picture."), { status: 400 });
  if (!(size > 0 && size <= 5 * 1024 * 1024)) throw Object.assign(new Error("Pictures must be under 5 MB."), { status: 400 });
  const key = `email/${now().slice(0, 7)}/${newId()}.${TYPES[type]}`;
  const uploadUrl = await getSignedUrl(s3, new PutObjectCommand({ Bucket: process.env.EMAIL_IMAGES_BUCKET, Key: key, ContentType: type, ContentLength: size }), { expiresIn: 600 });
  return { uploadUrl, url: `${imagesBase()}/${key}` };
}
export async function listImages() {
  if (!process.env.EMAIL_IMAGES_BUCKET) return [];
  const r = await s3.send(new ListObjectsV2Command({ Bucket: process.env.EMAIL_IMAGES_BUCKET, Prefix: "email/", MaxKeys: 500 }));
  return (r.Contents || []).sort((a, b) => b.LastModified - a.LastModified).slice(0, 120).map((o) => ({ url: `${imagesBase()}/${o.Key}`, at: o.LastModified }));
}
