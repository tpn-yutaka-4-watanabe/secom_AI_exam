import { notFound } from "next/navigation";
import { expectedAdminPath } from "@/lib/admin-auth";
import { DriveReviewClient } from "./DriveReviewClient";

export const dynamic = "force-dynamic";

export default async function DriveReviewPage({ params }: { params: Promise<{ accessKey: string }> }) {
  const { accessKey } = await params;
  if (accessKey !== expectedAdminPath()) notFound();
  return <DriveReviewClient accessKey={accessKey} />;
}
