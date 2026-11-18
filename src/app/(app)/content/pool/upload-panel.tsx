"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { PoolUploader } from "@/components/marketing/pool-uploader";

/** Reserve intake on /content/pool: the business is chosen (required) unless the scope has one; the list refreshes after a file lands. */
export function PoolUploadPanel({ businesses, initial }: { businesses: ("polar" | "homestory")[]; initial: "polar" | "homestory" | null }) {
  const router = useRouter();
  const [biz, setBiz] = useState<"polar" | "homestory" | null>(initial);
  return (
    <div className="card mb-4 p-4">
      <PoolUploader business={biz} businesses={businesses} onBusiness={setBiz} onUploaded={() => router.refresh()} compact />
    </div>
  );
}
