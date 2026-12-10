import { notFound } from "next/navigation";
import { expectedAdminPath } from "@/lib/admin-auth";
import { DriveReviewClient } from "./DriveReviewClient";
import { GeminiReviewClient } from "./GeminiReviewClient";

export const dynamic = "force-dynamic";

export default async function DriveReviewPage({ params }: { params: Promise<{ accessKey: string }> }) {
  const { accessKey } = await params;
  if (accessKey !== expectedAdminPath()) notFound();
  return process.env.GEMINI_API_KEY?.trim() ? <GeminiReviewClient accessKey={accessKey} /> : <DriveReviewClient accessKey={accessKey} />;
}
